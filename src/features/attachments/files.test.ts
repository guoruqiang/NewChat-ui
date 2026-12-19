import { expect, test } from "vitest"
import { parseSite, site } from "@/config/site"
import { checkSize, identify, prepareOriginal, withFiles, listOriginals, saveGeneratedImage, usedBytes, writeMessages } from "@/lib/files"
import { clearChatStorage } from "@/lib/storage"

const MB = 1024 * 1024

test("省略配置时默认单件 20 MB、每问 50 MB、每账号 500 MB，达到上限仍可添加", () => {
  expect(parseSite({}, location.origin)).toMatchObject({
    maxFileMB: 20, maxQuestionMB: 50, maxStorageMB: 500, appUrl: "",
    maxPdfMB: 10, maxPdfPages: 50, maxScanPages: 10, pdfModels: new Set(),
  })
  expect(() => checkSize(20 * MB, 30 * MB)).not.toThrow()
  expect(() => checkSize(20 * MB + 1)).toThrow("单个文件上限")
  expect(() => checkSize(20 * MB, 30 * MB + 1)).toThrow("单次提问")
})

test.each(["maxFileMB", "maxQuestionMB", "maxStorageMB", "maxPdfMB", "maxPdfPages", "maxScanPages"])("拒绝非法容量 %s", key => {
  for (const value of [-1, 0, Infinity, "10"]) {
    expect(() => parseSite({ [key]: value }, location.origin)).toThrow(key)
  }
})

test("站点 PDF 初值按模型 ID 设置，扫描和直读页数必须是正整数", () => {
  const config = { pdfModels: ["A", " B "], maxPdfMB: 1.5, maxPdfPages: 20, maxScanPages: 3 }
  expect(parseSite(config, location.origin)).toMatchObject({ ...config, pdfModels: new Set(["A", "B"]) })
  for (const invalid of [{ maxPdfPages: 1.5 }, { maxScanPages: 2.1 }, { pdfModels: [""] }, { pdfModels: "A" }]) {
    expect(() => parseSite(invalid, location.origin)).toThrow()
  }
})

test("生成图跨对话和上传原件去重、按实际大小计入容量，最后一个引用删除时清理", async () => {
  const account = "art"
  const image = new Blob(["abc"], { type: "image/png" })
  const original = await identify(image, "参考.png")
  const first = await withFiles(account, directory => directory.add(original))
  const limit = site.maxStorageMB
  try {
    site.maxStorageMB = image.size / MB
    const ids = await Promise.all(["a", "b", "b"].map(thread => saveGeneratedImage(image, "生成.png", thread, account)))
    expect(ids).toEqual([first, first, first])
    await writeMessages(account, "a", '{"messages":[]}')
    const files = await listOriginals(account)
    expect(files).toHaveLength(1)
    expect(files[0].origin).toBe("generated")
    expect(new Set(files[0].threads)).toEqual(new Set(["a", "b"]))
    expect(usedBytes(files)).toBe(image.size)
    await expect(saveGeneratedImage(new Blob(["d"], { type: "image/webp" }), "新图.webp", "b", account))
      .rejects.toThrow("本账号原件存储上限")
    expect(await listOriginals(account)).toEqual(files)
    await writeMessages(account, "a")
    expect((await listOriginals(account))[0].threads).toEqual(["b"])
    await writeMessages(account, "b")
    expect(await listOriginals(account)).toHaveLength(0)
  } finally {
    site.maxStorageMB = limit
    await clearChatStorage(account)
  }
})

test("app 地址沿用站点地址校验，允许本站介绍页", () => {
  expect(parseSite({ appUrl: "/app" }, location.origin).appUrl).toBe(location.origin + "/app")
  expect(() => parseSite({ appUrl: "javascript:alert(1)" }, location.origin)).toThrow()
})

test("原件按内容计算完整摘要，跨事务重复保存只记一份，清空一个账号不影响另一个", async () => {
  const first = await prepareOriginal("one", new File(["abc"], "文件.txt"))
  const second = await identify(new Blob(["abc"]), "副本.txt")
  expect(first.sha256).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
  const save = (account: string, file: typeof first) => withFiles(account, dir => dir.add(file))
  const [id, copy, other] = await Promise.all([save("one", first), save("one", second), save("two", first)])
  expect(copy).toEqual(id)
  expect(other).not.toEqual(id)
  expect(await listOriginals("one")).toHaveLength(1)
  await clearChatStorage("one")
  expect(await listOriginals("one")).toHaveLength(0)
  expect(await listOriginals("two")).toHaveLength(1)
  await clearChatStorage("two")
})
