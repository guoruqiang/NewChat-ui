import { expect, test } from "vitest"
import { redactCredentials } from "./redact"

test("写出记录前遮盖当前密钥、历史聊天密钥、授权头与查询凭据", () => {
  const key = "mock-key_1+2/3"
  const text = [key, encodeURIComponent(key), "sk-old_key+4==", "Bearer token.here+2==",
    "https://user:password@example.test/path?access%5ftoken=test-one&year=2026#idToken=test-two",
    "https://example.test/?next=/read?api-key=private&item=21",
    "示例 task-title mask-image /work?year=2026#lines", "/?%XX=保留"].join("\n")
  const result = redactCredentials(text, key)
  expect(result).not.toMatch(/mock-key|sk-old|token\.here|user:|password|test-one|test-two|private/)
  expect(result).toContain("https://[已隐藏]@example.test/path?access%5ftoken=[已隐藏]&year=2026#idToken=[已隐藏]")
  expect(result).toContain("?next=/read?api-key=[已隐藏]&item=21")
  expect(result).toContain("示例 task-title mask-image /work?year=2026#lines")
  expect(result).toContain("/?%XX=保留")
  expect(redactCredentials(result, key)).toBe(result)
})
