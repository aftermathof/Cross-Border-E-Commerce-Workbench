# 双语五点

第四步确认至少五个不同的候选卖点后，工作台用已确认标题、本品事实、所选候选和本批竞品要点生成五点。第五步显示双语草稿。每条对应一个候选及其版本，附支持该条的本品事实编号。用户可提修改意见，确认当前版后才可生成详情。[候选卖点](../selling-point-candidates/SKILL.md) · [详细描述](../detailed-description/SKILL.md)

从项目根目录运行 `node skills/five-point-writing/scripts/validate.js`，通过标准输入传入 JSON。`raw.points` 按模板填写，`material` 提供目标市场 `market`、已确认事实 `facts` 和入选候选 `sellingCandidates`。校验器检查条数、每条长度、候选和本品事实编号，并检查双语正文中的括号、核验提醒和防误购话术。成功时输出双语正文及逐条明细，失败时按错误提示修改。候选不足五个时回第四步补选或补充方向。[写作方法](SKILL.md) · [选材示例](references/writing.md) · [输出字段](templates/output.json)
