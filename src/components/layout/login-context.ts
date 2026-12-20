import { createContext, useContext } from "react"

export const LoginContext = createContext<(() => void) | null>(null)

export function useLogin() {
  const login = useContext(LoginContext)
  if (!login) throw new Error("登录入口未挂载。")
  return login
}
