"""Visible table for archived methods."""
import json
import re

from openpyxl.utils import get_column_letter
from case_records import delete_columns, record_text, set_record

from workbook_style import style_sheet, style_version_rows, version_fill_changes

METHODS = "迭代方法论"
STAGES = {"title": "标题", "bullets": "五点", "description": "详细描述"}
METHOD_FIELDS = ("changes", "suggestions", "gaps")
METHOD_HEADERS = ["项目", "版本", "栏目", "优化原因与改动", "可复用做法与适用条件"]


def read_table(book, title, column, default):
    if title not in book.sheetnames:
        return default
    return json.loads(record_text(book[title], column))


def write_table(book, title, labels, widths, rows, records):
    index = book.sheetnames.index(title) if title in book.sheetnames else len(book.worksheets)
    if title in book.sheetnames:
        del book[title]
    sheet = book.create_sheet(title, index)
    sheet.append(labels)
    for row in rows:
        # A long review can span several physical rows without losing the original record.
        cells = [[s[i:i + 16000] for i in range(0, len(s), 16000)] or [""] for s in row]
        for part in range(max(map(len, cells))):
            sheet.append([chunks[part] if part < len(chunks) else "" for chunks in cells])
            for cell in sheet[sheet.max_row]:
                cell.data_type = "s"
    sheet.auto_filter.ref = sheet.dimensions
    set_record(sheet, records)
    style_sheet(sheet, widths={get_column_letter(i): w for i, w in enumerate(widths, 1)})


def method_record_column(sheet):
    if sheet["C1"].value == "栏目" and sheet["B1"].value == "版本":
        column = len(METHOD_HEADERS) + 1
    else:
        column = 10 if sheet["C1"].value == "上线版本" else 8 if sheet["F1"].value == "证据缺口" else 7
    return column


def methods_in(book):
    return read_table(book, METHODS, method_record_column(book[METHODS]), []) if METHODS in book.sheetnames else []


def methods_need_migration(book):
    if METHODS not in book.sheetnames:
        return False
    sheet = book[METHODS]
    return (sheet["B1"].value, sheet["C1"].value) != ("版本", "栏目") or any(version_fill_changes(sheet, len(METHOD_HEADERS)))


def migrate_methods(book):
    if METHODS in book and (book[METHODS]["B1"].value, book[METHODS]["C1"].value) == ("版本", "栏目"):
        style_version_rows(book[METHODS], len(METHOD_HEADERS))
        return
    records = methods_in(book)
    if METHODS not in book or (book[METHODS]["B1"].value, book[METHODS]["C1"].value) != ("版本", "商品"):
        write_methods(book, records)
        return
    sheet = book[METHODS]
    delete_columns(sheet, {3})
    style_version_rows(sheet, len(METHOD_HEADERS))


def archive_order(method):
    if "archiveRevision" in method:
        return method["archiveRevision"]
    # Older receipts encode each confirmed stage's project revision in the version ID.
    revisions = re.findall(r"@(\d+)(?:/|$)", method["version"])
    if revisions:
        return max(map(int, revisions))
    numbered = re.fullmatch(r"[Vv](\d+)", method["version"])
    return int(numbered[1]) if numbered else 0


def write_methods(book, records):
    groups = {stage: {} for stage in STAGES}
    for method in records:
        product = (method["projectId"], method["caseId"])
        groups[method["stage"]].setdefault(product, []).append(method)
    rows = []
    for stage, products in groups.items():
        for (project, _case), versions in products.items():
            # Stable sorting preserves the stored order for legacy records with equal or unknown revisions.
            ordered = sorted(versions, key=archive_order)
            for number, method in zip(range(len(ordered), 0, -1), reversed(ordered)):
                label = f"V{number}" + ("（最新版）" if number == len(ordered) else "")
                reasons = [v for v in method["changes"] if v in ("Excel 输入", "同步上一步") or v.startswith("用户输入prompt：")]
                rows.append([project, label, "五点描述" if stage == "bullets" else STAGES[stage],
                             "\n".join(reasons), "\n".join("• " + point for point in method["suggestions"] if point.strip())])
    write_table(book, METHODS, METHOD_HEADERS, [28, 18, 14, 52, 52], rows, records)
    style_version_rows(book[METHODS], len(METHOD_HEADERS))


def upsert_method(records, raw):
    keys = ("projectId", "caseId", "version", "stage")
    if not all(isinstance(raw.get(k), str) and raw[k].strip() for k in (*keys, "id")) or raw["stage"] not in STAGES:
        raise ValueError("复盘缺少项目、商品、入库稿标识或有效栏目")
    if not all(isinstance(raw.get(k), list) and all(isinstance(v, str) for v in raw[k]) for k in METHOD_FIELDS):
        raise ValueError("复盘改动、建议与证据缺口须逐条提供")
    if not any(value.strip() for field in ("changes", "suggestions") for value in raw[field]):
        raise ValueError("没有具体改动或可复用建议，不能写入方法条目")
    method = {k: raw[k] for k in (*keys, "id", *METHOD_FIELDS)}
    if type(raw.get("archiveRevision")) is int and raw["archiveRevision"] >= 0:
        method["archiveRevision"] = raw["archiveRevision"]
    for k in ("historyStatus", "url"):
        if k in raw:
            if not isinstance(raw[k], str):
                raise ValueError("复盘的改稿状态及链接格式无效")
            method[k] = raw[k]
    for i, previous in enumerate(records):
        if all(previous[k] == method[k] for k in keys):
            method["id"] = previous["id"]
            if "archiveRevision" in previous:
                method["archiveRevision"] = previous["archiveRevision"]
            if method == previous:
                return previous, False
            records[i] = method
            return method, True
        if previous["id"] == method["id"]:
            raise ValueError("复盘标识已用于另一项目、商品、版本或栏目")
    records.append(method)
    return method, True
