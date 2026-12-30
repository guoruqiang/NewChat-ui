import { existsSync, readFileSync } from "node:fs"
import { parseEnv } from "node:util"
import { expect, test } from "vitest"
import { parse } from "yaml"

const text = (file: string) => readFileSync(file, "utf8")

test("Compose 默认拉取发布镜像，除了暂存回答的数据卷不需要任何宿主机文件", () => {
  const { services, volumes } = parse(text("docker-compose.yml"))
  const service = services["new-chat"]
  const example = parseEnv(text(".env.example"))
  expect(example.NEW_CHAT_IMAGE).toBe("ag471782517/new-chat:latest")
  expect(service.image).toBe("${NEW_CHAT_IMAGE:-" + example.NEW_CHAT_IMAGE + "}")
  expect(service).not.toHaveProperty("build")
  expect(service.pull_policy).not.toBe("build")
  expect(service.volumes).toEqual(["new-chat-data:/data"])
  expect(volumes).toEqual({ "new-chat-data": null })
  expect(service.ports).toEqual(["${NEW_CHAT_PORT:-3000}:3000"])
})

test("同一份 Compose 配置默认引用 .env，也可切换为四项公开设置", () => {
  const compose = text("docker-compose.yml")
  const { env_file, environment, ...service } = parse(compose).services["new-chat"]
  expect(env_file).toBe(".env")
  expect(environment).toBeUndefined()

  const inline = compose.replace("env_file: .env", "# env_file: .env")
    .replace(/^    # (environment:|  CHAT_)/gm, "    $1")
  expect(parse(inline).services["new-chat"]).toEqual({
    ...service,
    environment: {
      CHAT_API_BASE: "https://api.example.com",
      CHAT_OAUTH_ENABLED: "false",
      CHAT_OAUTH_CLIENT_ID: "",
      CHAT_OAUTH_ON_PRESET: "false",
    },
  })
  expect(compose).not.toMatch(/CHAT_API_KEY|CLIENT_SECRET/)
})

test("环境变量示例只有公开设置，不再提旧中继", () => {
  const example = text(".env.example")
  expect(example).not.toMatch(/CHAT_API_KEY|CLIENT_SECRET|RELAY/)
  const template = parseEnv(example)
  expect(template.CHAT_OAUTH_ON_PRESET).toBe("false")
  expect(template.API_UPSTREAM).toBe("")
})

test("镜像要复制的文件都存在，并且没有被 .dockerignore 排除", () => {
  const allowed = text(".dockerignore").split("\n").filter(line => line.startsWith("!")).map(line => line.slice(1).replace(/\/(\*\*)?$/, ""))
  const sources = text("Dockerfile").split("\n").filter(line => line.startsWith("COPY ") && !line.includes("--from="))
    .flatMap(line => line.split(" ").slice(1, -1)).map(name => name.replace(/\/$/, ""))
  expect(sources).toEqual(expect.arrayContaining(["package-lock.json", "src", "public", "server"]))
  for (const name of sources) {
    expect(allowed).toContain(name)
    if (!name.includes("*")) expect(existsSync(name), name).toBe(true)
  }
  for (const part of ["Cargo.toml", "Cargo.lock", "migrations/0001_jobs.sql", "public-env.json"]) expect(existsSync("server/" + part), part).toBe(true)
})

test("镜像和后端都写死版本，运行时不用管理员身份", () => {
  const file = text("Dockerfile")
  const images = [...file.matchAll(/^FROM (\S+)/gm)].map(match => match[1])
  expect(images).toHaveLength(3)
  for (const image of images) expect(image).toMatch(/:\d+\.\d+\.\d+/)
  expect(file).toMatch(/^USER 1000$/m)
  expect(file).toContain("cargo build --release --locked")
  const cargo = text("server/Cargo.toml")
  const loose = cargo.split("[dependencies]")[1].split("\n[")[0].split("\n").filter(line => line.includes("=") && !line.startsWith("#") && !/"=\d/.test(line))
  expect(loose).toEqual([])
})
