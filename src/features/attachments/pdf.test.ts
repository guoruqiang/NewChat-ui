import { beforeEach, expect, test, vi } from "vitest"
import { emptyPdf, textLimit, truncatedLabel } from "./limits"
import { readPdf } from "./pdf"

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }))
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }))

const file = new File(["测试用 PDF"], "试验.pdf", { type: "application/pdf" })
const mockPage = (str: string) => ({
  getTextContent: async () => ({ items: [{ str, hasEOL: false }] }),
  cleanup: vi.fn(),
})

beforeEach(() => {
  getDocument.mockReset()
})

test("多页 PDF 跳过空白页、还原换行，读取完成后释放资源", async () => {
  const a = {
    ...mockPage(""),
    getTextContent: async () => ({
      items: [
        { str: "田间", hasEOL: false },
        { str: "试验", hasEOL: true },
        { type: "endMarkedContent" },
        { str: "样本" },
      ],
    }),
  }
  const pages = [a, mockPage(""), mockPage("下一页")]
  const destroy = vi.fn()
  getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: pages.length,
      getPage: async (number: number) => pages[number - 1],
    }),
    destroy,
  })
  await expect(readPdf(file, new AbortController().signal)).resolves.toMatchObject({
    text: "田间试验\n样本\n\n下一页", info: { pages: 3, characters: 12 },
  })
  expect(destroy).toHaveBeenCalledTimes(1)
  for (const page of pages) expect(page.cleanup).toHaveBeenCalledTimes(1)
})

test("模型不支持图片时提示扫描件改传图片", async () => {
  const destroy = vi.fn()
  getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, getPage: async () => mockPage("  \n ") }),
    destroy,
  })
  await expect(readPdf(file, new AbortController().signal, false)).rejects.toThrow(emptyPdf)
  expect(emptyPdf).toMatch(/扫描版 PDF.*图片/)
  expect(destroy).toHaveBeenCalledTimes(1)
})

test("达到截断上限后按已读页数显示比例，保留完整非 BMP 字符", async () => {
  const getPage = vi.fn(async () => mockPage("🌾".repeat(textLimit() + 1)))
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 8, getPage }), destroy: vi.fn() })
  const { text, info } = await readPdf(file, new AbortController().signal)
  expect(getPage).toHaveBeenCalledTimes(1)
  expect(info).toMatchObject({ characters: textLimit(), readPages: 1, pages: 8, percent: 12.5 })
  expect(truncatedLabel(info)).toBe("已截取前 12.5%（前 1/8 页）")
  expect(text.startsWith("🌾".repeat(textLimit()) + "\n\n[")).toBe(true)
})

test("支持直读的扫描件优先使用原件，不渲染图片", async () => {
  const page = mockPage("")
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 3, getPage: async () => page }), destroy: vi.fn() })
  const result = await readPdf(file, new AbortController().signal, true, pages => pages <= 3)
  expect(result.info).toMatchObject({ scanned: true, pages: 3 })
  expect(result.images).toBeUndefined()
})

test("加密 PDF 和损坏文件给出中文处理建议，关闭解析任务", async () => {
  for (const [name, prompt] of [
    ["PasswordException", "请先解锁"],
    ["InvalidPDFException", "请检查文件是否完整"],
  ]) {
    const destroy = vi.fn()
    getDocument.mockImplementation(() => ({
      promise: Promise.reject(Object.assign(new Error(), { name })),
      destroy,
    }))
    await expect(readPdf(file, new AbortController().signal)).rejects.toThrow(prompt)
    expect(destroy).toHaveBeenCalledTimes(1)
  }
})

test("移除文件会停止正在解析的 PDF，下一页不再读取", async () => {
  const controller = new AbortController()
  const destroy = vi.fn()
  const getPage = vi.fn(async () => {
    controller.abort()
    return mockPage("已取消")
  })
  getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 6, getPage }), destroy })
  await expect(readPdf(file, controller.signal)).rejects.toMatchObject({ name: "AbortError" })
  expect(getPage).toHaveBeenCalledTimes(1)
  expect(destroy).toHaveBeenCalledTimes(1)
})
