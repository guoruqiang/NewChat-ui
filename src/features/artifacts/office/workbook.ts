import { ns, OfficePackage, xml } from "./package"
import { numeric, parseCsv } from "./content"

const workbook = "xl/workbook.xml"
const styles = `<styleSheet xmlns="${ns.sheet}">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
  <fonts count="2"><font><sz val="11"/><color rgb="FF1E293B"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF165559"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

function col(index: number) {
  let label = ""
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label
  return label
}

function excelDate(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || value < "1900-01-01") return
  const date = new Date(value + "T00:00:00Z")
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) {
    // Excel 的 1900 日历在 3 月起包含一个额外序号。
    return date.getTime() / 86_400_000 + (value < "1900-03-01" ? 25568 : 25569)
  }
}

function cell(value: string, r: number, c: number) {
  const ref = col(c) + (r + 1)
  if (!value) return `<c r="${ref}" s="${r ? 0 : 1}"/>`
  const date = excelDate(value)
  if (date !== undefined) return `<c r="${ref}" s="2" t="n"><v>${date}</v></c>`
  if (numeric(value)) return `<c r="${ref}" s="${r ? 0 : 1}" t="n"><v>${value}</v></c>`
  // inlineStr 不构造公式、外部链接、DDE 或宏。转义保留的 OOXML 字符序列，防止文本被解码。
  const literal = xml(value.replace(/_x[\da-f]{4}_/gi, match => "_x005F_" + match.slice(1)))
  return `<c r="${ref}" s="${r ? 0 : 1}" t="inlineStr"><is><t xml:space="preserve">${literal}</t></is></c>`
}

export async function workbookFile(text: string) {
  const rows = parseCsv(text)
  const pkg = new OfficePackage(workbook)
  const id = pkg.link(workbook, "worksheet", "worksheets/sheet1.xml")
  pkg.link(workbook, "styles", "styles.xml")
  pkg.part(workbook, "spreadsheetml.sheet.main", `<workbook xmlns="${ns.sheet}" xmlns:r="${ns.rel}">
    <bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="${id}"/></sheets></workbook>`)
  pkg.part("xl/styles.xml", "spreadsheetml.styles", styles)
  const widths: number[] = []
  const data = rows.map((row, r) => {
    let lines = 1
    const cells = row.map((value, c) => {
      const length = value.replace(/[^\p{ASCII}]/gu, "xx").length
      widths[c] = Math.min(Math.max(widths[c] ?? 14, length + 4), 54)
      lines = Math.min(16, Math.max(lines, Math.ceil(length / 50), value.split("\n").length))
      return cell(value, r, c)
    })
    return `<row r="${r + 1}" ht="${(r ? 22 : 27) * lines}" customHeight="1">${cells.join("")}</row>`
  }).join("")
  const cols = widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join("")
  const range = "A1:" + col(widths.length - 1) + rows.length
  pkg.part("xl/worksheets/sheet1.xml", "spreadsheetml.worksheet", `<worksheet xmlns="${ns.sheet}">
    <dimension ref="${range}"/><sheetViews><sheetView workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
      <selection pane="bottomLeft" activeCell="A2" sqref="A2"/>
    </sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="18"/><cols>${cols}</cols><sheetData>${data}</sheetData>
    ${rows.length > 1 ? `<autoFilter ref="${range}"/>` : ""}</worksheet>`)
  return pkg.finish()
}
