import { expect, test, vi } from "vitest"
import { login } from "@/test/chat"
import { cleanResult, readResult } from "./result"
import { run } from "./run"
import { stream } from "./worker"

test("按 UTF-8 字节分别截断，跨分片输入和刚好 64 KiB 时不丢字符", () => {
  const out = stream(), err = stream()
  const encoder = new TextEncoder()
  const last = encoder.encode("🌱")
  out.write(encoder.encode("x".repeat(65532)))
  out.write(last.slice(0, 2))
  out.write(last.slice(2))
  expect(out.truncated).toBe(false)
  expect(out.text()).toBe("x".repeat(65532) + "🌱")
  err.write(encoder.encode("汉".repeat(21845)))
  expect(err.write(last)).toBe(4)
  expect(err.write(last)).toBe(4)
  expect(err.truncated).toBe(true)
  expect(err.text()).toBe("汉".repeat(21845))
  expect(out.truncated).toBe(false)
})

test("超时给出 null 退出码并撤销加载，主动中止不会误报超时或成功", async () => {
  await login()
  const fetch = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}))
  vi.stubGlobal("fetch", fetch)
  const result = await run("python", "print(1)", { timeoutMs: 5 })
  expect(result).toEqual({ exitCode: null, reason: "timeout", stdout: "", stderr: "", truncated: false, ms: expect.any(Number) })
  expect(fetch.mock.calls.every(([, init]) => init.signal!.aborted)).toBe(true)
  const cancel = new AbortController()
  const pending = run("js", "while(true){}", { signal: cancel.signal })
  cancel.abort()
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  expect(document.querySelector("iframe")).toBeNull()
})

test("在创建环境前拒绝当前密钥、常见凭据及上游已替换的凭据", async () => {
  const session = await login("sk-fixture")
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  for (const value of [session.apiKey, "sk-unknown", "Bearer token1", "?access_token=demo", "apiKey = 'sample'",
    '{"authorization":"private"}', "https://user:password@example.test", "[已隐藏]"]) {
    await expect(run("js", value)).rejects.toMatchObject({ message: "代码包含凭据，未运行。" })
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(document.querySelector("iframe")).toBeNull()
})

const result = { stdout: "第一行\n", stderr: "", truncated: false, exitCode: 0, ms: 1 }

test("导入的输出严格检查类型、两路字节数和超时，忽略额外代码及凭据", () => {
  for (const value of [{ exitCode: null }, { reason: "timeout" }, { exitCode: 0.5 }, { ms: -1 }, { truncated: "yes" },
    { stderr: {} }, { stdout: 1 }, { stderr: "🍐".repeat(16385) }, { stdout: "a".repeat(65537) }]) {
    expect(readResult(JSON.stringify({ ...result, ...value }))).toBeUndefined()
  }
  expect(readResult("任意旧文本")).toBeUndefined()
  expect(readResult(JSON.stringify({ ...result, exitCode: null, reason: "timeout" }))).toMatchObject({ exitCode: null, reason: "timeout" })
  const imported = readResult(JSON.stringify({ ...result, code: "while(true){}", stderr: "Bearer private sk-other" }))
  expect(imported).toMatchObject({ ...result, stderr: "Bearer [已隐藏] [已隐藏]" })
  expect(imported).not.toHaveProperty("code")
})

test("输出脱敏后超出字节上限仍可安全保存和读取", () => {
  const safe = cleanResult({ ...result, stdout: "sk-x ".repeat(12_000), stderr: "token='private'" })
  expect(safe.truncated).toBe(true)
  expect(safe.stdout).not.toMatch(/sk-x|�/)
  expect(safe.stderr).not.toContain("private")
  expect(readResult(JSON.stringify(safe))).toMatchObject(safe)
})

test("嵌套在普通赋值内和输出被截断的凭据同样拦截，保留普通字段", async () => {
  await login()
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const nested = `const cfg = '{"password":"test-value","display":"info"}'`
  const clipped = 'token = "shortened'
  const cleaned = cleanResult({ ...result, stdout: nested, stderr: clipped })
  expect(cleaned.stdout).toBe(`const cfg = '{"password":"[已隐藏]","display":"info"}'`)
  expect(cleaned.stderr).toBe('token = "[已隐藏]')
  for (const value of [nested, clipped]) await expect(run("js", value)).rejects.toMatchObject({ message: "代码包含凭据，未运行。" })
  expect(fetch).not.toHaveBeenCalled()
})

test("无效 UTF-8 解码为替换字符后两路仍各限 64 KiB", () => {
  const data = stream()
  data.write(new Uint8Array(32768).fill(255))
  const safe = cleanResult({ ...result, stdout: data.text(), stderr: data.text() })
  expect(safe.truncated).toBe(true)
  expect(new TextEncoder().encode(safe.stdout)).toHaveLength(65535)
  expect(safe.stderr).toBe(safe.stdout)
  expect(readResult(JSON.stringify(safe))).toMatchObject(safe)
})
