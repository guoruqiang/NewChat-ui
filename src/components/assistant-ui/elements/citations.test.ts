import { expect, test } from "vitest"
import { visibleText } from "./citations"

test("分片到达的内部引用不闪现，保留前后正文和普通链接", () => {
  const marker = "\ue200cite\ue202turn1search1\ue202turn1reddit17\ue201"
  for (let i = 1; i <= marker.length; i++) {
    expect(visibleText("回答" + marker.slice(0, i))).toBe("回答")
  }
  const link = "[资料](https://example.test/turn1search1)"
  expect(visibleText("回答" + marker + link + marker + "。")).toBe("回答" + link + "。")
})

test("保留普通代码、引用编号文字和其他私用字符", () => {
  const text = "`cite turn1search1`\n\n```js\nconst ref = 'turn0search0'\n```\n\ue200other\ue201"
  expect(visibleText(text)).toBe(text)
})
