import { expect, type Page } from "@playwright/test"
import { home, site } from "./mock-api"
import { checkWidth, openComposerMenu, selectCategory } from "./controls"

export function call(name: string, call_id: string, args: object) {
  return { type: "function_call", name, call_id, arguments: JSON.stringify(args) }
}

export function plan(done = false) {
  return call("update_plan", done ? "end-plan" : "begin-plan", {
    steps: [{ id: "s1", title: "核对方案费用", status: done ? "completed" : "in_progress", resultCallId: done ? "sum" : "" }],
  })
}

export const calculate = call("calculate", "sum", { operation: "add", a: 10, b: 15 })

export function turn(protocol: "responses" | "chat", value: string | ReturnType<typeof call>[]) {
  if (protocol === "responses") return { json: { output: typeof value === "string"
    ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: value }] }] : value } }
  const message = typeof value === "string" ? { content: value }
    : { tool_calls: value.map(({ name, call_id, arguments: args }) => ({ id: call_id, type: "function", function: { name, arguments: args } })) }
  return { json: { choices: [{ finish_reason: typeof value === "string" ? "stop" : "tool_calls", message }] } }
}

export const responses = site.apiBase + "/v1/responses"
export const completions = site.apiBase + "/v1/chat/completions"

export async function selectMode(page: Page, name = "工作") {
  const option = (await openComposerMenu(page)).getByRole("menuitemradio", { name, exact: true })
  await expect(option).not.toBeChecked()
  await option.click()
  await expect(page.getByRole("button", { name: "返回聊天" })).toBeVisible()
}

export async function setup(page: Page, width = 1280, colorScheme: "light" | "dark" = "light", name = "工作") {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
  await page.emulateMedia({ colorScheme })
  await page.goto(home)
  await expect(page.getByRole("combobox")).toBeVisible()
  if (name) await selectMode(page, name)
}

export async function ask(page: Page, prompt: string) {
  const input = page.locator("[data-chat-input]")
  await input.fill(prompt)
  await input.press("Enter")
}

export async function shot(page: Page, path: string) {
  await checkWidth(page)
  await page.screenshot({ path: "test-results/" + path + ".png", animations: "disabled" })
}


export async function useCompletions(page: Page) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "模型")
  await settings.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  await settings.getByLabel("对话接口").selectOption("chat")
  await settings.getByRole("button", { name: "保存模型" }).click()
  await settings.getByRole("button", { name: "关闭", exact: true }).click()
}

export function latch() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { release, ready }
}

export const spawn = (task: string, id: string, source_ids: string[] = []) =>
  call("spawn_agent", id, { task, source_ids, web: true })
export const join = call("wait_agent", "join", { agent_ids: ["A1", "A2"] })
export const question = call("request_user_input", "question", { question: "允许联网核实价格吗？", scope: "web_search" })

export async function setLimit(page: Page, limit: number) {
  await (await openComposerMenu(page)).getByRole("menuitem", { name: "对话设置" }).click()
  const settings = await selectCategory(page, "模型")
  await settings.getByRole("button", { name: "编辑模型 " + site.defaultModel }).click()
  await settings.getByRole("spinbutton", { name: "上下文上限（字符）" }).fill(String(limit))
  await settings.getByRole("button", { name: "保存模型" }).click()
  await settings.getByRole("button", { name: "关闭", exact: true }).click()
}

/** 发给模型的全部消息。Responses 接口开头的系统消息在 instructions 里，两种接口统一成一个列表。 */
export function messagesOf(body: { instructions?: string; input?: object[]; messages?: object[] }) {
  return [...body.instructions ? [{ role: "system", content: body.instructions }] : [], ...body.input ?? body.messages ?? []] as any[]
}
