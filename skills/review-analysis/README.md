# 买家评论分析

工作台把买家原话逐条写入「评论原文」。在「评论分析」查看主题、评价倾向、分析结论、原文引用和主题分布饼图。

[采样规则](SKILL.md)列出美客多的评论数门槛及两站超过 15 条时的低星优先顺序。[评论归纳与复核](references/decision-guide.md)解释同一评论如何支持多个主题。[主题记录示例](templates/example.tsv)展示引用与分母。

[评论翻页脚本](scripts/collect.js)读取美客多评论，并调用[星级采样脚本](scripts/ranked-reviews.js)处理两站的大样本商品。[官网采集器](../../lib/workbench-collection.js)保存美客多分页原文和 Amazon 商品页可见原文。[竞品分析](../competitor-analysis/SKILL.md)调用[主题分析脚本](scripts/themes.js)，返回主题、正反体验和样本数，由工作流写表。从项目根目录运行 `node --test test/review-batches.test.js` 可核对分批保存和重试。
