// 从 alpha 的最新提交生成 main：去掉测试、开发文档和测试依赖，核对能构建后更新本地 main。不推送。
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const work = join(root, "test-results/main-tree")
const excluded = [
  /^(AGENTS|CLAUDE)\.md$/, /^\.oxlintrc\.json$/, /^components\.json$/, /^vitest\.config\.ts$/,
  /^docs\/(PLAN|DEV|PROJECT)/, /^docs\/(handoff|reference)\//,
  /^tests\//, /^src\/test\//, /\.test\.tsx?$/, /^scripts\/(sync-main|probe)\.mjs$/,
  /^server\/tests\//, /^server\/rustfmt\.toml$/, /^\.github\/workflows\/check-image\.yml$/, /^scripts\/check-image\.mjs$/,
]
const testing = /^(@playwright\/|@testing-library\/|fake-indexeddb$|jsdom$|oxlint$|vitest$)/
const env = { ...process.env, GIT_INDEX_FILE: join(root, "test-results/main-index") }
const git = (...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim()
const shell = process.platform === "win32"
const run = (...args) => execFileSync("npm", args, { cwd: work, stdio: "inherit", shell })
const start = script => new Promise((done, fail) => spawn("npm", ["run", script], { cwd: work, stdio: "inherit", shell })
  .on("error", fail).on("exit", code => code === 0 ? done() : fail(new Error(script + " 失败。"))))

if (execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim() === "main") throw new Error("请先切换到 alpha。")
if (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })) throw new Error("请先提交当前改动。")

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
try {
  git("read-tree", "alpha")
  const dropped = git("ls-files").split("\n").filter(file => excluded.some(rule => rule.test(file)))
  git("rm", "--cached", "-q", "--", ...dropped)
  git("checkout-index", "-a", "--prefix=" + work + "/")

  const file = join(work, "package.json")
  const pkg = JSON.parse(readFileSync(file, "utf8"))
  const { dev, "dev:full": full, typecheck, build, preview } = pkg.scripts
  pkg.scripts = { dev, "dev:full": full, typecheck, build, preview }
  pkg.devDependencies = Object.fromEntries(Object.entries(pkg.devDependencies).filter(([name]) => !testing.test(name)))
  writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n")
  run("install", "--package-lock-only", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund")
  run("ci", "--prefer-offline", "--no-audit", "--no-fund")
  // 两项互不依赖。都结束后再清理目录。
  const results = await Promise.allSettled([start("typecheck"), start("build")])
  for (const result of results) if (result.status === "rejected") throw result.reason

  for (const name of ["package.json", "package-lock.json"]) {
    git("update-index", "--cacheinfo", "100644," + git("hash-object", "-w", "--path=" + name, join(work, name)) + "," + name)
  }
  const tree = git("write-tree")
  if (tree === git("rev-parse", "main^{tree}")) console.log("main 已是最新。")
  else {
    // 同时以 main 和 alpha 为父提交，之后的同步和推送都不需要强制覆盖。
    const message = "从 alpha 同步 " + git("log", "-1", "--format=%h %s", "alpha")
    const commit = git("commit-tree", tree, "-p", "main", "-p", "alpha", "-m", message)
    git("update-ref", "refs/heads/main", commit, git("rev-parse", "main"))
    console.log("main 已更新：" + commit.slice(0, 8) + "，去掉 " + dropped.length + " 个文件。")
  }
} finally {
  rmSync(work, { recursive: true, force: true })
  rmSync(env.GIT_INDEX_FILE, { force: true })
}
