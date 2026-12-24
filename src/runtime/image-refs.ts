import type { ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react"
import type { DocumentMeta } from "@/features/attachments/limits"
import { savedImage } from "@/lib/image-data"
import type { ImageMeta } from "@/lib/types"

export type ImageRef = { id: string; imageId: string; role: "user" | "assistant"; image: string; meta?: ImageMeta }

// 只遍历当前分支，扫描件的页面不作为可编辑图片。位置标识和框选工具共用。
export function messageImages(message: Pick<ThreadMessage, "id" | "role" | "content" | "attachments">, offset: number) {
  const images: ImageRef[] = []
  const { role } = message
  if (role === "system") return images
  function collect(content: ThreadMessage["content"], owner: string) {
    content.forEach((part, i) => {
      if (part.type !== "image" || !savedImage.test(part.image)) return
      const meta = part.providerMetadata?.newchat as ImageMeta | undefined
      images.push({ id: "img" + (offset + images.length + 1), role: role as ImageRef["role"],
        imageId: owner + ":" + i, image: part.image, meta })
    })
  }
  collect(message.content, message.id)
  for (const file of message.attachments ?? []) {
    const { info } = file as DocumentMeta
    if (info?.scanned || info?.scanPages || file.contentType === "application/pdf" || /\.pdf$/i.test(file.name)) continue
    collect(file.content, message.id + ":" + file.id)
  }
  return images
}

export function imageRefs(messages: readonly ThreadMessage[], recovered?: readonly ThreadAssistantMessagePart[]) {
  const refs: ImageRef[] = []
  for (const message of messages) refs.push(...messageImages(message, refs.length))
  if (recovered) refs.push(...messageImages({ id: "recovered", role: "assistant", content: recovered }, refs.length))
  return refs
}
