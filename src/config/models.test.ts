import { expect, test } from "vitest";
import { defaultModelFilters, getModelInfo, matchesModelFilters, vendorOf } from "./models";
import { configureSite } from "./site";
import { testConfig } from "@/test/site";

const defaults = { sendTemperature: true, reasoningEfforts: ["low", "medium", "high", "xhigh"], contextLimit: 120000 };
const recent = { ...defaults, contextLimit: 200000 };

test.each([
  ["gpt-6.3-astra", "GPT-6.3 Astra", "OpenAI", true],
  ["gpt-6.2-astra", "GPT-6.2 Astra", "OpenAI", true],
  ["gpt-6.1-sol", "GPT-6.1 Sol", "OpenAI", true],
  ["deepseek-chat", "DeepSeek Chat", "DeepSeek", false],
  ["deepseek-reasoner", "DeepSeek Reasoner", "DeepSeek", false],
] as const)("识别已配置的模型 %s", (id, label, vendor, vision) => {
  expect(getModelInfo(id)).toEqual({ id, label, vendor, vision, ...vendor === "OpenAI" ? recent : defaults });
});

test("未登记的模型保留接口原名，按系列归组，默认图片能力按站点列表设置", () => {
  expect(getModelInfo("gpt-custom")).toEqual({
    id: "gpt-custom", label: "gpt-custom", vendor: "OpenAI", vision: false, ...defaults,
  });
  expect(getModelInfo("qwen-max")).toMatchObject({ label: "qwen-max", vendor: "" });
});

test("P2 只验证了部分组合，重复请求拦截和未覆盖的模型均保留原有四档及可选温度", () => {
  for (const id of [
    "gpt-6-astra", "gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra",
    "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.3-astra-fast", "custom-chat",
  ]) expect(getModelInfo(id)).toMatchObject(id === "custom-chat" ? defaults : recent);
  expect(getModelInfo("gpt-5.4").contextLimit).toBe(120000);
  expect(getModelInfo("gpt-5.5").contextLimit).toBe(200000);
});

test.each(["gpt-5.6", "gpt-6.2-sol", "gpt-6.3-astra-fast", "openai/gpt-4o-mini"])(
  "合并 OpenAI 厂商名并为 %s 默认开启图片，保留原请求 ID", id => {
    expect(getModelInfo(id)).toMatchObject({ id, vendor: "OpenAI", vision: true });
  },
);

test.each(["gpt-6-astra", "gpt-6.3-astra-fast", "GPT-5.6-mini", "openai/gpt-4o-mini"])(
  "%s 按 ID 归到 OpenAI，不看接口的 owned_by", id => {
    expect(getModelInfo(id).vendor).toBe("OpenAI");
    expect(vendorOf(id)).toBe("OpenAI");
  },
);

test.each([
  ["gemini-4-hydrogen", "Gemini"], ["gemini-4-neon", "Gemini"], ["google/Gemini-2.5-pro", "Gemini"],
  ["deepseek-chat", "DeepSeek"], ["deepseek-v4-flash", "DeepSeek"], ["deepseek-v4.1-flash", "DeepSeek"],
  ["DeepSeek-Reasoner", "DeepSeek"], ["deepseek", "DeepSeek"],
])("%s 按系列归到 %s", (id, vendor) => {
  expect(vendorOf(id)).toBe(vendor);
});

test.each(["claude-sonnet-5", "anthropic/claude-opus", "qwen-max", "glm-5", "kimi-k3", "my-gpt", "deepseeker", "custom"])(
  "不支持的系列 %s 不归组，由界面隐藏", id => {
    expect(vendorOf(id)).toBe("");
    expect(getModelInfo(id).vendor).toBe("");
  },
);

test.each([
  "gpt-3.5-turbo", "gpt-4o", "gpt-5", "gpt-5-mini", "gpt-5.3-codex-spark",
  "openai/gpt-5.4-openai-compact", "GPT-5.5", "gpt-5.6", "GPT-5.6-mini", "gpt-5.10", "codex-auto-review", "gpt-reserve", "openai/gpt-reserve-fast",
])("默认过滤 %s，取消规则后可恢复", id => {
  expect(matchesModelFilters(id, defaultModelFilters)).toBe(false);
  expect(matchesModelFilters(id, { minimumGpt: "", hideInternal: false })).toBe(true);
});

test.each(["gpt-6", "GPT-6.0-mini", "openai/gpt-6.2-sol", "gpt-6.3-astra-fast",
  "gpt-oss-20b", "deepseek-chat", "custom-gpt-4", "codex-mini", "gpt-reserved-chat"])(
  "默认保留 %s", id => expect(matchesModelFilters(id, defaultModelFilters)).toBe(true),
);

test("最低版本和审核预留模型可分别调整", () => {
  const filters = { minimumGpt: "5.10", hideInternal: false };
  expect(matchesModelFilters("gpt-5.9", filters)).toBe(false);
  expect(matchesModelFilters("gpt-5.10", filters)).toBe(true);
  expect(matchesModelFilters("gpt-reserve", filters)).toBe(true);
  expect(matchesModelFilters("codex-auto-review", { minimumGpt: "", hideInternal: true })).toBe(false);
});

test("未设置图片白名单时所有对话模型默认支持图片输入", () => {
  configureSite({}, location.origin);
  try {
    expect(getModelInfo("deepseek-chat").vision).toBe(true);
    expect(getModelInfo("custom").vision).toBe(true);
  } finally {
    configureSite(testConfig, location.origin);
  }
});
