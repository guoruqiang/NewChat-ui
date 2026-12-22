import { login } from "@/test/chat"
import { expect, test } from "vitest"
import JSZip from "jszip"
import { deck, png, report, sheet, title } from "@/test/office"
import { limits } from "@/runtime/tasks/state"
import { invalidCsv, invalidImage, largeError, parseCsv, parseReport, safeCsv } from "./content"
import { officeFile } from "./generate"
import { slides } from "./slides"

async function checkPackage(bytes: ArrayBuffer) {
  const pkg = await JSZip.loadAsync(bytes, { checkCRC32: true })
  const read = async (path: string) => {
    const raw = await pkg.file(path)!.async("string")
    const doc = new DOMParser().parseFromString(raw, "application/xml")
    expect(doc.querySelector("parsererror"), path).toBeNull()
    return doc
  }
  const types = await read("[Content_Types].xml")
  const included = Array.from(types.getElementsByTagName("Override"), node => node.getAttribute("PartName"))
  const files = Object.keys(pkg.files)
  expect(files).toContain("_rels/.rels")
  expect(files.join(" ")).not.toMatch(/macro|vbaProject|externalLinks|embeddings|activeX/i)
  for (const path of files) {
    if (path === "[Content_Types].xml") continue
    if (path.endsWith(".rels")) {
      const doc = await read(path)
      const origin = path.replace("_rels/", "").replace(/\.rels$/, "")
      const links = Array.from(doc.getElementsByTagName("Relationship"))
      const ids = new Set(links.map(l => l.getAttribute("Id")))
      expect(ids.size).toBe(links.length)
      for (const rel of links) {
        expect(rel.getAttribute("TargetMode")).toBeNull()
        const target = new URL(rel.getAttribute("Target")!, "https://local.test/" + origin)
        expect(target.origin).toBe("https://local.test")
        expect(files).toContain(target.pathname.slice(1))
      }
      if (origin) {
        const xml = await pkg.file(origin)!.async("string")
        for (const ref of xml.matchAll(/r:(?:id|embed)="([^"]+)"/g)) expect(ids.has(ref[1])).toBe(true)
      }
    } else if (path.endsWith(".xml")) {
      expect(included).toContain("/" + path)
      expect((await read(path)).documentElement.namespaceURI).toMatch(/^http:\/\/schemas.openxmlformats.org/)
    }
  }
  return { pkg, read }
}

test.each(["docx", "pptx", "xlsx"] as const)("%s 生成真实压缩包，内部关系、类型、文件名和 XML 有效", async format => {
  const file = await officeFile(format, format === "xlsx" ? sheet : format === "pptx" ? deck : report,
    format === "xlsx" ? "调查表.csv" : format === "pptx" ? "对比.slides.md" : "报告.md")
  expect(file.name).toBe(({ docx: "报告", pptx: "对比", xlsx: "调查表" })[format] + "." + format)
  expect(file.type).toMatch(/^application\/vnd.openxmlformats-officedocument/)
  const { pkg, read } = await checkPackage(await file.arrayBuffer())
  if (format === "xlsx") {
    const sheet1 = await read("xl/worksheets/sheet1.xml")
    const cell = (ref: string) => sheet1.querySelector(`c[r="${ref}"]`)!
    expect(cell("A1").textContent).toBe("名称 Name")
    expect(cell("B2").getAttribute("s")).toBe("2")
    expect(Number(cell("B2").textContent)).toBe(Date.UTC(2026, 11, 20) / 86400000 + 25569)
    expect(cell("B4").textContent).toBe("2026-02-29")
    expect(cell("C2").getAttribute("t")).toBe("n")
    expect(cell("C2").textContent).toBe("125.5")
    expect(cell("C3").textContent).toBe("-25")
    expect(cell("E2").textContent).toBe("")
    expect(cell("F2").textContent).toBe("0007")
    expect(cell("F3").getAttribute("t")).toBe("inlineStr")
    expect(cell("D3").textContent).toBe("text, comma\nline 2")
    expect(cell("D2").textContent).toBe('中文，English "copy"')
    expect(sheet1.getElementsByTagName("f")).toHaveLength(0)
    for (const address of ["D4", "B5", "C5", "D5", "E5", "F5"]) expect(cell(address).getAttribute("t")).toBe("inlineStr")
    expect(cell("D4").textContent).toContain("=HYPERLINK")
    expect(cell("D5").textContent).toBe("-3+5")
    return
  }
  const word = format === "docx"
  const media = await pkg.file((word ? "word" : "ppt") + "/media/image1.png")!.async("base64")
  expect(media).toBe(png)
  const first = await read(word ? "word/document.xml" : "ppt/slides/slide1.xml")
  expect(first.documentElement.textContent).toContain(title)
  const prefix = word ? "w:" : "a:"
  const docs = word ? [first] : await Promise.all(Object.keys(pkg.files).filter(k => /slides\/slide\d+\.xml$/.test(k)).map(read))
  const body = docs.map(d => d.documentElement.textContent).join()
  expect(body).toContain("来源：调研记录 (https://example.test/report)")
  expect(body).toContain("125.5")
  expect(body).toContain("2026-12-20")
  expect(docs.flatMap(d => [...d.getElementsByTagName(prefix + "tbl")])).toHaveLength(1)
  expect(docs.flatMap(d => [...d.getElementsByTagName(word ? "w:numPr" : "a:buChar")]).length).toBeGreaterThan(1)
  if (!word) {
    expect((await read("ppt/presentation.xml")).getElementsByTagName("p:sldId")).toHaveLength(slides(deck).length)
    expect(docs.length).toBeGreaterThan(1)
    expect(pkg.file("ppt/slideMasters/slideMaster1.xml")).toBeTruthy()
    expect(pkg.file("ppt/slideLayouts/slideLayout1.xml")).toBeTruthy()
  }
})

test("纯文本和图片只取本机数据，HTML、控制字符和外部图片不形成活动关系", async () => {
  const data = "# 中文\n</w:t><script>evil</script>\u0001\n![描述](https://example.test/no.png)\n[来源](https://example.test/s)\n---\n正文"
  const { pkg, read } = await checkPackage(await (await officeFile("docx", data, "空.txt")).arrayBuffer())
  expect(pkg.file(/media/)).toHaveLength(0)
  const doc = await read("word/document.xml")
  expect(doc.getElementsByTagName("script")).toHaveLength(0)
  expect(doc.documentElement.textContent).toContain("<script>evil</script>")
  expect(doc.getElementsByTagName("w:br")).toHaveLength(1)
  expect(() => parseReport("![bad](data:image/png;base64,QQ==)")).toThrow(invalidImage)
})

test("CSV 引号、空值、多行、公式和无损编辑稿保护", () => {
  expect(parseCsv('\uFEFFa,,b\r\n"x\ny","""",\r\n')).toEqual([["a", "", "b"], ["x\ny", '"', ""]])
  expect(() => parseCsv('费用,"未闭合')).toThrow(invalidCsv)
  expect(parseCsv(safeCsv(sheet))[4]).toEqual(["公式", "'=1+1", "'+cmd", "'-3+5", "'@A1", "'   =0"])
  expect(safeCsv('日期,金额\r\n2026-12-20,-25')).toBe('日期,金额\r\n2026-12-20,-25')
  expect(safeCsv('费用,"=1')).toBe("费用,\"'=1")
})

test("长列表和长表格续页，不丢失表头和尾项", () => {
  const outline = "# 汇总\n" + "明细\n".repeat(60) + "| 名称 | 编号 |\n|---|---|\n" +
    Array.from({ length: 52 }, (_, i) => "| Name | " + i + " |").join("\n")
  const result = slides(outline)
  expect(result.length).toBeGreaterThan(5)
  const items = result.flatMap(s => s.items)
  expect(items.every(item => item.y + item.h <= 493)).toBe(true)
  const rows = items.flatMap(i => i.block.type === "table" ? [i.block.rows] : [])
  expect(rows.every(part => part[0][0] === "名称")).toBe(true)
  expect(rows.at(-1)?.at(-1)).toEqual(["Name", "51"])
})

test("大小、行数、单元格和分页上限会中止导出，可继续下载编辑稿", async () => {
  const long = "x".repeat(limits.artifactBytes + 1)
  for (const format of ["docx", "pptx", "xlsx"] as const) {
    await expect(officeFile(format, long, "原稿.md")).rejects.toThrow(largeError)
  }
  expect(() => parseCsv("1".repeat(32768))).toThrow(largeError)
  expect(() => parseCsv(",".repeat(17000))).toThrow(largeError)
  expect(() => parseReport("段落\n---\n".repeat(251))).toThrow(largeError)
  expect(safeCsv("2026-12-20\n" + long)).toBe("2026-12-20\n" + long)
})

test("成果的 Office 导出在生成文件名和正文前脱敏", async () => {
  const { apiKey } = await login("sk-synthetic-office-key")
  const file = await officeFile("docx", "实测 " + apiKey, "报告-" + apiKey + ".md")
  const { read } = await checkPackage(await file.arrayBuffer())
  const body = (await read("word/document.xml")).documentElement.textContent
  expect(body).toContain("实测 [已隐藏]")
  expect(file.name).toBe("报告-[已隐藏].docx")
})

test("按字段脱敏 CSV 和 XLSX，保留其他列、原字节和公式保护", async () => {
  await login("sk-table-key")
  const csv = 'https://example.test/read?token=abc,42,已核对,=2+1\n"内容,带逗号",sk-table-key,尾列'
  expect(parseCsv(safeCsv(csv, "sk-table-key"))).toEqual([
    ["https://example.test/read?token=[已隐藏]", "42", "已核对", "'=2+1"],
    ["内容,带逗号", "[已隐藏]", "尾列"],
  ])
  const safe = 'https://example.test/read?year=2026,42,"已核对"\r\n'
  expect(safeCsv(safe)).toBe(safe)
  const file = await officeFile("xlsx", csv, "数据.csv")
  const { read } = await checkPackage(await file.arrayBuffer())
  const body = (await read("xl/worksheets/sheet1.xml")).documentElement.textContent
  expect(body).toContain("token=[已隐藏]")
  expect(body).toContain("42已核对")
  expect(body).toContain("尾列")
  expect(body).not.toMatch(/abc|sk-table-key/)
})

test.each(["docx", "pptx"] as const)("%s 组合 Markdown 后检查最终文字中的密钥", async format => {
  await login("sk-browser-test")
  const file = await officeFile(format, "# 报告\n样例 s**k**-browser-test 已核对", "试验.md")
  const { read } = await checkPackage(await file.arrayBuffer())
  const body = (await read(format === "docx" ? "word/document.xml" : "ppt/slides/slide1.xml")).documentElement.textContent
  expect(body).toContain("样例 [已隐藏] 已核对")
  expect(body).not.toContain("sk-browser-test")
})
