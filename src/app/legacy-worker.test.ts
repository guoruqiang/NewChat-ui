import { expect, test, vi } from "vitest"
import { unregisterLegacyWorker } from "./legacy-worker"

function registration(path: string, state = "active") {
  return {
    [state]: { scriptURL: new URL(path, location.origin).href },
    unregister: vi.fn().mockResolvedValue(true),
  }
}

test("注销旧脚本的活动、等待和安装中注册，保留同源的其他工作线程和本机数据", async () => {
  const old = [
    registration("/serviceWorker.js"),
    registration("/serviceWorker.js?v=3", "waiting"),
    registration("/serviceWorker.js", "installing"),
  ]
  const other = [registration("/other/serviceWorker.js"), registration("/custom.js")]
  localStorage.setItem("旧记录", "保留")
  vi.stubGlobal("navigator", {
    serviceWorker: { getRegistrations: async () => [...old, ...other] },
  })
  await unregisterLegacyWorker()
  for (const worker of old) expect(worker.unregister).toHaveBeenCalledOnce()
  for (const worker of other) expect(worker.unregister).not.toHaveBeenCalled()
  expect(localStorage.getItem("旧记录")).toBe("保留")
})

test("新域名没有注册、浏览器不支持或拒绝访问时都能继续启动", async () => {
  for (const serviceWorker of [
    undefined,
    { getRegistrations: async () => [] },
    { getRegistrations: async () => { throw new DOMException("访问受限", "SecurityError") } },
  ]) {
    vi.stubGlobal("navigator", { serviceWorker })
    await expect(unregisterLegacyWorker()).resolves.toBeUndefined()
  }
})

test("有一项注销失败时仍处理其余旧注册", async () => {
  const failed = registration("/serviceWorker.js")
  failed.unregister.mockRejectedValue(new Error("注销失败"))
  const other = registration("/serviceWorker.js", "waiting")
  vi.stubGlobal("navigator", { serviceWorker: { getRegistrations: async () => [failed, other] } })
  await expect(unregisterLegacyWorker()).resolves.toBeUndefined()
  expect(other.unregister).toHaveBeenCalledOnce()
})
