"""Regenerate the new-project category suggestions from 品类.xlsx."""
import argparse
from pathlib import Path
from tempfile import NamedTemporaryFile
from unicodedata import normalize

from project_workbook import ROOT, catalog_categories, dump


def market_roots(market, catalog):
    groups = {}
    for row in catalog_categories(market, catalog):
        name, local = row["rootName"], row["rootLocalName"]
        local_name, terms = groups.setdefault(name, (local, {}))
        if local_name != local:
            raise ValueError(f"{market} 首级类目「{name}」对应多个当地名称：{local_name}、{local}")
        for field in ("categoryId", "categoryName", "localName", "categoryPath", "localPath"):
            key = normalize("NFC", row[field] or "").strip().lower()
            if key:
                choices = terms.setdefault(key, {})
                if len(choices) < 10:
                    choices.setdefault(row["categoryId"], row["categoryPath"])

    if not groups:
        raise ValueError(f"{market} 品类表没有末级类目。")
    return [
        {"rootName": name, "rootLocalName": local,
         "ambiguousLeaves": {key: list(choices.items()) for key, choices in terms.items() if len(choices) > 1}}
        for name, (local, terms) in groups.items()
    ]


def format_root(root):
    # Keep each ambiguous term and its choices together on one line for diffs.
    names = dump({"rootName": root["rootName"], "rootLocalName": root["rootLocalName"]})
    terms = ",\n".join("  " + dump(term) + ":" + dump(choices)
                       for term, choices in root["ambiguousLeaves"].items())
    return names[:-1] + ',"ambiguousLeaves":{\n' + terms + '\n}}'


def build_cache(catalog, output):
    markets = []
    for market in ("br", "mx"):
        roots = market_roots(market.upper(), catalog)
        markets.append(dump(market) + ":[\n" + ",\n".join(map(format_root, roots)) + "\n]")
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=output.parent,
                                prefix="." + output.name + ".", suffix=".tmp", delete=False) as handle:
            temporary = Path(handle.name)
            handle.write("{\n" + ",\n".join(markets) + "\n}\n")
        temporary.replace(output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=ROOT / "品类.xlsx")
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "category-cache.json")
    args = parser.parse_args()
    build_cache(args.catalog, args.output)
