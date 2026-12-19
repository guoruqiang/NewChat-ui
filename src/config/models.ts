import { site } from "./site";
import type { ModelInfo } from "@/lib/types";

const models: Omit<ModelInfo, "vision">[] = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", vendor: "OpenAI" },
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra", vendor: "OpenAI" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", vendor: "OpenAI" },
  { id: "deepseek-chat", label: "DeepSeek Chat", vendor: "DeepSeek" },
  { id: "deepseek-reasoner", label: "DeepSeek Reasoner", vendor: "DeepSeek" },
];

export function modelVendor(value: string) {
  const vendor = value.trim();
  return vendor.toLowerCase() === "openai" ? "OpenAI" : vendor || "其他";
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

export function getModelInfo(id: string, ownedBy = "其他"): ModelInfo {
  const model = models.find((item) => item.id === id);
  const version = gptVersion(id);
  const gptVision = !!version && (compareVersions(version, "4.1") >= 0 || /(?:^|\/)gpt-4o/i.test(id));
  return {
    id,
    label: model?.label ?? id,
    vendor: model?.vendor ?? modelVendor(ownedBy),
    vision: gptVision || !site.visionModels.size || site.visionModels.has(id),
  };
}
