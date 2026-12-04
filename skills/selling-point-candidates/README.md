# 候选提取与五点交接

第三步确认标题时，工作台调用 `prepareSellingCandidates(book, ask)`，用当前项目的本品事实、竞品差异、评论主题和已确认标题提取候选。结果写入项目 Excel 的「卖点提取」，第四步显示可供选择的候选、证据和取舍理由。提取使用 Codex 的中等推理，单次最多等待 8 分钟。超时后可在第四步重试，已有调研资料可继续使用。[提取脚本](scripts/extract.js) · [证据映射规则](prompts/painpoint-mapping-prompt.md)

用户可在 Excel 修改候选表述和排序，也可在第四步勾选或补充方向。`selectedSellingCandidates(rows)` 按已保存的选择和顺序返回去重结果，至少五个不同候选才能确认。用户补充的方向或原证据不足的入选项须重新匹配已确认的本品事实，才可写成具体主张。

补充本品资料后可重新提取。输入变化后保留可核对的手改说法和历史版本。当地标题和提取依据均未改变时，只改中文措辞或生成新的标题版本会沿用原候选和用户勾选。确认第四步后，工作台从入选项中写 5–7 条双语五点，每条保留候选及来源。[选材规则](SKILL.md) · [选材示例](references/decision-guide.md) · [输出字段](templates/extraction.json) · [五点写作](../five-point-writing/SKILL.md)
