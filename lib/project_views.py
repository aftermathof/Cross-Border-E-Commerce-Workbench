"""Human-editable workbook views and reconciliation of earlier four-sheet projects."""
import json
import re
import sys
import uuid
from collections import Counter, OrderedDict
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from urllib.parse import parse_qs, urlsplit
from openpyxl.chart import PieChart
from openpyxl.chart.data_source import AxDataSource, NumData, NumDataSource, NumVal, StrData, StrVal
from openpyxl.chart.label import DataLabelList
from openpyxl.chart.series import Series
from openpyxl.utils import get_column_letter

EXCEL_SKILL = Path(__file__).resolve().parents[1]/"skills"/"excel-generation"
sys.path.insert(0,str(EXCEL_SKILL))
from workbook_style import style_sheet
sys.path.insert(0,str(EXCEL_SKILL/"scripts"))
from evidence_text import compact, evidence_line, price_evidence
from competitor_images import IMAGE_VERSION, image_pool, render_images

FIVE_VERSION = "comparison-reviews-3"
FIRST_SEVEN_VERSION = "research-extraction-4"
PREVIOUS_SEVEN_VERSION = "research-extraction-5"
LAST_SEVEN_VERSION = "research-extraction-6"
PREVIOUS_EIGHT_VERSION = "research-selection-7"
BILINGUAL_VERSION = "research-bilingual-8"
KEYWORDS_VERSION = "title-keywords-9"
SNAPSHOTS_VERSION = "competitor-snapshots-10"
COPY_COLUMNS_VERSION = "copy-columns-11"
COPY_HISTORY_VERSION = "copy-history-12"
DIMENSIONS_VERSION = "research-dimensions-13"
LISTING_CONTENT_VERSION = "listing-content-14"
COPY_OPTIMIZATION_VERSION = "copy-optimization-15"
SELLING_COLUMNS_VERSION = "selling-columns-16"
COPY_SPACING_VERSION = "copy-section-spacing-17"
COPY_FEEDBACK_VERSION = "copy-feedback-source-18"
CURRENT_COPY_VERSION = "current-copy-status-19"
LAYOUT_VERSION = "selling-evidence-columns-22"
BILINGUAL_PRODUCT_LAYOUTS = ("bilingual-product-category-21", LAYOUT_VERSION)
LIBRARY_STATUS_LAYOUTS = ("library-research-status-20", *BILINGUAL_PRODUCT_LAYOUTS)
PREVIOUS_PROMPT_LAYOUTS = (COPY_OPTIMIZATION_VERSION, SELLING_COLUMNS_VERSION, COPY_SPACING_VERSION)
LISTING_CONTENT_LAYOUTS = (LISTING_CONTENT_VERSION, *PREVIOUS_PROMPT_LAYOUTS, COPY_FEEDBACK_VERSION, CURRENT_COPY_VERSION, *LIBRARY_STATUS_LAYOUTS)
DIMENSION_LAYOUTS = (DIMENSIONS_VERSION, *LISTING_CONTENT_LAYOUTS)
SNAPSHOT_LAYOUTS = (SNAPSHOTS_VERSION, COPY_COLUMNS_VERSION, COPY_HISTORY_VERSION)
COPY_HISTORY_LAYOUTS = (COPY_HISTORY_VERSION, *DIMENSION_LAYOUTS)
TITLE_KEYWORD_LAYOUTS = (KEYWORDS_VERSION, *SNAPSHOT_LAYOUTS, *DIMENSION_LAYOUTS)
EIGHT_VERSIONS = (PREVIOUS_EIGHT_VERSION, BILINGUAL_VERSION, *TITLE_KEYWORD_LAYOUTS)
SEVEN_VERSIONS = (FIRST_SEVEN_VERSION, PREVIOUS_SEVEN_VERSION, LAST_SEVEN_VERSION, *EIGHT_VERSIONS)
EXCEL_TIME_FORMAT = "yyyy-mm-dd hh:mm:ss"
SHANGHAI_TIME = timezone(timedelta(hours=8))

PRODUCT, RESEARCH, COPY, LOG = "产品信息","竞品分析","生成链接内容","进度与版本"
REVIEWS, KEYWORDS, SELLING = "评论分析", "关键词提取", "卖点提取"
SELECTED, RAW_REVIEWS = "竞品选取","评论原文"
VIEWS = json.loads((EXCEL_SKILL/"templates"/"project-layout.json").read_text(encoding="utf-8"))
# Published column contracts used to import hand-edited workbooks before migration.
previous_selling_columns = []
for column in VIEWS[SELLING]:
    previous_selling_columns.append(column)
    if column[0] == "用户问题":
        previous_selling_columns.append(["问题来源",20])
    elif column[0] == "解决方案":
        previous_selling_columns.append(["证据类型",16])
PREVIOUS_SELLING_VIEWS = {**VIEWS, SELLING:previous_selling_columns}
COPY_OPTIMIZATION_VIEWS = {**PREVIOUS_SELLING_VIEWS, SELLING:[*previous_selling_columns,["状态",16],["是否采用",13],["批次",13]]}
LISTING_CONTENT_VIEWS = {**COPY_OPTIMIZATION_VIEWS, COPY:[col for col in VIEWS[COPY] if col[0]!="用户优化提示词"]}
DIMENSIONS_VIEWS = {**LISTING_CONTENT_VIEWS,
    SELECTED: [col for col in VIEWS[SELECTED] if col[0]!="入库状态"],
    RESEARCH: [*VIEWS[RESEARCH],["入库状态",17]],
}
COPY_HISTORY_VIEWS = {**DIMENSIONS_VIEWS,
    RESEARCH: [["主图",21],["对比维度",23],["本品",28],["竞品规格或表现",32],["价格层级",15],["商品或主题",36],
               ["折后价",14],["币种",11],["性能或场景影响",39],["优势、差距及取舍",46],["场景与评论印证",42],
               ["待补问题",35],["判断依据",50],["来源链接",32],["类型",15],["原标题（中文）",42],["页面要点",43],
               ["页面要点（中文）",43],["详细描述",54],["详细描述（中文）",54],["平台",16],["批次",14],["入库状态",17]],
    RAW_REVIEWS: [*VIEWS[RAW_REVIEWS],["判断依据",40]],
    REVIEWS: [*VIEWS[REVIEWS],["批次",13]],
    KEYWORDS: [*VIEWS[KEYWORDS],["批次",13]],
}
COPY_COLUMNS_VIEWS = {**COPY_HISTORY_VIEWS, COPY: [["内容类型", 14], ["当地语言内容", 60], ["中文对照", 49], ["确认状态", 15]]}
SNAPSHOTS_VIEWS = {**COPY_HISTORY_VIEWS, COPY: [["内容类型", 14], ["当地语言内容", 60], ["中文对照", 49], ["来源", 34], ["确认状态", 15], ["是否采用", 14], ["批次", 13]]}
KEYWORDS_VIEWS = {**SNAPSHOTS_VIEWS, RESEARCH:[col for col in SNAPSHOTS_VIEWS[RESEARCH]
                                    if col[0] not in ("类型","原标题（中文）","页面要点","页面要点（中文）",
                                                      "详细描述","详细描述（中文）","平台","批次","入库状态")]}
BILINGUAL_VIEWS = {**KEYWORDS_VIEWS, KEYWORDS: [*KEYWORDS_VIEWS[KEYWORDS][:4], ["建议位置",18], ["必须前台",14], ["进入 ST",13], *KEYWORDS_VIEWS[KEYWORDS][4:]]}
PREVIOUS_EIGHT_VIEWS = {**BILINGUAL_VIEWS,
    SELECTED: [c for c in BILINGUAL_VIEWS[SELECTED] if not c[0].endswith("（中文）")] + [["价格依据",40],["批次",13]],
    RESEARCH: [*KEYWORDS_VIEWS[RESEARCH],["批次",13]],
    RAW_REVIEWS: [*BILINGUAL_VIEWS[RAW_REVIEWS][:3],["页码",9],*BILINGUAL_VIEWS[RAW_REVIEWS][3:],["批次",13]]
}
LAST_SEVEN_VIEWS = {k:v for k,v in BILINGUAL_VIEWS.items() if k not in (SELECTED,RAW_REVIEWS)}
LAST_SEVEN_VIEWS['竞品分析'] = [['主图', 13], ['类型', 15], ['对比维度', 23], ['本品', 28], ['竞品规格或表现', 32], ['价格层级', 15], ['商品或主题', 36], ['折后价', 14],
 ['币种', 11], ['性能或场景影响', 39], ['优势、差距及取舍', 46], ['场景与评论印证', 42], ['待补问题', 35], ['判断依据', 50], ['来源链接', 32], ['平台', 15],
 ['销量与周期', 27], ['页面要点', 42], ['详细描述', 44], ['蓝鲸同步售价', 16], ['批次', 13]]
LAST_SEVEN_VIEWS['评论分析'] = [['类型', 14], ['商品', 36], ['主题', 23], ['评价倾向', 14], ['评论原文', 57], ['分析结论', 48], ['样本与适用范围', 40], ['判断依据', 45],
 ['来源链接', 36], ['平台', 14], ['页码', 9], ['批次', 13]]
LAST_SEVEN_VIEWS['进度与版本'] = [['类型', 15], ['事项', 25], ['状态或版本', 16], ['页码', 11], ['时间', 25], ['修改前', 43], ['结果或修改后', 56], ['原因、覆盖或借鉴点', 51],
 ['来源', 21], ['批次', 13]]
FIVE_VIEWS = {k:v for k,v in LAST_SEVEN_VIEWS.items() if k not in (KEYWORDS,SELLING)}
FIVE_VIEWS[RESEARCH] = [col for col in LAST_SEVEN_VIEWS[RESEARCH] if col[0] not in ("主图","场景与评论印证")]
FIVE_VIEWS[REVIEWS] = [col for col in LAST_SEVEN_VIEWS[REVIEWS] if col[0]!="样本与适用范围"]
KEYWORD_PLAN = {"词层":"layer","搜索意图":"searchIntent","建议位置":"placement","必须前台":"frontRequired","进入 ST":"useST"}
SELLING_MAP = {"需求类型":"needType","痛点或痒点":"painpoint","用户问题":"userQuestion","问题来源":"questionSource","决策环节":"decisionStage",
               "证据类型":"evidenceType","本品证据原文":"proof","关联关键词":"keywords","图片模块":"imageModule"}
PREVIOUS_SEVEN_VIEWS = {**LAST_SEVEN_VIEWS, KEYWORDS:[col for col in LAST_SEVEN_VIEWS[KEYWORDS] if col[0] not in KEYWORD_PLAN],
                        SELLING:[("本品参数或功能" if label=="解决方案" else label,width) for label,width in LAST_SEVEN_VIEWS[SELLING] if label not in SELLING_MAP]}
FIRST_SEVEN_VIEWS = {**PREVIOUS_SEVEN_VIEWS, RESEARCH:[col for col in LAST_SEVEN_VIEWS[RESEARCH] if col[0]!="场景与评论印证"], REVIEWS:FIVE_VIEWS[REVIEWS]}
LEGACY_VIEWS = {
    PRODUCT: (("资料项",23),("内容",58),("来源",25),("依据或补充说明",42),("确认状态",15)),
    RESEARCH: (("类型",15),("商品或主题",38),("平台",15),("折后价",13),("蓝鲸同步售价",16),("币种",11),
               ("销量与周期",28),("要点、评论或分析",57),("详细描述",54),("依据与差异",46),("来源链接",38),("批次",13)),
    COPY: (("内容类型",14),("当地语言内容",60),("中文对照",49),("来源",34),("确认状态",15),("是否采用",14),("批次",13)),
    LOG: (("类型",15),("事项",25),("状态或版本",16),("页码",11),("时间",25),("修改前",43),
          ("结果或修改后",56),("原因、覆盖或借鉴点",51),("来源",21),("批次",13)),
}
LEGACY_GROUPS = {PRODUCT:["项目信息","本品资料"],RESEARCH:["蓝鲸候选","官网竞品","评论原文","竞品分析","核价记录"],
          COPY:["关键词","标题","五点","详细描述"],LOG:["采集进度","项目状态","版本记录","案例引用"]}
FIVE_GROUPS = {**LEGACY_GROUPS, RESEARCH:["竞品分析","官网竞品","蓝鲸候选"], REVIEWS:["评论原文"],
          LOG:[*LEGACY_GROUPS[LOG],"核价记录"]}
SEVEN_GROUPS = {**FIVE_GROUPS, COPY:["标题","五点","详细描述"], KEYWORDS:["关键词"], SELLING:["卖点提取"]}

GROUPS = {**SEVEN_GROUPS, SELECTED:["官网竞品","蓝鲸候选"], RESEARCH:["竞品分析"], RAW_REVIEWS:["评论原文"]}
del GROUPS[LOG]


def layout_views(version):
    if version == LAYOUT_VERSION:
        return VIEWS,GROUPS
    if version in (SELLING_COLUMNS_VERSION,COPY_SPACING_VERSION,COPY_FEEDBACK_VERSION,CURRENT_COPY_VERSION,*LIBRARY_STATUS_LAYOUTS):
        return PREVIOUS_SELLING_VIEWS,GROUPS
    if version==COPY_OPTIMIZATION_VERSION:
        return COPY_OPTIMIZATION_VIEWS,GROUPS
    if version==LISTING_CONTENT_VERSION:
        return LISTING_CONTENT_VIEWS,GROUPS
    if version==DIMENSIONS_VERSION:
        return DIMENSIONS_VIEWS,GROUPS
    if version==COPY_HISTORY_VERSION:
        return COPY_HISTORY_VIEWS,GROUPS
    if version==COPY_COLUMNS_VERSION:
        return COPY_COLUMNS_VIEWS,GROUPS
    if version==SNAPSHOTS_VERSION:
        return SNAPSHOTS_VIEWS,GROUPS
    if version==KEYWORDS_VERSION:
        return KEYWORDS_VIEWS,GROUPS
    if version==BILINGUAL_VERSION:
        return BILINGUAL_VIEWS,GROUPS
    if version==PREVIOUS_EIGHT_VERSION:
        return PREVIOUS_EIGHT_VIEWS,GROUPS
    if version==LAST_SEVEN_VERSION:
        return LAST_SEVEN_VIEWS,SEVEN_GROUPS
    if version==PREVIOUS_SEVEN_VERSION:
        return PREVIOUS_SEVEN_VIEWS,SEVEN_GROUPS
    if version==FIRST_SEVEN_VERSION:
        return FIRST_SEVEN_VIEWS,SEVEN_GROUPS
    if version==FIVE_VERSION:
        return FIVE_VIEWS,FIVE_GROUPS
    return LEGACY_VIEWS,LEGACY_GROUPS


PRODUCT_FIELDS = {"name":"品名", "market":"市场", "localName":"末级类目", "categoryName":"末级类目中文",
                  "localPath":"类目路径", "categoryPath":"类目路径中文", "price":"价格", "currency":"当地币种"}
# Published labels are needed when reconciling edits made in earlier workbooks.
PROJECT = {"name":"品名","market":"市场","categoryName":"末级类目","categoryId":"末级类目 ID","categoryPath":"中文类目路径","price":"当地折后价","currency":"当地币种"}
SOURCES = {"library":"品类库检索","caseArchive":"竞品自动入库","bluewhale":"蓝鲸","mercado":"美客多","amazon":"Amazon 美国站","suggestions":"站内推荐词"}
FLOWS = {"collection":"竞品采集","audit":"资料核对","missing":"等待补充资料","suggestions":"站内推荐词","keywords":"关键词","title":"标题","selling":"候选卖点","points":"五点","description":"详细描述","complete":"已完成"}
STATUS = {"draft":"待确认","confirmed":"已确认","review":"待复核","done":"已完成","running":"进行中","failed":"失败","skipped":"已跳过"}
STAGE_KEYS = {"本品资料":"facts","关键词":"keywords","标题":"title","卖点提取":"selling","五点":"points","详细描述":"description"}
INTERNAL = ("__来源表","__定位","__分段")
CELL_LIMIT = 32767
LISTING_EVIDENCE = ("匹配依据","价格依据","价格核对状态","上架日期","销量来源","差异说明","来源差异","评论覆盖")


def listing_evidence(raw, verified=True):
    return compact(evidence_line((k,price_evidence(raw) if verified and k=="价格依据" else raw.get(k))
                                 for k in (*LISTING_EVIDENCE,"来源","原始快照证据")))


def plain(value):
    if value is None or isinstance(value,dict):
        return None
    if isinstance(value,list):
        return "\n".join(str(v) for v in value if isinstance(v,(str,int,float)))
    return value


def parse_object(value):
    if isinstance(value,dict):
        return value
    try:
        obj = json.loads(value or "{}")
        return obj if isinstance(obj,dict) else {}
    except (TypeError,ValueError):
        return {}


def display(field, value):
    if field in ("frontRequired","useST") and isinstance(value,bool):
        return "是" if value else "否"
    if field=="market":
        return {"BR":"巴西","MX":"墨西哥"}.get(value,value)
    if field=="confirmed" and isinstance(value,bool):
        return "已确认" if value else "待确认"
    if field=="active" and isinstance(value,bool):
        return "采用" if value else "不采用"
    return plain(value)


@dataclass
class Record:
    group: str
    key: str
    values: dict
    fields: dict


def bind(record, raw, label, *keys):
    key = next((k for k in keys if raw.get(k) is not None),keys[0])
    record.fields[label] = key
    record.values[label] = display(key,raw.get(key))


def stage_status(state,group,key):
    stage = state["stages"].get(STAGE_KEYS.get(group),{})
    targets = stage.get("outputs")
    if targets and f"{group}:{key}" not in targets:
        return None
    return STATUS.get(stage.get("status"))


def lines(pairs):
    return "\n".join(f"{label}：{value}" for label,value in pairs if value is not None and value!="")


def coverage(value):
    data = parse_object(value)
    labels = {"query":"检索词","total":"共计","completed":"已完成","matched":"同类商品","candidates":"候选",
              "pages":"页数","reviews":"评论数","page":"页码","note":"说明","notes":"说明","summary":"覆盖","reason":"原因","url":"页面"}
    brief = lines((label,plain(data.get(k))) for k,label in labels.items())
    if data.get("rowEnd") is not None:
        brief=f"第 {data.get('page',1)} 页已核对第 {data.get('rowStart',1)} 至 {data['rowEnd']} 件\n"+brief
    return "\n".join(filter(None,[brief,data.get("覆盖口径")]))


def describe(value,topic):
    if isinstance(value,str):
        if topic=="采集批次" or re.fullmatch(r"[0-9a-f-]{32,36}",value,re.I):
            return "已保存"
        if topic in ("flow","阶段"):
            return FLOWS.get(value,STATUS.get(value,value))
        if value.startswith(("{","[")):
            return None
        return value
    if not isinstance(value,dict):
        return plain(value)
    mappings = {
        "项目信息":[("name","品名"),("market","市场"),("categoryName","类目"),("price","折后价")],
        "本品资料":[("field","资料项"),("value","内容"),("evidence","依据"),("confirmed","确认状态")],
        "蓝鲸候选":[("标题","商品"),("折后价","折后价"),("总销量","总销量")],
        "官网竞品":[("标题","商品"),("折后价","折后价"),("销量原文","销量")],
        "评论原文":[("标题","商品"),("评论原文","评论")],
        "竞品分析":[("finding","结论"),("evidence","依据")],
        "关键词":[("term","词组"),("关键词","词组"),("zh","中文"),("source","来源"),("active","采用")],
        "采集进度":[("source","来源"),("page","页码"),("status","状态"),("reason","原因")],
        "案例引用":[("text","借鉴点"),("scope","适用范围"),("status","状态")],
    }
    pairs = mappings.get(topic,[("text","当地语言"),("zh","中文"),("status","状态")])
    def human(k):
        item = display(k,value.get(k))
        if isinstance(item,str):
            return STATUS.get(item,SOURCES.get(item,item))
        return item
    return lines((label,human(k)) for k,label in pairs)


def log_time(value):
    if not isinstance(value, str):
        return value
    try:
        timestamp = datetime.fromisoformat(value)
    except ValueError:
        return value
    if timestamp.tzinfo is not None:
        timestamp = timestamp.astimezone(SHANGHAI_TIME)
    return timestamp.replace(tzinfo=None, microsecond=0)


def revision_note(row):
    ref = str(row.get("reference",""))
    topic,_,field = ref.partition(":")
    if topic=="阶段":
        title = next((g for g,s in STAGE_KEYS.items() if s==field),"阶段")
        subject = title+"确认状态"
    elif topic=="项目信息":
        subject = PROJECT.get(field,{"flow":"当前步骤","paused":"暂停状态","pauseSource":"暂停来源","batch":"采集批次",
                                     "queries":"检索词","queryPolicy":"检索方式"}.get(field,"项目信息"))
    else:
        subject = topic
    before,after = row.get("before"),row.get("after")
    if topic=="项目信息" and field in ("batch","queries"):
        def project_summary(value):
            if field=="batch":
                return "已建批次" if value else None
            data = parse_object(value)
            return lines([("当地",data.get("query")),("美国站",data.get("englishQuery"))])
        before,after = project_summary(before),project_summary(after)
    elif topic=="关键字段待确认" or topic=="关键字段确认":
        def changes(value):
            if not isinstance(value,dict):
                return value
            return lines((PROJECT.get(k,k),f"{v.get('before')} → {v.get('after')}") for k,v in value.items() if isinstance(v,dict))
        before,after = changes(before),changes(after)
    else:
        before,after = describe(before,field if field=="flow" else topic),describe(after,field if field=="flow" else topic)
    def readable(value):
        if isinstance(value,bool):
            if field=="paused":
                return "已暂停" if value else "继续运行"
            return "已确认" if value else "未确认"
        if isinstance(value,str):
            return SOURCES.get(value,{"category-v2":"按末级类目检索"}.get(value,value))
        return value
    return {"类型":"版本记录","事项":subject,"状态或版本":f"第 {row.get('version','')} 版","时间":log_time(row.get("time")),
            "修改前":readable(before),"结果或修改后":readable(after),"原因、覆盖或借鉴点":row.get("feedback"),"来源":row.get("source")}


def make_record(group,raw,state,version=LAYOUT_VERSION):
    legacy = layout_views(version)[0] is LEGACY_VIEWS
    key = str(raw.get("id",""))
    rec = Record(group,key,{}, {})
    v = rec.values
    def field(label,*keys):
        bind(rec,raw,label,*keys)
    if group=="项目信息":
        v["资料项"] = (PRODUCT_FIELDS if version in BILINGUAL_PRODUCT_LAYOUTS else PROJECT)[key]
        rec.fields["内容"] = key
        v["内容"] = display(key,state["project"].get(key))
    elif group=="本品资料":
        for label,k in [("资料项","field"),("内容","value"),("来源","source"),("依据或补充说明","evidence"),("确认状态","confirmed")]:
            field(label,k)
    elif group=="核价记录" and not legacy:
        v.update({"类型":"采集核价","事项":raw.get("标题") or "官网报价核对","时间":log_time(raw.get("采集时间")),
                  "状态或版本":raw.get("状态"),"来源":raw.get("链接"),
                  "结果或修改后":evidence_line((k,raw.get(k)) for k in ("折后价","币种","蓝鲸同步售价","原因","价格依据"))})
    elif group=="核价记录":
        v.update({"类型":"排除记录","商品或主题":raw.get("标题"),"平台":"蓝鲸 / 购物官网","折后价":raw.get("折后价"),"蓝鲸同步售价":raw.get("蓝鲸同步售价"),
                  "币种":raw.get("币种"),"依据与差异":lines([("结果",raw.get("状态")),("商品页价格依据",raw.get("价格依据"))]),"来源链接":raw.get("链接")})
    elif group=="评论原文" and not legacy:
        theme = raw.get("kind")=="reviewTheme"
        v["类型"] = "评论主题" if theme else "评论原文"
        for label,key,alternate in [("商品","标题","title"),("平台","平台","platform"),("页码","页码","page"),
                                    ("来源链接","链接","url"),("主题","theme","主题"),("评价倾向","sentiment","情感")]:
            field(label,key,alternate)
        if theme:
            field("分析结论","finding","结论")
            if version in (*EIGHT_VERSIONS,LAST_SEVEN_VERSION,PREVIOUS_SEVEN_VERSION):
                field("评论原文","excerpt")
            sample = f"{raw['sampleCount']} / {raw['sampleTotal']} 条实际采样评论" if raw.get("sampleCount") is not None and raw.get("sampleTotal") is not None else ""
            v["样本与适用范围"] = evidence_line([("提及数",sample),("维度",raw.get("dimension")),("场景",raw.get("scene")),("边界",raw.get("boundary"))])
            field("判断依据","evidence","依据")
        else:
            field("评论原文","评论原文","text")
            field("判断依据","证据位置","evidence")
    elif group in LEGACY_GROUPS[RESEARCH]:
        v["类型"] = group
        if group!="竞品分析":
            field("商品或主题","标题","title")
            field("平台","平台","platform")
            field("来源链接","链接","url","证据位置")
        if group in ("蓝鲸候选","官网竞品"):
            field("折后价","折后价")
            if group=="蓝鲸候选":
                field("蓝鲸同步售价","蓝鲸同步售价")
            field("币种","币种","currency")
            field("要点、评论或分析" if legacy else "页面要点","页面要点")
            field("详细描述","详细描述")
            if group=="蓝鲸候选":
                v["销量与周期"] = lines((k,raw.get(k)) for k in ("销量来源","7天销量","30天销量","60天销量","90天销量","总销量","评论数","官网销量原文","销量原文","销量周期"))
            else:
                field("销量与周期","销量原文")
            if legacy:
                v["依据与差异"] = lines((k,raw.get(k)) for k in LISTING_EVIDENCE)
            else:
                field("竞品规格或表现","商品参数")
                v["判断依据"] = listing_evidence(raw)
        elif group=="评论原文":
            field("要点、评论或分析","评论原文","text")
            field("依据与差异","证据位置")
        elif group=="竞品分析" and legacy:
            field("商品或主题","topic","主题")
            field("要点、评论或分析","finding","结论")
            field("依据与差异","evidence","依据")
        elif group=="竞品分析":
            v["类型"] = "参数对照" if raw.get("kind")=="comparison" else "调研结论"
            v["场景与评论印证"] = evidence_line([("场景",raw.get("scene")),("评论印证",raw.get("vocEvidence")),("边界",raw.get("boundary"))])
            for label,k,alternate in [
                ("对比维度","dimension","topic"),("本品","ownValue","本品"),("竞品规格或表现","competitorValue","竞品"),
                ("价格层级","priceBand","价格层级"),("商品或主题","competitor","主题"),("折后价","price","折后价"),
                ("币种","currency","币种"),("性能或场景影响","impact","影响"),("优势、差距及取舍","finding","结论"),
                ("待补问题","question","问题"),("判断依据","evidence","依据"),("来源链接","url","链接")]:
                field(label,k,alternate)
            if version in DIMENSION_LAYOUTS:
                price, currency = v["折后价"], v["币种"]
                v["折后价"] = " ".join(str(part) for part in (price,currency) if part is not None and part!="") or None
                field("平台","platform","平台")
    elif group=="卖点提取":
        if version in (LAST_SEVEN_VERSION,*EIGHT_VERSIONS):
            for label,k in SELLING_MAP.items():
                if k in ("proof","keywords","evidenceType","questionSource"):
                    v[label] = display(k,raw.get(k))
                else:
                    field(label,k)
        for label,k in [("排序","rank"),("候选卖点","point"),("解决方案" if version in (LAST_SEVEN_VERSION,*EIGHT_VERSIONS) else "本品参数或功能","feature"),("买家收益","benefit"),
                        ("适用场景","scenario"),("目标买家或问题","buyer"),("购买优先级","priority"),("证据","evidence"),
                        ("取舍理由","reason"),("状态","status"),("是否采用","active")]:
            field(label,k)
    elif group in LEGACY_GROUPS[COPY]:
        v["内容类型"] = group
        if group=="关键词":
            if version in (LAST_SEVEN_VERSION,*EIGHT_VERSIONS) and (raw.get("term") or not raw.get("关键词")):
                for label,k in KEYWORD_PLAN.items():
                    field(label,k)
            if version in TITLE_KEYWORD_LAYOUTS and v.get("词层")=="后台补充":
                v["词层"] = "补充词"
            field("当地语言内容","term","关键词")
            field("关键词","term","关键词")
            field("主意图","intent")
            field("次要意图","intentSecondary")
            field("本品适用性","fit")
            field("适用依据","reason")
            field("原始证据","evidence","原始证据")
            field("证据链接","证据位置","url")
            field("输入词","输入词")
            v["记录类型"] = "原始联想" if raw.get("关键词") and not raw.get("term") else "提取关键词"
            field("来源","source","来源")
            field("是否采用","active")
        else:
            field("当地语言内容","text")
        field("中文对照","zh")
        v["确认状态"] = stage_status(state,group,key)
        if version in SEVEN_VERSIONS and group=="关键词" and raw.get("关键词") and not raw.get("term"):
            v["确认状态"] = None
    elif group=="采集进度":
        cursor = parse_object(raw.get("cursor"))
        is_page = raw.get("kind")=="page"
        is_paused = not is_page and state["project"].get("paused") and raw.get("source")==state["project"].get("pauseSource") and raw.get("batch")==state["project"].get("batch")
        resume = ""
        if not is_page and cursor.get("page") and isinstance(cursor.get("offset",0),int) and raw.get("status") not in ("skipped","done"):
            resume = f"续跑位置：第 {cursor['page']} 页第 {cursor.get('offset',0)+1} 件"
        status = "已保存" if is_page else "已暂停" if is_paused else STATUS.get(raw.get("status"),raw.get("status"))
        v.update({"类型":"已存批次" if is_page else "来源进度","事项":SOURCES.get(raw.get("source"),raw.get("source")),"状态或版本":status,
                  "页码":parse_object(raw.get("coverage")).get("page",raw.get("page")),"结果或修改后":"\n".join(filter(None,[resume,coverage(raw.get("coverage"))])),
                  "原因、覆盖或借鉴点":raw.get("reason")})
    elif group=="项目状态":
        project = state["project"]
        v.update({"类型":"项目状态","事项":"当前步骤","状态或版本":"已暂停" if project.get("paused") else FLOWS.get(project.get("flow"),project.get("flow")),
                  "结果或修改后":FLOWS.get(project.get("flow"),project.get("flow")),"来源":SOURCES.get(project.get("pauseSource")) if project.get("paused") else None})
    elif group=="版本记录":
        v.update(revision_note(raw))
    elif group=="案例引用":
        version = raw.get("version")
        ordinal = next((r["version"] for r in state["sheets"]["版本记录"]
                        if version and r["reference"].partition(":")[0] in ("标题","五点","详细描述")
                        and isinstance(r.get("after"),dict) and r["after"].get("version")==version),None) if version else None
        v.update({"类型":"品类写作规则" if raw.get("kind")=="categoryRule" else "案例引用","事项":raw.get("title") or next((g for g,s in STAGE_KEYS.items() if s==raw.get("stage")),"案例归档"),
                  "状态或版本":raw.get("status") or (f"第 {ordinal} 版" if ordinal else None),
                  "来源":raw.get("source") or raw.get("caseId") or raw.get("title")})
        field("结果或修改后","text")
        field("原因、覆盖或借鉴点","scope")
    if not legacy and v.get("判断依据"):
        v["判断依据"] = compact(v["判断依据"])
    if "batch" in raw and group!="版本记录":
        v["批次"] = "当前批次" if raw["batch"]==state["project"].get("batch") else "历史批次"
    return rec


def listing_key(group,row):
    """Match a seller offer before a catalog URL. Keep variant-specific links distinct."""
    identity = str(row.get("商品身份") or row.get("productIdentity") or "").lower()
    if re.fullmatch(r"mercado:(offer|catalog):ml[bm]\d+|amazon:asin:[a-z0-9]{10}",identity):
        return identity
    product = str(row.get("商品ID") or row.get("productId") or row.get("ASIN") or "").upper().replace("-","")
    raw_url = str(row.get("链接") or row.get("url") or "")
    try:
        url = urlsplit(raw_url)
        domain = (url.hostname or "").lower()
    except ValueError:
        return (group,str(row["id"]))
    if re.search(r"(^|\.)(mercadolivre\.com\.br|mercadolibre\.com\.mx)$",domain):
        query = parse_qs(url.query)
        filters = " ".join(query.get("pdp_filters",[]))
        scoped = re.search(r"(?:^|[|,;\s])item_id\s*:\s*(ML[BM]-?\d+)(?![a-z0-9])",filters,re.I)
        offers = ([scoped[1]] if scoped else []) + [v for k in ("item_id","itemId","wid") for v in query.get(k,[])]
        offers.extend(parse_qs(url.fragment).get("wid",[]))
        for offer in offers:
            if re.fullmatch(r"ML[BM]-?\d+",offer,re.I):
                return "mercado:offer:"+offer.replace("-","").lower()
        catalog = re.search(r"/p/(ML[BM]-?\d+)(?:/|$)",url.path,re.I)
        offer = re.search(r"/(ML[BM]-?\d+)(?=[/_-]|$)",url.path,re.I)
        if catalog or offer:
            return ("mercado:catalog:" if catalog else "mercado:offer:")+(catalog or offer)[1].replace("-","").lower()
    if domain in ("www.amazon.com","amazon.com"):
        asin = re.search(r"/(?:dp|gp/product|gp/aw/d)/([A-Z0-9]{10})(?:/|$)",url.path,re.I)
        if asin:
            return "amazon:asin:"+asin[1].lower()
    if re.fullmatch(r"ML[BM]\d+",product):
        return "mercado:offer:"+product.lower()
    if re.fullmatch(r"[A-Z0-9]{10}",product) and ("amazon" in str(row.get("平台") or row.get("platform") or "").lower() or row.get("ASIN")):
        return "amazon:asin:"+product.lower()
    if domain:
        return ("url",domain,url.path.rstrip("/"),url.query)
    return (group,str(row["id"]))


def from_library(row):
    if row.get("collector"):
        return row["collector"]=="library"
    return row.get("来源")=="品类案例库" or bool(row.get("案例ID"))


def selected_listings(state,version=LAYOUT_VERSION):
    by_product = {}
    current_batch = state["project"].get("batch")
    marks = [row for row in state["sheets"].get("采集进度",[]) if row.get("source")=="mercado"]
    attempts = {row.get("batch"):row.get("attempt") or "" for row in marks if not row.get("kind")}
    rejected = set()
    for mark in marks:
        if (mark.get("attempt") or "")!=attempts.get(mark.get("batch"),""):
            continue
        coverage = mark.get("coverage") or {}
        if isinstance(coverage,str):
            try:
                coverage = json.loads(coverage)
            except ValueError:
                continue
        if not isinstance(coverage,dict):
            continue
        rejected.update((mark.get("batch"),item) for item in coverage.get("rejectedBlueIds",[]))
    for group in GROUPS[SELECTED]:
        for row in state["sheets"][group]:
            if group=="蓝鲸候选" and (row.get("batch"),row.get("商品ID")) in rejected:
                continue
            by_product.setdefault(listing_key(group,row),[]).append((group,row))
    for entries in by_product.values():
        entries.sort(key=lambda item: (item[1].get("batch")==current_batch,item[0]=="官网竞品",
                     version in LIBRARY_STATUS_LAYOUTS and not from_library(item[1]),str(item[1].get("采集时间") or ""),
                     str(item[1]["id"]) if version in LIBRARY_STATUS_LAYOUTS else ""),reverse=True)
    def amazon_last(key):
        primary = by_product[key][0][1]
        return bool(is_amazon_listing(primary, key, primary.get("平台")))

    keys = sorted(by_product, key=amazon_last) if version in BILINGUAL_PRODUCT_LAYOUTS else by_product
    for key in keys:
        yield by_product[key]


def selection_text(value):
    text = plain(value)
    if isinstance(text,str) and len(text.encode("utf-16-le"))>CELL_LIMIT*2:
        return parts(text)[0][:-18] + "…（完整原文见商品页）"
    return text


AMAZON_DESCRIPTION = "不适用（Amazon 不采集详细描述）"
MISSING_ORIGINAL = "未采到原文"
COMPARISON_CONTENT = {"原标题（中文）":"标题（中文）","页面要点":"五点描述","页面要点（中文）":"五点描述（中文）",
                      "详细描述":"详细描述","详细描述（中文）":"详细描述（中文）"}


def is_amazon_listing(row,identity,platform):
    platform = str(row.get("platform") or platform or "").casefold()
    return ("amazon" in platform or "亚马逊" in platform or row.get("ASIN") or row.get("collector")=="amazon"
            or isinstance(identity,str) and identity.startswith("amazon:asin:"))


def has_listing_text(value):
    if isinstance(value,list):
        return any(isinstance(line,str) and line.strip() for line in value)
    return isinstance(value,str) and bool(value.strip())


# Unicode 17 Script=Han, matching the Node translator without an extra Python dependency.
HAN_TEXT = re.compile(
    r"[\u2E80-\u2E99\u2E9B-\u2EF3\u2F00-\u2FD5\u3005\u3007\u3021-\u3029\u3038-\u303B"
    r"\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFA6D\uFA70-\uFAD9\U00016FE2-\U00016FE3\U00016FF0-\U00016FF6"
    r"\U00020000-\U0002A6DF\U0002A700-\U0002B81D\U0002B820-\U0002CEAD\U0002CEB0-\U0002EBE0"
    r"\U0002EBF0-\U0002EE5D\U0002F800-\U0002FA1D\U00030000-\U0003134A\U00031350-\U00033479]"
)


def valid_listing_translation(original, translation):
    if not isinstance(translation,dict) or translation.get("source")!=original:
        return False
    text = translation.get("text")
    if isinstance(original,list):
        return (bool(original) and isinstance(text,list) and len(text)==len(original)
                and all(isinstance(line,str) and HAN_TEXT.search(line) for line in text))
    return has_listing_text(original) and isinstance(text,str) and bool(HAN_TEXT.search(text))


def selected_record(entries,state,convert=selection_text,version=LAYOUT_VERSION):
    group,primary = entries[0]
    rec = Record(group,str(primary["id"]),{}, {})
    rows = [row for _,row in entries if row.get("batch")==primary.get("batch")]
    price_row = next((row for row in rows if row.get("折后价") is not None and
                      (row.get("价格核对状态")=="已核实" or row is primary and group=="官网竞品"
                       and not row.get("价格核对状态"))),{})
    for label,key in [("标题","标题"),("五点描述","页面要点"),("详细描述","详细描述"),
                      ("平台","平台"),("来源链接","链接")]:
        row = next((row for row in rows if (has_listing_text(row.get(key)) if version in LISTING_CONTENT_LAYOUTS else row.get(key))),{})
        value = row.get(key)
        rec.fields[label] = key
        rec.values[label] = convert(value) or "未采到"
        if label in ("标题","五点描述","详细描述"):
            if version in LISTING_CONTENT_LAYOUTS:
                # A second capture can supply the translation only for the exact original.
                translations = ((item.get("中文译文") or {}).get(key) for item in rows if item.get(key)==value)
                translated = next((item["text"] for item in translations if valid_listing_translation(value,item)),None)
                rec.values[label] = convert(value) or MISSING_ORIGINAL
                rec.values[label+"（中文）"] = (convert(translated) or "待翻译") if value else MISSING_ORIGINAL
            else:
                translation = (row.get("中文译文") or {}).get(key,{})
                translated = translation.get("text") if value and translation.get("source")==value else None
                rec.values[label+"（中文）"] = convert(translated)
    if version in DIMENSION_LAYOUTS and is_amazon_listing(primary,listing_key(group,primary),rec.values.get("平台")):
        for label in ("详细描述","详细描述（中文）"):
            rec.fields.pop(label,None)
            rec.values[label] = AMAZON_DESCRIPTION if version in LISTING_CONTENT_LAYOUTS else None
    rec.values.update({"价格":price_row.get("折后价","未核实"),"币种":price_row.get("币种"),
                       "价格依据":compact(price_evidence(price_row)) or "未采到"})
    if "batch" in primary:
        rec.values["批次"] = "当前批次" if primary["batch"]==state["project"].get("batch") else "历史批次"
    return rec


def archive_receipts(state):
    project = state["project"]
    refs = {}
    products_by_case = {}
    for row in sorted(state["sheets"].get("案例引用",[]),key=lambda row:row.get("time") or ""):
        if (row.get("kind") not in ("competitor",None) or not row.get("caseId")
                or row.get("status") not in ("已入库","自动入库","库内已有","已从品类库移除")):
            continue
        if row.get("market") and str(row["market"]).upper()!=str(project.get("market")).upper():
            continue
        if row.get("categoryId") and row["categoryId"]!=project.get("categoryId"):
            continue
        case = row["caseId"].casefold()
        keys = products_by_case.setdefault(case, {case})
        keys.update(alias.casefold() for alias in row.get("aliases", []))
        if row.get("platform") and row.get("productId"):
            keys.add((row["platform"]+":"+row["productId"]).casefold())
        for key in keys:
            refs[key] = row["status"]
    return refs


def listing_archive_status(entries,receipts):
    group,row = entries[0]
    identity = listing_key(group,row)
    if isinstance(identity,str):
        platform = "amazon-us" if identity.startswith("amazon:") else "mercadolibre"
        case_id = platform+":"+identity.rsplit(":",1)[-1]
        status = receipts.get(case_id)
        if status=="已从品类库移除":
            return status
        if status:
            return "已入库"
    if any(item.get("collector")=="library" for _,item in entries):
        return "已入库"
    return "待补官网详情" if group=="蓝鲸候选" else "待入库"


def comparison_content(state,version):
    by_product = {}
    for entries in selected_listings(state,version):
        group,primary = entries[0]
        identity = listing_key(group,primary)
        if not isinstance(identity,str):
            continue  # A display name, generic URL or row key cannot identify an offer.
        batches = {}
        for entry in entries:
            batches.setdefault(entry[1].get("batch"),[]).append(entry)
        for batch,items in batches.items():
            values = selected_record(items,state).values
            by_product[(batch,identity)] = {label:values[source] for label,source in COMPARISON_CONTENT.items()}
    return by_product


def research_snapshots(state):
    batch = state["project"].get("batch")
    attempts = {row["source"]:row.get("attempt") or "" for row in state["sheets"]["采集进度"]
                if row.get("batch")==batch and row.get("source") and row.get("kind")!="page"}
    current = lambda row: (not row.get("batch") or row["batch"]==batch) and not row.get("superseded") and (
        not row.get("collector") or (row.get("attempt") or "")==attempts.get(row["collector"],""))
    refs = archive_receipts(state)
    for entries in selected_listings(state,COPY_HISTORY_VERSION):
        entries = [(group,row) for group,row in entries if current(row) and
                   (group=="官网竞品" or row.get("匹配依据"))]
        if not entries:
            continue
        group,primary = entries[0]
        selected = selected_record(entries,state,plain,version=COPY_HISTORY_VERSION).values
        raw_id = str(primary.get("商品ID") or primary.get("ASIN") or "").upper().replace("-","")
        case_id = ("amazon-us:" if primary.get("平台")=="Amazon" else "mercadolibre:")+raw_id
        archive = refs.get(case_id.casefold())
        status = ("已入库" if archive!="已从品类库移除" and
                  (archive or primary.get("collector")=="library") else "待入库")
        if group=="蓝鲸候选" and status=="待入库":
            status = "待补官网详情"
        values = {"类型":"商品快照","商品或主题":selected["标题"],"原标题（中文）":selected.get("标题（中文）"),
                  "折后价":selected["价格"],"币种":selected.get("币种"),"判断依据":selected.get("价格依据"),
                  "页面要点":selected["五点描述"],"页面要点（中文）":selected.get("五点描述（中文）"),
                  "详细描述":selected["详细描述"],"详细描述（中文）":selected.get("详细描述（中文）"),
                  "平台":selected["平台"],"来源链接":selected["来源链接"],"批次":selected.get("批次"),"入库状态":status}
        yield Record(group,str(primary["id"]),values,{})


COPY_POSITIONS = {"标题":"商品标题区","五点":"五点描述区","详细描述":"商品详情区"}
ARCHIVED_COPY = "历史文案"


def optimization_prompt(event, copy_changes, published_revision):
    before, after = event.get("before"), event.get("after")
    prompt = event.get("feedback")
    if not (isinstance(prompt,str) and prompt.strip() and isinstance(before,dict) and before.get("text")
            and isinstance(after,dict) and after.get("version") and after["version"]!=before.get("version")):
        return None
    source = event.get("source")
    # Keep feedback cells that an existing workbook already displayed.
    if copy_changes[event.get("version")]==1 and (source=="Codex CLI · 文案优化" or
            (source=="Codex CLI" and event.get("version",0)<=published_revision)):
        return prompt
    return None


def copy_records(state, group, layout):
    published_revision = state["revision"] if layout in PREVIOUS_PROMPT_LAYOUTS else state.get("publishedFeedbackRevision",-1)
    # Keep the current typed row intact for existing workflow/case consumers.
    # The transaction journal already holds complete before/after drafts.
    drafts = []
    active = {}
    copy_changes = Counter(event.get("version") for event in state["sheets"]["版本记录"]
                           if event.get("reference","").partition(":")[0] in COPY_POSITIONS
                           and isinstance(event.get("after"),dict))
    stage_ref = "阶段:" + STAGE_KEYS[group]

    def remember(key, raw, prompt=None):
        if not isinstance(raw,dict):
            return
        last = active.get(key)
        if last and all(last["raw"].get(k)==raw.get(k) for k in ("version","text","zh","points")):
            return
        draft = {"key":key,"raw":raw,"status":None,"number":len(drafts)+1,"prompt":prompt}
        drafts.append(draft)
        active[key] = draft

    for event in state["sheets"]["版本记录"]:
        ref = event.get("reference","")
        sheet,_,key = ref.partition(":")
        after = event.get("after")
        if sheet==group and key and key!="行顺序":
            remember(key,event.get("before"))
            if isinstance(after,dict):
                remember(key,after,optimization_prompt(event,copy_changes,published_revision))
                if event.get("source")=="外部 Excel":
                    active[key]["status"] = "待复核"
            else:
                active.pop(key,None)
        elif ref==stage_ref and isinstance(after,dict):
            for key,item in active.items():
                if not after.get("outputs") or f"{group}:{key}" in after["outputs"]:
                    item["status"] = STATUS.get(after.get("status"))

    live = {str(row["id"]):row for row in state["sheets"][group]}
    for key,row in live.items():
        remember(key,row)
    current = active.get("current") if "current" in live else next((draft for draft in reversed(drafts)
                    if draft["key"] in live and active.get(draft["key"]) is draft),None)
    for draft in reversed(drafts):
        key = draft["key"]
        is_live = key in live and active.get(key) is draft
        rec = make_record(group,live[key] if is_live else draft["raw"],state)
        number = draft["number"]
        rec.values.update({"位置":COPY_POSITIONS[group],"版本":f"V{number}" + ("（最新版）" if draft is current else ""),
                           "用户优化提示词":draft["prompt"]})
        if not is_live:
            rec.group,rec.key,rec.fields = ARCHIVED_COPY, f"{group}:{number}", {}
            rec.values["确认状态"] = draft["status"]
        # Older layouts need their original cell values to reconcile external edits.
        if layout in (CURRENT_COPY_VERSION,*LIBRARY_STATUS_LAYOUTS) and draft is not current:
            rec.values["确认状态"] = None
        yield rec


def records(state,sheet,version=LAYOUT_VERSION):
    views, groups = layout_views(version)
    legacy = views is LEGACY_VIEWS
    if version in COPY_HISTORY_LAYOUTS and sheet==COPY:
        for group in COPY_POSITIONS:
            yield from copy_records(state,group,version)
        return
    if sheet==SELECTED:
        receipts = archive_receipts(state) if version in LISTING_CONTENT_LAYOUTS else {}
        for entries in selected_listings(state,version):
            rec = selected_record(entries,state,version=version)
            if version in LISTING_CONTENT_LAYOUTS:
                primary = entries[0][1]
                status = listing_archive_status(entries,receipts)
                if version in LIBRARY_STATUS_LAYOUTS and from_library(primary):
                    status = state.get("libraryStatuses",{}).get(rec.key) or (
                        "已入库" if status=="待入库" else status)
                rec.values["入库状态"] = status
            yield rec
        return
    content = comparison_content(state,version) if version in LISTING_CONTENT_LAYOUTS and sheet==RESEARCH else None
    if version in SNAPSHOT_LAYOUTS and sheet==RESEARCH:
        yield from research_snapshots(state)
    for group in groups[sheet]:
        if group=="项目信息":
            rows = ([{"id":key} for key in PRODUCT_FIELDS] if version in BILINGUAL_PRODUCT_LAYOUTS else
                    [{"id":key} for key in PROJECT if key in state["project"]])
        elif group=="项目状态":
            rows = [{"id":"flow"}]
        elif group=="核价记录":
            excluded = {}
            for progress in state["sheets"]["采集进度"]:
                for q in parse_object(progress.get("coverage")).get("核价记录",[]):
                    if not isinstance(q,dict) or q.get("状态")!="排除":
                        continue
                    key = "/".join(str(x or "") for x in (progress.get("batch"),q.get("商品ID"),q.get("采集时间")))
                    excluded[key] = {**q,"id":key,"batch":progress.get("batch")}
            rows = excluded.values()
        else:
            rows = state["sheets"][group]
            if group==SELLING:
                def by_rank(row):
                    rank = row.get("rank")
                    return (row.get("batch")!=state["project"].get("batch"),rank if isinstance(rank,(int,float)) else float("inf"))
                rows = sorted(rows,key=by_rank)
        for row in rows:
            if version in EIGHT_VERSIONS and group==RAW_REVIEWS and ((sheet==REVIEWS)!=(row.get("kind")=="reviewTheme")):
                continue
            if not legacy and retired(group,row,version):
                continue
            rec = make_record(group,row,state,version)
            if content is not None:
                identity = listing_key(group,row)
                matched = content.get((row.get("batch"),identity))
                if matched is None:
                    matched = dict.fromkeys(COMPARISON_CONTENT,"未匹配到同批商品")
                    if is_amazon_listing(row,identity,row.get("平台")):
                        matched.update({"详细描述":AMAZON_DESCRIPTION,"详细描述（中文）":AMAZON_DESCRIPTION})
                rec.values.update(matched)
            yield rec


def parts(value):
    if not isinstance(value,str) or len(value.encode("utf-16-le"))<=CELL_LIMIT*2:
        return [value]
    # Split only where required by Excel's UTF-16 limit, on character boundaries.
    result = []
    start = units = 0
    for i,char in enumerate(value):
        size = 2 if ord(char)>65535 else 1
        if units+size>CELL_LIMIT:
            result.append(value[start:i])
            start,units = i,0
        units += size
    result.append(value[start:])
    return result


def set_literal(cell,value):
    cell.value = value
    if isinstance(value,str):
        cell.data_type = "s"
    elif isinstance(value,datetime):
        cell.number_format = EXCEL_TIME_FORMAT


def retired(group,row,version=LAYOUT_VERSION):
    if group=="关键词":
        return version in EIGHT_VERSIONS and row.get("superseded")
    return (group in ("竞品分析","评论原文") and row.get("superseded")) or (group==SELLING and row.get("retired"))


CHART_TITLE = "本批评论主题按评价倾向分布"


def render_review_chart(ws,state,column):
    # Literal series keep helpers out of the editable grid and survive insert/delete.
    def workbench_chart(chart):
        title = getattr(getattr(chart.title,"tx",None),"rich",None)
        return title and any(str(run.t).startswith(CHART_TITLE) for p in title.p for run in p.r)
    ws._charts[:] = [chart for chart in ws._charts if not workbench_chart(chart)]
    counts = Counter(str(row.get("sentiment") or row.get("情感") or "未标注")
                     for row in state["sheets"][RAW_REVIEWS] if row.get("kind")=="reviewTheme" and
                     not retired(RAW_REVIEWS,row) and row.get("batch")==state["project"].get("batch"))
    if not counts:
        return
    chart = PieChart()
    chart.title = f"{CHART_TITLE}（共 {sum(counts.values())} 条主题）"
    labels = [StrVal(idx=i,v=label) for i,label in enumerate(counts)]
    values = [NumVal(idx=i,v=n) for i,n in enumerate(counts.values())]
    chart.series = [Series(cat=AxDataSource(strLit=StrData(ptCount=len(labels),pt=labels)),
                           val=NumDataSource(numLit=NumData(ptCount=len(values),pt=values)))]
    chart.dataLabels = DataLabelList(showPercent=True,showVal=False,showCatName=False,showSerName=False,showLegendKey=False)
    chart.width,chart.height = 15,9
    ws.add_chart(chart,get_column_letter(column)+"2")


def render(wb,state,directory):
    state["productImageLayout"] = IMAGE_VERSION
    thumbnails = image_pool([wb[RESEARCH],wb[SELECTED]],state)
    for name,layout in VIEWS.items():
        ws = wb[name]
        # Discard old cell contents and formatting while preserving drawings/anchors.
        ws.delete_rows(1,ws.max_row)
        labels = [label for label,_ in layout]
        for i in range(1,len(labels)+1):
            ws.column_dimensions[get_column_letter(i)].hidden = False
        for i,label in enumerate([*labels,*INTERNAL],1):
            set_literal(ws.cell(1,i),label)
        for i in range(len(labels)+1,len(labels)+len(INTERNAL)+1):
            ws.column_dimensions[get_column_letter(i)].hidden = True
        rownum = 1
        image_rows = []
        blank_rows = set()
        previous_position = None
        for rec in records(state,name):
            if name==COPY:
                position = rec.values["位置"]
                if previous_position is not None and position!=previous_position:
                    rownum += 1
                    blank_rows.add(rownum)
                previous_position = position
            pieces = [parts(rec.values.get(label)) for label in labels]
            for n in range(max(map(len,pieces))):
                rownum += 1
                if name in (SELECTED,RESEARCH) and n==0:
                    image_rows.append((rownum,rec.group,rec.key))
                for col,values in enumerate(pieces,1):
                    if n<len(values):
                        set_literal(ws.cell(rownum,col),values[n])
                for col,value in enumerate((rec.group,rec.key,n),len(labels)+1):
                    set_literal(ws.cell(rownum,col),value)
        if name in (SELECTED,RESEARCH):
            render_images(ws,state,image_rows,directory,thumbnails,listing_key)
        elif name==REVIEWS:
            render_review_chart(ws,state,len(labels)+len(INTERNAL)+1)
        freeze = "D2" if name==RESEARCH else "A2"
        if ws.freeze_panes!=freeze:
            ws.freeze_panes = freeze
        ws.auto_filter.ref = f"A1:{get_column_letter(len(labels))}{rownum}"
        style_sheet(ws,widths={get_column_letter(i):width for i,(_,width) in enumerate(layout,1)},
                    preserve_row_heights=bool(ws._images),blank_rows=blank_rows)


def read_value(cell,fail):
    if cell.data_type in ("f","e"):
        fail(f"「{cell.parent.title}」{cell.coordinate} 含公式或错误，请填写结果值。")
    value = cell.value
    return value.isoformat() if hasattr(value,"isoformat") else value


def decoded(field,value,old,fail):
    if field in ("frontRequired","useST"):
        if isinstance(value,bool) or value is None: return value
        if value in ("是","否"): return value=="是"
        fail("必须前台和进入 ST 请填写「是」或「否」。")
    if field in ("rank","priority") and value is not None:
        if isinstance(value,bool) or not re.fullmatch(r"[1-9]\d*",str(value)) or (field=="priority" and int(value)>3):
            fail("排序请填写正整数，购买优先级请填写 1 至 3。")
        return int(value)
    if field in ("confirmed","active"):
        if isinstance(value,bool):
            return value
        if value is None:
            return None
        if value in ("已确认","确认","采用","是"):
            return True
        if value in ("待确认","不采用","否"):
            return False
        fail("确认状态请填写「已确认」或「待确认」，是否采用请填写「采用」或「不采用」。")
    if isinstance(old,list) or field=="页面要点":
        return str(value).splitlines() if value is not None else []
    return value


def edited_price(value, previous_currency, fail):
    if value is None:
        return None, None
    # Accept both displayed amount + ISO code and a pasted ISO code + amount.
    amount = r"[0-9]+(?:[.,][0-9]+)?"
    text = str(value).strip()
    match = re.fullmatch(rf"({amount})\s*([A-Za-z]{{3}})?",text)
    if match:
        number, currency = match.groups()
        currency = currency.upper() if currency else previous_currency
    else:
        match = re.fullmatch(rf"([A-Za-z]{{3}})\s*({amount})?",text)
        if not match:
            fail("「竞品分析」的折后价请填写金额和三位币种代码，例如 136.53 BRL。")
        currency, number = match.groups()
        currency = currency.upper()
    if number is None:
        return None, currency
    number = number.replace(",",".")
    return (float(number) if "." in number else int(number)), currency


def read(wb,state,fail,version=LAYOUT_VERSION):
    """Apply only cells the user actually edited to a copy of the typed data."""
    project = deepcopy(state["project"])
    sheets = {s:[] for s in state["sheets"]}
    views, groups = layout_views(version)
    legacy = views is LEGACY_VIEWS
    visible_selection = set()
    removed_selection = set()
    if version in EIGHT_VERSIONS:
        hidden_groups = set(sheets) - {group for values in groups.values() for group in values}
        for group in hidden_groups:
            sheets[group] = deepcopy(state["sheets"][group])
    for name,layout in views.items():
        ws = wb[name]
        labels = [label for label,_ in layout]
        headers = [c.value for c in ws[1]]
        expected = [*labels,*INTERNAL]
        if any(headers.count(label)!=1 for label in expected):
            fail(f"「{name}」缺少必要列或存在重复列。请保留原表头。")
        cols = {label:headers.index(label) for label in expected}
        old = {(r.group,r.key):r for r in records(state,name,version)}
        projected_snapshots = name==RESEARCH and version in SNAPSHOT_LAYOUTS
        backing_groups = [*groups[name], *GROUPS[SELECTED]] if projected_snapshots else groups[name]
        raw_rows = {g:{str(r["id"]):r for r in state["sheets"].get(g,[])} for g in backing_groups}
        grouped = OrderedDict()
        for idx,row in enumerate(ws.iter_rows(min_row=2),2):
            def val(k):
                value = read_value(row[cols[k]],fail)
                return log_time(value) if name == LOG and k == "时间" else value
            vals = [val(k) for k in labels]
            if any(c.value is not None and c.column-1 not in cols.values() for c in row):
                fail(f"「{name}」第 {idx} 行存在无法识别的数据列。")
            group,key,part = (val(k) for k in INTERNAL)
            if not any(v is not None for v in vals):
                if not group or (group,str(key)) not in old:
                    continue
                # A record with no mapped business fields can legitimately appear blank.
                if any(old[(group,str(key))].values.get(label) is not None for label in labels):
                    continue
            if group is None and key is None:
                if version in EIGHT_VERSIONS and name==SELECTED:
                    fail("请通过竞品采集添加新的商品，以保留来源与价格依据。")
                group = {RAW_REVIEWS:RAW_REVIEWS, REVIEWS:RAW_REVIEWS, RESEARCH:RESEARCH}.get(name) if version in EIGHT_VERSIONS else None
                if name==COPY and version in COPY_HISTORY_LAYOUTS:
                    group = vals[labels.index("内容类型")]
                group = group or {PRODUCT:"本品资料", KEYWORDS:"关键词", SELLING:"卖点提取"}.get(name,vals[1] if name==RESEARCH and version in SEVEN_VERSIONS else vals[0])
                if group not in groups[name] or name==LOG or group=="核价记录":
                    fail(f"「{name}」第 {idx} 行请填写有效内容类型。")
                key = uuid.uuid5(uuid.NAMESPACE_OID,json.dumps([name,idx,vals],ensure_ascii=False,default=str)).hex
                part = 0
            elif (group,str(key)) not in old:
                fail(f"「{name}」第 {idx} 行记录定位无效。新增请使用空行。")
            if not isinstance(part,int) or part<0:
                fail(f"「{name}」第 {idx} 行分段位置无效。")
            key=str(key)
            items = grouped.setdefault((group,key),{})
            if part in items:
                fail(f"「{name}」第 {idx} 行记录重复。新增请使用空行。")
            items[part] = vals
        if name==SELECTED:
            visible_selection = set(old)
            for entries in selected_listings(state,version):
                group,primary = entries[0]
                if (group,str(primary["id"])) not in grouped:
                    removed_selection.update((g,str(row["id"])) for g,row in entries)
        for group,key in old.keys()-grouped.keys():
            if group in (ARCHIVED_COPY,"项目状态","版本记录","采集进度","核价记录","项目信息") or (projected_snapshots and group in GROUPS[SELECTED]):
                fail(f"「{name}」的「{group}」由工作台维护，请保留整行。")
        for (group,key),entries in grouped.items():
            exists = (group,key) in old
            raw = deepcopy(raw_rows.get(group,{}).get(key,{"id":key}))
            if not exists and group in ("关键词","蓝鲸候选","官网竞品","评论原文","竞品分析","卖点提取"):
                raw["batch"] = project.get("batch")
            if not exists and name==REVIEWS and version in TITLE_KEYWORD_LAYOUTS:
                raw["kind"] = "reviewTheme"
            if not exists and group in ("标题","五点","详细描述") and (group,"current") not in grouped and not any(r["id"]=="current" for r in sheets[group]):
                raw["id"] = "current"
            rec = old[(group,key)] if exists else make_record(group,raw,state,version)
            for i,label in enumerate(labels):
                if name in (RESEARCH,SELECTED) and label=="主图":
                    continue  # Generated drawing or its availability message.
                pieces = [r[i] for n,r in sorted(entries.items()) if r[i] is not None]
                value = pieces[0] if len(pieces)==1 else "".join(map(str,pieces)) or None
                prev = rec.values.get(label)
                if value==prev or (value is None and prev=="") or (not exists and value is None):
                    continue
                if projected_snapshots and group in GROUPS[SELECTED] and label=="入库状态" and value=="已从库移除" and prev=="待入库":
                    continue  # Previously rendered removal status. The next save refreshes the view.
                if exists and label=="判断依据" and group in ("官网竞品","蓝鲸候选") and value==listing_evidence(raw_rows[group][key],verified=False):
                    continue
                field = rec.fields.get(label)
                if field is None:
                    if group==ARCHIVED_COPY:
                        fail(f"「{name}」的历史稿保留原文，请在标有「最新版」的行修改。")
                    if version in LISTING_CONTENT_LAYOUTS and name==RESEARCH and label in COMPARISON_CONTENT:
                        fail(f"「{name}」的「{label}」来自「{SELECTED}」。请在「{SELECTED}」核对商品原文。")
                    if projected_snapshots and group in GROUPS[SELECTED]:
                        fail(f"「{name}」的商品快照来自「{SELECTED}」。请恢复原值并在「{SELECTED}」修改。")
                    fail(f"「{name}」的「{label}」由工作台维护，请恢复原值。")
                target = project if group=="项目信息" else raw
                if version in DIMENSION_LAYOUTS and group==RESEARCH and label=="折后价":
                    currency_field = rec.fields["币种"]
                    target[field],target[currency_field] = edited_price(value,target.get(currency_field),fail)
                    continue
                target[field] = decoded(field,value,target.get(field),fail)
                if group==SELLING and field=="userQuestion":
                    raw["questionSource"] = "用户编辑"
            if group in sheets and not (projected_snapshots and group in GROUPS[SELECTED]):
                sheets[group].append(raw)
    if version in EIGHT_VERSIONS:
        # Raw comments and analyses share one typed stream; selected listings are a
        # many-source projection. Keep their original order and unprojected evidence.
        for group in (RAW_REVIEWS,*GROUPS[SELECTED]):
            edited = {str(row["id"]):row for row in sheets[group]}
            restored = []
            for prior in state["sheets"][group]:
                key = str(prior["id"])
                if key in edited:
                    restored.append(edited.pop(key))
                elif (group==RAW_REVIEWS and retired(group,prior)) or (group!=RAW_REVIEWS and
                        (group,key) not in visible_selection and (group,key) not in removed_selection):
                    restored.append(deepcopy(prior))
            sheets[group] = restored + list(edited.values())
    if not legacy:
        # Only rendered records participate in user edits. Restore retired analysis
        # at its former position so an untouched workbook round-trips identically.
        for group in (("竞品分析","关键词") if version in EIGHT_VERSIONS else ("竞品分析","评论原文")):
            original = state["sheets"][group]
            if not any(retired(group,row) for row in original):
                continue
            visible = iter(sheets[group])
            merged = [deepcopy(row) if retired(group,row) else next(visible,None) for row in original]
            sheets[group] = [row for row in merged if row is not None] + list(visible)
    if version in COPY_HISTORY_LAYOUTS:
        # The copy view is newest first; workbook sorting must not revise typed rows.
        for group in COPY_POSITIONS:
            edited = {row["id"]:row for row in sheets[group]}
            sheets[group] = [edited.pop(row["id"]) for row in state["sheets"][group] if row["id"] in edited] + list(edited.values())
    if SELLING in views:
        # Display order follows rank; it does not rewrite the underlying event order.
        edited = {row["id"]:row for row in sheets[SELLING]}
        restored = []
        for old_row in state["sheets"][SELLING]:
            if retired(SELLING,old_row):
                restored.append(deepcopy(old_row))
            elif old_row["id"] in edited:
                restored.append(edited.pop(old_row["id"]))
        sheets[SELLING] = restored + list(edited.values())
    return project,sheets
