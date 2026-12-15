"""Decode one bounded, static product image. Write metadata or normalized PNG to stdout."""
import json
import math
import sys
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError


def make_contact_sheet(paths):
    if not paths:
        raise ValueError("缺少需要拼合的图片")
    count = len(paths)
    cols = math.ceil(math.sqrt(count))
    rows = math.ceil(count / cols)
    # Fit the full set on one board without holding every full-resolution upload in memory.
    cell = min(1024, max(1, 2400 // cols))
    gap = min(24, cell // 12)
    tile = cell - gap
    canvas = Image.new("RGB", (cols * cell + gap, rows * cell + gap), "white")
    for i, path in enumerate(paths):
        with Image.open(path) as picture:
            if picture.width * picture.height > 36_000_000:
                raise ValueError("图片超过 3600 万像素")
            picture.thumbnail((tile, tile), Image.Resampling.LANCZOS)
            oriented = ImageOps.exif_transpose(picture)
            r, c = divmod(i, cols)
            x = gap + c * cell + (tile - oriented.width) // 2
            y = gap + r * cell + (tile - oriented.height) // 2
            if "A" in oriented.getbands() or "transparency" in oriented.info:
                rgba = oriented.convert("RGBA")
                canvas.paste(rgba, (x, y), rgba.getchannel("A"))
            else:
                canvas.paste(oriented.convert("RGB"), (x, y))
    canvas.save(sys.stdout.buffer, format="PNG")


def plane_board(modes):
    from PIL import ImageDraw
    if not 1 <= len(modes) <= 12:
        raise ValueError("光面组合数量无效")
    canvas = Image.new("RGB", (400*len(modes), 336), "white")
    draw = ImageDraw.Draw(canvas, "RGBA")
    for i, mode in enumerate(modes):
        def face(points, room=False):
            # One orthographic projection for the floor, walls and every laser plane.
            coords = [(400*i+200+90*(x-y), 242+40*(x+y)-z) for x,y,z in points]
            draw.polygon(coords, fill=(218,220,222) if room else (0,235,60,70),
                         outline=(165,165,165) if room else (0,175,45), width=2)
        def horizontal(z, room=False):
            face([(-1,-1,z),(1,-1,z),(1,1,z),(-1,1,z)],room)
        def vertical(axis, offset, room=False):
            face([(offset,t,z) if axis else (t,offset,z)
                  for t,z in [(-1,0),(1,0),(1,154),(-1,154)]],room)
        horizontal(0, True)
        vertical(0,-1,True)
        vertical(1,-1,True)
        for z in [115,21][:mode.count("H")]:
            horizontal(z)
        for axis in range(mode.count("V")):
            vertical(axis,0)
        if mode.count("V")==2:
            draw.line([(400*i+200,88),(400*i+200,242)],fill=(0,175,45),width=2)
    canvas.save(sys.stdout.buffer,format="PNG")


def scene_board(shapes):
    from PIL import ImageDraw
    colors = dict(frame="#9ca3af", product="#155fa0", person="#c06b38", contact="#d72e50",
                  surface="#637483", path="#d74817", effect="#13a781", copy="#8a60b0")
    canvas = Image.new("RGB", (1001, 1001), "white")
    draw = ImageDraw.Draw(canvas, "RGBA")
    for shape in shapes:
        role = shape["role"]
        points = list(zip(shape["points"][::2], shape["points"][1::2]))
        color = colors[role]
        if role == "path":
            draw.line(points, fill=color, width=5)
            (a,b),(x,y) = points[-2:]
            angle = math.atan2(y-b,x-a)
            for delta in (-0.5,0.5):
                draw.line([(x,y),(x-16*math.cos(angle+delta),y-16*math.sin(angle+delta))],fill=color,width=5)
            continue
        if len(points)==2:
            (x,y),(u,v)=points
            points=[(x,y),(u,y),(u,v),(x,v)]
        draw.polygon(points, fill=color+("12" if role=="frame" else "55"), outline=color,width=3)
    canvas.save(sys.stdout.buffer,format="PNG")


def run(mode):
    if mode == "scene-board":
        scene_board(json.load(sys.stdin.buffer))
        return
    if mode == "plane-board":
        plane_board(json.load(sys.stdin.buffer))
        return
    if mode == "contact-sheet":
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        make_contact_sheet(payload.get("paths", []))
        return
    with Image.open(BytesIO(sys.stdin.buffer.read())) as picture:
        if picture.width * picture.height > 36_000_000:
            raise ValueError("图片超过 3600 万像素")
        if picture.format not in ("JPEG", "PNG", "WEBP", "AVIF", "GIF", "BMP", "TIFF"):
            raise ValueError("不支持该图片格式")
        if getattr(picture, "n_frames", 1) != 1:
            raise ValueError("仅支持静态图片")
        picture.load()
        if mode == "probe":
            print(json.dumps({"format": picture.format, "width": picture.width, "height": picture.height}))
        elif mode in ("png", "archive-png"):
            oriented = ImageOps.exif_transpose(picture)
            if mode == "png":
                oriented.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
            alpha = "A" in oriented.getbands() or "transparency" in oriented.info
            oriented.convert("RGBA" if alpha else "RGB").save(sys.stdout.buffer, format="PNG")
        else:
            raise ValueError("未知图片操作")


if __name__ == "__main__":
    try:
        run(sys.argv[1])
    except (ValueError, UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        sys.exit(f"图片解码失败（{error}）")
