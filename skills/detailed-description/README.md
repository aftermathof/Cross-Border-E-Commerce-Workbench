# 详细描述

第五步确认当前五点后，工作台读取标题、入选候选、本品事实以及本轮可用的美客多详情区原文。第六步先在输入框显示[中文稿](templates/chinese.json)。直接编辑或继续优化后，点「生成翻译」得到只读的当地语言稿。逐段检查已确认五点是否都得到解释，核对数量、单位和限制，再确认进入第七步「本品入库」。[写作方法](SKILL.md) · [段落示例](references/writing.md) · [输出字段](templates/output.json)

从项目根目录运行 `node skills/detailed-description/scripts/validate.js`，通过标准输入传入 JSON。`material.market` 填 `br` 或 `mx`，`raw.sections` 每项填写当地语言 `text` 和对应中文 `zh`。也可传入旧格式 `raw.text` 和 `raw.zh`，双方用空行分段。成功时输出按原顺序合并的双语纯文本。两边段落数不一致、正文含链接，或整篇明显使用另一站点语言时会返回错误。工作流另行核对规格和引用，保存通过校验的新版本。
