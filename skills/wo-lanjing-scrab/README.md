# 蓝鲸候选与官网核价

工作台在 Ego Lite 的蓝鲸页面按市场、末级类目、销量、评论数和蓝鲸同步价筛选商品，再用紫鸟 CLI 打开巴西或墨西哥美客多买家页核价，回到蓝鲸导出。每批保存商品 ID、核价结果和页内断点。

[采集步骤](SKILL.md)说明如何提交批次及续跑。[筛选示例](references/decision-guide.md)给出精确价格带和蓝鲸输入范围。[核价示例](templates/example.tsv)展示两种价格的记录方式。

[采集器](scripts/collect.js)操作蓝鲸页面、核对官网并触发无图导出。[导出读取脚本](scripts/read-export.py)读取 XLSX。[工作台入口](../../lib/workbench-collection.js)返回 `rows`、`coverage`、`cursor`、`done` 和 `error`。单件缺少必要资料时，将原因写入本批进度，继续处理下一件。来源中断时保留传入游标。从项目根目录运行 `node --test test/workbench-collection.test.js` 可核对两个市场的筛选边界及断点。
