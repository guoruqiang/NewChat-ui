import { fitImage, ns, OfficePackage, xml } from "./package"
import { parseReport, type Block, type Picture } from "./content"

const document = "word/document.xml"
const pageWidth = 9638

function style(id: string, size: number, color: string, bold = false, before = 0, outline?: number) {
  const base = id === "Normal" ? "" : '<w:basedOn w:val="Normal"/>'
  return `<w:style w:type="paragraph" ${id === "Normal" ? 'w:default="1"' : ""} w:styleId="${id}"><w:name w:val="${id}"/>${base}<w:qFormat/>
    <w:pPr>${bold ? "<w:keepNext/>" : ""}<w:spacing w:before="${before}" w:after="120" w:line="300" w:lineRule="auto"/>
    ${outline == null ? "" : `<w:outlineLvl w:val="${outline}"/>`}</w:pPr>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>${bold ? "<w:b/>" : ""}
    <w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`
}
const styles = [
  style("Normal", 22, "1E293B"), style("Heading1", 42, "12394D", true, 80, 0),
  style("Heading2", 28, "13655F", true, 150, 1), style("Source", 18, "526375", false, 80),
  style("TableBody", 20, "1E293B"), style("TableHead", 20, "FFFFFF", true),
].join("")

function paragraph(text: string, styleName = "Normal", item = false) {
  const num = item ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ""
  return `<w:p><w:pPr><w:pStyle w:val="${styleName}"/>${num}</w:pPr><w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`
}

function table(rows: string[][]) {
  const width = Math.floor(pageWidth / rows[0].length)
  const cols = rows[0].map(() => `<w:gridCol w:w="${width}"/>`).join("")
  const body = rows.map((row, n) => {
    const cells = row.map(value => {
      const fill = n === 0 ? "165559" : n % 2 ? "E9F3F1" : "F5F8FA"
      return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/></w:tcPr>${paragraph(value, n ? "TableBody" : "TableHead")}</w:tc>`
    }).join("")
    return "<w:tr>" + (n ? "" : "<w:trPr><w:tblHeader/></w:trPr>") + cells + "</w:tr>"
  }).join("")
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="fixed"/>
    <w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="30" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar>
    </w:tblPr><w:tblGrid>${cols}</w:tblGrid>${body}</w:tbl>`
}

function inlineImage(pkg: OfficePackage, image: Picture) {
  const { id, index } = pkg.image(image, document)
  const { cx, cy } = fitImage(image, 5000000, 2550000)
  const label = xml(image.label)
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">
    <wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${index}" name="Image ${index}" descr="${label}"/>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
    <pic:nvPicPr><pic:cNvPr id="${index}" name="Image ${index}" descr="${label}"/><pic:cNvPicPr/></pic:nvPicPr>
    <pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
    <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
    </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

function block(pkg: OfficePackage, b: Block) {
  switch (b.type) {
    case "heading": return paragraph(b.text, b.level === 1 ? "Heading1" : "Heading2")
    case "paragraph": return paragraph(b.text)
    case "source": return paragraph(b.text, "Source")
    case "item": return paragraph(b.text, "Normal", true)
    case "table": return table(b.rows)
    case "image": return inlineImage(pkg, b)
  }
}

export async function word(text: string) {
  const pages = parseReport(text)
  const pkg = new OfficePackage(document)
  pkg.link(document, "styles", "styles.xml")
  pkg.link(document, "numbering", "numbering.xml")
  pkg.part("word/styles.xml", "wordprocessingml.styles", `<w:styles xmlns:w="${ns.word}">${styles}</w:styles>`)
  pkg.part("word/numbering.xml", "wordprocessingml.numbering", `<w:numbering xmlns:w="${ns.word}">
    <w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/>
    <w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="300"/></w:pPr></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`)
  const body = pages.map(p => p.blocks.map(b => block(pkg, b)).join("")).join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
  pkg.part(document, "wordprocessingml.document.main", `<w:document xmlns:w="${ns.word}" xmlns:r="${ns.rel}" xmlns:a="${ns.drawing}"
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
    <w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>
    <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="540" w:footer="540" w:gutter="0"/></w:sectPr></w:body></w:document>`)
  return pkg.finish()
}
