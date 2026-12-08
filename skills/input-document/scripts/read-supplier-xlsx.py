"""Return visible worksheet rows with their column positions preserved."""
import base64
import json
import sys
from io import BytesIO

from openpyxl import load_workbook


def read_rows(payload):
    stream = BytesIO(base64.b64decode(payload["bytes"]))
    workbook = load_workbook(stream, read_only=True, data_only=True)
    try:
        sections = []
        for sheet in workbook.worksheets:
            if sheet.sheet_state != "visible":
                continue
            # Some exporters set the dimension to A1 despite writing further rows.
            sheet.reset_dimensions()
            lines = []
            for row in sheet.values:
                line = "\t".join("" if cell is None else str(cell) for cell in row).rstrip()
                if line.strip():
                    lines.append(line)
            if lines:
                sections.append("[" + sheet.title + "]\n" + "\n".join(lines))
        return "\n\n".join(sections)
    finally:
        workbook.close()


if __name__ == "__main__":
    print(json.dumps(read_rows(json.load(sys.stdin)), ensure_ascii=False))
