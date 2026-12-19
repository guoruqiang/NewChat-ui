// 仅在部署方明确开启迁移时，注销原站点指定路径下的旧脚本。
export async function unregisterLegacyWorker() {
  try {
    if (!navigator.serviceWorker) return
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.all(registrations.map(async (registration) => {
      const workers = [registration.active, registration.waiting, registration.installing]
      if (workers.some((worker) => worker && new URL(worker.scriptURL).pathname === "/serviceWorker.js")) {
        await registration.unregister()
      }
    }))
  } catch {
    // 无痕窗口或内嵌页面可能限制访问，不影响登录和对话。
  }
}
