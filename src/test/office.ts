export const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
export const title = "玉米 & 小麦 <Yield> · Field trial " + "三个方案的价格、周期和风险对比".repeat(4)
export const picture = "![苗圃 & field](data:image/png;base64," + png + ")"
export const report = [
  "# " + title,
  "## Findings 研究发现",
  "评估日期 2026-12-20。试验规模为 125.5，方案 C 的数据待补充。",
  "- 记录 A、B 和 C",
  "- Do not invent missing values.",
  "| 方案 | 费用 | 日期 |",
  "| --- | ---: | --- |",
  "| A | 125.5 | 2026-12-20 |",
  "| B | 150 | 2026-11-16 |",
  "| C | | |",
  picture,
  "来源：[调研记录](https://example.test/report) & 附件",
].join("\n")
export const deck = "# " + title + "\n- 结论 <approved>\n- Growth & revenue\n---\n" + report.replace(title, "预算与来源")
export const sheet = [
  "名称 Name,日期,数量,备注,空列,编号",
  'A,2026-12-20,125.5,"中文，English ""copy""",,0007',
  'B,2024-02-29,-25,"text, comma\nline 2",,12345678901234567',
  'C,2026-02-29,,"=HYPERLINK(""https://example.test"")",,',
  '公式,=1+1,+cmd,-3+5,@A1,   =0',
].join("\n")
