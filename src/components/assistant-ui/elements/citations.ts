// 只处理助手展示和复制的文字，保留消息原文。末尾半个标记可能在下一帧才到齐。
export function visibleText(text: string) {
  if (!text.includes("\ue200")) return text
  return text.replace(/\ue200cite(?:\ue202turn[\w-]+)+\ue201/g, "")
    .replace(/\ue200(?:c|ci|cit|cite(?:\ue202[\w-]*)*)?$/, "")
}
