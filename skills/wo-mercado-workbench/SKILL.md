---
name: wo-mercado-workbench
description: 按项目 Excel 的状态执行美客多巴西、墨西哥的本地调研、写作与案例入库，按需调用本机 Codex。
---

# 工作台业务入口

在新建页输入或点选首级类目，手填末级类目，再选择市场并填写当前购买规格的折后价。打开历史项目时先读项目 Excel，按当前批次和已确认的阶段接着做。[项目规则](../../AGENTS.md)规定商品身份、价格、证据和入库条件。

| 用户操作 | 执行环节 | 完成时去哪里核对 |
| --- | --- | --- |
| 填资料或上传报告 | [输入资料](../input-document/SKILL.md)解析文本，[工作流](../workflow/SKILL.md)建档 | 「产品信息」中的市场、类目、售价和资料来源 |
| 开始调研 | [案例库](../case-library/SKILL.md)先查同市场、同末级类目，再用[蓝鲸](../wo-lanjing-scrab/SKILL.md)和[站内调研](../keyword-research/SKILL.md)找竞品。蓝鲸补足 15 件有效商品，官网从末级品类销量榜前 20 名筛选最多 5 件，Amazon 美国站每批最多新采 5 个 ASIN | 「竞品选取」核对商品身份、币种、官网价和来源 |
| 查看差异、补资料 | [详情卖点](../product-highlights/SKILL.md)保留商品原文，[评论分析](../review-analysis/SKILL.md)整理买家原话，[竞品分析](../competitor-analysis/SKILL.md)按维度比较 | 「竞品分析」「评论原文」「评论分析」。回到第二步补充本品资料 |
| 确认关键词、核对标题 | [关键词](../keyword-research/SKILL.md)区分当地原词和组合词；[标题](../title-generation/SKILL.md)使用已确认的词 | 「关键词提取」及「生成链接内容」的标题最新版 |
| 选择卖点，确认五点和详情 | 首次确认标题后[提取候选卖点](../selling-point-candidates/SKILL.md)。已有候选时，单独改标题并确认会同步第七步，第四步保留原候选和勾选。用入选项撰写[五点描述](../five-point-writing/SKILL.md)，确认五点后写[详细描述](../detailed-description/SKILL.md) | 「卖点提取」及「生成链接内容」。按栏目查看版本、优化提示词和确认状态 |
| 归档与复盘 | 从品类库调入的商品在第二步直接显示「已入库」。本次独立采集的竞品可逐件确认入库或更新。第七步核对三栏定稿后确认本品入库。[案例库](../case-library/SKILL.md)保存商品页和复盘结果 | 在品类工作簿核对商品原文、「迭代方法论」和「写作规则」 |

[工作流](../workflow/SKILL.md)负责提交、暂停和续跑。[Excel 生成](../excel-generation/SKILL.md)维护工作簿布局，[前端界面](../frontend-ui-design/SKILL.md)维护操作入口和状态显示。

采集失败时从已保存批次重试，或由用户决定用已有结果继续。归档成功与复盘完成应分别核对。查看[续跑和归档记录](references/workflow.md)、[工作表索引](references/decision-guide.md)和[字段示例](templates/example.tsv)。
