// 测试地址仅用于拦截模拟，不读取本机部署配置。
export const testConfig = {
  apiBase: "https://api.example.test/gateway",
  loginUrl: "https://console.example.test/login",
  keyLogin: true,
  consoleUrl: "https://console.example.test/billing",
  defaultModel: "gpt-6.3-astra",
  visionModels: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.1-sol"],
  quotaDisplayType: "CNY",
  // 测试用较小的提取上限，避免为验证截取而生成几十万字符的文件。
  maxDocumentChars: 60_000,
}
