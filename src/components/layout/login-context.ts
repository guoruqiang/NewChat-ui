import { createContext, useContext } from "react"

export const LoginContext = createContext<(() => void) | null>(null)

export function useLogin() {
  const login = useContext(LoginContext)
  if (!login) throw new Error("登录入口未挂载。")
  return login
}

export const ApiKeyDialogContext = createContext<(() => void) | null>(null)

export function useApiKeyDialog() {
  const open = useContext(ApiKeyDialogContext)
  if (!open) throw new Error("密钥登录入口未挂载。")
  return open
}
