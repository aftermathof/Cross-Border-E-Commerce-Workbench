"""Compact storefront text for display while preserving the underlying evidence."""
import re


def compact(value):
    if isinstance(value, (list, tuple)):
        return " · ".join(filter(None, (compact(part) for part in value)))
    if value is None:
        return ""
    text = re.sub(r"\s+", " ", str(value)).strip()
    # Price components are rendered by separate DOM nodes on both marketplaces.
    text = re.sub(r"(?<=\d)\s*([.,])\s*(?=\d)", r"\1", text)
    text = re.sub(r"\s*(?:Ver os meios de pagamento|Ver los medios de pago)\s*$", "", text, flags=re.I)
    return text.strip()


def evidence_line(pairs):
    return " · ".join(f"{label}：{text}" for label, value in pairs if (text := compact(value)))


def price_label(value):
    if not isinstance(value,str):
        return value
    return re.sub(r"(?:实际)?(?:折[后後](?:销售|銷售|售)?[价價][格]?|折扣[价價]格?)", "价格", value)


def listing_price(record):
    value = record.get("价格")
    return value if value is not None and str(value).strip() else record.get("折后价")


def price_evidence(record, legacy=False):
    raw = compact(record.get("价格依据"))
    currency = record.get("币种")
    price = listing_price(record)
    if record.get("价格核对状态") != "已核实" or not isinstance(price, (int, float)):
        return raw
    patterns = {"BRL": r"R\$\s*([\d.]+,\d{2})(?!\d)", "MXN": r"(?:MX\s*)?\$\s*([\d,]+\.\d{2})(?!\d)"}
    pattern = patterns.get(currency)
    if pattern:
        for part in re.finditer(pattern, raw):
            value = part[1].replace(".", "").replace(",", ".") if currency == "BRL" else part[1].replace(",", "")
            if value.count(".") != 1 or abs(float(value) - price) >= 0.005:
                continue
            prefix = raw[:part.start()].strip()
            if not prefix or re.fullmatch(pattern, prefix):
                return ("官网折后价 " if legacy else "官网价格 ") + raw[part.start():]
    return raw
