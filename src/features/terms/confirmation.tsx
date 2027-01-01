import { useT } from "@/i18n"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useTheme } from "@/components/layout/theme"
import { site } from "@/config/site"
import { authStore } from "@/features/auth/auth-store"
import { acceptTerms } from "./accepted"
import { TermsText } from "./terms-text"

export default function TermsConfirmation() {
  const t = useT()
  useTheme()
  return (
    <AlertDialog open>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] data-[size=default]:max-w-lg data-[size=default]:sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("用户协议")}</AlertDialogTitle>
          <AlertDialogDescription>{t("请阅读并同意用户协议，然后继续使用。")}</AlertDialogDescription>
        </AlertDialogHeader>
        {site.termsUrl
          ? <a className="w-fit text-sm underline" href={site.termsUrl} target="_blank" rel="noopener noreferrer">{t("查看用户协议")}</a>
          : <TermsText />}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => void authStore.signOut()}>{t("退出登录")}</AlertDialogCancel>
          <AlertDialogAction onClick={acceptTerms}>{t("同意并继续")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
