import { expect, test, vi } from "vitest"
import { printPdf } from "./pdf"

test("打印 Markdown 时，用字符实体写出的凭据在解析后也被隐藏，普通文字和公式保留", async () => {
  let printed = ""
  const append = document.body.appendChild.bind(document.body)
  vi.spyOn(document.body, "appendChild").mockImplementation(node => {
    const result = append(node)
    const view = (node as unknown as HTMLIFrameElement).contentWindow
    if (view) view.print = () => { printed = view.document.body.innerHTML }
    return result
  })
  await printPdf("正文 sk-plain123456 与 &#115;k-entity123456，`sk&#45;code`，$x^2$", true)
  expect(printed).toContain("正文")
  expect(printed).toContain("<math")
  expect(printed.match(/\[已隐藏\]/g)).toHaveLength(2)
  expect(printed).not.toMatch(/sk-(?:plain|entity)/)
})
