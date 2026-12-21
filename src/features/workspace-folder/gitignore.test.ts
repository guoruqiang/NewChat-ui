import { expect, test } from "vitest"
import { gitignore } from "./gitignore"

test("根锚点、同名目录、多层 **、后缀和取反按最后匹配行生效", () => {
  const ignore = gitignore("# note\r\n/root.js\r\ntmp/\n*.log\n!visible.log\nsrc/**/*.test.ts\n!src/lib/keep.test.ts\nsrc/lib/keep.test.ts\n**/gen/*.ts\n")
  for (const path of ["root.js", "tmp/a.ts", "a/tmp/b.ts", "foo/x.log", "src/a.test.ts",
    "src/deep/inner/z.test.ts", "src/lib/keep.test.ts", "gen/a.ts", "test/gen/a.ts"]) expect(ignore(path)).toBe(true)
  for (const path of ["a/root.js", "a/tmp", "lib/visible.log", "gen/a/b.ts", "lib/src/a.test.ts", "foo/xalog", "note"]) expect(ignore(path)).toBe(false)
})

test("忽略目录中的例外、点号和特殊符号按字面匹配，单星号只跨一层", () => {
  const ignore = gitignore("build/\n!build/keep.js\npackages/*/test.ts\nfoo+bar.ts\n*.generated.*")
  for (const path of ["build/x.ts", "a/build/keep.js", "packages/lib/test.ts", "foo+bar.ts", "lib/app.generated.ts"]) expect(ignore(path)).toBe(true)
  for (const path of ["build/keep.js", "packages/a/b/test.ts", "foooooobar.ts", "generated.ts", "src/app.ts"]) expect(ignore(path)).toBe(false)
})
