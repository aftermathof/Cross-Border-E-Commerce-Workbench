"""Place all archived case images on one category sheet; ownership stays in each case snapshot or gallery imageOnlyCases."""
import hashlib
import io
import json
import re
from collections import defaultdict

from case_records import record_text, set_record
from workbook_images import add_picture, image_category
from workbook_style import style_sheet

PICTURES = "图片"
HEADERS = ("图片序号", "种类", "图片", "提示词")


def is_gallery(sheet):
    return sheet.title == PICTURES and tuple(cell.value for cell in sheet[1][:3]) == HEADERS[:3]


def legacy_pictures(case):
    return case.get("legacyPictures", case.get("images", []) if case.get("kind") == "own" else [])


def gallery_images(case):
    images = list(case.get("archivedImages", []))
    for i, (image, digest) in enumerate(zip(legacy_pictures(case), case.get("legacyPictureDigests", [])), 1):
        images.append({**image, "key": f"legacy-photo:{image.get('legacyPosition', i)}", "sha256": digest})
    return images


def gallery_snapshot(sheet):
    raw = json.loads(record_text(sheet, None))
    if isinstance(raw, dict):
        return raw.get("rows", []), raw.get("imageOnlyCases", [])
    return raw, []


def gallery_image_cases(book):
    if hasattr(book, "_image_only_cases"):
        return book._image_only_cases
    if PICTURES in book and is_gallery(book[PICTURES]):
        _, cases = gallery_snapshot(book[PICTURES])
        book._image_only_cases = list(cases)
    else:
        book._image_only_cases = []
    return book._image_only_cases


def set_gallery_image_cases(book, cases):
    book._image_only_cases = list(cases)


def archived_category(item, case):
    category = item.get("imageCategory")
    if case.get("kind") == "own" and category == "主图与产品展示":
        key = re.fullmatch(r"own:.+:([1-9])", item.get("key", ""))
        index = item.get("position") or (int(key[1]) if key else None)
        if isinstance(index, int) and 1 <= index <= 9:
            return image_category(category, index)
    return image_category(category) or "待分类"


def picture_bytes(picture):
    raw = picture._data()
    # openpyxl closes the image stream on read; the workbook may still be saved.
    picture.ref = io.BytesIO(raw)
    return raw


def image_pool(book):
    if not hasattr(book, "_case_image_bytes"):
        book._case_image_bytes = {}
    return book._case_image_bytes


def remember(book, raw):
    digest = hashlib.sha256(raw).hexdigest()
    image_pool(book)[digest] = raw
    return digest


def missing_gallery_entries(book, gallery):
    """Identify removed drawings, even when multiple slots archived identical bytes."""
    rows, _ = gallery_snapshot(gallery)
    expected = defaultdict(set)
    for number, row in enumerate(rows, 1):
        expected[row[3]].add(number)
    live = defaultdict(list)
    for drawing in gallery._images:
        digest = remember(book, picture_bytes(drawing))
        live[digest].append(drawing.anchor._from.row)
    missing = set()
    for digest, numbers in expected.items():
        anchors = live[digest]
        if len(anchors) >= len(numbers):
            continue
        present = set()
        for anchor in anchors:
            # Column A retains its original serial when Excel moves a gallery row.
            serial = gallery.cell(anchor + 1, 1).value
            present.add(serial if serial in numbers else anchor)
        if len(present) == len(anchors) and present <= numbers:
            missing.update(tuple(rows[n - 1][:3]) for n in numbers - present)
    return missing


def remove_picture_row(sheet, row):
    sheet.delete_rows(row)
    for n in sorted(n for n in sheet.row_dimensions if n >= row):
        dim = sheet.row_dimensions.pop(n)
        if n > row:
            dim.index = n - 1
            sheet.row_dimensions[n - 1] = dim
    for drawing in sheet._charts:
        for marker in (getattr(drawing.anchor, "_from", None), getattr(drawing.anchor, "to", None)):
            if marker and marker.row >= row:
                marker.row -= 1


def detach_pictures(sheet, case):
    """Recover original bytes and remove only the old writer's generated picture rows."""
    if not sheet._images:
        return False
    archived = case.get("archivedImages", [])
    legacy = legacy_pictures(case)
    if len(sheet._images) != len(legacy) + len(archived):
        raise ValueError(f"商品页「{sheet.title}」的图片数量与底稿不符")
    drawings = []
    for picture in sorted(sheet._images, key=lambda p: p.anchor._from.row):
        anchor = picture.anchor._from
        row = anchor.row + 1
        drawings.append((remember(sheet.parent, picture_bytes(picture)), row))
    rows = set()
    for item in archived:
        label = (item.get("caption") or "图片") + ("\n" + item["prompt"] if item.get("prompt") else "")
        matches = [(i,row) for i,(sha,row) in enumerate(drawings) if sha == item["sha256"]]
        if not matches:
            raise ValueError(f"商品页「{sheet.title}」的归档图片与底稿不符")
        i, row = next((pair for pair in matches if sheet.cell(pair[1],1).value == label),matches[0])
        drawings.pop(i)
        if sheet.cell(row, 1).value == label and not sheet.cell(row, 2).value:
            rows.add(row)
    if legacy:
        case["legacyPictureDigests"] = [sha for sha,_ in drawings]
        for _,row in drawings:
            if re.fullmatch(r"(主图／轮播图|详情图) \d+", str(sheet.cell(row,1).value)):
                rows.add(row)
    sheet._images.clear()
    for row in sorted(rows, reverse=True):
        if any(cell.value is not None for cell in sheet[row][2:]):
            # The user may have added notes to the right of an old picture.
            sheet.cell(row, 1).value = None
        else:
            remove_picture_row(sheet, row)
    set_record(sheet, case)
    return True


def entries_for(case):
    legacy = legacy_pictures(case)
    hashes = case.get("legacyPictureDigests", [])
    if len(legacy) != len(hashes):
        raise ValueError("历史商品图片与底稿数量不符")
    for i,(item,sha) in enumerate(zip(legacy,hashes),1):
        category = archived_category(item, case)
        yield [case["id"], "legacy", item.get("legacyPosition", i), sha, category, item.get("promptZh") or item.get("prompt") or ""]
    for item in case.get("archivedImages", []):
        yield [case["id"], "archived", item["key"], item["sha256"], archived_category(item, case),
               item.get("promptZh") or item.get("prompt") or ""]


def write_gallery(book, cases, image_only_cases=None):
    image_only = list(gallery_image_cases(book) if image_only_cases is None else image_only_cases)
    set_gallery_image_cases(book, image_only)
    all_cases = [*cases, *image_only]
    rows = [row for case in all_cases for row in entries_for(case)]
    payload = {"rows": rows, "imageOnlyCases": image_only}
    old = book[PICTURES] if PICTURES in book and is_gallery(book[PICTURES]) else None
    if old is not None:
        old_rows, old_image_only = gallery_snapshot(old)
        if old.cell(1, 4).value == HEADERS[3] and rows == old_rows and image_only == old_image_only:
            return False
        for picture in old._images:
            remember(book, picture_bytes(picture))
        book.remove(old)
    if PICTURES in book:
        # An older version could use this reserved name for a product.
        book[PICTURES].title = "图片（商品）"
    sheet = book.create_sheet(PICTURES)
    sheet.append(HEADERS)
    for number,(_,_,_,digest,category,prompt) in enumerate(rows,1):
        raw = image_pool(book).get(digest)
        if raw is None:
            raise ValueError("缺少品类库已归档的图片原件")
        sheet.append([number, category, None, prompt or None])
        if prompt:
            sheet.cell(number + 1, 4).data_type = "s"
        add_picture(sheet, raw, 3, number + 1)
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = f"A1:D{len(rows)+1}"
    style_sheet(sheet, widths={"A":14, "B":28, "C":34, "D":66}, preserve_row_heights=True)
    set_record(sheet, payload)
    return True
