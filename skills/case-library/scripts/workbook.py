"""Case workbook storage for lib/case-library.js. JSON on stdin and stdout."""
import base64
import hashlib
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

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "excel-generation" / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib"))
from project_workbook import Problem, category, retry_sharing
from workbook_style import style_sheet
from workbook_images import validate_image
from case_pictures import (
    PICTURES, gallery_images, gallery_image_cases, set_gallery_image_cases,
    detach_pictures, is_gallery, legacy_pictures, missing_gallery_entries, remember, write_gallery
)
from case_records import RECORD, STORE, delete_columns, hidden_columns, is_store, record_text, save_records, set_record
from project_views import listing_key
from case_tables import METHODS, STAGES, method_record_column, methods_in, methods_need_migration, migrate_methods, upsert_method, write_methods

LEGACY_RULES = "写作规则"


def product_key(case):
    """Use the selected offer on catalog links. Unpublished products keep their project identity."""
    if case.get("url") or case.get("productId") != case.get("projectId"):
        identity = listing_key("案例", case)
        if isinstance(identity, str):
            return case["platform"] + ":" + identity.rsplit(":", 1)[-1].upper()
    return case["id"]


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
    if re.match(r"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", clean, re.I) or clean == LEGACY_RULES:
        clean = "_" + clean
    return clean


def workbook_identifier(path, allow_snapshot_fallback=True):
    try:
        with ZipFile(path) as archive:
            core = ElementTree.fromstring(archive.read("docProps/core.xml"))
    except (BadZipFile, KeyError, ElementTree.ParseError):
        return None
    ident = core.findtext("{http://purl.org/dc/elements/1.1/}identifier")
    if ident or not allow_snapshot_fallback:
        return ident
    # Excel / WPS removes dc:identifier on manual save. Recover from embedded snapshots.
    try:
        book = load_workbook(path, read_only=True)
    except Exception:
        return None
    try:
        for sheet in product_sheets(book):
            try:
                case = data_in_sheet(sheet)
            except Exception:
                continue
            if case.get("market") and case.get("categoryId"):
                return f"Workbench/{case['market']}/{case['categoryId']}"
        for case in gallery_image_cases(book):
            if case.get("market") and case.get("categoryId"):
                return f"Workbench/{case['market']}/{case['categoryId']}"
    finally:
        book.close()
    return None


def market_workbooks(directory):
    for path in directory.glob("*.xlsx"):
        if not path.name.startswith(("~$", ".case-")):
            yield path
    for path in directory.glob("*/*.xlsx"):
        if path.stem == path.parent.name and path.parent.name != LEGACY_RULES:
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
    discovered_core = {path: workbook_identifier(path, allow_snapshot_fallback=False) for path in market_workbooks(directory)}
    legacy = [path for path, value in discovered_core.items() if path.parent == directory and
              value is None and path.name.startswith(category_id + "_")]
    legacy_set = set(legacy)
    discovered = {
        path: (value if value or path in legacy_set else workbook_identifier(path, allow_snapshot_fallback=True))
        for path, value in discovered_core.items()
    }
    matches = [path for path, value in discovered.items() if value == identifier]
    ensure(len(matches) <= 1, "同一末级类目有多个工作簿，请核对案例库目录")
    existing = matches[0] if matches else None
    ensure(len(legacy) <= 1, "同一末级类目有多个旧版工作簿，请核对案例库目录")
    old_rules = directory / LEGACY_RULES / (category_id + ".xlsx")
    # Standalone rules in older libraries contain no product or method data.
    if old_rules.is_file():
        check_writable(old_rules)
        retired = load_workbook(old_rules, read_only=True)
        try:
            ensure(LEGACY_RULES in retired.sheetnames and set(retired.sheetnames) <= {LEGACY_RULES, "记录"},
                   "旧规则文件含其他工作表，请核对案例库目录")
        finally:
            retired.close()
        old_rules.unlink()
        remove_empty_legacy_directory(old_rules.parent)
    sources = legacy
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
            for sheet in [s for s in book.worksheets if not is_store(s)]:
                case = data_in_sheet(sheet)
                ensure(case["market"] == market and case["categoryId"] == category_id, "旧案例所属市场或类目不符")
                if case["kind"] == "own":
                    detach_pictures(sheet, case)
                    replace_product(book, sheet, case)
                elif sheet.title in (LEGACY_RULES, METHODS):
                    sheet.title = name_sheet(book, case)
            write_methods(book, [])
            book.properties.version = " ".join(fingerprints)
            save_category(book, path, market, category_id)
        finally:
            book.close()
    for source in sources:
        source.unlink()
    return path


def save_category(book, path, market, category_id):
    path.parent.mkdir(parents=True, exist_ok=True)
    check_writable(path)
    book.properties.identifier = "Workbench/" + market + "/" + category_id
    if LEGACY_RULES in book.sheetnames:
        del book[LEGACY_RULES]
    if METHODS not in book.sheetnames or methods_need_migration(book):
        migrate_methods(book)
    migrate_columns(book)
    sync_pictures(book)
    save_records(book)
    write_atomic(path, book.save)


def migrate_columns(book):
    changed = False
    for sheet in book.worksheets:
        if is_store(sheet) or is_gallery(sheet):
            continue
        drop = hidden_columns(sheet)
        if sheet.title == METHODS:
            column = method_record_column(sheet)
        else:
            column = 3
        if RECORD not in sheet.defined_names and not hasattr(sheet, "_pending_snapshot"):
            raw = record_text(sheet, column)
            json.loads(raw)  # Validate every legacy record before replacing its source file.
            sheet._pending_snapshot = raw
            drop.add(column)
        if drop:
            delete_columns(sheet, drop)
            changed = True
    return changed


def migrate_layout(path):
    book = load_workbook(path)
    try:
        removed = LEGACY_RULES in book.sheetnames
        if removed:
            del book[LEGACY_RULES]
        changed = migrate_columns(book)
        reconciled = reconcile_gallery_deletions(book)
        moved = sync_pictures(book) or reconciled
        if removed or changed or moved or any(is_store(s) for s in book):
            check_writable(path)
            if METHODS not in book.sheetnames:
                write_methods(book, [])
            save_records(book)
            write_atomic(path, book.save)
            return True
        return False
    finally:
        book.close()


def data_in_sheet(sheet, visible_own=False):
    raw = record_text(sheet, 3)
    ensure(raw, "案例工作表缺少商品数据：" + sheet.title)
    case = json.loads(raw)
    # Legacy workbooks can carry an unlabeled price without currency or evidence.
    if "priceStatus" not in case:
        case.update(price=None, priceStatus="价格待核实", priceSource="", priceCurrency="", priceUrl=case["url"])
    if visible_own and case["kind"] == "own" and sheet["A1"].value == "适用市场":
        labels = {"标题": "title", "五点描述": "bullets", "详细描述": "description"}
        visible = {}
        active = None
        for label, value in sheet.iter_rows(max_col=2, values_only=True):
            if label:
                active = labels.get(label)
                if active:
                    visible[active] = []
            if active and value is not None:
                visible[active].append(str(value))
        for key in labels.values():
            value = "".join(visible.get(key, [])).strip()
            if value:
                case[key] = [line.strip() for line in value.splitlines() if line.strip()] if key == "bullets" else value
            else:
                case.pop(key, None)
        case["archivedStages"] = stored_sections(case)
    return case


def check_writable(path):
    if path.with_name("~$" + path.name).exists():
        raise PermissionError("Excel 正在占用案例工作簿")


def case_ids(case):
    return {case["id"], *case.get("aliases", [])}


def latest_case(entries):
    return max(entries, key=lambda entry: entry[1].get("confirmedAt") or entry[1].get("archivedAt") or "")


def case_groups(book, visible_own=False):
    groups = {}
    for sheet in product_sheets(book):
        case = data_in_sheet(sheet, visible_own)
        groups.setdefault(product_key(case), []).append((sheet, case))
    for case in gallery_image_cases(book):
        groups.setdefault(product_key(case), []).append((None, case))
    return list(groups.values())


def latest_snapshot(entries):
    _, latest = latest_case(entries)
    aliases = set().union(*(case_ids(case) for _, case in entries)) - {latest["id"]}
    return {**latest, "aliases": sorted(aliases)} if aliases else latest


def matching_entries(book, case, visible_own=False):
    key = product_key(case)
    if case["url"]:
        ensure(key == case["platform"] + ":" + case["productId"], "商品链接与所选平台商品或报价 ID 不符")
    matches = []
    for entries in case_groups(book, visible_own):
        saved_key = product_key(entries[0][1])
        if saved_key == key:
            matches.extend(entries)
        elif any(case["id"] in case_ids(saved) for _, saved in entries):
            if case["url"] and saved_key.startswith(("amazon-us:", "mercadolibre:")):
                raise ValueError("项目已关联另一个平台商品，请核对商品链接。")
            matches.extend(entries)
    return matches


def product_sheets(book):
    return [sheet for sheet in book.worksheets if sheet.title not in (LEGACY_RULES, METHODS) and not is_store(sheet) and not is_gallery(sheet)]


@contextmanager
def library(p, market):
    # Different leaf IDs may need the same bilingual filename within this market.
    store = Path(p["casesDir"]).resolve()
    token = hashlib.sha256(os.path.normcase(str(store / market)).encode()).hexdigest()
    lock = Path(tempfile.gettempdir()) / "workbench-case-locks" / (token + ".lock")
    with exclusive(lock):
        yield


def name_sheet(book, case):
    title = re.sub(r"[\\/*?:\[\]\x00-\x1f]", " ", case.get("title") or case["productId"]).strip(" '")
    base = title[:31].rstrip(" '") or "商品"
    if base.casefold() == "history":
        base = "商品 " + base
    names = {n.casefold() for n in [*book.sheetnames, LEGACY_RULES, METHODS, STORE, PICTURES]}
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


def image_only_record(case):
    cleaned = {k: v for k, v in case.items() if k not in (*STAGES, "sectionSources")}
    cleaned["archivedStages"] = []
    cleaned["gaps"] = {}
    cleaned["points"] = []
    return cleaned


def reconcile_gallery_deletions(book):
    """Detect manual picture deletions made in Excel/WPS on the 图片 sheet and sync snapshots."""
    if PICTURES not in book or not is_gallery(book[PICTURES]):
        return False
    if any(sheet._images for sheet in product_sheets(book)):
        return False
    gallery = book[PICTURES]
    missing = missing_gallery_entries(book, gallery)
    changed = bool(missing)

    def prune_case(case):
        pruned = False
        stored = case.get("archivedImages", [])
        kept = [item for item in stored if (case["id"], "archived", item["key"]) not in missing]
        if len(kept) != len(stored):
            case["archivedImages"] = kept
            pruned = True
        legacy = legacy_pictures(case)
        digests = case.get("legacyPictureDigests", [])
        if legacy and len(legacy) == len(digests):
            pairs = [({**img, "legacyPosition": img.get("legacyPosition", n)}, sha)
                     for n, (img, sha) in enumerate(zip(legacy, digests), 1)
                     if (case["id"], "legacy", img.get("legacyPosition", n)) not in missing]
            if len(pairs) != len(legacy):
                kept_imgs = [img for img, _ in pairs]
                kept_shas = [sha for _, sha in pairs]
                if case.get("kind") == "own" and "legacyPictures" not in case:
                    case["images"] = kept_imgs
                else:
                    case["legacyPictures"] = kept_imgs
                case["legacyPictureDigests"] = kept_shas
                pruned = True
        return pruned

    image_only = list(gallery_image_cases(book))
    next_image_only = []
    seen_keys = set()
    for case in image_only:
        prune_case(case)
        if case.get("archivedImages") or legacy_pictures(case):
            next_image_only.append(case)
            seen_keys.add(product_key(case))
        else:
            changed = True

    for sheet in list(product_sheets(book)):
        case = data_in_sheet(sheet)
        pruned = prune_case(case)
        if not stored_sections(case):
            if case.get("archivedImages") or legacy_pictures(case):
                key = product_key(case)
                if key not in seen_keys:
                    next_image_only.append(image_only_record(case))
                    seen_keys.add(key)
            book.remove(sheet)
            changed = True
        elif pruned:
            set_record(sheet, case)

    set_gallery_image_cases(book, next_image_only)
    return changed


def sync_pictures(book):
    moved = False
    cases = []
    image_only = list(gallery_image_cases(book))
    image_only_keys = {product_key(c) for c in image_only}
    for sheet in list(product_sheets(book)):
        case = data_in_sheet(sheet)
        if detach_pictures(sheet, case):
            moved = True
        # Rule: any product sheet with none of title / bullets / description must be deleted.
        if not stored_sections(case):
            if case.get("archivedImages") or legacy_pictures(case):
                key = product_key(case)
                if key not in image_only_keys:
                    image_only.append(image_only_record(case))
                    image_only_keys.add(key)
            book.remove(sheet)
            moved = True
            continue
        cases.append(case)
    set_gallery_image_cases(book, image_only)
    return write_gallery(book, cases, image_only) or moved


def render(book, case, sheet_name=None, index=None):
    sheet = book.create_sheet(sheet_name or name_sheet(book, case), index)
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "B2"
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
        add("价格", f'{case["price"]} {case["priceCurrency"]}' if case.get("price") is not None else "价格待核实")
        if "title" in case:
            add("标题", case["title"])
        if "bullets" in case:
            add("五点描述", "\n".join(f"{i}. {line}" for i, line in enumerate(case["bullets"], 1)) or "未采到页面要点")
        if case["platform"] != "amazon-us" and "description" in case:
            add("详细描述", case["description"] or "未采到详细描述")
        if case.get("selectedVariants"):
            add("所选规格", "\n".join(case["selectedVariants"]))
    else:
        add("适用市场", MARKETS[case["market"]], True)
        add("末级类目", " / ".join(filter(None, (case.get("localName"), case["categoryName"]))))
        add("价格", f'{case["price"]} {case["priceCurrency"]}' if case.get("price") is not None else "价格待核实")
        if "title" in case:
            add("标题", case["title"])
        if "bullets" in case:
            add("五点描述", "\n".join(case["bullets"]) or case.get("gaps", {}).get("bullets", ""))
        if "description" in case:
            add("详细描述", case["description"] or case.get("gaps", {}).get("description", ""))
        row = add("在售链接", case["url"])
        if case["url"]:
            sheet.cell(row, 2).hyperlink = case["url"]
    set_record(sheet, case)
    style_sheet(sheet, widths={"A": 24, "B": 64}, header_rows=tuple(header_rows), preserve_row_heights=True)
    return sheet


def replace_product(book, sheet, case):
    index = book.index(sheet)
    name = sheet.title
    book.remove(sheet)
    if name in (LEGACY_RULES, METHODS):
        name = name_sheet(book, case)
    return render(book, case, name, index)


def new_book():
    book = Workbook()
    book.remove(book.active)
    return book


def section_source(case):
    return {key:case[key] for key in ("kind","versionId","projectUid","projectId","projectRevision") if key in case}


def stored_sections(case):
    return [key for key in STAGES if case.get(key) and (key != "description" or case.get("platform") != "amazon-us")]


def merge_section(case, previous, stage):
    prior = previous or {}
    sources = prior.get("sectionSources", {key:section_source(prior) for key in STAGES if prior.get(key)})
    prior_source = sources.get(stage, {})
    source = {**section_source(case), "archiveStage":stage}
    if (source.get("versionId") and source["versionId"] == prior_source.get("versionId") and
            (source.get("projectUid") or source.get("projectId")) == (prior_source.get("projectUid") or prior_source.get("projectId"))):
        source = prior_source
    case["sectionSources"] = {**sources, stage:source}
    case["archivedStages"] = [key for key in STAGES if key in case["sectionSources"]]
    for key in STAGES:
        if key != stage and key in prior:
            case[key] = prior[key]
    case["gaps"] = {key:value for key,value in prior.get("gaps", {}).items() if key != stage}
    for point in prior.get("points", []):
        other_stages = [key for key in point["stages"] if key != stage]
        if other_stages:
            case["points"].append({**point,"stages":other_stages})
    ignored = {"archivedAt","confirmedAt","ownRevisions","projectRevision","versionId","aliases"}
    return previous is not None and ({k:v for k,v in case.items() if k not in ignored} ==
                                     {k:v for k,v in prior.items() if k not in ignored})


def append_case(p, case):
    path = workbook_path({**p, **case}, case["market"], case["categoryId"], create=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    check_writable(path)
    book = load_workbook(path) if path.exists() else new_book()
    try:
        migrate_columns(book)
        moved = bool(book.worksheets) and (reconcile_gallery_deletions(book) or sync_pictures(book))
        own = case["kind"] == "own"
        stage = p.get("stage")
        matches = matching_entries(book, case, visible_own=case["kind"] == "own")
        sheet, previous = latest_case(matches) if matches else (None, None)
        if previous and stage and p.get("onlyIfAbsent") and stage in stored_sections(previous):
            if moved:
                save_category(book, path, case["market"], case["categoryId"])
            return {"id":previous["id"], "sheet":sheet.title, "workbookPath":str(path), "duplicate":True,
                    "stage":stage, "archivedStages":stored_sections(previous)}
        duplicate = False
        revisions = {}
        prior = None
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
            if previous.get("archivedImages"):
                case["archivedImages"] = previous["archivedImages"]
            legacy = legacy_pictures(previous)
            if legacy:
                case["legacyPictureDigests"] = previous["legacyPictureDigests"]
                if case["kind"] == "own":
                    case["images"] = legacy
                else:
                    case["legacyPictures"] = legacy
            if own and not case["url"] and product_key(previous).startswith("mercadolibre:"):
                case["productId"] = product_key(previous).split(":")[-1]
            if own:
                project = case.get("projectUid") or case["projectId"]
                prior = revisions.get(project)
                duplicate = previous.get("versionId") == case["versionId"] and project == (previous.get("projectUid") or previous.get("projectId"))
            elif previous["kind"] == "competitor":
                ignored = {"archivedAt", "aliases", "ownRevisions"}
                duplicate = {k:v for k,v in case.items() if k not in ignored} == {k:v for k,v in previous.items() if k not in ignored}
        if revisions:
            case["ownRevisions"] = revisions
        if stage:
            duplicate = merge_section(case, previous, stage)
            if not own and p.get("onlyIfAbsent") and previous and previous["kind"] == "own":
                # A competitor excerpt can fill a missing column on a shared product.
                # Its price, identity and final-listing receipt still belong to the own listing.
                case = {**previous, **{key:case[key] for key in
                        (stage,"archivedStages","sectionSources","gaps","points","aliases") if key in case}}
        if own and prior and case["projectRevision"] <= prior[0]:
            same = case["projectRevision"] == prior[0] and case["versionId"] == prior[1]
            if stage and case["projectRevision"] == prior[0] and "sectionSources" in previous:
                source = previous["sectionSources"].get(stage, {})
                same = ((source.get("projectUid") or source.get("projectId")) != project or
                        source.get("projectRevision") != prior[0] or source.get("versionId") == case["versionId"])
            ensure(same or (stage and duplicate), "该项目已有更新的入库请求，请刷新后核对")
        upgrade_own_layout = own and duplicate and sheet["A1"].value == "末级类目" and sheet["A2"].value == "实际折后价"
        if not duplicate or len(matches) > 1 or upgrade_own_layout:
            if upgrade_own_layout:
                case = previous
            if sheet is None:
                index = book.sheetnames.index(METHODS) if METHODS in book.sheetnames else None
                sheet = render(book, case, index=index)
            else:
                sheet = replace_product(book, sheet, case)
                for extra, _ in matches:
                    if extra is not None and extra in book.worksheets:
                        book.remove(extra)
            matched_keys = {product_key(case), *(product_key(saved) for _, saved in matches)}
            remaining_image_only = [c for c in gallery_image_cases(book) if product_key(c) not in matched_keys]
            if len(remaining_image_only) != len(gallery_image_cases(book)):
                set_gallery_image_cases(book, remaining_image_only)
            save_category(book, path, case["market"], case["categoryId"])
        elif moved:
            save_category(book, path, case["market"], case["categoryId"])
        receipt = previous if duplicate else case
        if stage and own:
            # The project receipt is immutable evidence for exactly the selected column.
            receipt = {k:v for k,v in case.items() if k not in (*STAGES, "archivedStages", "sectionSources", "ownRevisions")}
            receipt.update({stage:case[stage], "archiveStage":stage, **case["sectionSources"][stage]})
            receipt["points"] = [point for point in case["points"] if stage in point["stages"]]
            receipt["gaps"] = {key:value for key,value in case["gaps"].items() if key == stage}
        return {"id": case["id"], "duplicate": duplicate, "workbookPath": str(path), "sheet": sheet.title,
                **({"archivedStages":case["archivedStages"], "stage":stage} if stage else {}),
                **({"versionId": case["versionId"], "updated": previous is not None and not duplicate,
                    "case": receipt} if own else {})}
    finally:
        book.close()


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else hashlib.sha256(f.read()).hexdigest()


def case_image_action(action, p):
    product = p["snapshot"]
    market, category = product["market"], product["categoryId"]
    write = action == "setCaseImage"
    present = p.get("present", False)
    path = workbook_path({**p, **product}, market, category, create=write and present)
    book = load_workbook(path) if path and path.exists() else new_book()
    try:
        moved = bool(book.worksheets) and reconcile_gallery_deletions(book)
        if write:
            migrate_columns(book)
            moved = (bool(book.worksheets) and sync_pictures(book)) or moved
        matches = matching_entries(book, product)
        sheet, case = latest_case(matches) if matches else (None, product)
        stored = list(case.get("archivedImages", []))
        result = {"id":case["id"], "workbookPath":str(path) if path else None,
                  "sheet":sheet.title if sheet else None, "archivedImages":stored}
        if not write:
            return {**result, "archivedImages":gallery_images(case)}
        key = p["imageKey"]
        index = next((i for i, item in enumerate(stored) if item["key"] == key), None)
        stale = not present and index is not None and p.get("sha256") and stored[index]["sha256"] != p["sha256"]
        legacy_removed = False
        if not present and index is None:
            legacy_match = re.fullmatch(r"legacy-photo:(\d+)", key)
            if legacy_match:
                position = int(legacy_match.group(1))
                legacy_list = [{**img, "legacyPosition": img.get("legacyPosition", n)}
                               for n, img in enumerate(legacy_pictures(case), 1)]
                legacy_digests = list(case.get("legacyPictureDigests", []))
                legacy_idx = next((i for i,img in enumerate(legacy_list) if img["legacyPosition"] == position), None)
                if legacy_idx is not None and (not p.get("sha256") or legacy_digests[legacy_idx] == p["sha256"]):
                    legacy_list.pop(legacy_idx)
                    if 0 <= legacy_idx < len(legacy_digests):
                        legacy_digests.pop(legacy_idx)
                    if case.get("kind") == "own" and "legacyPictures" not in case:
                        case["images"] = legacy_list
                    else:
                        case["legacyPictures"] = legacy_list
                    case["legacyPictureDigests"] = legacy_digests
                    legacy_removed = True
        result.update(imageKey=key, present=present)
        if present:
            raw = base64.b64decode(p["imageData"], validate=True)
            validate_image(raw)
            image = {"key":key, "sha256":hashlib.sha256(raw).hexdigest(),
                     **{field:p[field] for field in ("caption","prompt","source")}}
            for field in ("position", "imageCategory", "galleryPosition"):
                if field in p:
                    image[field] = p[field]
                elif index is not None and field in stored[index]:
                    image[field] = stored[index][field]
            duplicate = index is not None and image == stored[index]
        else:
            duplicate = stale or (index is None and not legacy_removed)
        if duplicate:
            if moved:
                save_category(book, path, market, category)
            return {**result, "present":bool(stale) or present, "duplicate":True}
        check_writable(path)
        if present:
            remember(book, raw)
        if not present and index is not None:
            del stored[index]
        elif present and index is None:
            stored.append(image)
        elif present:
            stored[index] = image
        case["archivedImages"] = stored
        aliases = (case_ids(case) | case_ids(product)) - {case["id"]}
        if aliases:
            case["aliases"] = sorted(aliases)
        has_sections = bool(stored_sections(case))
        has_images = bool(stored or legacy_pictures(case))
        image_only = [c for c in gallery_image_cases(book) if product_key(c) != product_key(case)]
        if sheet is not None:
            if has_sections:
                set_record(sheet, case)
                result["sheet"] = sheet.title
            else:
                book.remove(sheet)
                result["sheet"] = None
                if has_images:
                    image_only.append(image_only_record(case))
        else:
            if has_images:
                if not case.get("archivedAt"):
                    case["archivedAt"] = datetime.now(timezone.utc).isoformat()
                image_only.append(image_only_record(case))
            result["sheet"] = None
        set_gallery_image_cases(book, image_only)
        result["archivedImages"] = stored
        if product_sheets(book) or gallery_image_cases(book) or methods_in(book):
            save_category(book, path, market, category)
            result["sheet"] = sheet.title if sheet is not None and sheet in book.worksheets else None
        else:
            book.close()
            path.unlink()
            result["workbookPath"] = None
        return {**result, "duplicate":False}
    finally:
        book.close()


def category_action(action, p):
    market, category = p["market"], p["categoryId"]
    if action in ("setCaseImage", "caseImageStatus"):
        return case_image_action(action, p)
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
        if path:
            migrate_layout(path)
        return {"workbookPath": str(path) if path else None}
    readonly = action in ("methodList", "archiveStatus")
    book = load_workbook(path, read_only=readonly) if path else new_book()
    try:
        if path and not readonly and action != "ownArchive":
            reconciled = reconcile_gallery_deletions(book)
            if action in ("list", "select") and reconciled and not path.with_name("~$" + path.name).exists():
                try:
                    if product_sheets(book) or gallery_image_cases(book) or methods_in(book):
                        save_category(book, path, market, category)
                    else:
                        book.close()
                        path.unlink()
                        return {"cases": [], "methods": []}
                except PermissionError:
                    pass
        if action == "readCaseImage":
            for entries in case_groups(book):
                latest = latest_snapshot(entries)
                if p["caseId"] not in case_ids(latest) and p["caseId"] != product_key(latest):
                    continue
                item = next((image for image in gallery_images(latest) if image["key"] == p["imageKey"]), None)
                ensure(item, "该商品没有这张入库图片")
                sheet, _ = latest_case(entries)
                source = book[PICTURES] if PICTURES in book and is_gallery(book[PICTURES]) else sheet
                for picture in source._images:
                    raw = picture._data()
                    if hashlib.sha256(raw).hexdigest() == item["sha256"]:
                        return {"data":base64.b64encode(raw).decode("ascii"), "sha256":item["sha256"]}
                raise ValueError("工作簿中的图片与归档记录不符")
            raise ValueError("品类库中找不到该商品")
        if action == "archiveStatus":
            for entries in case_groups(book):
                latest = latest_snapshot(entries)
                if p["id"] in case_ids(latest) or p["id"] == product_key(latest):
                    sheet = latest_case(entries)[0]
                    return {"existing": {"id": latest["id"], "duplicate": True, "sheet": sheet.title if sheet is not None else PICTURES,
                                         "workbookPath": str(path), **({"versionId": latest["versionId"]} if latest.get("versionId") else {})}}
            return {"existing": None}
        methods = methods_in(book)
        if action == "methodMigrate":
            changed = False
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
            if changed or (path and (methods_need_migration(book) or LEGACY_RULES in book.sheetnames
                                     or any(is_store(sheet) for sheet in book))):
                changed = True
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
        if action in ("remove", "removeCompetitorSection", "removeOwnSection"):
            own_removal = action == "removeOwnSection"
            stage = p.get("stage") if action != "remove" else None
            group = next((entries for entries in case_groups(book, visible_own=own_removal) if any(p["id"] in case_ids(c) or
                          p["id"] == product_key(c) for _, c in entries)), [])
            if not group:
                return {"id": p["id"], "removed": False, **({"archivedStages":[], "stage":stage} if stage else {})}
            sheet, latest = latest_case(group)
            title = sheet.title if sheet is not None else PICTURES
            aliases = set().union(*(case_ids(c) for _, c in group), {product_key(latest)})
            result = {"id":latest["id"] if stage else p["id"], "removed":True, "workbookPath":str(path), "sheet":title,
                      "aliases":sorted(aliases)}
            if stage:
                stages = stored_sections(latest)
                ensure(stage != "description" or latest.get("platform") != "amazon-us", "Amazon 美国站参考不采详细描述")
                result.update(stage=stage, archivedStages=stages)
                if stage not in stages:
                    return {**result, "removed":False}
                sources = latest.get("sectionSources", {key:section_source(latest) for key in stages})
                source = sources.get(stage, section_source(latest))
                if own_removal:
                    ensure(source.get("kind") == "own" and (
                        source.get("projectUid") == p.get("projectUid") if source.get("projectUid") else
                        source.get("projectId") == p.get("projectId")
                    ), "该栏目不属于当前本品项目")
                else:
                    ensure(source.get("kind", latest["kind"]) != "own", "本品已确认的栏目保留在本品入库记录中")
                del latest[stage]
                latest["archivedStages"] = result["archivedStages"] = stored_sections(latest)
                latest["sectionSources"] = {key:source for key,source in sources.items() if key in latest["archivedStages"]}
                latest.get("gaps", {}).pop(stage, None)
                latest["points"] = [{**point,"stages":[key for key in point["stages"] if key != stage]}
                                    for point in latest.get("points", []) if any(key != stage for key in point["stages"])]
                if latest["archivedStages"]:
                    latest["aliases"] = sorted(aliases - {latest["id"]})
                    if sheet is not None:
                        detach_pictures(sheet, latest)
                        replace_product(book, sheet, latest)
                    for extra, record in group:
                        if extra is not None and extra in book.worksheets and record["kind"] != "own":
                            book.remove(extra)
                    save_category(book, path, market, category)
                    return result
                # All three sections (title, bullets, description) are now gone -> delete product sheet.
                # Keep any archived images in the gallery sheet's imageOnlyCases.
                check_writable(path)
                if sheet is not None:
                    detach_pictures(sheet, latest)
                for s, existing in group:
                    if s is not None and s in book.worksheets and (existing["kind"] != "own" or (own_removal and s is sheet)):
                        book.remove(s)
                if latest.get("archivedImages") or legacy_pictures(latest):
                    latest["aliases"] = sorted(aliases - {latest["id"]})
                    image_only = [c for c in gallery_image_cases(book) if product_key(c) != product_key(latest)]
                    image_only.append(image_only_record(latest))
                    set_gallery_image_cases(book, image_only)
                retained = [(s,c) for s,c in group if s is not None and s in book.worksheets]
                if retained:
                    result["archivedStages"] = stored_sections(latest_snapshot(retained))
                if product_sheets(book) or gallery_image_cases(book) or methods:
                    save_category(book, path, market, category)
                else:
                    book.close()
                    path.unlink()
                return result
            check_writable(path)
            for s, existing in group:
                if s is not None and s in book.worksheets:
                    book.remove(s)
            removed_keys = {product_key(c) for _, c in group}
            set_gallery_image_cases(book, [c for c in gallery_image_cases(book) if product_key(c) not in removed_keys])
            if product_sheets(book) or gallery_image_cases(book) or methods:
                save_category(book, path, market, category)
            else:
                book.close()
                path.unlink()
            return result
        if action == "methodUpsert":
            method, changed = upsert_method(methods, p["method"])
            if changed:
                path = path or workbook_path(p, market, category, create=True)
                write_methods(book, methods)
                save_category(book, path, market, category)
            return {"method": method, "workbookPath": str(path)}
        cases = [latest_snapshot(group) for group in case_groups(book, visible_own=action == "ownArchive")]
        if action == "list":
            for case in cases:
                if case.get("legacyPictureDigests"):
                    case["archivedImages"] = gallery_images(case)
        return {"cases": cases, "methods": methods}
    finally:
        book.close()


def main():
    p = json.load(sys.stdin)
    action = sys.argv[1]
    if action == "migrate":
        paths, updated_layout = [], []
        for market, label in MARKETS.items():
            directory = Path(p["casesDir"]) / label
            with library(p, market):
                ids = {f.stem for f in (directory / LEGACY_RULES).glob("*.xlsx")}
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
                            if migrate_layout(path):
                                updated_layout.append(str(path))
        return {"migrated": paths, "updatedWorkbooks": updated_layout}
    if action in ("workbookPath", "list", "ownArchive", "select", "remove", "removeCompetitorSection", "removeOwnSection", "archiveStatus", "archiveCompetitor", "archiveOwn", "setCaseImage", "caseImageStatus", "readCaseImage",
                  "methodUpsert", "methodList", "methodMigrate", "methodPruneEmpty"):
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
