import { del } from "idb-keyval"
import { useEffect, useState } from "react"
import { useAuiState } from "@assistant-ui/react"
import { Chart } from "@/components/assistant-ui/elements/chart-block"
import { Button } from "@/components/ui/button"
import { countLabel, useT } from "@/i18n"
import { chatStore, prefixFor } from "@/lib/storage"
import type { Session } from "@/lib/types"
import { redactCredentials } from "@/runtime/tasks/redact"
import { firstDay, readUsage, usageChanges, type Usage } from "./store"

const groups = { day: "按日", model: "按模型", threadId: "按会话" } as const

export default function UsageSettings({ session }: { session: Session }) {
  const t = useT()
  const [days, select] = useState(7)
  const [rows, setRows] = useState<Usage[]>([])
  const [error, fail] = useState(false)
  const threads = useAuiState(s => s.threads.threadItems)
  useEffect(() => {
    const load = () => readUsage(session.accountId).then(setRows, () => fail(true))
    void load()
    usageChanges.addEventListener(session.accountId, load)
    return () => usageChanges.removeEventListener(session.accountId, load)
  }, [session])
  async function clear() {
    try {
      await del(prefixFor(session.accountId) + "usage", chatStore)
      setRows([])
    } catch { fail(true) }
  }
  const start = firstDay(days)
  const recent = rows.filter(row => row.day >= start)
  const titles = new Map(threads.map(item => [item.remoteId, item.custom?.locked
    ? t("已锁定的对话") : redactCredentials(item.title || t("未命名对话"), session.apiKey)]))
  return <section className="grid min-w-0 gap-4 py-4 text-sm">
    <p>{t("本机记录，仅含本浏览器发出的请求，以 New API 控制台为准。")}</p>
    <div className="flex gap-2">
      {[7, 30].map(n => <Button key={n} variant={days === n ? "default" : "outline"} aria-pressed={days === n}
        onClick={() => select(n)}>{t(n === 7 ? "近 7 天" : "近 30 天")}</Button>)}
    </div>
    <p className="font-medium">{t("请求数")} {recent.reduce((sum, r) => sum + r.requests, 0)} · {t("合计")} {countLabel(recent.reduce((sum, r) => sum + r.input + r.output, 0), "1 token", "{n} token")}</p>
    <p className="text-muted-foreground">{t("推理 token 已包含在输出中。")}</p>
    {(Object.keys(groups) as (keyof typeof groups)[]).map(group => {
      const totals = new Map<string, Usage>()
      for (const row of recent) {
        const id = row[group]
        const total = totals.get(id)
        if (!total) totals.set(id, { ...row })
        else {
          total.requests += row.requests
          total.input += row.input
          total.output += row.output
          total.reasoning += row.reasoning
        }
      }
      const sorted = [...totals.values()].sort((a, b) => group === "day" ? b.day.localeCompare(a.day)
        : b.input + b.output - a.input - a.output || b.requests - a.requests)
      return <div key={group} className="min-w-0 overflow-x-auto">
        {group === "day" && sorted.length > 0 && <Chart type="bar" title={t("每日 token 用量")}
          x={sorted.map(row => row.day.slice(5)).reverse()}
          series={[{ name: t("输入"), data: sorted.map(row => row.input).reverse() },
            { name: t("输出"), data: sorted.map(row => row.output).reverse() }]} />}
        <table aria-label={t(groups[group])} className="w-full text-right text-xs tabular-nums [&_td]:px-1 [&_th]:px-1 [&_th]:py-2">
          <thead><tr className="border-b whitespace-nowrap">
            <th className="text-left">{t(groups[group])}</th>
            <th>{t("请求数")}</th><th>{t("输入")}</th><th>{t("输出")}</th><th>{t("推理")}</th><th>{t("合计")}</th>
          </tr></thead>
          <tbody>{sorted.map(row => <tr key={row[group]} className="border-b">
            <th className="max-w-44 truncate text-left font-normal">{group === "threadId" ?
              row.threadId ? titles.get(row.threadId) ?? t("已删除的对话") : t("临时聊天") : row[group]}</th>
            <td>{row.requests}</td><td>{row.input}</td><td>{row.output}</td><td>{row.reasoning}</td><td>{row.input + row.output}</td>
          </tr>)}</tbody>
        </table>
      </div>
    })}
    {error && <p role="alert" className="text-destructive">{t("无法读取或清空用量记录。")}</p>}
    <Button variant="outline" className="justify-self-start" disabled={!rows.length} onClick={clear}>{t("清空用量记录")}</Button>
  </section>
}
