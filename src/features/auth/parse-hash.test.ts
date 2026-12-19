import { expect, test } from "vitest";
import { parseHash } from "./parse-hash";

const base = "https://api.example.test";
const encoded = encodeURIComponent(base);
const settings = JSON.stringify({ key: "sk-demo", url: encoded });

test.each([
  `#key=sk-demo&url=${encoded}`,
  `#url=${base}&key=sk-demo`,
  `#/?settings=${settings}`,
  `#/?settings=${settings.replaceAll('"', "%22")}`,
  `#/?settings=${encodeURIComponent(settings)}`,
])("识别登录预设 %s", (hash) => {
  expect(parseHash(hash, base)).toEqual({ kind: "login", apiKey: "sk-demo" });
});

test.each(["", "#", "#/chat", "#section"])("忽略无关锚点 %s", (hash) => {
  expect(parseHash(hash, base)).toEqual({ kind: "none" });
});

test.each([
  "#key=sk-demo",
  `#key=&url=${encoded}`,
  `#key=sk-&url=${encoded}`,
  `#key=sk-demo%0D%0A&url=${encoded}`,
  `#key=demo&url=${encoded}`,
  `#key=sk-demo&url=${encoded}&url=${encoded}`,
  `#key=sk-demo&url=${encoded}.example.org`,
  `#key=sk-demo&url=${encoded}/`,
  `#key=sk-demo&url=${encoded}@example.org`,
  `#/?settings=${settings.replace(encoded, encoded + ".example.org")}`,
  '#/?settings={"key":"sk-demo","url":"%xx"}',
  "#/?settings=%zz",
  "#/?settings=null",
])("拒绝无效凭据和非配置地址 %s", (hash) => {
  expect(parseHash(hash, base)).toEqual({ kind: "invalid" });
});
