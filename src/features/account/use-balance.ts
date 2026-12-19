import { useEffect, useState } from "react"
import { apiClient } from "@/lib/api/client"
import type { Balance, Session } from "@/lib/types"

// 以本页登录会话为界，严格模式重复挂载和重新打开菜单都复用这次请求。
const queries = new WeakMap<Session, Promise<Balance | null>>()
type Result = { session: Session; amounts: Balance | null; loading: boolean }

export function useBalance(session: Session) {
  const [result, setResult] = useState<Result>()
  // 用同一把密钥手动重新登录也会更换授权状态，旧查询结果不能跨登录复用。
  const current = result?.session === session ? result : undefined
  const loading = current?.loading ?? true
  useEffect(() => {
    if (!loading) return
    let active = true
    const query = queries.get(session) ?? apiClient.getBalance()
    queries.set(session, query)
    void query.then(
      (amounts) => {
        if (!active) return
        // 429 或无可用字段时不打扰用户，保留上一次成功查询的值。
        setResult(previous => ({
          session, loading: false,
          amounts: amounts ?? (previous?.session === session ? previous.amounts : null),
        }))
      },
      () => {
        if (active) setResult({ session, amounts: null, loading: false })
      },
    )
    return () => { active = false }
  }, [loading, session])

  function refresh() {
    if (!current || loading) return
    queries.delete(session)
    setResult({ ...current, loading: true })
  }
  return { amounts: current?.amounts, loading, refresh }
}
