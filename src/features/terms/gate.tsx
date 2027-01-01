import { Suspense, useSyncExternalStore, type ReactNode } from "react"
import { authStore } from "@/features/auth/auth-store"
import { lazyPart } from "@/lib/lazy"
import { useTermsAccepted } from "./accepted"

const TermsConfirmation = lazyPart(() => import("./confirmation"))

/** 登录后先确认用户协议。确认前不加载对话，所以不会读取记录，也不会发出请求。 */
export function TermsGate({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(authStore.subscribe, authStore.getSession)
  const accepted = useTermsAccepted()
  if (!session || accepted) return children
  return <Suspense><TermsConfirmation /></Suspense>
}
