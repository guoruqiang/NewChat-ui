import { expect, test } from "vitest"
import { BadData, createVault, nameOf, open, openText, openVault, readVault, seal, utf8, WrongPassword } from "./crypto"

test("同步密码正确才能打开，换一种中文输入法打出的同一个密码也能用", async () => {
  const { vault, keys } = await createVault("caf\u00e9-密码")
  expect(vault.iterations).toBe(600_000)
  const saved = readVault(utf8(JSON.stringify(vault)))
  const again = await openVault(saved, "cafe\u0301-密码")
  expect(await openText(again, "a", await seal(keys, "a", "内容"))).toBe("内容")
  expect(await nameOf(again, "内容")).toBe(await nameOf(keys, "内容"))
  await expect(openVault(saved, "猜错")).rejects.toBeInstanceOf(WrongPassword)
  // 主密钥不能从浏览器里导出。
  await expect(crypto.subtle.exportKey("raw", keys.data)).rejects.toThrow()
})

test("数据被改动、截断或与别的文件对调时都打不开", async () => {
  const { keys } = await createVault("密码")
  const sealed = await seal(keys, "objects/ab/1", "内容".repeat(1000))
  expect(sealed.length).toBeLessThan(200)
  const changed = sealed.slice()
  changed[20] ^= 1
  await expect(open(keys, "objects/ab/1", changed)).rejects.toBeInstanceOf(BadData)
  await expect(open(keys, "objects/ab/1", sealed.slice(0, 20))).rejects.toBeInstanceOf(BadData)
  await expect(open(keys, "objects/ab/2", sealed)).rejects.toBeInstanceOf(BadData)
})

test("拒绝不认识的格式和过大的迭代次数", async () => {
  const { vault } = await createVault("密码")
  for (const change of [{ format: "other" }, { iterations: 1e12 }, { iterations: 1 }, { id: 1 }]) {
    expect(() => readVault(utf8(JSON.stringify({ ...vault, ...change })))).toThrow(BadData)
  }
  expect(() => readVault(utf8("<html>"))).toThrow(BadData)
})
