import { fromThreadMessageLike as message, type ThreadMessageLike } from "@assistant-ui/react"
import { expect, test } from "vitest"
import { imageRefs } from "./image-refs"
import { contextHistory } from "./context"

const part = { type: "image" as const, image: "data:image/png;base64,YQ==" }
const msg = (id: string, data: ThreadMessageLike) => message(data, id, { type: "complete", reason: "stop" })
const upload = msg("u", { role: "user", content: "看图", attachments: [
  { id: "p", name: "p.png", type: "image", contentType: "image/png", content: [part], status: { type: "complete" } },
  { id: "d", name: "a.pdf", type: "document", contentType: "application/pdf", content: [part], status: { type: "complete" } },
] })
const generated = msg("a", { role: "assistant", content: [part, { ...part, providerMetadata: { newchat: { prompt: "猫".repeat(81) } } }] })
const question = msg("q", { role: "user", content: "第三张" })

test("扫描页不编号，原图和生成图随当前分支编号，恢复只追加已经完成的图片", () => {
  expect(imageRefs([upload, generated, question]).map(({ id, imageId }) => [id, imageId])).toEqual([
    ["img1", "u:p:0"], ["img2", "a:0"], ["img3", "a:1"],
  ])
  expect(imageRefs([generated, question], [part]).map(ref => ref.id)).toEqual(["img1", "img2", "img3"])
  expect(imageRefs([upload, question])).toHaveLength(1)
})

test("截取上下文后编号不变，只有图片的回答保留简述，不携带旧附件字节", () => {
  const history = contextHistory([upload, generated, question], { contextCount: 2 }, undefined, "work")
  expect(history[0]).toEqual({ role: "assistant", content: "［已生成 img2］\n［已生成 img3：" + "猫".repeat(80) + "］" })
  const full = contextHistory([upload, generated, question], {}, undefined, "work")
  expect(full[0].content).toBe("看图\n［用户上传 img1］")
  expect(JSON.stringify(full)).not.toContain("base64")
})
