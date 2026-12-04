"""Evidence-backed writing rules for one market and leaf category, under the case library lock."""
import hashlib
import json

from openpyxl import load_workbook

from case_tables import RULES, STAGES, read_table, write_table
from project_views import listing_key


def rules_need_migration(book):
    return RULES in book.sheetnames and book[RULES]["F1"].value == "人工决定"


def read_legacy_rules(path):
    if not path.exists():
        return {"rules": [], "fingerprint": ""}
    book = load_workbook(path, read_only=True)
    try:
        rows = book["记录"].iter_rows(max_col=1, values_only=True)
        return json.loads("".join(value for value, in rows))
    finally:
        book.close()


def evidence_text(items):
    return "\n".join(item["caseId"] + " · " + item["quote"] for item in items)


def rules_in(book):
    return read_table(book, RULES, 7 if rules_need_migration(book) else 6, {"rules": [], "fingerprint": ""})


def write_rules(book, records):
    rows = ([STAGES[r["stage"]], r["text"], r["scope"], evidence_text(r["support"]),
             evidence_text(r["counterexamples"])] for r in records["rules"])
    write_table(book, RULES, ["适用环节", "写法", "适用范围", "支持案例及原文", "反例及原文"],
                [12, 42, 32, 48, 48], rows, records)


def compact(text):
    return " ".join(text.split()) if isinstance(text, str) else ""


def product_key(case):
    """Use the selected offer on catalog links. Unpublished products keep their project identity."""
    if case.get("url") or case.get("productId") != case.get("projectId"):
        identity = listing_key("案例", case)
        if isinstance(identity, str):
            return case["platform"] + ":" + identity.rsplit(":", 1)[-1].upper()
    return case["id"]


def has_evidence(rule, cases):
    if len({product_key(cases[r["caseId"]]) for r in rule["support"] if r["caseId"] in cases}) < 2:
        return False
    for ref in [*rule["support"], *rule["counterexamples"]]:
        case = cases.get(ref["caseId"])
        excerpt = case.get(rule["stage"], "") if case else ""
        if isinstance(excerpt, list):
            excerpt = "\n".join(excerpt)
        quote = compact(ref["quote"])
        if not quote or quote not in compact(excerpt):
            return False
    return True


def clean_rule(raw, cases):
    stage, text, scope = raw["stage"], raw["text"].strip(), raw["scope"].strip()
    if stage not in STAGES or not text or not scope:
        raise ValueError("规则须有对应环节、写法和适用范围")
    digest = hashlib.sha256((stage + "\n" + compact(text).casefold()).encode()).hexdigest()[:24]
    rule = {"id": raw.get("id") or "R-" + digest, "stage": stage,
            "text": text, "scope": scope}
    for field in ("support", "counterexamples"):
        rule[field] = [{"caseId": r["caseId"], "quote": r["quote"].strip()} for r in raw.get(field, [])]
    if not has_evidence(rule, cases):
        raise ValueError("写法需有本品类至少两件不同商品的同栏原文支持，支持和反例的引文均须能在该商品的对应栏目中核对。")
    return rule


def with_availability(records, cases):
    return {**records, "rules": [
        {**r, "available": r.get("status") not in ("rejected", "disabled") and has_evidence(r, cases)}
        for r in records["rules"]
    ]}


def key(rule):
    return rule["stage"], compact(rule["text"]).casefold()


def rule_action(action, p, records, cases):
    changed = False
    rules = records["rules"]
    if action == "rulePropose":
        fingerprint = p["fingerprint"]
        if fingerprint != records["fingerprint"] and p.get("previousFingerprint", records["fingerprint"]) == records["fingerprint"]:
            known = {key(r): r for r in rules}
            ids = {r["id"] for r in rules}
            for raw in p["rules"]:
                new = clean_rule(raw, cases)
                previous = known.get(key(new))
                if previous:
                    if previous.get("status") not in ("disabled", "rejected") and not has_evidence(previous, cases):
                        previous.update({**new, "id": previous["id"]})
                    continue
                if new["id"] in ids:
                    raise ValueError("规则标识重复，请重新复盘此品类")
                known[key(new)] = new
                ids.add(new["id"])
                rules.append(new)
            records["fingerprint"] = fingerprint
            changed = True
    return with_availability(records, cases), changed
