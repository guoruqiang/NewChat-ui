import JSZip from "jszip"

export function makePdf(...pages: string[]) {
  const chinese = pages.some((page) => /\p{Script=Han}/u.test(page))
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] >>`,
    chinese
      ? `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${4 + 2 * pages.length} 0 R] >>`
      : "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  for (const page of pages) {
    const glyphs = chinese ? `<${Buffer.from(page, "utf16le").swap16().toString("hex")}>` : `(${page})`
    const content = page ? `BT /F1 12 Tf 40 730 Td ${glyphs} Tj ET` : ""
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    )
  }

  if (chinese) {
    objects.push(
      "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>",
    )
  }
  let file = "%PDF-1.4\n"
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const [i, obj] of objects.entries()) {
    xref += `${String(file.length).padStart(10, "0")} 00000 n \n`
    file += `${i + 1} 0 obj\n${obj}\nendobj\n`
  }
  return Buffer.from(
    `${file}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`,
  )
}

export async function makeWord(value: string) {
  const zip = new JSZip()
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  </Types>`,
  )
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  </Relationships>`,
  )
  zip.file(
    "word/document.xml",
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:body>
  </w:document>`,
  )
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}
