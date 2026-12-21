import { createContext } from "react"

// 不传参数打开列表。消息菜单传回答编号，/page 传空串取最近一次回答。
export const PageContext = createContext<{ viewing: boolean; open(answer?: string): void; close(): void } | null>(null)
