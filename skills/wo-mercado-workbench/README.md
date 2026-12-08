# 工作台业务导航

运行工作台见[启动说明](../../README.md)。从[业务入口](SKILL.md)按页面动作选择技能。第二步从竞品与评论中的买家任务入手，再到 [VOC 场景研究](../social-scenes/SKILL.md)核对差异化用法。要追查某个结果，先找到[保存它的工作表](references/decision-guide.md)，再按当时的批次、文案版本和引用查证。

工作台通过[工作流脚本](scripts/run.js)提交动作。在项目根目录运行 `node skills/wo-mercado-workbench/scripts/check-packages.js`，可核对项目总规范、README、各包入口和引用资料的本地链接，并检查完整技能包的参考与模板目录。

## 工作流与续跑

用户从网页提交操作。采集由独立的本地进程通过 [bridge.js](scripts/bridge.js) 执行并返回回执，确认与写作直接进入工作流。[run.js](scripts/run.js)读取项目 Excel、核对当前状态并调用对应技能。[case-actions.js](scripts/case-actions.js)处理入库、出库及复盘。

查看[操作顺序](SKILL.md#项目执行与续跑)、[断点及人工确认](references/execution-guide.md)和[阶段字段示例](templates/execution-example.tsv)。续跑时核对当前批次、来源和最后成功游标。
