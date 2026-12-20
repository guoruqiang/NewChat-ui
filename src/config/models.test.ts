import { expect, test } from "vitest";
import { defaultModelFilters, getModelInfo, matchesModelFilters, vendorOf } from "./models";
import { configureSite } from "./site";
import { testConfig } from "@/test/site";

const defaults = { sendTemperature: true, reasoningEfforts: ["low", "medium", "high", "xhigh"], contextLimit: 120000 };

test.each([
  ["gpt-6.3-astra", "GPT-6.3 Astra", "OpenAI", true],
  ["gpt-6.2-astra", "GPT-6.2 Astra", "OpenAI", true],
  ["gpt-6.1-sol", "GPT-6.1 Sol", "OpenAI", true],
  ["deepseek-chat", "DeepSeek Chat", "DeepSeek", false],
  ["deepseek-reasoner", "DeepSeek Reasoner", "DeepSeek", false],
] as const)("识别已配置的模型 %s", (id, label, vendor, vision) => {
  expect(getModelInfo(id, "渠道")).toEqual({ id, label, vendor, vision, ...defaults });
});

test("其他模型保留接口原名和厂商，默认图片能力按站点列表设置", () => {
  expect(getModelInfo("gpt-custom", "新厂商")).toEqual({
    id: "gpt-custom", label: "gpt-custom", vendor: "新厂商", vision: false, ...defaults,
  });
});

test("P2 只验证了部分组合，重复请求拦截和未覆盖的模型均保留原有四档及可选温度", () => {
  for (const id of [
    "gpt-6-astra", "gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra",
    "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.3-astra-fast", "custom-chat",
  ]) expect(getModelInfo(id)).toMatchObject(defaults);
});

test.each(["gpt-5.6", "gpt-6.2-sol", "gpt-6.3-astra-fast", "openai/gpt-4o-mini"])(
  "合并 OpenAI 厂商名并为 %s 默认开启图片，保留原请求 ID", id => {
    expect(getModelInfo(id, " openai ")).toMatchObject({ id, vendor: "OpenAI", vision: true });
  },
);

test.each(["gpt-6-astra", "gpt-6.3-astra-fast", "GPT-5.6-mini", "openai/gpt-4o-mini"])(
  "渠道把 owned_by 填成 newapi 时，%s 仍归到 OpenAI", id => {
    expect(getModelInfo(id, "newapi").vendor).toBe("OpenAI");
    expect(vendorOf(id, "")).toBe("OpenAI");
  },
);

test("非 GPT 模型沿用接口返回的厂商名", () => {
  expect(getModelInfo("claude-sonnet", "newapi").vendor).toBe("newapi");
  expect(getModelInfo("qwen-max", "").vendor).toBe("其他");
});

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
