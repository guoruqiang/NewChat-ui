import { AssistantRuntimeProvider, ComposerPrimitive, useLocalRuntime } from "@assistant-ui/react"
import { act, render, renderHook, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, test, vi } from "vitest"
import * as files from "@/lib/files"
import { login } from "@/test/chat"
import ComposerTriggers from "./composer-trigger"

async function renderTriggers(mention: boolean) {
  await login()
  const run = vi.fn(async () => ({}))
  const { result } = renderHook(() => useLocalRuntime({ run }))
  const { composer } = result.current.thread
  render(<AssistantRuntimeProvider runtime={result.current}>
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPrimitive.Root>
        <ComposerTriggers composing={false} mention={mention} loading={false} onLoading={vi.fn()} />
        <ComposerPrimitive.Input data-chat-input />
      </ComposerPrimitive.Root>
    </ComposerPrimitive.TriggerPopoverRoot>
  </AssistantRuntimeProvider>)
  return { run, composer, user: userEvent.setup(), input: screen.getByRole("textbox") }
}

test("资料库只显示最新 50 份，选中时原件丢失会提示并移除未附上的文件标签", async () => {
  vi.spyOn(files, "listFiles").mockResolvedValue({ used: 0, artifacts: 0,
    files: Array.from({ length: 51 }, (_, i) => ({
      name: i + ".txt", addedAt: i, sources: [],
      original: { name: i + ".txt", id: String(i), sha256: String(i), addedAt: i, type: "text/plain", size: 1, projects: [], threads: [] },
    })) })
  const { input, user, composer } = await renderTriggers(true)
  await user.type(input, "@")
  const options = await screen.findAllByRole("option")
  expect(options).toHaveLength(50)
  expect(options[0].textContent).toContain("50.txt")
  expect(options.at(-1)?.textContent).toContain("1.txt")
  await user.click(options[0])
  expect((await screen.findByRole("alert")).textContent).toContain("找不到原件")
  expect(composer.getState().text).not.toContain("50.txt")
  expect(composer.getState().attachments).toHaveLength(0)
})

test("同名原件按原件编号去重并显示来源", async () => {
  vi.spyOn(files, "listFiles").mockResolvedValue({ used: 0, artifacts: 0,
    files: ["甲", "乙", "乙"].map(id => ({
      name: "表.txt", sources: ["对话「" + id + "」"],
      original: { name: "表.txt", id, sha256: id, addedAt: 1, type: "text/plain", size: 1, projects: [], threads: [id] },
    })) })
  const { input, user } = await renderTriggers(true)
  await user.type(input, "@")
  const options = await screen.findAllByRole("option")
  expect(options.map(item => item.textContent)).toEqual(["表.txt对话「甲」", "表.txt对话「乙」"])
})

test("资料读取失败后显示提示并结束加载", async () => {
  vi.spyOn(files, "listFiles").mockRejectedValue(new Error("读取失败"))
  const { input, user } = await renderTriggers(true)
  await user.type(input, "@")
  expect((await screen.findByRole("alert")).textContent).toContain("无法读取本机资料")
  expect(screen.queryByText("正在读取资料…")).toBeNull()
})

test("输入命令只修改本轮配置，保留其他选项，重复编程可取消", async () => {
  const { input, user, composer, run } = await renderTriggers(false)
  act(() => composer.setRunConfig({ custom: { effort: "medium" } }))
  for (const [command, options] of [
    ["search", { requiredTools: ["web_search"] }],
    ["image", { requiredTools: ["web_search", "image_generation"] }],
    ["code", { requiredTools: ["web_search", "image_generation"], code: true }],
    ["code", { requiredTools: ["web_search", "image_generation"] }],
  ] as const) {
    await user.type(input, "/" + command)
    await user.click(await screen.findByRole("option", { name: new RegExp("/" + command) }))
    expect(composer.getState().runConfig.custom).toEqual({ effort: "medium", ...options })
    expect(composer.getState().text).toBe("")
  }
  expect(run).not.toHaveBeenCalled()
})
