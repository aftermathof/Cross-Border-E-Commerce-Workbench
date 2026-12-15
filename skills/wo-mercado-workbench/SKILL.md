---
name: wo-mercado-workbench
description: 在美客多巴西、墨西哥工作台新建或续跑项目时，根据项目 Excel 的批次和阶段，选择调研、双语写作、逐图创作、入库或复盘入口。
---

# 工作台业务入口

先核对[项目规则](../../AGENTS.md)及当前批次和已确认版本。按动作读取下表所列入口。买家文案只用 [ELI5 的工作台段落](../eli5/SKILL.md#工作台买家文案)。

| 用户操作 | 执行环节 | 完成时去哪里核对 |
| --- | --- | --- |
| 填资料或上传报告 | [输入资料](../input-document/SKILL.md)解析文本，[工作流](#项目执行与续跑)建档 | 「产品信息」中的市场、类目、售价和资料来源 |
| 开始调研 | [案例库](../case-library/SKILL.md)先查同市场、同末级类目，再用[蓝鲸](../wo-lanjing-scrab/SKILL.md)和[站内调研](../keyword-research/SKILL.md)找竞品。蓝鲸补足 15 件有效商品，官网从末级品类销量榜前 20 名筛选最多 5 件，Amazon 美国站每批最多新采 5 个 ASIN | 「竞品选取」核对商品身份、币种、官网价和来源 |
| 找场景、核对差异、补资料 | 从[商品原文](../product-highlights/SKILL.md)和[买家评论](../review-analysis/SKILL.md)提炼任务，结合社媒原帖选择比较维度，按购买影响合并待补问题 | Excel「场景」回查竞品及社媒出处，「竞品分析」回查同场景的商品差异。「产品信息」与第二步显示同一组编号问题 |
| 确认关键词、核对标题 | [关键词](../keyword-research/SKILL.md)区分当地原词和组合词；[标题](../title-generation/SKILL.md)使用已确认的词 | 「关键词提取」及「生成链接内容」的标题最新版 |
| 选择卖点，确认五点和详情 | 首次确认标题后[提取候选卖点](../selling-point-candidates/SKILL.md)。已有候选时，单独改标题并确认会同步第七步，第四步保留原有选择。首次生成时有本品证据的候选全部勾选，可逐项取消。用入选项撰写[五点描述](../five-point-writing/SKILL.md)，确认五点后先写[详细描述中文稿](../detailed-description/SKILL.md)，按需直接修改或继续优化。点「生成翻译」后核对并确认当地语言稿 | 「卖点提取」及「生成链接内容」。按栏目查看版本、优化提示词和确认状态 |
| 归档与复盘 | 第二步竞品和第七步本品都可按标题、五点、详细描述分别确认入库，Amazon 参考案例仅有标题和五点。每次写入所选栏目；本品按本次入库原文复盘。[案例库](../case-library/SKILL.md)保存商品页和复盘结果 | 在品类工作簿核对商品原文和「迭代方法论」 |
| 生图 | 三栏确认后按[生图流程](../image-generation/SKILL.md)逐图处理。按用户确认的提示词直接出预览，由用户选图确认。参考图观察用[图片反推](../image-prompt-reverse/SKILL.md)的工作台模式 | 项目「生图」与品类库「图片」 |

## 项目执行与续跑

按项目和操作对象检查任务。采集子进程与网页共用模型并发额度。独立图位、入库与复盘按[工作流](references/workflow.md)分别跟踪。等待模型期间允许继续其他操作，提交同一工作簿时按版本核对。

调研时先读[场景研究](../social-scenes/SKILL.md)与[竞品比较](../competitor-analysis/SKILL.md)。按动作查[调研与资料确认](执行细则.md#调研与资料确认)、[从关键词到定稿](执行细则.md#从关键词到定稿)、[入库与续跑](执行细则.md#入库与续跑)或[断点及人工确认](references/execution-guide.md)。任务调度、建档及生成见[执行细则](执行细则.md)。

[工作簿](../excel-generation/SKILL.md)负责布局和版本，[前端](../frontend-ui-design/SKILL.md)负责交互。写入后核对目标工作簿、批次和版本，归档与复盘分别核实。

采集失败时从已保存批次重试，或由用户决定用已有结果继续。归档成功与复盘完成应分别核对。查看[续跑和归档记录](references/workflow.md)、[工作表索引](references/decision-guide.md)和[字段示例](templates/example.tsv)。
