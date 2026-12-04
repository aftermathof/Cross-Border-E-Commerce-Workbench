# 工作流与续跑

用户从网页提交操作。采集由独立的本地进程通过 [bridge.js](bridge.js) 执行并返回回执，确认与写作直接进入工作流。[run.js](run.js)读取项目 Excel、核对当前状态并调用对应技能。[case-actions.js](case-actions.js)处理入库、出库及复盘。

查看[操作顺序](SKILL.md)、[断点及人工确认](references/decision-guide.md)和[阶段字段示例](templates/example.tsv)。续跑时核对当前批次、来源和最后成功游标。
