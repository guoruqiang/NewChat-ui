import { expect, test } from "vitest"
import { cleanSvg, svgData } from "./svg"

test("只允许静态 SVG，保留中文、渐变和内部引用，去除外部资源与脚本", () => {
  const text = cleanSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" onload="bad()">' +
    '<defs><linearGradient id="g"/></defs><text>中文</text><use href="#g"/><path fill="url(#g)"/>' +
    '<path stroke="url(&quot;#g&quot;)"/><path style="fill:url(\'#g\')"/><image href="https://bad.invalid"/>' +
    '<script>bad()</script><use href="javascript:bad()"/><style>@import "bad";</style><g style="fill:url(//bad)"/>' +
    '<foreignObject>bad</foreignObject><set attributeName="href" to="bad"/><animate attributeName="onclick" to="bad"/></svg>')
  expect(text).not.toMatch(/bad|script|foreignObject|onload|animate|<set/)
  expect(text).toContain("中文")
  expect(text.match(/#g/g)).toHaveLength(4)
  expect(text).toContain('width="200" height="100"')
  expect(cleanSvg(text)).toBe(text)
})

test("拒绝残缺 XML、非 SVG、外部文档类型和含当前密钥的 SVG", () => {
  for (const value of ["<svg>", "<html/>", "<!DOCTYPE svg><svg/>"]) expect(() => cleanSvg(value)).toThrow()
  expect(() => svgData(btoa("<svg><text>dummy-secret</text></svg>"), "dummy-secret")).toThrow()
  expect(cleanSvg("<svg><path/></svg>")).toContain("http://www.w3.org/2000/svg")
})
