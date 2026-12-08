"""Render small, source-linked product pictures without fetching known images again."""
import hashlib
import io
import os
import posixpath
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.client import HTTPException
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from openpyxl.drawing.image import Image as WorksheetImage
from openpyxl.comments import Comment
from PIL import Image, ImageOps


PREVIEW_EDGE = 1200
CELL_WIDTH, CELL_HEIGHT = 136, 108
IMAGE_VERSION = 2
MAX_BYTES = 8 * 1024 * 1024
CDNS = ("mlstatic.com", "media-amazon.com", "ssl-images-amazon.com", "images-amazon.com")


def source_url(value):
    url = urlsplit(value)
    host = (url.hostname or "").lower()
    if (url.scheme in ("http","https") and not url.username and not url.password and url.port in (None,80,443)
            and any(host == domain or host.endswith("." + domain) for domain in CDNS)):
        return urlunsplit(("https",host,url.path,url.query,""))
    return ""


class CdnRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = source_url(newurl)
        if not url:
            raise ValueError("主图跳转到未知来源")
        return super().redirect_request(req,fp,code,msg,headers,url)


def thumbnail(source, directory):
    if source.startswith("local:"):
        path = (directory / source[6:]).resolve(strict=True)
        if not path.is_relative_to(directory) or path.stat().st_size > MAX_BYTES:
            raise ValueError("主图文件不可用")
        raw = path.read_bytes()
    elif os.name=="nt":
        # .NET honors the current Windows user's proxy settings, as Edge does.
        helper = str(Path(__file__).with_name("fetch-cdn-image.ps1"))
        response = subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",helper,source],
                                  capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
        if response.returncode:
            raise OSError("主图下载失败")
        raw = response.stdout
    else:
        opener = build_opener(CdnRedirect())
        with opener.open(Request(source,headers={"User-Agent":"Mozilla/5.0","Accept":"image/*"}),timeout=5) as response:
            raw = response.read(MAX_BYTES + 1)
    if len(raw)>MAX_BYTES:
        raise ValueError("主图文件过大")
    with Image.open(io.BytesIO(raw)) as original:
        if original.width * original.height > 36_000_000:
            raise ValueError("主图尺寸过大")
        picture = ImageOps.exif_transpose(original)
        picture.thumbnail((PREVIEW_EDGE,PREVIEW_EDGE),Image.Resampling.LANCZOS)
        if "A" in picture.getbands() or "transparency" in picture.info:
            picture = picture.convert("RGBA")
        else:
            picture = picture.convert("RGB")
        data = io.BytesIO()
        picture.save(data,format="PNG")
        return data.getvalue()


def preview_source(src):
    # Amazon's gallery often stores the 40 px rendition of the same image.
    if src.startswith("local:"):
        return src
    url = urlsplit(src)
    if (url.hostname or "").endswith(("media-amazon.com","images-amazon.com","ssl-images-amazon.com")):
        path = re.sub(r"\._[^/]+_\.(jpg|jpeg|png|webp)$",r".\1",url.path,flags=re.I)
        return urlunsplit((url.scheme,url.netloc,path,url.query,""))
    return src


def main_source(row,directory):
    source_fields = row.get("原始字段") or {}
    gallery = row.get("主图及轮播图") or []
    if isinstance(gallery,str):
        gallery = [gallery]
    items = [*gallery,row.get("imageUrl"),row.get("主图URL"),row.get("图片地址"),
             source_fields.get("图片地址") if isinstance(source_fields,dict) else None]
    def asset(value):
        match = re.search(r"(?:^|[_/])(\d+-ML[A-Z]\d+_\d{6})[-.]",value,re.I)
        return match.group(1) if match else value
    excluded = {asset(u) for u in row.get("视频封面") or [] if isinstance(u,str)}
    for item in items:
        if not isinstance(item,dict):
            continue
        if (str(item.get("isVideo","")).lower()=="true" or item.get("videoUrl") or
                any(re.search("video|poster|视频",str(item.get(k,"")),re.I)
                    for k in ("role","type","mediaType","media_type","mimeType","kind"))):
            excluded.update(asset(item[k]) for k in ("url","src","source","poster","thumb","thumbnail") if isinstance(item.get(k),str))
    for item in items:
        value = item.get("url") if isinstance(item,dict) else item
        if not isinstance(value,str) or not value.strip() or asset(value) in excluded:
            continue
        try:
            url = source_url(value.strip())
        except ValueError:
            continue
        if url and not re.search(r"/(?:videos?|video[-_](?:covers?|thumbnails?|posters?))/|\.(?:mp4|webm|mov|m3u8|mpd)$",urlsplit(url).path,re.I):
            return url
    recorded = row.get("主图缓存路径")
    if recorded and not excluded:
        target = (directory / recorded).resolve()
        if target.is_relative_to(directory):
            return "local:" + target.relative_to(directory).as_posix()
    return ""


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def image_pool(worksheets,state):
    # Share previously embedded bytes across both views, including first migration.
    known = {entry["hash"] for entry in state.get("thumbnailSources",{}).values() if entry.get("hash")}
    pooled = {}
    for ws in worksheets:
        keep = []
        for picture in ws._images:
            data = picture._data()
            picture.ref = io.BytesIO(data)
            hashed = digest(data)
            anchor = getattr(picture.anchor,"_from",None)
            if hashed in known and anchor is not None and anchor.col==0:
                pooled[hashed] = data
            else:
                keep.append(picture)
        ws._images[:] = keep
    return pooled


def render_images(ws, state, sheet_rows, directory, pooled, listing_key):
    manifest = state.setdefault("thumbnailSources",{})
    rows_by_key, sources, notes = {}, {}, {}
    for group in ("官网竞品","蓝鲸候选","竞品分析"):
        for raw in state["sheets"][group]:
            rows_by_key[(group,str(raw["id"]))] = raw
            key = (raw.get("batch"),listing_key(group,raw))
            src = main_source(raw,directory)
            if src:
                sources.setdefault(key,src)
            if src:
                note_key = (key,src)
                page = raw.get("imageSourcePage") or raw.get("链接") or raw.get("url")
                if raw.get("imageSourceLabel") or note_key not in notes:
                    notes[note_key] = (raw.get("imageSourceLabel") or "商品主图",page)
    needed = {}
    for rownum,group,record_id in sheet_rows:
        raw = rows_by_key[(group,record_id)]
        key = (raw.get("batch"),listing_key(group,raw))
        src = sources.get(key) or main_source(raw,directory)
        if src:
            needed.setdefault(src,[]).append(rownum)
            label,page = notes.get((key,src),("商品主图",None))
            provenance = [label,"图像来源："+src]
            if page:
                provenance.append("对应页面："+str(page))
            comment = Comment("\n".join(provenance),"Workbench")
            comment.width,comment.height = 350,100
            ws.cell(rownum,1).comment = comment
        elif raw.get("productId") or group in ("蓝鲸候选","官网竞品"):
            ws.cell(rownum,1,"未采到主图")

    now = datetime.now(timezone.utc).timestamp()
    pending = []
    for src in needed:
        old = manifest.get(src,{})
        if old.get("hash") in pooled and old.get("version")==IMAGE_VERSION:
            continue
        if old.get("retryAfter",0)<=now:
            pending.append(src)
    def load(src):
        for candidate in dict.fromkeys((preview_source(src),src)):
            try:
                return src,thumbnail(candidate,directory),candidate
            except (OSError,ValueError,Image.DecompressionBombError,OverflowError,subprocess.TimeoutExpired,HTTPException):
                continue
        return src,None,None
    if pending:
        with ThreadPoolExecutor(max_workers=min(4,len(pending))) as pool:
            for src,data,fetched in pool.map(load,pending):
                if data is None:
                    manifest.setdefault(src,{})["retryAfter"] = now+600
                else:
                    hashed = digest(data)
                    manifest[src] = {"hash":hashed,"source":fetched,"version":IMAGE_VERSION}
                    if fetched!=preview_source(src):
                        manifest[src].update(version=0,retryAfter=now+600)
                    pooled[hashed] = data
    for src,rownums in needed.items():
        data = pooled.get(manifest.get(src,{}).get("hash"))
        for num in rownums:
            if not data:
                ws.cell(num,1,"主图读取失败")
                continue
            image = WorksheetImage(io.BytesIO(data))
            scale = min(CELL_WIDTH/image.width,CELL_HEIGHT/image.height,1)
            image.width = round(image.width*scale)
            image.height = round(image.height*scale)
            ws.add_image(image,"A"+str(num))
            fetched = manifest[src].get("source")
            if fetched and fetched!=src:
                ws.cell(num,1).comment.text += "\n预览图来源："+fetched
            ws.row_dimensions[num].height = max(23,image.height*.75+4)
    return sum(map(len,needed.values()))


def deduplicate_media(stream):
    """Point repeated drawing relationships at a single PNG in the saved XLSX."""
    stream.seek(0)
    with ZipFile(stream,"r") as archive:
        seen, aliases = {}, {}
        for name in archive.namelist():
            if not re.fullmatch(r"xl/media/image\d+\.png",name):
                continue
            key = digest(archive.read(name))
            if key in seen:
                aliases[name] = seen[key]
            else:
                seen[key] = name
        if not aliases:
            return
        with tempfile.SpooledTemporaryFile(max_size=8*1024*1024) as output:
            with ZipFile(output,"w") as result:
                for item in archive.infolist():
                    name = item.filename
                    if name in aliases:
                        continue
                    data = archive.read(name)
                    if name.endswith(".rels") and b"/media/" in data:
                        root = ET.fromstring(data)
                        parent = posixpath.dirname(posixpath.dirname(name))
                        edited = False
                        for node in root:
                            target = node.get("Target","")
                            resolved = posixpath.normpath(posixpath.join(parent,target)).lstrip("/")
                            if resolved in aliases:
                                node.set("Target","/"+aliases[resolved]); edited=True
                        if edited:
                            data = ET.tostring(root,encoding="utf-8")
                    result.writestr(item,data)
            output.seek(0);stream.seek(0);stream.truncate()
            while chunk := output.read(1024*1024):
                stream.write(chunk)
