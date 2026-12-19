import { generateKeyPairSync, sign } from "node:crypto"

// 单元测试和浏览器测试共用同一套模拟签发流程，每次临时生成密钥。
export function mockIssuer(issuer: string, clientId: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "mock-key", alg: "RS256", use: "sig" }
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  function issue(profile: object, extraHeader: object = {}) {
    const now = Math.floor(Date.now() / 1000)
    const header = encode({ kid: jwk.kid, alg: jwk.alg, typ: "JWT", ...extraHeader })
    const body = encode({ iss: issuer, aud: clientId, iat: now, exp: now + 3600, ...profile })
    const content = header + "." + body
    return content + "." + sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64url")
  }
  return { jwks: { keys: [jwk] }, issue }
}
