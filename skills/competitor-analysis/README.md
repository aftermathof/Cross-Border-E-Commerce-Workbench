# 竞品分析

调研证据保存后，[资料核对工作流](../wo-mercado-workbench/scripts/run.js)调用竞品分析。先核对实际销售型号能否满足同一购买任务，再沿用现有维度行写双方配置、适用条件和可核实的性能差异。间接参照写明适用范围。卖家能回答的本品缺项进入资料补充窗口。

| 资源 | 用途 |
| --- | --- |
| [流程](SKILL.md) | 定义比较顺序、本品事实边界和补充窗口 |
| [维度与判断示例](references/comparison.md) | 按使用任务选择参数，说明比较条件和证据缺口 |
| [结果模板](templates/analysis.json) | 定义比较行、问题与证据索引 |
| [分析脚本](scripts/analyze.js) | 核对使用场景、校验引用、组织模型调用并输出 Excel 记录 |

从项目根目录运行 `node --test test/competitor-analysis.test.js`，核对高低价对照、资料缺项、买家引文以及卖家补充后的结果。

对已有快照可调用 `analyzeBook(book)` 重新分析，返回参数对比 `analysis`、评论主题 `reviewThemes`、本品待补问题 `missing` 和缺少竞品场景证据的 `unresolved`。工作流将缺口保存到该批采集进度。旧调用入口 `refreshPriceSummaries(book, report)` 仍可刷新原有报告的引文，并移除历史售价比较行。
