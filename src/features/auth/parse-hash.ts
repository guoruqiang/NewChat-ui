export type LoginHash =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "login"; apiKey: string };

export function isApiKey(value: unknown): value is string {
  return typeof value === "string" && /^sk-[\x21-\x7e]+$/.test(value);
}

export function parseHash(hash: string, apiBase: string): LoginHash {
  const invalid = { kind: "invalid" } as const;
  const legacy = hash.startsWith("#/?");
  const params = new URLSearchParams(hash.slice(legacy ? 3 : 1));
  let key: unknown;
  let url: unknown;
  if (legacy && params.has("settings")) {
    if (params.getAll("settings").length !== 1) return invalid;
    try {
      // URLSearchParams 已解码外层 JSON，旧链接的 url 本身也可能经过编码。
      const settings = JSON.parse(params.get("settings")!);
      if (typeof settings?.url !== "string") return invalid;
      key = settings.key;
      url = decodeURIComponent(settings.url);
    } catch {
      return invalid;
    }
  } else {
    if (!params.has("key") && !params.has("url")) return { kind: "none" };
    if (legacy || params.getAll("key").length !== 1 || params.getAll("url").length !== 1)
      return invalid;
    key = params.get("key");
    url = params.get("url");
  }
  if (url !== apiBase || !isApiKey(key)) return invalid;
  return { kind: "login", apiKey: key };
}
