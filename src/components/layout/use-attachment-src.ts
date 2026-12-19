"use client"

import { useAttachmentSrc as useSource } from "@/hooks/use-attachment-src"

// 本站附件均由本机文件生成，历史记录中的外部图片地址不自动加载。
export function useAttachmentSrc() {
  const src = useSource()
  return src?.startsWith("blob:") || src?.startsWith("data:image/") ? src : undefined
}
