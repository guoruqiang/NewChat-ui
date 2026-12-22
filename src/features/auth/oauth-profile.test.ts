import { expect, test, vi } from "vitest"
import { mockIssuer } from "@/test/oauth"
import { fetchOAuthProfile } from "./oauth-exchange"

const oauth = { base: "https://auth.example.test/new", clientId: "browser", redirectUri: location.origin + "/oauth/callback" }
const { jwks, issue } = mockIssuer(oauth.base, oauth.clientId)
const user = { sub: "1625", preferred_username: "yu", name: "余晓", email: "yu@example.test" }

async function read(jwt: string, keys = jwks) {
  const request = vi.fn<typeof fetch>(async () => Response.json(keys))
  vi.stubGlobal("fetch", request)
  const profile = await fetchOAuthProfile(oauth, "mock-access", jwt, new AbortController().signal)
  for (const [url, options] of request.mock.calls) {
    expect(url).toBe(oauth.base + "/oauth2/jwks")
    expect(options).toMatchObject({ credentials: "omit", cache: "no-store", redirect: "error" })
    expect(new Headers(options?.headers).has("Authorization")).toBe(false)
  }
  return profile
}

test("只通过授权服务的公钥验证 ID 令牌，忽略额外字段和外部地址", async () => {
  const jwt = issue({ ...user, other: 1 }, { jku: "https://unrelated.example.test/other" })
  expect(await read(jwt)).toEqual(user)
  expect(await read(issue({ ...user, iss: new URL(oauth.base).origin }))).toEqual(user)
})

test.each([
  { iss: "https://unrelated.example.test" }, { aud: "other" }, { azp: "other" }, { exp: 0 },
  { iat: Date.now() }, { sub: " " }, { sub: null }, { sub: 123 },
])("签发方、接收方、时间或用户 ID 无效时丢弃资料 %o", async fields => {
  expect(await read(issue({ ...user, ...fields }))).toBeUndefined()
})

test("签名、公钥或令牌格式有误时不显示资料，也不改用其他地址获取资料", async () => {
  const jwt = issue(user)
  const other = issue({ ...user, preferred_username: "other" })
  const mixed = other.slice(0, other.lastIndexOf(".")) + jwt.slice(jwt.lastIndexOf("."))
  expect(await read(mixed)).toBeUndefined()
  expect(await read(jwt, { keys: [] })).toBeUndefined()
  expect(await read(issue(user, { kid: "unknown" }))).toBeUndefined()
  expect(await read(issue(user, { alg: "none" }))).toBeUndefined()
  expect(await read("wrong")).toBeUndefined()
})
