# 产品资料输入

建档保存用户输入的文字和附件正文，供竞品分析与文案引用。规格冲突或同一资料涉及多个型号时，需核对本次销售的型号。

上传格式和长度限制见[建档步骤](SKILL.md)。[规格冲突示例](references/decision-guide.md)说明哪些资料需要追问。[事实字段示例](templates/example.tsv)展示核实规格后怎样记录来源。

[解析器](scripts/parser.js)接收文件名和二进制内容，返回 `ext`、`text` 和 `truncated`。[建档工作流](../wo-mercado-workbench/scripts/run.js)写入项目 Excel。从项目根目录运行 `node --test test/research.test.js` 可核对 DOCX、PDF 和错误文件。
