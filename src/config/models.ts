import { site } from "./site";
import type { ModelInfo } from "@/lib/types";

const models: Omit<ModelInfo, "vision">[] = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", vendor: "OpenAI" },
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra", vendor: "OpenAI" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", vendor: "OpenAI" },
  { id: "deepseek-chat", label: "DeepSeek Chat", vendor: "DeepSeek" },
  { id: "deepseek-reasoner", label: "DeepSeek Reasoner", vendor: "DeepSeek" },
];

// 厂商按模型 ID 的系列判断，不采用接口返回的 owned_by（常为渠道名）。
// Claude 需要 Anthropic 接口，适配前与未识别的系列一起隐藏。
const families = [
  { vendor: "OpenAI", pattern: /(?:^|\/)gpt-/i },
  { vendor: "Gemini", pattern: /(?:^|\/)gemini-/i },
  { vendor: "DeepSeek", pattern: /(?:^|\/)deepseek(?:$|-)/i },
];
export const supportedVendors = families.map(family => family.vendor);

// P2 中两个 Astra 代表模型均接受四档强度和自定义温度。其他型号的未测组合沿用原行为。
const levels = ["low", "medium", "high", "xhigh", "ultra"];
// 历史超过这个字符数时先压缩再发送。中文一个字约占一个词元。
export const defaultContextLimit = 120_000;
// OpenAI 公布的上下文窗口从 GPT-5.5 起不小于 272,000 词元，给回答和工具留出余量。
const gptContextLimit = 200_000;

export function modelParameters(model?: Pick<ModelInfo, "contextLimit" | "sendTemperature" | "reasoningEfforts">) {
  const { contextLimit, sendTemperature, reasoningEfforts } = model ?? {};
  return {
    contextLimit: contextLimit && Number.isSafeInteger(contextLimit) && contextLimit > 0 ? contextLimit : defaultContextLimit,
    sendTemperature: sendTemperature !== false,
    reasoningEfforts: levels.filter(id => Array.isArray(reasoningEfforts) ? reasoningEfforts.includes(id) : id !== "ultra"),
  };
}

export function modelVendor(value: string) {
  const vendor = value.trim();
  return vendor.toLowerCase() === "openai" ? "OpenAI" : vendor || "其他";
}

// 不属于以上系列时返回空，调用方据此隐藏。用户手动添加或编辑过的模型保留自己的厂商名。
export function vendorOf(id: string) {
  return families.find(family => family.pattern.test(id))?.vendor ?? "";
}

export function gptVersion(id: string) {
  const match = /(?:^|\/)gpt-(\d+)(?:\.(\d+))?o?(?=$|[-._:])/i.exec(id);
  return match ? `${match[1]}.${match[2] ?? "0"}` : "";
}

// 逐段比较版本号，5.10 高于 5.6。
export function compareVersions(a: string, b: string) {
  const [major, minor] = a.split(".").map(Number);
  const [otherMajor, otherMinor] = b.split(".").map(Number);
  return major - otherMajor || minor - otherMinor;
}

export const defaultModelFilters = { minimumGpt: "6.0", hideInternal: true };
export type ModelFilters = typeof defaultModelFilters;

export function matchesModelFilters(id: string, filters: ModelFilters) {
  if (filters.hideInternal && /(?:^|\/)(?:codex-auto-review|gpt-reserve)(?=$|[-._:])/i.test(id)) return false;
  const version = gptVersion(id);
  return !version || !filters.minimumGpt || compareVersions(version, filters.minimumGpt) >= 0;
}

export function getModelInfo(id: string): ModelInfo {
  const model = models.find((item) => item.id === id);
  const version = gptVersion(id);
  const gptVision = !!version && (compareVersions(version, "4.1") >= 0 || /(?:^|\/)gpt-4o/i.test(id));
  return {
    id,
    label: model?.label ?? id,
    vendor: model?.vendor ?? vendorOf(id),
    vision: gptVision || !site.visionModels.size || site.visionModels.has(id),
    ...modelParameters(model),
    contextLimit: version && compareVersions(version, "5.5") >= 0 ? gptContextLimit : defaultContextLimit,
  };
}
