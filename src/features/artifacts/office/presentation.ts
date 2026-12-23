import { fitImage, ns, OfficePackage, xml } from "./package"
import { slides, type Slide } from "./slides"

const presentation = "ppt/presentation.xml"
const xmlns = `xmlns:p="${ns.slides}" xmlns:a="${ns.drawing}" xmlns:r="${ns.rel}"`
const emu = (pt: number) => Math.round(pt * 12_700)
const rectangle = (x: number, y: number, w: number, h: number) =>
  `<a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/>`
const group = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
  <p:grpSpPr><a:xfrm>${rectangle(0, 0, 0, 0)}<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
const colors = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
const inherited = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>"
const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`
const palette = { dk1: "102C3E", lt1: "FFFFFF", dk2: "1E4757", lt2: "E8F1EF", accent1: "15695F", accent2: "23708C",
  accent3: "C88139", accent4: "914D5C", accent5: "739668", accent6: "526274", hlink: "205EAF", folHlink: "644299" }
const fonts = '<a:latin typeface="Calibri"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>'
const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
const theme = `<a:theme xmlns:a="${ns.drawing}" name="NewChat-ui"><a:themeElements>
  <a:clrScheme name="NewChat-ui">${Object.entries(palette).map(([key, value]) => `<a:${key}><a:srgbClr val="${value}"/></a:${key}>`).join("")}</a:clrScheme>
  <a:fontScheme name="NewChat-ui"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme>
  <a:fmtScheme name="NewChat-ui"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>
    <a:lnStyleLst>${[6350, 12700, 19050].map(w => `<a:ln w="${w}">${fill}<a:prstDash val="solid"/></a:ln>`).join("")}</a:lnStyleLst>
    <a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst>
  </a:fmtScheme></a:themeElements></a:theme>`

function run(value: string, size: number, color: string, bold = false) {
  return `<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${size * 100}" b="${bold ? 1 : 0}">${solid(color)}${fonts}</a:rPr><a:t>${xml(value)}</a:t></a:r>`
}

function textShape(id: number, content: string, y: number, height: number, size: number, color: string, bold = false, bullet = false) {
  const p = bullet ? '<a:pPr marL="294000" indent="-254000"><a:buChar char="•"/></a:pPr>' : '<a:pPr><a:buNone/></a:pPr>'
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm>${rectangle(46, y, 868, height)}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
    <p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/>
    <a:p>${p}${run(content, size, color, bold)}</a:p></p:txBody></p:sp>`
}

function table(id: number, rows: string[][], y: number, height: number) {
  const col = 868 / rows[0].length
  const body = rows.map((row, n) => {
    const h = 12 + 20 * Math.max(1, ...row.map(cell => Math.ceil(cell.replace(/[^\p{ASCII}]/gu, "xx").length * 9 / (860 / row.length - 12))))
    return `<a:tr h="${emu(h)}">${row.map(cell =>
      `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run(cell, 14, n ? palette.dk1 : palette.lt1, !n)}</a:p></a:txBody>
      <a:tcPr marL="76200" marR="76200" marT="25400" marB="25400" anchor="ctr">${solid(n ? n % 2 ? palette.lt2 : "F5F8FA" : palette.accent1)}</a:tcPr></a:tc>`).join("")}</a:tr>`
  }).join("")
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
    <p:xfrm>${rectangle(46, y, 868, height)}</p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
    <a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${rows[0].map(() => `<a:gridCol w="${emu(col)}"/>`).join("")}</a:tblGrid>
    ${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
}

function slide(pkg: OfficePackage, page: Slide, n: number, count: number) {
  const path = `ppt/slides/slide${n}.xml`
  pkg.link(path, "slideLayout", "../slideLayouts/slideLayout1.xml")
  const shapes = page.items.map(({ block, y, h }, i) => {
    const id = i + 4
    if (block.type === "table") return table(id, block.rows, y, h)
    if (block.type === "image") {
      const link = pkg.image(block, path)
      const { cx, cy } = fitImage(block, emu(868), emu(h))
      return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Image ${id}" descr="${xml(block.label)}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="${link.id}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="${Math.round((emu(960) - cx) / 2)}" y="${emu(y)}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
    }
    const heading = block.type === "heading"
    const source = block.type === "source"
    return textShape(id, block.text, y, h, heading ? 21 : source ? 13 : 18, heading ? palette.accent1 : source ? palette.accent6 : palette.dk2, heading, block.type === "item")
  })
  const title = page.title ? textShape(2, page.title, 27, page.titleHeight, page.titleSize, palette.dk1, true) : ""
  const label = textShape(3, `${n}   /   ${count}`, 505, 16, 11, palette.accent1, true)
  pkg.part(path, "presentationml.slide", `<p:sld ${xmlns}><p:cSld><p:spTree>${group}${title}${shapes.join("")}${label}</p:spTree></p:cSld>${inherited}</p:sld>`)
  return pkg.link(presentation, "slide", `slides/slide${n}.xml`)
}

export async function presentationFile(text: string) {
  const pages = slides(text)
  const pkg = new OfficePackage(presentation)
  const master = "ppt/slideMasters/slideMaster1.xml"
  const layout = "ppt/slideLayouts/slideLayout1.xml"
  const masterId = pkg.link(presentation, "slideMaster", "slideMasters/slideMaster1.xml")
  const layoutId = pkg.link(master, "slideLayout", "../slideLayouts/slideLayout1.xml")
  pkg.link(master, "theme", "../theme/theme1.xml")
  pkg.link(layout, "slideMaster", "../slideMasters/slideMaster1.xml")
  pkg.part("ppt/theme/theme1.xml", "theme", theme)
  pkg.part(master, "presentationml.slideMaster", `<p:sldMaster ${xmlns}><p:cSld>
    <p:bg><p:bgPr>${solid("FFFFFF")}<a:effectLst/></p:bgPr></p:bg><p:spTree>${group}</p:spTree></p:cSld>${colors}
    <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="${layoutId}"/></p:sldLayoutIdLst>
    <p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`)
  pkg.part(layout, "presentationml.slideLayout", `<p:sldLayout ${xmlns} type="blank" preserve="1">
    <p:cSld name="Blank"><p:spTree>${group}</p:spTree></p:cSld>${inherited}</p:sldLayout>`)
  const ids = pages.map((page, n) => `<p:sldId id="${256 + n}" r:id="${slide(pkg, page, n + 1, pages.length)}"/>`)
  pkg.part(presentation, "presentationml.presentation.main", `<p:presentation ${xmlns}>
    <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${masterId}"/></p:sldMasterIdLst>
    <p:sldIdLst>${ids.join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>
    <p:notesSz cx="6858000" cy="9144000"/></p:presentation>`)
  return pkg.finish()
}
