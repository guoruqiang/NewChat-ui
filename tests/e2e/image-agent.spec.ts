import { expect, type Page } from "@playwright/test"
import { openComposerMenu } from "./controls"
import { site, test, waitForSavedReply } from "./mock-api"
import { ask, call, calculate, completions, responses, setup, shot, turn, useCompletions } from "./task-fixtures"

const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAI0lEQVR4nGNMmHSGgRqAiSqmMIwaRAwYDWzCYDSMCIPBF0YAPQAB3pMZjrIAAAAASUVORK5CYII="
const generate = call("generate_image", "draw", { prompt: "一只猫" })
const edit = (id: string) => call("edit_image", id, { image_id: "img1", prompt: "改为蓝色" })
async function enable(page: Page) {
  const item = (await openComposerMenu(page)).getByRole("menuitemcheckbox", { name: "创建图像" })
  await expect(item).not.toBeChecked()
  await item.click()
  await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
}

for (const protocol of ["responses", "chat"] as const) {
  test("生图模式连续改图、看图和取消 " + protocol, async ({ page }) => {
    const chat = protocol === "chat"
    const actions = ["纯文字回答", [generate], [calculate], "画好了", [edit("e1")], "第一处改好了",
      [call("view_image", "v1", { image_id: "img1" })], [edit("e2")], "第二处改好了", "普通回答"]
    const bodies: string[] = []
    const uploads: string[] = []
    await page.route(chat ? completions : responses, route => {
      bodies.push(route.request().postData()!)
      return route.fulfill(turn(protocol, actions.shift()!))
    })
    await page.route(site.apiBase + "/v1/images/generations", route => route.fulfill({ json: { data: [{ b64_json: png }] } }))
    await setup(page, chat ? 390 : 1280, chat ? "dark" : "light", "")
    if (chat) await useCompletions(page)
    const second = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1])
    await page.route(site.apiBase + "/v1/images/edits", async route => {
      const req = route.request()
      const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { "content-type": req.headers()["content-type"] } }).formData()
      uploads.push(Buffer.from(await (form.get("image") as File).arrayBuffer()).toString("base64"))
      return route.fulfill({ json: { data: [{ b64_json: second }] } })
    })
    await enable(page)
    for (const [text, reply] of [["什么是水彩", "纯文字回答"], ["画一只猫", "画好了"], ["改第 1 张", "第一处改好了"]] as const) {
      await ask(page, text)
      await expect(page.getByText(reply, { exact: true }).last()).toBeVisible()
      await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
    }
    expect(bodies).toHaveLength(6)
    expect(bodies[0]).toContain("不要在回答里自己写 SVG 代码")
    expect(bodies[0]).not.toMatch(/tool_choice|spawn_agent|write_file|run_code|chart 代码块/)
    expect(bodies[2]).toContain("data:image/webp;base64,")
    expect(bodies[3]).not.toContain("base64,")
    expect(bodies[4]).toContain("［已生成 img1：一只猫］")
    expect(bodies[4]).not.toContain("base64,")
    await waitForSavedReply(page, "第一处改好了")
    await page.reload()
    if (chat) await page.getByRole("button", { name: "打开对话列表" }).first().click()
    await page.getByRole("navigation", { name: "对话列表" }).getByRole("button", { name: "什么是水彩" }).click()
    await expect(page.getByRole("button", { name: "关闭创建图像" })).toBeVisible()
    await ask(page, "看看第一张，再改第一张")
    await expect(page.getByText("第二处改好了", { exact: true }).last()).toBeVisible()
    expect(uploads).toEqual([png, png])
    expect(bodies[6]).toContain("view_image")
    expect(bodies[7]).toContain("img1 的画面")
    expect(bodies[7]).toContain("data:image/webp;base64,")
    expect(bodies[8].match(/data:image\/webp;base64,/g)).toHaveLength(1)
    await expect(page.getByRole("img", { name: "生成的图像" })).toHaveCount(3)
    await shot(page, "v04/agent-" + protocol)
    await page.getByRole("button", { name: "关闭创建图像" }).click()
    await ask(page, "继续聊天")
    await expect(page.getByText("普通回答", { exact: true })).toBeVisible()
    expect(bodies.at(-1)).not.toMatch(/view_image|update_plan|base64,/)
    expect(actions).toEqual([])
  })
}
