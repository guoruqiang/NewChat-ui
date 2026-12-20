import { getLanguage, useT } from "@/i18n"
import { RefreshCwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { site } from "@/config/site"
import type { useBalance } from "./use-balance"

function currency(value: number) {
  return new Intl.NumberFormat(getLanguage(), {
    style: "currency", currency: site.quotaDisplayType,
    minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(value)
}

type BalanceState = ReturnType<typeof useBalance>

// 密钥登录时，用量接口通常只返回令牌额度。账户余额要通过 OAuth 授权登录才能查到。
const noAccount = "授权登录后可查看余额"

export function BalanceSummary({ amounts, loading }: Pick<BalanceState, "amounts" | "loading">) {
  const t = useT()
  if (amounts?.account != null) return t("账户余额") + " " + currency(amounts.account)
  return loading ? t("正在查询余额…") : t(noAccount)
}

export function BalanceItem({ amounts, loading, refresh }: BalanceState) {
  const t = useT()
  return (
    <DropdownMenuItem
      closeOnClick={false}
      disabled={loading}
      onClick={refresh}
      className="justify-between px-3 py-2"
      title={t("刷新余额")}
    >
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 tabular-nums" aria-live="polite">
        {amounts?.account != null ? (
          <>
            {t("账户余额")}
            <span className="text-lg/6 font-semibold wrap-anywhere">{currency(amounts.account)}</span>
          </>
        ) : <BalanceSummary amounts={amounts} loading={loading} />}
      </span>
      <RefreshCwIcon aria-label={t("刷新余额")} className={loading ? "animate-spin" : "text-muted-foreground"} />
    </DropdownMenuItem>
  )
}

export function QuotaSetting({ amounts, loading, refresh, account = false }: BalanceState & { account?: boolean }) {
  const t = useT()
  const value = account ? amounts?.account : amounts?.token
  const label = account ? t("账户余额") : t("令牌额度")
  return (
    <div className="flex flex-wrap items-center justify-between gap-2" role="group" aria-label={label}>
      <span className="text-muted-foreground text-sm">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span aria-live="polite" className="min-w-0 wrap-anywhere tabular-nums">
          {typeof value === "number" ? (
            <span className="text-lg/6 font-semibold">{currency(value)}</span>
          ) : value === "unlimited" ? t("无额度限制") : loading ? t("正在查询…") : account ? t(noAccount) : t("暂时无法查看")}
        </span>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("刷新{label}", { label })}
          disabled={loading} onClick={refresh}>
          <RefreshCwIcon className={loading ? "animate-spin" : "text-muted-foreground"} />
        </Button>
      </div>
    </div>
  )
}
