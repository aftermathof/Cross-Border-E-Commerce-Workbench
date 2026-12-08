# Excel 生成

每件本品在 `projects/` 使用一本项目工作簿。十张可见工作表展示当前资料、调研证据、双语商品文案、生成图和对应的中文提示词，隐藏表保存批次、版本及来源。品类工作簿按市场和末级类目归档商品，与项目共用单元格样式。

| 操作 | 入口和结果 |
| --- | --- |
| 建档 | [项目工作簿接口](../../lib/project-workbook.js)的 `createProject(options)` 接收市场、末级类目、价格及本品资料，返回项目 ID、文件路径和版本 |
| 只读查看 | `readProject(file, {readOnly:true})` 返回含外部修改的预览。需要持久保存时，先保存并关闭 Excel，再用 `readProject(file)` 读回 |
| 写入批次或文案 | `commitProject(file, changes)` 接收读取时的 `expectedRevision`。采集批次可携带稳定的 `batchId`。确认本次保存成功后再继续下游步骤 |
| 核对外部修改 | 市场、类目或售价发生变化时先由用户确认。版本冲突后重新读取，按最新数据决定要提交的改动 |

[项目表模板](templates/project-layout.json)定义列顺序与基准宽度，[视图脚本](../../lib/project_views.py)负责显示与读回。[业务规则](SKILL.md)列出十张表的字段、图片与版本规则，[校对示例](references/workbook-views.md)说明可编辑位置和预期结果。

在项目根目录运行 `node --test test/workbook.test.js`，核对旧版迁移、用户手改、版本编号、批次重试、长文本和图片复用。
