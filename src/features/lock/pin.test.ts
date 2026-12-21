import { expect, test, vi } from "vitest"
import { cooldown, pinKey, setPin, unlock } from "."

test("只保存随机盐和 PBKDF2 哈希，拒绝非法输入或覆盖，按账号隔离", async () => {
  for (const pin of ["321", "123456789", "AAAA", "12 3"]) expect(await setPin("a", pin)).toBe(false)
  for (const account of ["a", "b"]) expect(await setPin(account, "0345")).toBe(true)
  const stored = localStorage.getItem(pinKey("a"))!
  expect(Object.keys(JSON.parse(stored)).sort()).toEqual(["hash", "salt"])
  expect(stored).not.toContain('"0345"')
  expect(stored).not.toBe(localStorage.getItem(pinKey("b")))
  expect(await setPin("a", "1122")).toBe(false)
  expect(await unlock("a", "1122")).toBe(false)
  expect(await unlock("a", "0345")).toBe(true)
  expect(await unlock("c", "0345")).toBe(false)
})

test("连续五次输错冷却三十秒，正确输入重置次数，冷却不落盘", async () => {
  await setPin("c", "10101010")
  const time = vi.spyOn(Date, "now").mockReturnValue(100)
  for (let i = 0; i < 4; i++) expect(await unlock("c", "4321")).toBe(false)
  expect(await unlock("c", "10101010")).toBe(true)
  for (let i = 0; i < 5; i++) expect(await unlock("c", "4321")).toBe(false)
  expect(cooldown("c")).toBe(30000)
  expect(await unlock("c", "10101010")).toBe(false)
  expect(Object.keys(localStorage)).toEqual([pinKey("c")])
  time.mockReturnValue(30100)
  expect(await unlock("c", "10101010")).toBe(true)
})
