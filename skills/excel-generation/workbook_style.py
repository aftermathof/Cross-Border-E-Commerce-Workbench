"""Visible worksheet styles shared by Workbench project and case writers."""

from math import ceil
import re
import unicodedata

from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import coordinate_to_tuple, get_column_letter


FONT_NAME = "仓耳今楷01-27533 W04"
HEADER_BG = "153452"
BAND_BG = "C0E6F5"
BORDER_COLOR = "44B3E1"

_HEADER_FONT = Font(name=FONT_NAME, size=12, bold=True, color="FFFFFFFF")
_BODY_FONT = Font(name=FONT_NAME, size=12, color="FF000000")
_HEADER_FILL = PatternFill("solid", fgColor="FF" + HEADER_BG)
_BAND_FILL = PatternFill("solid", fgColor="FF" + BAND_BG)
_WHITE_FILL = PatternFill("solid", fgColor="FFFFFFFF")
_LINE = Side(style="thin", color="FF" + BORDER_COLOR)
_BORDER = Border(bottom=_LINE)
_WRAPPED = Alignment(horizontal="left", vertical="center", wrap_text=True)
_MAX_LINES = 5


def version_fill_changes(ws, visible_columns):
    """Version is column B in both tables. Continuation rows belong to the preceding version."""
    fill = None
    for cells in ws.iter_rows(min_row=2, max_col=visible_columns):
        if not any(cell.value is not None for cell in cells):
            fill = None
            continue
        if cells[1].value:
            fill = _BAND_FILL if str(cells[1].value).endswith("（最新版）") else _WHITE_FILL
        if fill is not None:
            for cell in cells:
                if cell.fill != fill:
                    yield cell, fill


def style_version_rows(ws, visible_columns):
    for cell, fill in version_fill_changes(ws, visible_columns):
        cell.fill = fill


def text_width(text):
    """Estimate width in Excel column units at the template's 12-point font."""
    width = 0
    for char in text:
        if unicodedata.combining(char):
            continue
        if unicodedata.east_asian_width(char) in ("W", "F"):
            width += 2.35
        elif char in "il.,:;!'| ":
            width += 0.65
        elif char in "MW@%":
            width += 1.9
        else:
            width += 1.25
    return width


def wrapped_lines(text, width):
    """Count hard breaks and word wraps, including uninterrupted URLs."""
    capacity = max(1, width - 2)
    total = 0
    for line in text.split("\n"):
        total += 1
        used = 0
        for token in re.findall(r"\s+|\S+", line):
            size = text_width(token)
            if token.isspace():
                used += size
                continue
            if used and used + size > capacity:
                total += 1
                used = 0
            extra = max(0, ceil(size / capacity) - 1)
            total += extra
            used += size - extra * capacity
            if total >= _MAX_LINES:
                return _MAX_LINES
        if total >= _MAX_LINES:
            break
    return total


def style_sheet(ws, *, widths=None, header_rows=(1,), preserve_row_heights=False, blank_rows=()):
    """Format the visible table without touching values, images or hidden keys."""
    widths = widths or {}
    headings = {1, *header_rows}
    columns = {}
    last_row = ws.max_row
    for column in range(1, ws.max_column + 1):
        letter = get_column_letter(column)
        dimension = ws.column_dimensions[letter]
        if dimension.hidden:
            continue
        base = max(10, widths.get(letter, 22))
        limit = min(80, base + 18)
        width = min(base, limit)
        for row in range(1, last_row + 1):
            value = ws.cell(row, column).value
            if value is not None:
                longest = max((text_width(line) for line in str(value).splitlines()), default=0)
                width = min(limit, max(width, ceil(longest) + 2))
                if width == limit:
                    break
        dimension.width = columns[column] = width

    image_rows = set()
    if preserve_row_heights:
        for picture in ws._images:
            anchor = picture.anchor
            if isinstance(anchor, str):
                image_rows.add(coordinate_to_tuple(anchor)[0])
            elif hasattr(anchor, "_from"):
                image_rows.add(anchor._from.row + 1)

    ws.sheet_view.showGridLines = False
    if not ws.freeze_panes:
        ws.freeze_panes = "A2"
    for row in range(1, last_row + 1):
        if row in blank_rows:
            ws.row_dimensions[row].height = ws.sheet_format.defaultRowHeight
            continue
        heading = row in headings
        if heading:
            section_start = row
        fill = _HEADER_FILL if heading else (
            _BAND_FILL if (row - section_start) % 2 else _WHITE_FILL
        )
        lines = 1
        for column, width in columns.items():
            cell = ws.cell(row, column)
            cell.font = _HEADER_FONT if heading else _BODY_FONT
            cell.fill = fill
            cell.border = _BORDER
            cell.alignment = _WRAPPED
            if cell.value is not None and lines < _MAX_LINES:
                text = str(cell.value).replace("\r\n", "\n").replace("\r", "\n").expandtabs(4)
                lines = max(lines, wrapped_lines(text, width))
        height = max(25 if heading else 23, 16 * lines + 2)
        dimension = ws.row_dimensions[row]
        if row in image_rows:
            height = max(height, dimension.height or 0)
        dimension.height = height
