// 浏览器仍在显示旧缓存时，可通过原脚本的更新机制注销旧注册。
// 新页面不会注册此脚本。保留旧站本机数据，不强制刷新已打开的页面。
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()))
