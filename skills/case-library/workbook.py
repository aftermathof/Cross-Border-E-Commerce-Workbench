"""Case workbook storage for lib/case-library.js. JSON on stdin and stdout."""
import hashlib
import io
import json
import os
import re
import sys
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.drawing.image import Image as SheetImage
from openpyxl.worksheet.cell_range import CellRange

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "excel-generation"))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
from project_workbook import Problem, category, retry_sharing
from workbook_style import style_sheet
from category_rules import product_key, read_legacy_rules, rule_action, rules_in, rules_need_migration, write_rules
from case_tables import METHODS, RULES, methods_in, methods_need_migration, upsert_method, write_methods

MARKETS = {"br": "巴西", "mx": "墨西哥"}


def ensure(condition, reason):
    if not condition:
        raise ValueError(reason)


def pack(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


@contextmanager
def exclusive(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        if handle.seek(0, os.SEEK_END) == 0:
            handle.write(b"\0")
            handle.flush()
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def write_atomic(path, save):
    fd, name = tempfile.mkstemp(prefix=".case-", suffix=path.suffix, dir=path.parent)
    os.close(fd)
    try:
        save(name)
        with open(name, "rb+") as f:
            os.fsync(f.fileno())
        try:
            os.replace(name, path)
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (5, 32, 33):
                raise
            retry_sharing(lambda: os.replace(name, path))
    finally:
        Path(name).unlink(missing_ok=True)


def clean_name(name):
    clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", name).strip(" .")[:100].rstrip(" .")
    ensure(clean, "品类名无法用作 Excel 文件名")
    if re.match(r"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", clean, re.I) or clean == RULES:
        clean = "_" + clean
    return clean


def workbook_identifier(path):
    try:
        with ZipFile(path) as archive:
            core = ElementTree.fromstring(archive.read("docProps/core.xml"))
    except (BadZipFile, KeyError, ElementTree.ParseError):
        return None
    return core.findtext("{http://purl.org/dc/elements/1.1/}identifier")


def market_workbooks(directory):
    for path in directory.glob("*.xlsx"):
        if not path.name.startswith(("~$", ".case-")):
            yield path
    for path in directory.glob("*/*.xlsx"):
        if path.stem == path.parent.name and path.parent.name != RULES:
            yield path


def category_names(p, market, category_id, source):
    local, name = p.get("localName"), p.get("categoryName")
    if source and not (local and name):
        check_writable(source)
        book = load_workbook(source, read_only=True)
        try:
            for sheet in product_sheets(book):
                case = data_in_sheet(sheet)
                local = local or case.get("localName")
                name = name or case.get("categoryName")
                if local and name:
                    break
        finally:
            book.close()
    if not (local and name):
        try:
            record = category(market, category_id, None)
        except Problem as exc:
            raise ValueError(f"无法核对类目 {category_id} 的外文和中文名称，请检查品类.xlsx。") from exc
        local = local or record["localName"]
        name = name or record["categoryName"]
    return clean_name(local or ""), clean_name(name or "")


def flat_category_path(directory, local, name, category_id):
    stem = f"{local}_{name}"
    path = directory / (stem + ".xlsx")
    if path.exists():
        path = directory / (f"{stem}（{category_id}）.xlsx")
        ensure(not path.exists(), "品类工作簿名称已被其他文件使用")
    return path


def remove_empty_legacy_directory(directory):
    try:
        directory.rmdir()
    except OSError:
        pass  # A directory with other data belongs to the user.


def workbook_path(p, market, category_id, create=False):
    directory = Path(p["casesDir"]) / MARKETS[market]
    identifier = f"Workbench/{market}/{category_id}"
    discovered = {path: workbook_identifier(path) for path in market_workbooks(directory)}
    matches = [path for path, value in discovered.items() if value == identifier]
    ensure(len(matches) <= 1, "同一末级类目有多个工作簿，请核对案例库目录")
    existing = matches[0] if matches else None
    legacy = [path for path, value in discovered.items() if path.parent == directory and
              value is None and path.name.startswith(category_id + "_")]
    ensure(len(legacy) <= 1, "同一末级类目有多个旧版工作簿，请核对案例库目录")
    old_rules = directory / RULES / (category_id + ".xlsx")
    sources = [*legacy, *([old_rules] if old_rules.is_file() else [])]
    if not (existing or sources or create):
        return None

    path = existing
    if not existing or existing.parent != directory:
        source = existing or (legacy[0] if legacy else None)
        local, name = category_names(p, market, category_id, source)
        path = flat_category_path(directory, local, name, category_id)

    for source in sources:
        check_writable(source)
    fingerprints = [digest(source) for source in sources]
    if existing and sources:
        # A crash can leave either source behind after the destination was committed.
        book = load_workbook(existing, read_only=True)
        try:
            previous = (book.properties.version or "").split()
            ensure(all(value in previous for value in fingerprints), "新旧品类文件同时存在且内容不同，请核对案例库")
        finally:
            book.close()
    if existing and existing != path:
        ensure(not existing.is_symlink() and existing.resolve().is_relative_to(directory.resolve()),
               "旧品类工作簿不在对应国家目录中")
        check_writable(existing)
        check_writable(path)
        existing.rename(path)
        remove_empty_legacy_directory(existing.parent)
    elif not existing and sources:
        book = load_workbook(legacy[0]) if legacy else new_book()
        try:
            for sheet in list(book.worksheets):
                case = data_in_sheet(sheet)
                ensure(case["market"] == market and case["categoryId"] == category_id, "旧案例所属市场或类目不符")
                if case["kind"] == "own":
                    images = [im._data() for im in sorted(sheet._images, key=lambda im: im.anchor._from.row)]
                    ensure(len(images) == len(case["images"]), "旧版自家案例中的图片数量与快照不符")
                    replace_product(book, sheet, case, images)
                elif sheet.title in (RULES, METHODS):
                    sheet.title = name_sheet(book, case)
            write_methods(book, [])
            if old_rules.is_file():
                write_rules(book, read_legacy_rules(old_rules))
            book.properties.version = " ".join(fingerprints)
            save_category(book, path, market, category_id)
        finally:
            book.close()
    for source in sources:
        source.unlink()
    if old_rules in sources:
        remove_empty_legacy_directory(old_rules.parent)
    return path


def save_category(book, path, market, category_id):
    path.parent.mkdir(parents=True, exist_ok=True)
    check_writable(path)
    book.properties.identifier = "Workbench/" + market + "/" + category_id
    if METHODS not in book.sheetnames or methods_need_migration(book):
        write_methods(book, methods_in(book))
    write_atomic(path, book.save)


def migrate_rules(path):
    book = load_workbook(path, read_only=True)
    try:
        if not rules_need_migration(book):
            return False
    finally:
        book.close()
    check_writable(path)
    book = load_workbook(path)
    try:
        # Validate all hidden chunks before moving them. Preserve the existing visible cells and styles.
        rules_in(book)
        sheet = book[RULES]
        sheet.delete_cols(6)
        hidden = sheet.column_dimensions["G"]
        del sheet.column_dimensions["G"]
        sheet.column_dimensions["F"] = hidden
        hidden.index = "F"
        hidden.min = hidden.max = 6
        hidden.hidden = True
        if sheet.auto_filter.ref:
            area = CellRange(sheet.auto_filter.ref)
            if area.max_col == 6:
                area.max_col = 5
                sheet.auto_filter.ref = str(area)
                sheet.auto_filter.filterColumn = [f for f in sheet.auto_filter.filterColumn if f.colId != 5]
        write_atomic(path, book.save)
        return True
    finally:
        book.close()


def data_in_sheet(sheet):
    # Each product owns one worksheet, including its machine-readable reference data.
    # Column C is hidden. Chunks also preserve original text beyond one Excel cell.
    chunks = []
    for (value,) in sheet.iter_rows(min_col=3, max_col=3, values_only=True):
        if value is None:
            break
        chunks.append(value)
    ensure(chunks, "案例工作表缺少商品数据：" + sheet.title)
    case = json.loads("".join(chunks))
    # Legacy workbooks can carry an unlabeled price without currency or evidence.
    if "priceStatus" not in case:
        case.update(price=None, priceStatus="折后价待核实", priceSource="", priceCurrency="", priceUrl=case["url"])
    return case


def check_writable(path):
    if path.with_name("~$" + path.name).exists():
        raise PermissionError("Excel 正在占用案例工作簿")


def case_ids(case):
    return {case["id"], *case.get("aliases", [])}


def latest_case(entries):
    return max(entries, key=lambda entry: entry[1].get("confirmedAt") or entry[1].get("archivedAt") or "")


def case_groups(book):
    groups = {}
    for sheet in product_sheets(book):
        case = data_in_sheet(sheet)
        groups.setdefault(product_key(case), []).append((sheet, case))
    return list(groups.values())


def latest_snapshot(entries):
    _, latest = latest_case(entries)
    aliases = set().union(*(case_ids(case) for _, case in entries)) - {latest["id"]}
    return {**latest, "aliases": sorted(aliases)} if aliases else latest


def matching_entries(book, case):
    key = product_key(case)
    if case["url"]:
        ensure(key == case["platform"] + ":" + case["productId"], "商品链接与所选平台商品或报价 ID 不符")
    matches = []
    for entries in case_groups(book):
        saved_key = product_key(entries[0][1])
        if saved_key == key:
            matches.extend(entries)
        elif any(case["id"] in case_ids(saved) for _, saved in entries):
            if case["url"] and saved_key.startswith(("amazon-us:", "mercadolibre:")):
                raise ValueError("项目已关联另一个平台商品，请核对商品链接。")
            matches.extend(entries)
    return matches


def product_sheets(book):
    return [sheet for sheet in book.worksheets if sheet.title not in (RULES, METHODS)]


@contextmanager
def library(p, market):
    # Different leaf IDs may need the same bilingual filename within this market.
    store = Path(p["casesDir"]).resolve()
    token = hashlib.sha256(os.path.normcase(str(store / market)).encode()).hexdigest()
    lock = Path(tempfile.gettempdir()) / "workbench-case-locks" / (token + ".lock")
    with exclusive(lock):
        yield


def name_sheet(book, case):
    title = re.sub(r"[\\/*?:\[\]\x00-\x1f]", " ", case["title"]).strip(" '")
    base = title[:31].rstrip(" '") or "商品"
    if base.casefold() == "history":
        base = "商品 " + base
    names = {n.casefold() for n in [*book.sheetnames, RULES, METHODS]}
    name = base
    seq = 2
    while name.casefold() in names:
        suffix = " (" + str(seq) + ")"
        name = base[:31 - len(suffix)] + suffix
        seq += 1
    return name


def put(cell, value):
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"  # Preserve leading '=' in quoted page text as ordinary text.


def render(book, case, images, sheet_name=None, index=None):
    sheet = book.create_sheet(sheet_name or name_sheet(book, case), index)
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "B2"
    sheet.column_dimensions["C"].hidden = True
    cursor = 1
    header_rows = []

    def add(label, value="", heading=False):
        nonlocal cursor
        # Keep paragraphs intact for the formula bar. Only Excel's cell size limit requires splitting.
        parts = [value]
        if isinstance(value, str) and len(value.encode("utf-16-le")) > 65534:
            parts = [value[i:i + 16000] for i in range(0, len(value), 16000)]
        start = cursor
        for i, part in enumerate(parts):
            if heading:
                header_rows.append(cursor)
            put(sheet.cell(cursor, 1), label if i == 0 else "")
            put(sheet.cell(cursor, 2), part)
            cursor += 1
        return start

    if case["kind"] == "competitor":
        add("来源站点", case["sourceLabel"], True)
        add("适用市场", MARKETS[case["market"]])
        add("末级类目", " / ".join(filter(None, (case.get("localName"), case["categoryName"]))))
        row = add("在售链接", case["url"])
        sheet.cell(row, 2).hyperlink = case["url"]
        add("实际价格", f'{case["price"]} {case["priceCurrency"]}' if case.get("price") is not None else "折后价待核实")
        add("标题", case["title"])
        add("五点描述", "\n".join(f"{i}. {line}" for i, line in enumerate(case["bullets"], 1)) or "未采到页面要点")
        if case["platform"] != "amazon-us":
            add("详细描述", case["description"] or "未采到详细描述")
        if case.get("selectedVariants"):
            add("所选规格", "\n".join(case["selectedVariants"]))
    else:
        add("适用市场", MARKETS[case["market"]], True)
        add("末级类目", " / ".join(filter(None, (case.get("localName"), case["categoryName"]))))
        add("价格", f'{case["price"]} {case["priceCurrency"]}' if case.get("price") is not None else "折后价待核实")
        add("标题", case["title"])
        add("五点描述", "\n".join(case["bullets"]) or case.get("gaps", {}).get("bullets", ""))
        add("详细描述", case["description"] or case.get("gaps", {}).get("description", ""))
        row = add("在售链接", case["url"])
        if case["url"]:
            sheet.cell(row, 2).hyperlink = case["url"]
        for i, (item, raw) in enumerate(zip(case["images"], images), 1):
            row = add(("主图／轮播图 " if item["role"] == "gallery" else "详情图 ") + str(i), item.get("caption", ""))
            picture = SheetImage(io.BytesIO(raw))
            sheet.add_image(picture, "B" + str(row))
            sheet.row_dimensions[row].height = max(24, picture.height * .75 + 5)
    raw = pack(case)
    for i, start in enumerate(range(0, len(raw), 12000), 1):
        put(sheet.cell(i, 3), raw[start:start + 12000])
    style_sheet(sheet, widths={"A": 24, "B": 64}, header_rows=tuple(header_rows), preserve_row_heights=True)
    return sheet


def replace_product(book, sheet, case, images):
    index = book.index(sheet)
    name = sheet.title
    book.remove(sheet)
    if name in (RULES, METHODS):
        name = name_sheet(book, case)
    return render(book, case, images, name, index)


def new_book():
    book = Workbook()
    book.remove(book.active)
    return book


def append_case(p, case):
    path = workbook_path({**p, **case}, case["market"], case["categoryId"], create=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    check_writable(path)
    book = load_workbook(path) if path.exists() else new_book()
    try:
        own = case["kind"] == "own"
        matches = matching_entries(book, case)
        sheet, previous = latest_case(matches) if matches else (None, None)
        duplicate = False
        revisions = {}
        if previous:
            aliases = {case["id"]}
            for _, saved in matches:
                aliases.update(case_ids(saved))
                revisions.update(saved.get("ownRevisions", {}))
                if saved["kind"] == "own" and saved.get("projectRevision") is not None:
                    revisions[saved.get("projectUid") or saved["projectId"]] = [saved["projectRevision"], saved["versionId"]]
            case["id"] = previous["id"]
            aliases.discard(case["id"])
            if aliases:
                case["aliases"] = sorted(aliases)
            if own and not case["url"] and product_key(previous).startswith("mercadolibre:"):
                case["productId"] = product_key(previous).split(":")[-1]
            if own:
                project = case.get("projectUid") or case["projectId"]
                prior = revisions.get(project)
                duplicate = previous.get("versionId") == case["versionId"] and project == (previous.get("projectUid") or previous.get("projectId"))
                ensure(not prior or case["projectRevision"] > prior[0] or
                       (case["projectRevision"] == prior[0] and case["versionId"] == prior[1]), "该项目已有更新的入库请求，请刷新后核对")
            elif previous["kind"] == "competitor":
                ignored = {"archivedAt", "aliases", "ownRevisions"}
                duplicate = {k:v for k,v in case.items() if k not in ignored} == {k:v for k,v in previous.items() if k not in ignored}
        if revisions:
            case["ownRevisions"] = revisions
        upgrade_own_layout = own and duplicate and sheet["A1"].value == "末级类目" and sheet["A2"].value == "实际折后价"
        if not duplicate or len(matches) > 1 or upgrade_own_layout:
            if upgrade_own_layout:
                case = previous
            data = []
            if previous and own and previous["kind"] == "own" and previous.get("images"):
                case["images"] = previous["images"]
                data = [im._data() for im in sorted(sheet._images, key=lambda im: im.anchor._from.row)]
                ensure(len(data) == len(case["images"]), "本品历史图片数量与快照不符")
            if sheet is None:
                index = book.sheetnames.index(METHODS) if METHODS in book.sheetnames else None
                sheet = render(book, case, data, index=index)
            else:
                sheet = replace_product(book, sheet, case, data)
                for extra, _ in matches:
                    if extra in book.worksheets:
                        book.remove(extra)
            save_category(book, path, case["market"], case["categoryId"])
        return {"id": case["id"], "duplicate": duplicate, "workbookPath": str(path), "sheet": sheet.title,
                **({"versionId": case["versionId"], "updated": previous is not None and not duplicate,
                    "case": previous if duplicate else case} if own else {})}
    finally:
        book.close()


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else hashlib.sha256(f.read()).hexdigest()


def category_action(action, p):
    market, category = p["market"], p["categoryId"]
    if action == "archiveOwn":
        case = p["snapshot"]
        ensure(case["kind"] == "own", "需要本品定稿")
        case["confirmedAt"] = datetime.now(timezone.utc).isoformat()
        return append_case(p, case)
    if action == "archiveCompetitor":
        case = p["snapshot"]
        ensure(case["kind"] == "competitor", "需要竞品快照")
        case["archiveMode"] = "manual"
        case["archivedAt"] = datetime.now(timezone.utc).isoformat()
        return append_case(p, case)
    path = workbook_path(p, market, category)
    if action == "workbookPath":
        return {"workbookPath": str(path) if path else None}
    readonly = action in ("list", "select", "methodList", "ruleList", "archiveStatus")
    book = load_workbook(path, read_only=readonly) if path else new_book()
    try:
        if action == "archiveStatus":
            for entries in case_groups(book):
                latest = latest_snapshot(entries)
                if p["id"] in case_ids(latest) or p["id"] == product_key(latest):
                    return {"existing": {"id": latest["id"], "duplicate": True, "sheet": latest_case(entries)[0].title,
                                         "workbookPath": str(path), **({"versionId": latest["versionId"]} if latest.get("versionId") else {})}}
            return {"existing": None}
        methods = methods_in(book)
        if action == "methodMigrate":
            changed = bool(path and methods_need_migration(book))
            for update in p.get("sources", []):
                method = next((m for m in methods if all(m[k] == update[k] for k in
                    ("id", "projectId", "caseId", "version", "stage"))), None)
                if method and type(update.get("archiveRevision")) is int and update["archiveRevision"] >= 0 and method.get("archiveRevision") != update["archiveRevision"]:
                    method["archiveRevision"] = update["archiveRevision"]
                    changed = True
                if method and "changes" in update and method["changes"] != update["changes"]:
                    method["changes"] = update["changes"]
                    if method["changes"]:
                        method["historyStatus"] = "已关联改稿"
                    changed = True
            if changed:
                write_methods(book, methods)
                save_category(book, path, market, category)
            return {"changed": changed, "workbookPath": str(path) if path else None}
        if action == "methodList":
            return {"methods": [m for m in methods if not p.get("stage") or m["stage"] == p["stage"]]}
        if action == "methodPruneEmpty":
            identity = p["method"]
            remaining = [m for m in methods if not (
                all(m.get(k) == identity[k] for k in ("id", "projectId", "caseId", "version", "stage"))
                and not any(v.strip() for k in ("changes", "suggestions") for v in m.get(k, []))
                and all(not gap.strip() or gap in identity["gaps"] for gap in m.get("gaps", []))
            )]
            if len(remaining) != len(methods):
                write_methods(book, remaining)
                save_category(book, path, market, category)
            return {"removed": len(methods) - len(remaining)}
        if action == "remove":
            group = next((entries for entries in case_groups(book) if any(p["id"] in case_ids(c) for _, c in entries)), [])
            if not group:
                return {"id": p["id"], "removed": False}
            check_writable(path)
            sheet, latest = latest_case(group)
            title = sheet.title
            aliases = set().union(*(case_ids(c) for _, c in group), {product_key(latest)})
            for sheet, _ in group:
                book.remove(sheet)
            if product_sheets(book) or methods or RULES in book.sheetnames:
                save_category(book, path, market, category)
            else:
                book.close()
                path.unlink()
            return {"id": p["id"], "removed": True, "workbookPath": str(path), "sheet": title, "aliases": sorted(aliases)}
        if action == "methodUpsert":
            method, changed = upsert_method(methods, p["method"])
            if changed:
                path = path or workbook_path(p, market, category, create=True)
                write_methods(book, methods)
                save_category(book, path, market, category)
            return {"method": method, "workbookPath": str(path)}
        cases = [latest_snapshot(group) for group in case_groups(book)]
        if action == "list":
            return {"cases": cases, "methods": methods}
        records = rules_in(book)
        rules, changed = rule_action(action, p, records, {key: c for c in cases for key in case_ids(c)})
        if changed:
            path = path or workbook_path(p, market, category, create=True)
            write_rules(book, records)
            save_category(book, path, market, category)
        return {"cases": cases, "methods": methods, "rules": rules["rules"]} if action == "select" else rules
    finally:
        book.close()


def main():
    p = json.load(sys.stdin)
    action = sys.argv[1]
    if action == "migrate":
        paths, updated_rules = [], []
        for market, label in MARKETS.items():
            directory = Path(p["casesDir"]) / label
            with library(p, market):
                ids = {f.stem for f in (directory / RULES).glob("*.xlsx")}
                prefix = f"Workbench/{market}/"
                for path in market_workbooks(directory):
                    identifier = workbook_identifier(path)
                    if identifier and identifier.startswith(prefix):
                        ids.add(identifier.removeprefix(prefix))
                    elif identifier is None and path.parent == directory:
                        match = re.match(r"(ML[BM]\d+)_", path.name, re.I)
                        if match:
                            ids.add(match[1])
                for category in sorted(ids):
                    if re.fullmatch(r"[a-zA-Z0-9-]{1,80}", category):
                        path = workbook_path(p, market, category)
                        if path:
                            paths.append(str(path))
                            if migrate_rules(path):
                                updated_rules.append(str(path))
        return {"migrated": paths, "updatedRuleSheets": updated_rules}
    if action in ("workbookPath", "list", "select", "remove", "archiveStatus", "archiveCompetitor", "archiveOwn",
                  "ruleList", "rulePropose", "methodUpsert", "methodList", "methodMigrate", "methodPruneEmpty"):
        with library(p, p["market"]):
            return category_action(action, p)
    raise ValueError("未知的案例操作")


if __name__ == "__main__":
    try:
        print(pack(main()))
    except Exception as exc:
        locked = isinstance(exc, PermissionError) or (isinstance(exc, Problem) and exc.data["code"] == "WORKBOOK_LOCKED")
        print(pack({"error": {"code": "WORKBOOK_LOCKED" if locked else "CASE_ERROR",
                              "message": "Excel 正在占用文件，请保存关闭后重试" if locked else str(exc)}}))
        sys.exit(1)
