"""Keep lossless category records as compressed worksheet-local names."""
import base64
import zlib
import json
from bisect import bisect_right

from openpyxl.utils import column_index_from_string, get_column_letter, range_boundaries
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.cell_range import CellRange


STORE = "_CaseRecords"
MARKER = "Workbench/category-records/v1"
RECORD = "_CaseSnapshot"


def is_store(sheet):
    return (sheet.title.startswith(STORE) or sheet.sheet_state != "visible") and sheet["A1"].value == MARKER


def record_text(sheet, legacy_column):
    if hasattr(sheet, "_pending_snapshot"):
        return sheet._pending_snapshot
    ref = sheet.defined_names.get(RECORD)
    if ref is None:
        if legacy_column is None:
            raise ValueError(f"案例工作表缺少底稿：{sheet.title}")
        rows = sheet.iter_rows(min_col=legacy_column, max_col=legacy_column, values_only=True)
        return "".join(chunk for chunk, in rows if chunk is not None)
    if ref.attr_text.startswith('"v2:'):
        count = int(ref.attr_text[4:-1])
        encoded = "".join(sheet.defined_names[f"{RECORD}_{i}"].attr_text[1:-1] for i in range(count))
        return zlib.decompress(base64.b64decode(encoded, validate=True)).decode("utf8")
    (name, address), = ref.destinations
    store = sheet.parent[name]
    if not hasattr(store, "_snapshot_chunks"):
        if not is_store(store):
            raise ValueError(f"案例底稿格式无效：{name}")
        store._snapshot_chunks = [value for value, in store.iter_rows(max_col=1, values_only=True)]
    col, first, last_col, last = range_boundaries(address)
    if col != 1 or last_col != 1 or not 2 <= first <= last <= len(store._snapshot_chunks):
        raise ValueError(f"案例底稿引用无效：{sheet.title}")
    return "".join(store._snapshot_chunks[first - 1:last])


def set_record(sheet, value):
    sheet._pending_snapshot = json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def save_records(book):
    pages = [s for s in book.worksheets if not is_store(s)]
    records = [(s, record_text(s, None)) for s in pages]
    for sheet, raw in records:
        # Keep each Excel string constant within 255 characters. No cells or extra sheets are needed.
        encoded = base64.b64encode(zlib.compress(raw.encode("utf8"))).decode("ascii")
        chunks = [encoded[i:i+240] for i in range(0, len(encoded), 240)]
        for key in list(sheet.defined_names):
            if key.startswith(RECORD + "_") and key[len(RECORD)+1:].isdigit():
                del sheet.defined_names[key]
        for i, chunk in enumerate(chunks):
            sheet.defined_names.add(DefinedName(f"{RECORD}_{i}", attr_text=f'"{chunk}"', hidden=True))
        sheet.defined_names.add(DefinedName(RECORD, attr_text=f'"v2:{len(chunks)}"', hidden=True))
    for sheet in list(book.worksheets):
        if is_store(sheet):
            book.remove(sheet)


def delete_columns(sheet, indices):
    """Shift surviving widths and filter selections along with the actual cells."""
    if not indices:
        return
    ordered = sorted(indices)

    def remaining(index):
        return index - bisect_right(ordered, index)

    dimensions = list(sheet.column_dimensions.items())
    sheet.column_dimensions.clear()
    for key, dim in dimensions:
        first = dim.min or column_index_from_string(key)
        last = dim.max or first
        if remaining(last) == remaining(first - 1):
            continue
        dim.min, dim.max = remaining(first - 1) + 1, remaining(last)
        dim.index = get_column_letter(dim.min)
        sheet.column_dimensions[dim.index] = dim
    if sheet.auto_filter.ref:
        area = CellRange(sheet.auto_filter.ref)
        first = area.min_col
        area.min_col, area.max_col = remaining(first - 1) + 1, remaining(area.max_col)
        if area.max_col < area.min_col:
            sheet.auto_filter.ref = None
        else:
            sheet.auto_filter.ref = str(area)
            filters = sheet.auto_filter.filterColumn
            sheet.auto_filter.filterColumn = [f for f in filters if first + f.colId not in indices]
            for f in sheet.auto_filter.filterColumn:
                f.colId = remaining(first + f.colId) - area.min_col
    # Work right to left so later deletions cannot shift an earlier column index.
    while ordered:
        last = first = ordered.pop()
        while ordered and ordered[-1] == first - 1:
            first = ordered.pop()
        if first <= sheet.max_column:
            sheet.delete_cols(first, last - first + 1)


def hidden_columns(sheet):
    indices = set()
    for key, dim in sheet.column_dimensions.items():
        if dim.hidden or dim.outlineLevel or dim.collapsed:
            first = dim.min or column_index_from_string(key)
            indices.update(range(first, (dim.max or first) + 1))
    return indices
