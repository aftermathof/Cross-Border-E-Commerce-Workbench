"""Store studio originals as native drawings on the project's 生图 sheet."""
import base64
import hashlib
import io
import re
from pathlib import Path
from collections import Counter
from typing import NamedTuple, Optional

from openpyxl.drawing.image import Image as SheetImage
from openpyxl.utils import get_column_letter
from PIL import Image

from workbook_style import style_sheet

IMAGE_SHEET = "生图"


IMAGE_CATEGORIES = ("主图", "产品展示", "产品对比", "用户体验")
LEGACY_CATEGORIES = {"主图与产品展示": "", "产品对比图": "产品对比", "模拟用户实际使用体验": "用户体验"}


def image_category(category, index=None):
    if index == 1:
        return "主图"
    if index and category in ("主图", "主图与产品展示"):
        return "产品对比" if index == 2 else "用户体验" if index in (7, 8) else "产品展示"
    category = LEGACY_CATEGORIES.get(category, category)
    if category in IMAGE_CATEGORIES:
        return category
    if index:
        return "产品对比" if index == 2 else "用户体验" if index in (7, 8) else "产品展示"
    return ""


def migrate_studio_categories(studio):
    changed = False
    for slot in studio.get("slots", []):
        category = image_category(slot.get("category"), slot["index"])
        if category != slot.get("category"):
            slot["category"] = category
            changed = True
    for choice in studio.get("referenceChoices", {}).values():
        category = choice.get("category")
        if category in LEGACY_CATEGORIES:
            choice["category"] = image_category(category)
            changed = True
    return changed


def legacy_image_directory(workbook):
    directory = workbook.parent / IMAGE_SHEET / workbook.stem
    if directory.resolve() != directory:
        raise ValueError("旧项目图片目录不能指向其他位置。")
    return directory


def validate_name(name):
    if (not isinstance(name, str) or any(c in name for c in '/\\:') or
            Path(name).suffix.lower() not in (".png", ".jpg", ".jpeg")):
        raise ValueError("项目图片标识须为 PNG 或 JPEG 文件名。")


def validate_image(raw):
    with Image.open(io.BytesIO(raw)) as picture:
        if picture.format not in ("PNG", "JPEG"):
            raise ValueError("请选择 PNG 或 JPEG 图片。")
        picture.verify()


def add_picture(sheet, raw, col, row, max_width=196, max_height=170):
    picture = SheetImage(io.BytesIO(raw))
    factor = min(1, max_width / picture.width, max_height / picture.height)
    picture.width = max(1, round(picture.width * factor))
    picture.height = max(1, round(picture.height * factor))
    sheet.add_image(picture, get_column_letter(col) + str(row))
    sheet.row_dimensions[row].height = max(24, picture.height * .75 + 5)


class StudioRow(NamedTuple):
    index: Optional[int]
    category: str
    image: Optional[str]
    prompt: str
    status: str


PHOTO_ROLE_LABELS = {
    "main_front": "主机正面",
    "main_side": "主机侧面",
    "main_top": "主机俯视",
    "main_back": "主机背面",
    "accessory_single": "关键配件",
    "kit_overview": "全套清单",
    "detail_macro": "局部细节",
    "brand_logo": "独立Logo",
}


def studio_rows(studio):
    if not isinstance(studio, dict) or not isinstance(studio.get("slots", []), list):
        raise ValueError("生图资料须为带图片列表的对象。")
    indices = set()
    rows = []
    for slot in studio.get("slots", []):
        if not isinstance(slot, dict) or type(slot.get("index")) != int or slot["index"] in indices:
            raise ValueError("图片序号无效或重复。")
        index = slot["index"]
        indices.add(index)
        category = slot.get("category", "")
        draft = slot.get("promptZh", slot.get("prompt", ""))
        accepted = slot.get("confirmedPromptZh", slot.get("confirmedPrompt", ""))
        if not all(isinstance(value, str) and len(value.encode("utf-16-le")) <= 65534
                   for value in (category, draft, accepted)):
            raise ValueError("类别和提示词须为 Excel 单元格可容纳的文字。")
        confirmed = slot.get("confirmedFile")
        preview = slot.get("previewFile")
        if confirmed:
            rows.append(StudioRow(index, category, confirmed, accepted, "已确认"))
        if preview and preview != confirmed:
            rows.append(StudioRow(index, category, preview, draft, "预览"))
        elif draft and (not confirmed or draft != accepted):
            rows.append(StudioRow(index, category, None, draft, "提示词草稿"))
    rows.sort(key=lambda row: row.index)
    photos = studio.get("ownPhotos", [studio["ownPhoto"]] if studio.get("ownPhoto") else [])
    photo_meta = studio.get("ownPhotoMeta") if isinstance(studio.get("ownPhotoMeta"), dict) else {}
    for index, photo in enumerate(photos, 1):
        base_label = f"本品实拍 {index}" if len(photos) > 1 else "本品实拍"
        meta = photo_meta.get(photo)
        role = meta.get("role") if isinstance(meta, dict) else meta if isinstance(meta, str) else ""
        role_label = PHOTO_ROLE_LABELS.get(role, "")
        category = f"{base_label} · {role_label}" if role_label else base_label
        rows.append(StudioRow(None, category, photo, "", "实拍"))
    for row in rows:
        if row.image:
            validate_name(row.image)
    return rows


def reconcile_studio_sheet(book, state):
    """Clear slots whose 生图 row the user deleted in Excel/WPS.

    Only rows that were actually rendered last time can be deleted, so the last render is recorded in
    ``studioSheetSnapshot``. Without it a slot that merely never made it into a snapshot-only save would
    look deleted, and its preview would be wiped on the next read.
    """
    studio = state.get("imageStudio")
    if not isinstance(studio, dict) or IMAGE_SHEET not in book:
        return False
    rendered = state.get("studioSheetSnapshot")
    rendered_slots = rendered.get("slots") if isinstance(rendered, dict) else None
    if not isinstance(rendered_slots, list):
        return False
    rendered_counts = Counter(int(idx) for idx in rendered_slots
                              if isinstance(idx, int) or (isinstance(idx, str) and idx.isdigit()))
    sheet = book[IMAGE_SHEET]
    headers = [sheet.cell(1, c).value for c in range(1, 6)]
    if headers != ["图号", "图片类别", "图片", "提示词", "状态"]:
        return False

    visible_slots = {}
    visible_photos = []
    for row in sheet.iter_rows(min_row=2, max_col=5, values_only=True):
        if not any(v is not None and str(v).strip() != "" for v in row):
            continue
        idx_val, cat_val, _img_val, _prompt_val, status_val = row
        status = str(status_val or "").strip()
        cat = str(cat_val or "").strip()
        if status == "实拍" or cat.startswith("本品实拍"):
            visible_photos.append(cat)
            continue
        idx = None
        if isinstance(idx_val, int):
            idx = idx_val
        elif isinstance(idx_val, float) and idx_val.is_integer():
            idx = int(idx_val)
        elif isinstance(idx_val, str) and idx_val.strip().isdigit():
            idx = int(idx_val.strip())
        if idx is not None:
            visible_slots.setdefault(idx, []).append(status)

    # A row is deleted only when it was rendered before and is gone from the sheet now.
    changed = False
    for slot in studio.get("slots", []):
        idx = slot["index"]
        visible = visible_slots.get(idx, [])
        previous_count = rendered_counts[idx]
        if len(visible) >= previous_count:
            continue
        # For a partial deletion, one remaining labelled row identifies the surviving version.
        if visible and visible not in (["已确认"], ["预览"], ["提示词草稿"]):
            continue
        if "已确认" not in visible:
            if slot.get("previewFile") == slot.get("confirmedFile"):
                slot["previewFile"] = ""
            slot.pop("confirmedFile", None)
            slot.pop("confirmedPrompt", None)
            slot.pop("confirmedPromptZh", None)
            slot.pop("confirmedTopic", None)
        if not visible or visible == ["已确认"]:
            slot["previewFile"] = slot.get("confirmedFile", "")
            slot["prompt"] = slot.get("confirmedPromptZh", slot.get("confirmedPrompt", ""))
            slot.pop("promptZh", None)
            slot["topic"] = slot.get("confirmedTopic", "")
            slot["evidence"] = ""
            slot["qa"] = None
        changed = True

    if studio.get("finished") and not any(slot.get("confirmedFile") for slot in studio.get("slots", [])):
        studio["finished"] = False
        changed = True

    photos = list(studio.get("ownPhotos", [studio["ownPhoto"]] if studio.get("ownPhoto") else []))
    if photos and rendered.get("photos") == len(photos) and len(visible_photos) < len(photos):
        # Labels keep their original ordinals when a middle row is removed or moved.
        positions = [re.fullmatch(r"本品实拍 (\d+)(?: · .+)?", label) for label in visible_photos]
        if all(positions):
            remaining = {int(match[1]) for match in positions}
            if len(remaining) == len(visible_photos) and all(1 <= n <= len(photos) for n in remaining):
                kept = [name for n, name in enumerate(photos, 1) if n in remaining]
                studio["ownPhotos"] = kept
                studio["ownPhoto"] = kept[0] if kept else None
                meta = studio.get("ownPhotoMeta")
                if isinstance(meta, dict):
                    for name in set(photos) - set(kept):
                        meta.pop(name, None)
                for slot in studio.get("slots", []):
                    if isinstance(slot.get("selectedOwnPhotos"), list):
                        slot["selectedOwnPhotos"] = [name for name in slot["selectedOwnPhotos"] if name in kept]
                changed = True

    return changed


def studio_surface(rows):
    """Fingerprint of what the 生图 sheet shows, ignoring snapshot-only fields."""
    return [list(row) for row in rows]


def needs_image_migration(book,state):
    rows = studio_rows(state.get("imageStudio", {}))
    if IMAGE_SHEET not in book:
        return bool(rows)
    if [c.value for c in book[IMAGE_SHEET][1]] != ["图号", "图片类别", "图片", "提示词", "状态"]:
        return True
    # The sheet was rendered from exactly this state: nothing to rewrite, however the
    # change was saved (a full render or a snapshot-only save of previews/classification).
    if state.get("studioSurface") == studio_surface(rows):
        return False
    return any(row.image and row.image not in state.get("embeddedStudioFiles", {}) for row in rows)


def legacy_bytes(workbook,name):
    validate_name(name)
    file = legacy_image_directory(workbook) / name
    if file.resolve() != file:
        raise ValueError("旧项目图片不能指向其他位置。")
    if file.is_file():
        raw = file.read_bytes()
        validate_image(raw)
        return raw
    return None


def render_studio(sheet, state, path, columns, supplied=None):
    rows = studio_rows(state.get("imageStudio", {}))
    names = {row.image for row in rows if row.image}
    supplied = {} if supplied is None else supplied
    if not isinstance(supplied, dict) or not supplied.keys() <= names:
        raise ValueError("提交的图片未被本项目生图资料引用。")
    known = state.get("embeddedStudioFiles", {})
    existing = {}
    for picture in sheet._images:
        raw = picture._data()
        existing[hashlib.sha256(raw).hexdigest()] = raw
    originals = {}
    embedded = {}
    for name in names:
        if name in supplied:
            raw = base64.b64decode(supplied[name], validate=True)
            validate_image(raw)
        else:
            raw = existing.get(known.get(name))
            if raw is None:
                raw = legacy_bytes(path,name)
        if raw is None:
            raise ValueError("找不到项目图片：" + name)
        embedded[name] = hashlib.sha256(raw).hexdigest()
        if known.get(name) and embedded[name] != known[name]:
            raise ValueError("项目图片与原图校验值不一致：" + name)
        originals[name] = raw
    sheet._images.clear()
    sheet.delete_rows(1, sheet.max_row)
    sheet.row_dimensions.clear()
    sheet.column_dimensions.clear()
    sheet.append([label for label, _ in columns])
    for row_index, row in enumerate(rows, 2):
        sheet.append([row.index, row.category, None, row.prompt, row.status])
        for column in (2, 4):
            sheet.cell(row_index, column).data_type = "s"
        if row.image:
            add_picture(sheet, originals[row.image], 3, row_index)
    state["embeddedStudioFiles"] = embedded
    state["studioSurface"] = studio_surface(rows)
    # Record what this render actually put on the sheet: only these rows can be deleted by hand.
    state["studioSheetSnapshot"] = {
        "slots": [row.index for row in rows if row.index is not None],
        "photos": sum(1 for row in rows if row.image and row.index is None),
    }
    sheet.auto_filter.ref = f"A1:E{len(rows) + 1}"
    style_sheet(sheet, widths={get_column_letter(i): width for i, (_, width) in enumerate(columns, 1)},
                preserve_row_heights=True)


def studio_bytes(book, state, workbook, filename):
    if not any(row.image == filename for row in studio_rows(state.get("imageStudio", {})) if row.image):
        return None
    expected = state.get("embeddedStudioFiles", {}).get(filename)
    if expected and IMAGE_SHEET in book:
        for picture in book[IMAGE_SHEET]._images:
            raw = picture._data()
            if hashlib.sha256(raw).hexdigest() == expected:
                return raw
    raw = legacy_bytes(workbook,filename)
    if raw is not None and expected and hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("旧项目图片与原图校验值不一致：" + filename)
    return raw
