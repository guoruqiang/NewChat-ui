import { createServer } from "node:http"
import { buffer } from "node:stream/consumers"
import { expect, type Page } from "@playwright/test"
import { createRelay } from "../../scripts/image-relay"
import base from "../../src/i18n/en"
import more from "../../src/i18n/en-more"
import type { Phrase } from "../../src/i18n/zh-CN"
import { testConfig } from "../../src/test/site"
import { button } from "./artifact-fixtures"
import { openComposerMenu, selectCategory } from "./controls"
import { site, test, waitForSavedReply } from "./mock-api"
import { closeServers, listen } from "./relay-server"
import { ask, call, completions, responses, setup, shot, turn } from "./task-fixtures"

const en = { ...base, ...more }
const generations = "/v1/images/generations"
const edits = "/v1/images/edits"
test.afterEach(closeServers)
test.describe.configure({ mode: "parallel" })

// 同一个模拟渠道既接收直连请求，也接收本站内存中继转发的请求。SVG 仅含本地测试用图形。
function landscape(sun: string) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270">' +
    '<rect width="480" height="270" fill="#f9e5ca"/><circle cx="342" cy="86" r="46" fill="' + sun + '"/>' +
    '<path d="M0 173L116 77L192 157L240 128L300 166L400 91L480 162V270H0" fill="#94a6a2"/>' +
    '<path d="M0 145L122 212L225 154L320 196L448 138L480 144V270H0" fill="#47656e"/>' +
    '<path d="M0 198Q120 243 246 211T480 178V270H0" fill="#203b46"/>' +
    '<path d="M0 246L200 220H480V270H0" fill="#8ba9af"/><path d="M320 232H396M302 240H360M336 251H384" stroke="#f9e5ca" stroke-width="4"/></svg>'
  return { data: [{ b64_json: Buffer.from(svg).toString("base64") }] }
}

async function images(page: Page, enabled: boolean) {
  const requests: { path: string; body: Buffer; type: string; authorization?: string }[] = []
  const relayed: string[] = []
  let direct = 0
  const upstream = await listen(createServer(async (req, res) => {
    res.setHeader("content-type", "application/json")
    if (req.url === "/v1/models") return res.writeHead(401).end("{}")
    requests.push({ path: req.url!, type: req.headers["content-type"]!, body: await buffer(req), authorization: req.headers.authorization })
    res.end(JSON.stringify(landscape(req.url === generations ? "#df744f" : "#79acd6")))
  }))
  const relay = createRelay(upstream, { wait: 200 })
  const relayUrl = await listen(createServer((req, res) => { if (!relay.handle(req, res)) res.writeHead(404).end() }))
  await page.route("**/config.json", route => route.fulfill({ json: { ...testConfig, imageRelay: enabled, svgModel: "svg-author" } }))
  await page.route("**/relay/**", async route => {
    const request = route.request()
    const url = new URL(request.url())
    expect(url.search).not.toContain("sk-")
    expect(request.headers().authorization).toBe(request.method() === "HEAD" ? undefined : "Bearer sk-browser-test")
    relayed.push(request.method() + " " + url.pathname)
    return route.fulfill({ response: await route.fetch({ url: relayUrl + url.pathname + url.search }) })
  })
  await page.route(site.apiBase + "/v1/images/*", async route => {
    direct++
    const req = route.request()
    const path = req.url().slice(site.apiBase.length)
    requests.push({ path, body: req.postDataBuffer()!, type: req.headers()["content-type"], authorization: req.headers().authorization })
    return route.fulfill({ json: landscape(path === generations ? "#df744f" : "#79acd6") })
  })
  return async () => {
    expect(direct).toBe(enabled ? 0 : 2)
    if (!enabled) expect(relayed).toEqual([])
    expect(relayed.filter(s => s.startsWith("POST "))).toHaveLength(enabled ? 2 : 0)
    expect(relayed.filter(s => s.startsWith("DELETE "))).toHaveLength(enabled ? 2 : 0)
    expect(relay.usage()).toEqual({ jobs: 0, bytes: 0 })
    expect(requests.map(req => req.path)).toEqual([generations, edits])
    for (const req of requests) expect(req.authorization).toBe("Bearer sk-browser-test")
    const body = JSON.parse(requests[0].body.toString())
    expect(body).toEqual({ model: site.imageModel, prompt: "山与湖", quality: "auto", size: "1664x928", n: 1,
      output_format: "svg", svg: { model: "svg-author" } })
    const form = await new Response(new Uint8Array(requests[1].body), { headers: { "content-type": requests[1].type } }).formData()
    expect([...form.keys()]).toEqual(["model", "prompt", "size", "output_format", "svg[model]", "image"])
    expect(form.get("svg[model]")).toBe("svg-author")
    expect(form.get("size")).toBe("1664x928")
    expect(form.get("output_format")).toBe("svg")
    expect((form.get("image") as File).type).toBe("image/png")
  }
}

for (const language of ["zh-CN", "en"]) for (const width of [1280, 390]) {
  for (const color of ["light", "dark"] as const) for (const protocol of ["responses", "chat"] as const) for (const relay of [false, true]) {
    const t = (key: Phrase) => language === "en" ? en[key] : key
    const variant = [language, width, color, protocol, relay ? "relay" : "direct"].join("-")
    test("第四版联调 " + variant, async ({ page, baseURL }) => {
      if (language === "en") await page.addInitScript(() => localStorage.setItem("new-api-chat:language", "en"))
      const verify = await images(page, relay)
      const questions = language === "en" ? ["Hello", "Draw a mountain lake", "Make the sun blue"] : ["你好", "画一幅山间湖景", "把太阳改成蓝色"]
      const answers = language === "en" ? ["Hi!", "Here is the lake.", "The sun is now blue."] : ["你好。", "画好了。", "太阳已改成蓝色。"]
      const script = [answers[0], [call("generate_image", "draw", { prompt: "山与湖", format: "png" })], answers[1],
        [call("edit_image", "edit", { prompt: "改为蓝色", image_id: "img1" })], answers[2]]
      const chats: string[] = []
      const unexpected: string[] = []
      page.on("request", request => {
        if (!request.headers().authorization) return
        const url = request.url()
        if (!url.startsWith(site.apiBase + "/") && !(relay && url.startsWith(baseURL + "/relay/"))) unexpected.push(new URL(url).pathname)
      })
      await page.route(protocol === "chat" ? completions : responses, route => {
        chats.push(route.request().postData()!)
        return route.fulfill(turn(protocol, script.shift()!))
      })
      await setup(page, width, color, "")
      if (protocol === "chat") {
        await (await openComposerMenu(page, t)).getByRole("menuitem", { name: t("对话设置") }).click()
        const dialog = await selectCategory(page, "模型", t)
        await button(dialog, t("编辑模型 {id}").replace("{id}", site.defaultModel)).click()
        await dialog.getByLabel(t("对话接口")).selectOption("chat")
        await button(dialog, t("保存模型")).click()
        await button(dialog, t("关闭")).click()
      }
      await ask(page, questions[0])
      await waitForSavedReply(page, answers[0])
      expect(chats).toHaveLength(1)
      expect(chats[0]).not.toMatch(/generate_images|view_image|spawn_agent|update_plan/)
      await (await openComposerMenu(page, t)).getByRole("menuitemcheckbox", { name: t("创建图像") }).click()
      await button(page, t("图像设置")).click()
      for (const [label, value] of [["格式", "SVG"], ["比例", "16:9"]] as const) {
        await page.getByRole("combobox", { name: t(label), exact: true }).click()
        await page.getByRole("option", { name: value, exact: true }).click()
        await expect(page.getByRole("listbox")).toHaveCount(0)
      }
      await page.keyboard.press("Escape")
      for (const i of [1, 2]) {
        await ask(page, questions[i])
        await waitForSavedReply(page, answers[i])
        await expect(page.getByText(answers[i], { exact: true })).toBeVisible()
        if (language === "en") await expect(page.locator("body")).not.toContainText(/\p{Script=Han}/u, { useInnerText: true })
        const pictures = page.getByRole("img", { name: t("生成的图像") })
        await expect(pictures).toHaveCount(i)
        for (let index = 0; index < i; index++) {
          const url = await pictures.nth(index).getAttribute("src")
          expect(url).toMatch(/^data:image\/svg\+xml;base64,/)
          expect(Buffer.from(url!.split(",")[1], "base64").toString()).toContain(index ? "#79acd6" : "#df744f")
        }
        if (i === 1) await shot(page, "v04/matrix/" + variant)
      }
      expect(chats).toHaveLength(5)
      expect(chats[3]).toContain("img1")
      expect(chats[3]).not.toContain("base64,")
      expect(unexpected).toEqual([])
      await verify()
    })
  }
}
