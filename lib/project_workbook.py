"""Workbench's transactional Excel store. Invoked via project-workbook.js."""
import base64
import hashlib
import json
import math
import os
import posixpath
import re
import sys
import tempfile
import time
import unicodedata
import uuid
import zlib
from contextlib import closing, contextmanager, nullcontext
from copy import deepcopy
from datetime import date, datetime, timezone, timedelta
from decimal import Decimal, InvalidOperation
from io import BytesIO
from functools import lru_cache
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.dom.minidom import parseString
from zipfile import BadZipFile, ZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from openpyxl.utils.exceptions import IllegalCharacterError, InvalidFileException
import project_views
from competitor_images import deduplicate_media
from workbook_images import IMAGE_SHEET, studio_bytes, studio_rows, legacy_image_directory, needs_image_migration, migrate_studio_categories, reconcile_studio_sheet


ROOT = Path(__file__).resolve().parent.parent
FONT = "仓耳今楷01-27533 W04"
META = "_Workbench"
INFO, HISTORY = "项目信息", "版本记录"
SHEETS = ["本品资料", "蓝鲸候选", "官网竞品", "评论原文", "竞品分析", "关键词", "标题", "五点", "详细描述", HISTORY, "案例引用", "采集进度"]
DISPLAY_STATUS = "工作台确认状态"
STATUS_NAMES = {"draft":"待确认","review":"待复核","confirmed":"已确认"}
V1_SHEETS = list(SHEETS)
SHEETS.insert(SHEETS.index("标题"), "卖点提取")
SHEETS.append("本品复盘")
STAGES = {"facts": "本品资料", "keywords": "关键词", "title": "标题", "selling": "卖点提取", "points": "五点", "description": "详细描述"}
PREREQUISITES = {"title": "keywords", "selling": "title", "points": "selling", "description": "points"}
DEFAULT_INPUTS = {"facts": [], "keywords": ["本品资料"], "title": ["本品资料", "关键词"], "selling": ["本品资料", "标题", "竞品分析", "评论原文"], "points": ["本品资料", "标题", "竞品分析", "卖点提取"], "description": ["本品资料", "五点"]}
CATEGORY_FIELDS = ("categoryId", "localPath", "categoryPath", "localName", "categoryName")
CRITICAL = {"market", "price", *CATEGORY_FIELDS}
TZ = timezone(timedelta(hours=8))
TEXT_FONT = Font(name=FONT, size=11, color="21313E")
CHUNK = 15000  # safe even if every character is a UTF-16 surrogate pair


class Problem(Exception):
    def __init__(self, code, message, **details):
        super().__init__(message)
        self.data = {"code": code, "message": message, **details}


def invalid(message):
    raise Problem("INVALID_INPUT", message)


def malformed(message):
    raise Problem("INVALID_WORKBOOK", message)


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def excel_text(value):
    """Retain line breaks and remove terminal styling before storing external data."""
    if isinstance(value, str):
        plain = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", value)
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "\ufffd", plain)
    if isinstance(value, list):
        return [excel_text(item) for item in value]
    if isinstance(value, dict):
        return {excel_text(key):excel_text(item) for key,item in value.items()}
    return value


def normalize_market(value):
    markets = {"BR":"BR", "MLB":"BR", "巴西":"BR", "BRAZIL":"BR", "MX":"MX", "MLM":"MX", "墨西哥":"MX", "MEXICO":"MX"}
    result = markets.get(str(value).strip().upper())
    if not result:
        invalid("市场须为巴西或墨西哥。")
    return result


def price(value):
    try:
        number = float(value)
    except (ValueError, TypeError):
        invalid("价格须为大于 0 的数字。")
    if isinstance(value, bool) or not math.isfinite(number) or number <= 0:
        invalid("价格须为大于 0 的数字。")
    return number


def norm_path(value):
    return unicodedata.normalize("NFC",re.sub(r"\s*[›>＞/]\s*", "›", str(value or "").strip())).casefold()


@lru_cache(maxsize=32000)
def number_forms(token, market):
    forms = {token}
    if token.endswith("s") and len(token)>1:
        forms.add(token[:-1])
    if re.search(r"[rzsnld]es$",token):
        forms.add(token[:-2])
    suffixes = (("ões","ão"),("ães","ão"),("ãos","ão"),("ais","al"),("éis","el"),("eis","el"),
                ("óis","ol"),("ois","ol"),("uis","ul"),("is","il"),("ns","m")) if market=="BR" else (("ces","z"),("iones","ión"))
    for plural,singular in suffixes:
        if token.endswith(plural) and len(token)>len(plural):
            forms.add(token[:-len(plural)]+singular)
    return forms


def phrase_forms(value, market):
    return [number_forms(word,market) for word in re.findall(r"\w+|[^\w\s]",norm_path(value))]


def same_number_forms(query, value, market):
    candidate = phrase_forms(value,market)
    return len(candidate)==len(query) and all(left & right for left,right in zip(query,candidate))


def sheet_member(archive, name):
    main = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    rel = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    sheets = ET.fromstring(archive.read("xl/workbook.xml")).iter(main+"sheet")
    sheet = next((item for item in sheets if item.get("name")==name),None)
    if sheet is None:
        return None
    links = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    target = next(r.get("Target") for r in links if r.get("Id")==sheet.get(rel+"id"))
    return posixpath.normpath(posixpath.join("xl",target)).lstrip("/")


def category_rows(path, market_name):
    # The supplied catalog contains over 80,000 rich-text strings. Only cell
    # text is needed for lookup; instantiating formatted cells is much slower.
    main = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    with ZipFile(path) as source:
        target = sheet_member(source,market_name)
        if target is None:
            malformed(f"品类表缺少「{market_name}」工作表。")
        shared = []
        if "xl/sharedStrings.xml" in source.namelist():
            with source.open("xl/sharedStrings.xml") as strings:
                for _,el in ET.iterparse(strings,events=("end",)):
                    if el.tag == main+"si":
                        shared.append("".join(t.text or "" for t in el.iter(main+"t")))
                        el.clear()
        with source.open(target) as data:
            for _,el in ET.iterparse(data,events=("end",)):
                if el.tag != main+"row":
                    continue
                values = {}
                for cell in el.findall(main+"c"):
                    column = re.match("[A-Z]+",cell.get("r",""))
                    if not column:
                        continue
                    name = column[0]
                    value = cell.findtext(main+"v")
                    if cell.get("t") == "s":
                        value = shared[int(value)]
                    elif cell.get("t") == "inlineStr":
                        value = "".join(t.text or "" for t in cell.iter(main+"t"))
                    values[name] = value
                el.clear()
                yield values


def root_name(path):
    # The catalog uses › between levels. Slashes can belong to a category name.
    return re.split(r"[›>＞]", path or "", maxsplit=1)[0].strip()


def catalog_categories(market, catalog):
    market_name = {"BR":"巴西", "MX":"墨西哥"}[market]
    path = Path(catalog or ROOT / "品类.xlsx")
    if not path.is_file():
        invalid(f"找不到类目工作簿 {path}。")
    with closing(category_rows(path,market_name)) as rows:
        names = {v:k for k,v in next(rows,{}).items()}
        required = ["末级类目 ID","中文名称","当地名称","中文类目路径","当地类目路径"]
        if any(name not in names for name in required):
            malformed("品类表缺少 ID、名称或路径列。")
        cols = [names[name] for name in required]
        for row in rows:
            key, zh, local, zhpath, localpath = (row.get(i) for i in cols)
            if key:
                yield {"categoryId":str(key), "categoryName":zh, "categoryPath":zhpath,
                       "localName":local, "localPath":localpath,
                       "rootName":root_name(zhpath), "rootLocalName":root_name(localpath)}


def category(market, query, catalog, root=None):
    market = normalize_market(market)
    lookup = norm_path(query)
    if not lookup:
        invalid("请填写末级类目名称、ID 或完整路径。")
    def name_key(value):
        return unicodedata.normalize("NFC", str(value or "").strip()).casefold()
    scope = name_key(root)
    if root is not None and not scope:
        invalid("请填写首级类目。")
    matches, inflected = [], []
    query_forms = phrase_forms(lookup,market)
    is_id = re.fullmatch(r"ml[bm]\d+",lookup)
    with closing(catalog_categories(market,catalog)) as rows:
        for row in rows:
            if scope and scope not in (name_key(row["rootName"]),name_key(row["rootLocalName"])):
                continue
            if norm_path(row["categoryId"])==lookup:
                return {"market":market, **row}
            if is_id:
                continue
            exact = any(norm_path(row[k])==lookup for k in ("categoryName","localName","categoryPath","localPath"))
            if exact or any(same_number_forms(query_forms,row[k],market) for k in ("localName","localPath")):
                bucket = matches if exact else inflected
                bucket.append({"market":market, **row})
    matches = matches or inflected
    if not matches:
        market_name = {"BR":"巴西", "MX":"墨西哥"}[market]
        area = f"{market_name}的首级类目「{root}」下" if scope else f"{market_name}品类表中"
        raise Problem("CATEGORY_NOT_FOUND", f"在{area}找不到末级类目「{query}」。")
    if len(matches) > 1:
        choices = "；".join(str(m["categoryId"])+" "+str(m["categoryPath"]) for m in matches[:10])
        raise Problem("CATEGORY_AMBIGUOUS", "有多个匹配的末级类目，请补充 ID 或完整路径。"+choices, matches=matches)
    return matches[0]


def locked():
    raise Problem("WORKBOOK_LOCKED", "工作簿正被占用，请保存并关闭 Excel 后继续。")


def retry_sharing(operation):
    # Excel, indexing and virus scanners may keep a handle for a short time
    # after closing a file. Never skip revision checks while retrying replace.
    for delay in (0.05,0.1,0.2,0.4,0.8,None):
        try:
            return operation()
        except PermissionError:
            if delay is None:
                locked()
            time.sleep(delay)


@contextmanager
def project_lock(path, *, wait=False):
    # OS advisory locks disappear on process exit, including abrupt termination.
    key = hashlib.sha256(os.path.normcase(str(path.resolve())).encode()).hexdigest()
    lock_dir = Path(tempfile.gettempdir()) / "mercado-workbench-locks"
    lock_dir.mkdir(exist_ok=True)
    with (lock_dir / key).open("a+b") as handle:
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            try:
                retry_sharing(lambda:msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1))
            except OSError:
                locked()
        else:
            import fcntl
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                locked()
        yield


def excel_guard(path):
    if (path.parent / ("~$" + path.name)).exists() or (path.parent / (".~lock." + path.name + "#")).exists():
        locked()


def decode(cells, previous, location):
    vals = []
    for cell in cells:
        if cell.data_type in ("f", "e"):
            malformed(f"「{location}」含公式或 Excel 错误，请填入结果值。")
        value = cell.value
        vals.append(value.isoformat() if isinstance(value, (date,datetime)) else value)
    while len(vals) > 1 and vals[-1] is None:
        vals.pop()
    value = vals[0] if len(vals)==1 else "".join(str(v or "") for v in vals)
    if value is None and previous == "":
        return ""
    if isinstance(previous, (dict,list)) and value is not None:
        try:
            return json.loads(value)
        except (ValueError,TypeError):
            malformed(f"「{location}」需要有效 JSON。")
    return value


def read_rows(ws, previous, labels, stage=None):
    inverse = {v:k for k,v in labels.items()}
    cols = {}
    managed = set()
    for cell in ws[1]:
        label = cell.value
        if label is None:
            continue
        if label == DISPLAY_STATUS and label not in inverse:
            managed.add(cell.column)
            continue
        if not isinstance(label,str):
            malformed(f"「{ws.title}」列名必须是文本。")
        match = re.fullmatch(r"(.+)〔续(\d+)〕", label)
        base,part = (match[1],int(match[2])) if match else (label,1)
        key = inverse.get(base,base)
        parts = cols.setdefault(key,{})
        if part in parts:
            malformed(f"「{ws.title}」有重复列「{label}」。")
        parts[part] = cell.column
    if "id" not in cols:
        malformed(f"「{ws.title}」缺少记录 ID 列。")
    previous_rows = {str(row["id"]):row for row in previous}
    result, seen = [], set()
    named_cols = {n for parts in cols.values() for n in parts.values()} | managed
    for idx,row in enumerate(ws.iter_rows(min_row=2),2):
        if all(c.value is None or c.column in managed for c in row):
            continue
        # No value may disappear because its header was erased.
        if any(c.value is not None and c.column not in named_cols for c in row):
            malformed(f"「{ws.title}」第 {idx} 行存在没有列名的数据。")
        record_id = row[cols["id"][1]-1].value
        if record_id is None:
            values = [str(c.value) for c in row]
            record_id = uuid.uuid5(uuid.NAMESPACE_OID,dump([ws.title,idx,values])).hex
        record_id = str(record_id)
        if record_id in seen:
            malformed(f"「{ws.title}」第 {idx} 行 ID 重复：{record_id}。")
        seen.add(record_id)
        old = previous_rows.get(record_id,{})
        if old and managed and stage:
            refs = stage.get("outputs",[])
            expected = STATUS_NAMES[stage["status"]] if not refs or f"{ws.title}:{record_id}" in refs else None
            if any(row[n-1].value!=expected for n in managed):
                malformed(f"「{ws.title}」第 {idx} 行的工作台确认状态由流程维护，请还原该格并在界面确认。")
        record = {"id":record_id}
        for key,parts in cols.items():
            if key == "id":
                continue
            value = decode([row[col-1] for part,col in sorted(parts.items())],old.get(key),f"{ws.title} 第 {idx} 行 {key}")
            if value is not None or key in old:
                record[key] = value
        result.append(record)
    return result


def read_project_info(ws, previous, labels):
    reverse = {v:k for k,v in labels.items()}
    reverse.update({"价格":"price","本地售价":"price","当地折后价":"price"})
    result = {}
    for row in ws.iter_rows(min_row=2):
        label = row[0].value
        if label is None:
            if any(c.value is not None for c in row):
                malformed("项目信息有一行缺少字段名。")
            continue
        key = reverse.get(label, str(label))
        if key in result:
            malformed(f"项目信息字段「{label}」重复。")
        result[key] = decode(row[1:],previous.get(key),f"项目信息 {label}")
    if any(result.get(key) in (None,"") for key in ["name","price","market"]):
        malformed("品名、市场和价格必须完整。")
    result["market"] = normalize_market(result["market"])
    result["price"] = price(result["price"])
    return result


def signature(raw):
    return hashlib.sha256(raw).hexdigest()


def persisted_state(wb):
    if META not in wb:
        malformed("缺少工作台元数据，请核对所打开的项目文件。")
    ws = wb[META]
    schema = ws["A1"].value
    if schema not in ("workbench/1","workbench/2"):
        malformed("无法识别工作簿版本。")
    expected = [INFO,*V1_SHEETS] if schema=="workbench/1" else project_views.layout_views(ws["B1"].value)[0]
    if any(s not in wb for s in expected):
        malformed("项目文件缺少必要工作表，请保留原有表名和表头。")
    try:
        raw = zlib.decompress(base64.b64decode("".join(row[0] for row in list(ws.values)[2:] if row[0])))
        if signature(raw) != ws["A2"].value:
            malformed("项目版本快照校验失败。")
        state = json.loads(raw)
        assets = state.pop("historyAssets", {})
        if assets:
            for record in history_renders(state):
                if "assetKeys" in record:
                    record["assets"] = {key: assets[key] for key in record.pop("assetKeys")}
        if ws["B1"].value in project_views.PREVIOUS_PROMPT_LAYOUTS:
            # Preserve prompt cells already published by these layouts on the next save.
            state.setdefault("publishedFeedbackRevision",state["revision"])
        state["sheets"].setdefault("卖点提取",[])
        state["sheets"].setdefault("本品复盘",[])
        state.setdefault("imageStudio", {})
        return state
    except (ValueError, TypeError, zlib.error, KeyError) as exc:
        malformed(f"无法读取版本快照：{exc}")


def history_renders(state):
    for row in state["sheets"].get(HISTORY, []):
        if row.get("reference") != IMAGE_SHEET:
            continue
        for side in ("before", "after"):
            studio = row.get(side)
            if isinstance(studio, dict):
                for slot in studio.get("slots") or []:
                    if isinstance(slot, dict) and isinstance(slot.get("renderRecord"), dict):
                        yield slot["renderRecord"]


def snapshot_values(state):
    # Intern identical binary attachments across historical slots. Keep the live
    # state intact even when history shares objects with the current revision.
    assets = {}
    rows = [deepcopy(row) if row.get("reference") == IMAGE_SHEET else row
            for row in state["sheets"][HISTORY]]
    packed = {**state, "sheets": {**state["sheets"], HISTORY: rows}}
    for record in history_renders(packed):
        files = record.get("assets")
        if not isinstance(files, dict) or not files or "assetKeys" in record:
            continue
        if any(key in assets and assets[key] != data for key, data in files.items()):
            continue
        assets.update(files)
        record["assetKeys"] = list(record.pop("assets"))
    if assets:
        packed["historyAssets"] = assets
    raw = dump(packed).encode()
    blob = base64.b64encode(zlib.compress(raw)).decode()
    return [signature(raw), *[blob[n:n+CHUNK] for n in range(0,len(blob),CHUNK)]]


def save(path, wb, state, expected_hash, changed, studio_image_data=None):
    excel_guard(path)
    if wb[META]["A1"].value=="workbench/1":
        # Reconciliation has already recovered both edited cells and structural
        # changes. Move drawings before replacing the old physical worksheets.
        media = []
        for name in [INFO,*V1_SHEETS]:
            original = wb[name]
            target = next((v for v,groups in project_views.GROUPS.items() if name in groups),META)
            if name=="评论原文":
                target = project_views.RAW_REVIEWS
            media.append((target,original._images,original._charts))
            wb.remove(original)
        for original in list(wb.worksheets):
            if original.title!=META:
                if original.title in project_views.VIEWS:
                    original.title="原工作表_"+original.title
                original.sheet_state="hidden"
        for i,name in enumerate(project_views.VIEWS):
            wb.create_sheet(name,i)
        for target,images,charts in media:
            for image in images:
                wb[target].add_image(image)
            for chart in charts:
                wb[target].add_chart(chart)
        wb.active=0
    else:
        old_version = wb[META]["B1"].value
        if old_version and old_version!=project_views.LAYOUT_VERSION:
            old_views = project_views.layout_views(old_version)[0]
            for name in old_views.keys()-project_views.VIEWS.keys():
                original = wb[name]
                for image in original._images:
                    wb[META].add_image(image)
                for chart in original._charts:
                    wb[META].add_chart(chart)
                wb.remove(original)
            for name in project_views.VIEWS.keys()-old_views.keys():
                if name in wb:
                    original = wb[name]
                    original.title = "原工作表_"+name
                    original.sheet_state = "hidden"
        for index,name in enumerate(project_views.VIEWS):
            if name not in wb:
                wb.create_sheet(name,index)
            elif wb.index(wb[name])!=index:
                wb.move_sheet(name,index-wb.index(wb[name]))
    project_views.render(wb,state,path,changed,studio_image_data)
    state.pop("labels",None)
    state.pop("displayed",None)
    ws = wb[META]
    ws.delete_rows(1,ws.max_row)
    for i,value in enumerate(["workbench/2", *snapshot_values(state)],1):
        cell = ws.cell(i,1,value)
        cell.data_type = "s"
        cell.font = TEXT_FONT
    ws["B1"] = project_views.LAYOUT_VERSION
    ws.sheet_state = "veryHidden"
    def write(stream):
        wb.save(stream)
        if len(wb[project_views.RESEARCH]._images)+len(wb[project_views.SELECTED]._images)>1:
            deduplicate_media(stream)
    return atomic_save(path,expected_hash,write)


def save_snapshot_only(path, raw, state, old_hash):
    # These changes live solely in the signed snapshot. Preserve the original
    # worksheet and drawing parts, including edits and images added in Excel.
    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    values = snapshot_values(state)
    def write(stream):
        with ZipFile(BytesIO(raw)) as original, ZipFile(stream,"w") as result:
            member = sheet_member(original,META)
            with parseString(original.read(member)) as doc:
                grid = doc.getElementsByTagNameNS(main,"sheetData")[0]
                rows = list(grid.getElementsByTagNameNS(main,"row"))
                style = rows[1].getElementsByTagNameNS(main,"c")[0].getAttribute("s")
                for row in rows[1:]:
                    grid.removeChild(row)
                prefix = grid.prefix + ":" if grid.prefix else ""
                for i,value in enumerate(values,2):
                    row = grid.appendChild(doc.createElementNS(main,prefix+"row"))
                    row.setAttribute("r",str(i))
                    cell = row.appendChild(doc.createElementNS(main,prefix+"c"))
                    cell.setAttribute("r","A"+str(i))
                    cell.setAttribute("t","inlineStr")
                    if style:
                        cell.setAttribute("s",style)
                    inline = cell.appendChild(doc.createElementNS(main,prefix+"is"))
                    text = inline.appendChild(doc.createElementNS(main,prefix+"t"))
                    text.appendChild(doc.createTextNode(value))
                for dimension in doc.getElementsByTagNameNS(main,"dimension"):
                    dimension.setAttribute("ref",f"A1:B{len(values)+1}")
                metadata = doc.toxml(encoding="utf-8")
            result.comment = original.comment
            for info in original.infolist():
                result.writestr(info,metadata if info.filename==member else original.read(info))
    return atomic_save(path,old_hash,write)


def atomic_save(path, expected_hash, write):
    tmp = None
    try:
        fd,tmp = tempfile.mkstemp(suffix=".tmp", prefix=".wb-",dir=path.parent)
        with os.fdopen(fd,"w+b") as stream:
            write(stream)
            stream.flush()
            os.fsync(stream.fileno())
            stream.seek(0)
            saved_hash = hashlib.file_digest(stream,"sha256").hexdigest()
        def replace():
            excel_guard(path)
            actual = signature(path.read_bytes()) if path.exists() else None
            if actual != expected_hash:
                raise Problem("REVISION_CONFLICT", "写入期间 Excel 已被保存，请重新读取。")
            if expected_hash is None:
                # Publish only a complete workbook and never overwrite a newly appeared file.
                if os.name == "nt":
                    os.rename(tmp, path)
                else:
                    os.link(tmp, path)
            else:
                os.replace(tmp, path)
        retry_sharing(replace)
        return saved_hash
    except PermissionError:
        locked()
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)


def public(path, state, dirty=False):
    return {"file":str(path), "id":state["id"], "projectUid":state.get("projectUid"), "revision":state["revision"], "project":state["project"], "sheets":state["sheets"], "libraryStatuses":state.get("libraryStatuses",{}),
            "stages":state["stages"], "imageStudio":state.get("imageStudio", {}), "referenceAnalyses":state.get("referenceAnalyses", {}),
            "pendingChanges":state["pendingChanges"], "externalDirty":dirty}


def history(state, source, changes, feedback=None, assistant_feedback=None):
    state["revision"] += 1
    now = datetime.now(TZ).isoformat(timespec="seconds")
    revision = state["revision"]
    for index,(ref,before,after) in enumerate(changes,1):
        row = {"id":f"v{revision}.{index}", "version":revision, "time":now, "source":source, "reference":ref, "before":before, "after":after}
        if feedback:
            row["feedback"] = feedback
        if assistant_feedback:
            row["assistantFeedback"] = assistant_feedback
        state["sheets"][HISTORY].append(row)


def row_changes(sheet, previous, current):
    old = {r["id"]:r for r in previous}
    new = {r["id"]:r for r in current}
    return [(f"{sheet}:{k}", old.get(k), new.get(k)) for k in dict.fromkeys([*old,*new]) if old.get(k)!=new.get(k)]


def affected(stage, ref, before, after):
    # Supplier questionnaire edits do not change any product claim used by a confirmed draft.
    if ref.startswith("本品资料:") and all(row is None or (isinstance(row, dict) and
            row.get("confirmed") is False and not row.get("value")) for row in (before, after)):
        return False
    if ref.startswith("竞品分析:") and isinstance(before, dict) and isinstance(after, dict):
        if all(before.get(k) == after.get(k) for k in (before.keys() | after.keys()) - {"question", "questionId", "questionIds"}):
            return False
    refs = [*stage.get("inputs",[]), *stage.get("outputs",[])]
    if ref in refs or ref.split(":",1)[0] in refs:
        return True
    if isinstance(before,dict) and isinstance(after,dict):
        return any(f"{ref}:{k}" in refs and before.get(k)!=after.get(k) for k in {*before,*after})
    return False


def mark_review(state, changes, *, title_only=False, keywords_for_title=False):
    for name,stage in state["stages"].items():
        inputs = changes
        if name in ("selling", "points", "description"):
            if title_only:
                inputs = [change for change in inputs if change[0] != "标题:current"]
            if keywords_for_title:
                inputs = [change for change in inputs if not change[0].startswith("关键词:")]
        matches = [ref for ref,before,after in inputs if affected(stage,ref,before,after)]
        if matches:
            stage["status"] = "review"
            stage["reviewRefs"] = list(dict.fromkeys(stage.get("reviewRefs",[])+matches))


def refresh_edited_copy(sheet, row, prior):
    if sheet == "五点":
        old_points = {(p.get("text"), p.get("zh")): p for p in (prior.get("points") or []) if isinstance(p, dict)}
        local = str(row.get("text") or "").strip().splitlines()
        chinese = str(row.get("zh") or "").strip().splitlines()
        row["points"] = []
        for n in range(max(len(local), len(chinese))):
            text = local[n].strip() if n < len(local) else ""
            zh = chinese[n].strip() if n < len(chinese) else ""
            row["points"].append(old_points.get((text, zh), {"text": text, "zh": zh}))
    elif sheet == "标题":
        row["count"] = len(str(row.get("text") or "").strip())
        row["roles"] = [role for role in (prior.get("roles") or [])
                        if role.get("term") and role["term"].casefold() in str(row.get("text") or "").casefold()]
    elif sheet == "详细描述":
        row.pop("sections", None)


def reconciliation(wb, state):
    old_project = state["project"]
    if wb[META]["A1"].value=="workbench/2":
        project,projected_rows = project_views.read(wb,state,malformed,wb[META]["B1"].value)
        if not project.get("name"):
            malformed("请填写产品名称。")
        project["market"] = normalize_market(project.get("market"))
        project["price"] = price(project.get("price"))
    else:
        project = read_project_info(wb[INFO],old_project,state["labels"][INFO])
        projected_rows = None
    changes, touched = [], set()
    edited_copy = []
    proposed = {}
    for key in dict.fromkeys([*old_project,*project]):
        before,after = old_project.get(key),project.get(key)
        if before != after:
            if key in CRITICAL:
                proposed[key] = {"before":before,"after":after}
            elif key == "currency":
                malformed("币种由市场决定，请编辑市场字段。")
            else:
                changes.append((f"{INFO}:{key}",before,after))
                if key in project:
                    old_project[key] = after
                else:
                    old_project.pop(key,None)
            touched.add(INFO)
    if proposed:
        before = deepcopy(state["pendingChanges"])
        pending = dict(before or {})
        pending.update(proposed)
        state["pendingChanges"] = pending
        changes.append(("关键字段待确认",before,pending))
    for sheet in SHEETS:
        previous = state["sheets"][sheet]
        stage_key = next((k for k,s in STAGES.items() if s==sheet),None)
        if projected_rows is None and sheet not in V1_SHEETS:
            continue
        rows = projected_rows[sheet] if projected_rows is not None else read_rows(wb[sheet],previous,state["labels"][sheet],state["stages"].get(stage_key))
        if rows == previous:
            continue
        if sheet == HISTORY:
            malformed("版本记录已被外部更改，请还原历史记录后再继续。")
        if sheet in ("标题","五点","详细描述"):
            old = {r["id"]:r for r in previous}
            for row in rows:
                prior = old.get(row["id"],{})
                if any(row.get(k)!=prior.get(k) for k in ("text","zh")):
                    refresh_edited_copy(sheet, row, prior)
                    stage = state["stages"].get(stage_key)
                    if stage:
                        stage["inputs"] = list(dict.fromkeys([*stage.get("inputs", []), *DEFAULT_INPUTS[stage_key]]))
                        if row["id"] == "current":
                            edited_copy.append(stage_key)
                if any(row.get(k)!=prior.get(k) for k in ("text","zh","points")):
                    row["version"] = signature(dump([state["revision"]+1,sheet,row]).encode())[:32]
        deltas = row_changes(sheet,previous,rows)
        changes.extend(deltas)
        if not deltas:
            changes.append((f"{sheet}:行顺序",[r["id"] for r in previous],[r["id"] for r in rows]))
        state["sheets"][sheet] = rows
        touched.add(sheet)
    if reconcile_studio_sheet(wb, state):
        changes.append((IMAGE_SHEET, "外部 Excel 同步", "已同步生图表行变更"))
        touched.add(IMAGE_SHEET)
    if changes:
        mark_review(state,changes,title_only="title" in edited_copy)
        for key in edited_copy:
            stage = state["stages"][key]
            stage.update(status="review", excelEdited=True)
            if key == "title":
                stage["titleOnlyRevision"] = True
        history(state,"外部 Excel",changes)
        touched.add(HISTORY)
    return touched


def apply_rows(state, append):
    changes, touched, output_refs = [],set(),{}
    if not isinstance(append,dict):
        invalid("append 须为工作表及对应记录。")
    for sheet,rows in append.items():
        if sheet not in SHEETS or sheet == HISTORY:
            invalid(f"不可写入「{sheet}」。")
        if not isinstance(rows,list):
            invalid(f"「{sheet}」的记录须为数组。")
        current = state["sheets"][sheet]
        lookup = {str(row["id"]):i for i,row in enumerate(current)}
        refs = []
        for row in rows:
            if not isinstance(row,dict):
                invalid(f"「{sheet}」每行须是字段对象。")
            if DISPLAY_STATUS in row:
                invalid(f"「{DISPLAY_STATUS}」由流程维护。")
            key = str(row.get("id") or uuid.uuid4().hex)
            previous = current[lookup[key]] if key in lookup else None
            latest = {**(previous or {}), **row, "id":key}
            if previous != latest:
                if previous is None:
                    lookup[key] = len(current)
                    current.append(latest)
                else:
                    current[lookup[key]] = latest
                changes.append((f"{sheet}:{key}",previous,latest))
                touched.add(sheet)
            refs.append(f"{sheet}:{key}")
        output_refs[sheet] = list(dict.fromkeys(refs))
    return changes,touched,output_refs


def project_prefix(day, cat):
    local = cat["localName"]
    if cat["categoryId"] == "MLB5412":
        local = "Secador de cabelo"
    def component(value):
        return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", value).strip(" .")[:70].rstrip(" .")
    return "_".join([day, component(local), component(cat["categoryName"])])


def new_project(options, origin=None):
    market = normalize_market(options.get("market"))
    cat = category(market, options.get("category") or options.get("categoryId"), options.get("catalogPath"), options.get("rootCategory"))
    name = str(options.get("name") or cat["categoryName"] or "").strip()
    safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(". ")[:100].rstrip(". ")
    if not safe_name:
        invalid("请填写有效品名。")
    parsed_price = price(options.get("price"))
    projects_dir = Path(options.get("projectsDir") or ROOT/"projects").resolve()
    projects_dir.mkdir(parents=True,exist_ok=True)
    prefix = project_prefix(datetime.now(TZ).strftime("%Y%m%d"), cat)
    with project_lock(projects_dir/(".allocate-" + prefix), wait=True):
        suffix = 1
        while True:
            key = f"{prefix}_{suffix:02d}"
            path = projects_dir/(key + ".xlsx")
            folder = projects_dir/key
            if not os.path.lexists(path) and not os.path.lexists(folder) and not os.path.lexists(legacy_image_directory(path)):
                return write_new_project(path, options, cat, name, market, parsed_price, origin)
            existing_path = path if path.is_file() else folder/path.name
            if origin and existing_path.is_file() and existing_path.resolve() == existing_path:
                existing = load_workbook(existing_path, read_only=True)
                try:
                    old = persisted_state(existing)
                    if old.get("origin") == origin:
                        return public(existing_path, old)
                finally:
                    existing.close()
            suffix += 1


def write_new_project(path, options, cat, name, market, parsed_price, origin):
    key = path.stem
    wb = Workbook()
    try:
        wb.remove(wb.active)
        for sheet in [*project_views.VIEWS,META]:
            wb.create_sheet(sheet)
        project = {"name":name, "market":market, "price":parsed_price, "currency":"BRL" if market=="BR" else "MXN",
                   "flow":"collection", "batch":uuid.uuid4().hex,
                   **{k:cat[k] for k in CATEGORY_FIELDS}}
        state = {"id":key, "projectUid":uuid.uuid4().hex, "revision":0, "project":project, "imageStudio":{}, "sheets":{s:[] for s in SHEETS}, "stages":{}, "pendingChanges":None, "labels":{}, "batches":{}, "origin":origin}
        if options.get("sampleLimit"):
            project["sampleLimit"] = options["sampleLimit"]
        facts = options.get("facts") or []
        if isinstance(facts,str):
            facts = [{"field":"本品资料","value":facts}]
        if isinstance(facts,dict):
            facts = [{"field":k,"value":v} for k,v in facts.items()]
        changes,_,_ = apply_rows(state,{"本品资料":facts})
        history(state,"建档",[(INFO,None,deepcopy(project)),*changes])
        save(path,wb,state,None,{INFO,*SHEETS})
        return public(path,state)
    finally:
        wb.close()


def validate_revision(state, request):
    if isinstance(request.get("expectedRevision"),bool) or request.get("expectedRevision") != state["revision"]:
        raise Problem("REVISION_CONFLICT", "项目版本已变更，请刷新后重新提交。", revision=state["revision"])


def apply_commit(state, req):
    if state["pendingChanges"]:
        raise Problem("PENDING_CHANGES", "市场、类目或售价有待确认的修改。")
    update = req.get("project",{})
    if not isinstance(update,dict):
        invalid("project 须为字段对象。")
    changes,touched,outputs = apply_rows(state,req.get("append",{}))
    if req.get("studioImageData"):
        touched.add(IMAGE_SHEET)
    if "imageStudio" in req and req["imageStudio"] != state.get("imageStudio", {}):
        studio = req["imageStudio"]
        studio_rows(studio)
        changes.append((IMAGE_SHEET, state.get("imageStudio"), studio))
        state["imageStudio"] = studio
        touched.add(IMAGE_SHEET)
    if req.get("libraryStatuses"):
        state.setdefault("libraryStatuses",{}).update(req["libraryStatuses"])
        touched.add(project_views.SELECTED)
    old_project = state["project"]
    for key,value in update.items():
        if old_project.get(key)==value:
            continue
        if key in CRITICAL or key=="currency":
            invalid("请通过关键字段变更确认流程更新市场、类目或售价。")
        changes.append((f"{INFO}:{key}",old_project.get(key),value))
        old_project[key] = value
        touched.add(INFO)
    stages = req.get("stages",{})
    if not isinstance(stages,dict) or not set(stages)<=set(STAGES):
        invalid("写作阶段无效。")
    title_stage = stages.get("title")
    title_only = isinstance(title_stage,dict) and title_stage.get("titleOnlyRevision") is True
    mark_review(state,changes,title_only=title_only,
                keywords_for_title=req.get("keywordsForTitleOnly") is True and "keywords" in stages)
    for key,sheet in STAGES.items():
        if key not in stages:
            continue
        stage = stages[key]
        if not isinstance(stage,dict) or stage.get("status") not in ("confirmed","draft","review"):
            invalid(f"阶段 {key} 的状态无效。")
        previous = state["stages"].get(key,{})
        upstream = PREREQUISITES.get(key)
        if upstream and state["stages"].get(upstream,{}).get("status")!="confirmed" and stage["status"]!="review":
            raise Problem("STAGE_BLOCKED", f"请先确认「{STAGES[upstream]}」。")
        entry = {**previous, **stage, "revision":state["revision"]+1}
        entry.setdefault("inputs",DEFAULT_INPUTS[key])
        if sheet in outputs and "outputs" not in stage:
            entry["outputs"] = outputs[sheet]
        if not isinstance(entry["inputs"],list) or not all(isinstance(x,str) for x in entry["inputs"]):
            invalid(f"阶段 {key} 的 inputs 须为引用数组。")
        if entry["status"] != "review":
            entry.pop("reviewRefs",None)
            entry.pop("excelEdited",None)
        entry["inputRevisions"] = {ref:input_revision(state,ref,changes) for ref in entry["inputs"]}
        state["stages"][key] = entry
        changes.append((f"阶段:{key}",previous,entry))
    if req.get("batchId"):
        changes.append(("采集批次",None,req["batchId"]))
    if changes or req.get("feedback") or req.get("assistantFeedback"):
        history(state,req.get("source") or "Codex CLI",changes or [("反馈",None,req.get("feedback"))],
                req.get("feedback"),req.get("assistantFeedback"))
        touched.add(HISTORY)
    return touched


def input_revision(state, ref, changes):
    def matches(candidate):
        return candidate == ref or candidate.startswith(ref+":") or ref.startswith(candidate+":")
    if any(matches(c[0]) for c in changes):
        return state["revision"]+1
    return next((r["version"] for r in reversed(state["sheets"][HISTORY]) if matches(r["reference"])),0)


def verified_discount(row,currency):
    raw = row.get("原始字段")
    if not isinstance(raw,dict):
        raw = {}
    currency_fields = [source[k] for source in (row,raw) for k in ("币种","货币","货币单位","currency","Currency") if source.get(k)]
    if any(str(v).strip().upper()!=currency for v in currency_fields):
        return None
    if currency_fields and row.get("价格依据") and project_views.listing_price(row) is not None:
        value = project_views.listing_price(row)
    else:
        names = {"折后价","折后售价","当地折后价","折后价格","优惠后价格","discounted price","preço com desconto","precio con descuento"}
        value = None
        for column,entry in raw.items():
            label = unicodedata.normalize("NFKC",str(column)).strip().casefold()
            unit = re.search(r"\s*\((本币|当地货币|"+currency.lower()+r")\)$",label)
            if unit:
                label = label[:unit.start()]
            if label in names and (unit or currency_fields):
                value = entry
                break
    if isinstance(value,str):
        value = value.strip()
        prefix = r"^(?:R\$|BRL)\s*" if currency=="BRL" else r"^(?:MX\$|MXN|\$)\s*"
        value = re.sub(prefix,"",value,flags=re.I)
        if currency=="BRL" and re.fullmatch(r"(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}",value):
            value = value.replace(".","").replace(",",".")
        elif currency=="MXN" and re.fullmatch(r"\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?",value):
            value = value.replace(",","")
    try:
        number = Decimal(str(value))
        return number if number.is_finite() and number>0 else None
    except InvalidOperation:
        return None


def confirm_changes(path, state, req):
    pending = state["pendingChanges"]
    if not pending or not isinstance(req.get("accept"),bool):
        invalid("需要明确接受或撤销当前待确认差异。")
    project = state["project"]
    merged = {**project, **{k:v["after"] for k,v in pending.items()}}
    fork = None
    changes = [("关键字段确认",pending,req["accept"])]
    if req["accept"]:
        cat_keys = set(pending) & {"market", *CATEGORY_FIELDS}
        market = normalize_market(merged["market"])
        if cat_keys:
            fallback = project.get("categoryPath") if market != project["market"] else project.get("categoryId")
            path_or_id = next((merged[k] for k in CATEGORY_FIELDS if k in pending and merged.get(k)), fallback)
            cat = category(market,path_or_id,req.get("catalogPath"))
            if any(k in pending and norm_path(merged[k])!=norm_path(cat[k]) for k in CATEGORY_FIELDS):
                invalid("编辑的类目 ID、路径与名称不匹配。")
            if market!=project["market"] or cat["categoryId"]!=project["categoryId"]:
                facts = [row for row in state["sheets"]["本品资料"] if row.get("confirmed") is True or row.get("status") in ("已确认","confirmed")]
                fork_values = req.get("forkValues") or {}
                facts = [{**row, "inheritedUserValues":fork_values[row["id"]]} if row["id"] in fork_values else row for row in facts]
                fork = new_project({"market":market, "category":cat["categoryId"], "price":merged["price"], "name":project["name"],
                                    "projectsDir":req.get("projectsDir") or (path.parent.parent if path.parent.name == path.stem else path.parent),"catalogPath":req.get("catalogPath"),"facts":facts},
                                   origin={"file":str(path),"revision":state["revision"]})
                changes.append(("新项目",None,fork["file"]))
        if not fork and "price" in pending:
            previous = price(project["price"])
            current = price(merged["price"])
            amount = Decimal(str(current))
            min_price, max_price = amount/2,amount*3/2
            reusable = []
            for row in state["sheets"]["蓝鲸候选"]:
                value = verified_discount(row,project["currency"])
                if value is not None and min_price<=value<=max_price:
                    reusable.append(row["id"])
            project.update({"price":current, "flow":"collection", "batch":uuid.uuid4().hex, "priceReview":{
                "previous":previous,"price":current,"minPrice":float(min_price),"maxPrice":float(max_price),"reusableIds":reusable,"requiresSupplement":True}})
            changes.append((f"{INFO}:price",previous,current))
            mark_review(state,changes)
    state["pendingChanges"] = None
    history(state,"用户确认",changes)
    return fork


def run(action, req):
    if action == "catalog":
        return list(catalog_categories(normalize_market(req["market"]),req.get("catalogPath")))
    if action == "lookup":
        return category(req["market"],req["query"],req.get("catalogPath"),req.get("rootCategory"))
    if action == "create":
        return new_project(req)
    if action == "migrate":
        root = Path(req["projectsDir"]).resolve(strict=True)
        source = Path(req["file"])
        folder = source.parent
        target = root/source.name
        if (folder.parent != root or folder.name != source.stem or source.suffix != ".xlsx"
                or not re.match(r"^\d{8}_.+", source.stem) or source.resolve(strict=True) != source):
            invalid("无法确认要迁移的历史项目工作簿。")
        with project_lock(source), project_lock(target):
            excel_guard(source)
            excel_guard(target)
            if os.path.lexists(target):
                invalid("目标项目工作簿已存在，请核对两份文件。")
            image_source = legacy_image_directory(source)
            contents = set(folder.iterdir())
            if image_source.parent in contents and image_source.is_dir() and set(image_source.parent.iterdir()) == {image_source}:
                contents.remove(image_source.parent)
            if contents != {source}:
                invalid("项目目录包含其他资料，请保留原目录以供继续使用。")
            raw = source.read_bytes()
            workbook = load_workbook(BytesIO(raw))
            try:
                state = persisted_state(workbook)
                if state["id"] != source.stem:
                    invalid("工作簿项目编号与文件名不符。")
                if needs_image_migration(workbook,state):
                    touched = reconciliation(workbook,state)
                    save(source,workbook,state,signature(raw),touched | {IMAGE_SHEET})
            finally:
                workbook.close()
            if os.name == "nt":
                source.rename(target)
            else:
                os.link(source, target)
                source.unlink()
            try:
                if image_source.is_dir():
                    image_source.rmdir()
                    image_source.parent.rmdir()
                folder.rmdir()
            except OSError:
                pass  # Preserve old originals and any unreferenced user files in place.
        return {"file":str(target), "id":target.stem}
    if action == "trash":
        from send2trash import send2trash

        root = Path(req["projectsDir"]).resolve(strict=True)
        file = Path(req["file"])
        folder = file.parent
        legacy = folder.parent == root and folder.name == file.stem
        if ((folder != root and not legacy) or file.resolve(strict=True) != file
                or file.suffix != ".xlsx" or not re.match(r"^\d{8}_.+", file.stem)
                or not file.is_file()):
            invalid("无法确认要删除的项目工作簿。")
        with project_lock(file):
            excel_guard(file)
            try:
                images = legacy_image_directory(file)
                send2trash([str(file), str(images)] if images.is_dir() else str(file))
            except OSError as exc:
                raise Problem("TRASH_FAILED", "无法移入回收站，请关闭项目中已打开的文件后重试。") from exc
        if legacy:
            try:
                if images.parent.is_dir():
                    images.parent.rmdir()
                folder.rmdir()
            except OSError:
                pass  # Keep the directory when other user files remain.
        return {"deleted": file.stem}
    path = Path(req["file"]).resolve()
    if not path.is_file():
        raise Problem("PROJECT_NOT_FOUND","找不到项目工作簿。")
    read_only = action in ("readStudioImage", "readStudioImages") or (action=="read" and req.get("readOnly") is True)
    with (nullcontext() if read_only else project_lock(path)):
        if not read_only:
            excel_guard(path)
        raw = retry_sharing(path.read_bytes)
        old_hash = signature(raw)
        stream = BytesIO(raw)
        wb = load_workbook(stream)
        try:
            state = persisted_state(wb)
            if action == "saveReferenceAnalyses":
                if req.get("projectKey") != (state.get("projectUid") or state["id"]):
                    raise Problem("REVISION_CONFLICT", "原项目已更换。")
                entries = req.get("entries")
                if not isinstance(entries,dict) or not entries or not all(
                    re.fullmatch(r"[a-f0-9]{32}", key) and isinstance(row,dict) and
                    all(isinstance(row.get(field),str) and row[field].strip() for field in ("imageVersion","evidence"))
                    for key,row in entries.items()):
                    invalid("参考图分析缺少原图标识或观察记录。")
                cache = state.setdefault("referenceAnalyses", {})
                if any(cache.get(key) != value for key,value in entries.items()):
                    cache.update(entries)
                    save_snapshot_only(path, raw, state, old_hash)
                return {"saved":len(entries)}
            if action == "readStudioImages":
                requested = set(req["names"])
                allowed = {row.image for row in studio_rows(state.get("imageStudio", {})) if row.image}
                known = state.get("embeddedStudioFiles", {})
                wanted = {known[name] for name in requested & allowed if name in known}
                images = {}
                if wanted and IMAGE_SHEET in wb:
                    for picture in wb[IMAGE_SHEET]._images:
                        raw_image = picture._data()
                        key = signature(raw_image)
                        if key in wanted:
                            images[key] = base64.b64encode(raw_image).decode("ascii")
                            wanted.remove(key)
                            if not wanted:
                                break
                return {name:images[known[name]] for name in requested & allowed if known.get(name) in images}
            if action == "readStudioImage":
                data = studio_bytes(wb, state, path, req["confirmedFile"])
                if data is None:
                    raise Problem("IMAGE_NOT_FOUND", "项目中找不到这张图片。")
                return {"data":base64.b64encode(data).decode("ascii")}
            touched = reconciliation(wb,state)
            deduplicated = project_views.retire_duplicate_comparisons(state)
            if read_only:
                if touched == {IMAGE_SHEET, HISTORY} and not state["pendingChanges"] and not path.with_name("~$"+path.name).exists():
                    try:
                        save(path, wb, state, old_hash, touched)
                        touched = set()
                    except PermissionError:
                        pass
                return public(path,state,bool(touched))
            if migrate_studio_categories(state.get("imageStudio", {})):
                touched.add(IMAGE_SHEET)
            if deduplicated:
                touched.add("竞品分析")
            if needs_image_migration(wb,state):
                touched.add(IMAGE_SHEET)
            project = state["project"]
            if wb[META]["B1"].value != project_views.LAYOUT_VERSION and project.get("categoryId") and not project.get("localPath"):
                try:
                    entry = category(project["market"],project["categoryId"],req.get("catalogPath"))
                except Problem as exc:
                    if exc.data["code"] != "CATEGORY_NOT_FOUND":
                        raise
                else:
                    project["localPath"] = entry["localPath"]
                    if not project.get("localName"):
                        project["localName"] = entry["localName"]
            if action=="syncLibraryStatuses":
                validate_revision(state,req)
                if touched or state["pendingChanges"]:
                    return {"synced":False}
                statuses = state.setdefault("libraryStatuses",{})
                if any(statuses.get(key)!=value for key,value in req["libraryStatuses"].items()):
                    statuses.update(req["libraryStatuses"])
                    save(path,wb,state,old_hash,{project_views.SELECTED})
                return {"synced":True}
            if wb[META]["A1"].value=="workbench/1" or wb[META]["B1"].value!=project_views.LAYOUT_VERSION:
                touched.add(INFO)
            if state.get("thumbnailSources") and state.get("productImageLayout")!=project_views.IMAGE_VERSION:
                touched.add(INFO)
            if touched:
                # Persist external edits first, including when the submitted revision
                # conflicts or the change requires the user's decision.
                old_hash = save(path,wb,state,old_hash,touched)
                if action!="read":
                    wb.close()
                    stream.close()
                    raw = retry_sharing(path.read_bytes)
                    if signature(raw)!=old_hash:
                        raise Problem("REVISION_CONFLICT","合并期间文件已被再次保存，请刷新。")
                    stream = BytesIO(raw)
                    wb = load_workbook(stream)
            if action=="read":
                return public(path,state)
            if action=="commit":
                batch = req.get("batchId")
                digest = signature(dump({k:v for k,v in sorted(req.items()) if k not in ("expectedRevision","file")}).encode()) if batch else None
                if batch and batch in state["batches"]:
                    if digest!=state["batches"][batch]:
                        raise Problem("BATCH_CONFLICT","该批次标识已提交了不同内容。")
                    return public(path,state)
                validate_revision(state,req)
                previous_studio = state.get("imageStudio", {})
                previous_stages = deepcopy(state["stages"])
                previous_rows = studio_rows(previous_studio)
                changed = apply_commit(state,req)
                if batch:
                    state["batches"][batch] = digest
                # Anything that leaves the visible 生图 sheet row-for-row identical (reference
                # classification, photo roles, per-slot reference picks) lives only in the signed
                # snapshot. Rewriting a 29 MB workbook for that costs ~10 s per click.
                surface_same = previous_rows == studio_rows(state.get("imageStudio", {}))
                if surface_same and changed <= {IMAGE_SHEET, HISTORY} and state["stages"] == previous_stages:
                    save_snapshot_only(path,raw,state,old_hash)
                elif changed:
                    save(path,wb,state,old_hash,changed,req.get("studioImageData"))
            elif action=="confirm":
                validate_revision(state,req)
                fork = confirm_changes(path,state,req)
                save(path,wb,state,old_hash,{INFO,HISTORY})
                if fork:
                    return fork
            else:
                invalid("未知工作簿操作。")
            return public(path,state)
        finally:
            wb.close()
            stream.close()


def page_result(result, view):
    if view not in ("studio", "page", "workflow") or "sheets" not in result:
        return result
    history = result["sheets"][HISTORY]
    if view == "studio":
        history[:] = [row for row in history if row.get("reference", "").startswith("本品资料:")]
    elif view == "workflow":
        for row in history:
            if row.get("reference") == IMAGE_SHEET:
                row.pop("before", None)
                row.pop("after", None)
    else:
        result.pop("imageStudio", None)
        result.pop("referenceAnalyses", None)
        for row in history:
            if row.get("reference", "").split(":")[0] not in (INFO, "本品资料", "阶段", "案例引用"):
                row.pop("before", None)
                row.pop("after", None)
    return result


if __name__ == "__main__":
    try:
        request = excel_text(json.load(sys.stdin))
        view = request.pop("responseView", None)
        print(dump(page_result(run(sys.argv[1],request), view)))
    except Problem as exc:
        print(dump({"error":exc.data}))
        sys.exit(1)
    except PermissionError:
        print(dump({"error":{"code":"WORKBOOK_LOCKED","message":"无法访问工作簿，请保存并关闭 Excel 后继续。"}}))
        sys.exit(1)
    except (BadZipFile, ValueError, IndexError, KeyError, TypeError, OSError, ET.ParseError, InvalidFileException, IllegalCharacterError) as exc:
        print(dump({"error":{"code":"INVALID_WORKBOOK","message":f"工作簿未能读写：{exc}"}}))
        sys.exit(1)
