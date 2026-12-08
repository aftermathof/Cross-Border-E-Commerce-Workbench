"""Decode one bounded, static product image. Write metadata or normalized PNG to stdout."""
import json
import sys
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError


def run(mode):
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
        elif mode in ("png", "archive-png", "shelf-thumbnail"):
            oriented = ImageOps.exif_transpose(picture)
            if mode == "png":
                oriented.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
            elif mode == "shelf-thumbnail":
                oriented.thumbnail((160, 160), Image.Resampling.LANCZOS)
            alpha = "A" in oriented.getbands() or "transparency" in oriented.info
            oriented.convert("RGBA" if alpha else "RGB").save(sys.stdout.buffer, format="PNG")
        else:
            raise ValueError("未知图片操作")


if __name__ == "__main__":
    try:
        run(sys.argv[1])
    except (ValueError, UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        sys.exit(f"图片解码失败（{error}）")
