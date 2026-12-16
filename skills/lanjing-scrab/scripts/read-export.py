"""Read a native Blue Whale XLSX export by column heading."""
import json
import sys
from openpyxl import load_workbook

sys.stdout.reconfigure(encoding="utf-8")
workbook = load_workbook(sys.argv[1], read_only=True, data_only=True)
try:
    for sheet in workbook:
        rows = iter(sheet.values)
        for _ in range(20):
            header = [str(value or "").strip() for value in next(rows, ())]
            if not any(name.lower().replace(" ", "") in {"itemid", "商品id", "产品id", "商品编号", "商品编码", "商品链接", "商品url"} for name in header):
                continue
            result = [{key: value for key, value in zip(header, row) if key and value is not None}
                      for row in rows if any(value is not None for value in row)]
            print(json.dumps(result, ensure_ascii=False, default=str))
            sys.exit(0)
    raise ValueError("原生导出缺少可识别的商品 ID 或商品链接表头")
finally:
    workbook.close()

