# 竞品分析

调研证据保存后，[资料核对工作流](../workflow/run.js)调用竞品分析。先核对实际销售型号能否满足同一购买任务，再沿用现有维度行写双方配置、适合的买家及价差依据。间接参照写明适用范围。卖家能回答的本品缺项进入资料补充窗口。

| 资源 | 用途 |
| --- | --- |
| [流程](SKILL.md) | 定义比较顺序、本品事实边界和补充窗口 |
| [维度与判断示例](references/comparison.md) | 说明高低价、跨币种与信息不完整时如何表达 |
| [结果模板](templates/analysis.json) | 定义比较行、问题与证据索引 |
| [分析脚本](scripts/analyze.js) | 区分价格层级、校验引用、组织模型调用并输出 Excel 记录 |

从项目根目录运行 `node --test test/competitor-analysis.test.js`，核对高低价对照、资料缺项、买家引文以及卖家补充后的结果。

对已有快照可调用 `analyzeBook(book)` 重新分析，返回 `analysis`、`reviewThemes` 和 `missing`。只调整现有价格结论的阅读顺序时，用 `refreshPriceSummaries(book, report)` 从已保存的型号对照、使用条件和证据限制重建购买取舍摘要。两种调用都返回结果，由调用方决定是否写入项目工作簿。
