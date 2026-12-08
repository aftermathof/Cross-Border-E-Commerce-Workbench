# 标题生成

第二步至少确认一个适用于标题的关键词后，工作台才生成标题。第三步可对当前稿提修改意见。每次保存生成或优化结果后，都要核对当地语标题、中文对照和词组释义。首次确认标题后，工作台开始提取候选卖点。已有候选时，返回第三步单独优化并确认标题会停留在标题页，第七步同步最新确认标题，第四步保留原候选、排序和勾选。[工作流入口](../wo-mercado-workbench/scripts/run.js) · [卖点提取](../selling-point-candidates/SKILL.md)

从项目根目录运行 `node skills/title-generation/scripts/validate.js` 可离线校验一稿。通过标准输入传入 JSON，`raw` 按模板填写，`material` 提供 `market`、`product`、`facts` 和 `keywords`。成功时标准输出返回双语标题、字符数和释义。失败时标准错误指出需要修正的长度、词组或覆盖字段。第二步点击确认生成时，工作台沿用已接受的规格，核对发布格式和引用后保存标题草稿。[写作方法](SKILL.md) · [取词示例](references/writing.md) · [输出字段](templates/output.json)
