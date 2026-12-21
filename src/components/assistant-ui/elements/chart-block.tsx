import { useId, type ReactNode } from "react"
import { useT } from "@/i18n"
import { mono, paper } from "./surfaces"

type ChartData = {
  type: "bar" | "line" | "pie" | "scatter"
  title?: string
  x: string[] | number[]
  series: { name: string; data: number[] }[]
}

function valid(value: unknown): value is ChartData {
  if (!value || typeof value !== "object") return false
  const { title, type, x, series } = value as ChartData
  return ["bar", "line", "pie", "scatter"].includes(type) &&
    (title === undefined || typeof title === "string") &&
    Array.isArray(x) && x.length > 0 && (x.every(Number.isFinite) || x.every(v => typeof v === "string")) &&
    Array.isArray(series) && series.length > 0 && series.every(s =>
      typeof s?.name === "string" && Array.isArray(s.data) && s.data.length === x.length &&
      s.data.every(Number.isFinite) && (type !== "pie" || s.data.every(v => v >= 0) &&
        s.data.some(v => v > 0) && Number.isFinite(s.data.reduce((a, b) => a + b, 0))))
}

const color = (i: number) => "hsl(" + (215 + i * 137.5) % 360 + " 67% 51%)"
const tick = (value: number) => Math.abs(value) > 1e307 ? value.toExponential(3) : String(Number(value.toPrecision(4)))

function fraction(value: number, low: number, high: number) {
  // 两端各自有限时，跨零相减仍可能溢出。
  const scale = Number.isFinite(high - low) ? 1 : 2
  return (value / scale - low / scale) / (high / scale - low / scale || 1)
}

export function Chart({ type, title, x, series }: ChartData) {
  const t = useT()
  const label = title || t("图表")
  const id = useId()
  const descriptions = series.map(s => s.name + " · " + s.data.map((v, i) => x[i] + " = " + v).join(", "))
  const pie = type === "pie"
  const numeric = type !== "bar" && typeof x[0] === "number"
  const values = series.flatMap(s => s.data)
  const low = values.reduce((a, b) => Math.min(a, b), 0)
  const high = values.reduce((a, b) => Math.max(a, b), 0)
  const min = numeric ? (x as number[]).reduce((a, b) => Math.min(a, b)) : 0
  const max = numeric ? (x as number[]).reduce((a, b) => Math.max(a, b)) : x.length - 1
  const step = Math.max(type === "bar" ? series.length * 10 : 8, 320 / x.length)
  const width = step * x.length
  const px = (i: number) => 68 + step / 2 + (max === min ? (width - step) / 2 :
    fraction(numeric ? Number(x[i]) : i, min, max) * (width - step))
  const py = (v: number) => 170 - fraction(v, low, high) * 150
  const legend = pie ? x : series.map(s => s.name)
  return <div data-slot="chart" className={paper + " flex w-full min-w-0 flex-col gap-3 rounded-2xl p-4"}>
    {title && <div className="text-sm font-medium wrap-anywhere">{title}</div>}
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {legend.map((name, i) => <span key={i} className="flex min-w-0 items-center gap-1.5 wrap-anywhere">
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color(i) }} />{name}
      </span>)}
    </div>
    {pie ? <div className="flex flex-wrap justify-center gap-4">
      {series.map(({ name, data }, i) => {
        const total = data.reduce((a, b) => a + b)
        let offset = 0
        return <figure key={i} className="min-w-0 text-center text-xs">
          <svg role="img" aria-label={label + " · " + name} aria-describedby={id + i} viewBox="0 0 100 100" className="mx-auto size-36">
            <desc id={id + i}>{descriptions[i]}</desc>
            {data.map((value, j) => {
              const start = offset
              const size = value / total * 100
              offset += size
              return <circle key={j} cx="50" cy="50" r="25" fill="none" strokeWidth="50" stroke={color(j)}
                pathLength="100" strokeDasharray={size + " " + (100 - size)} strokeDashoffset={-start} transform="rotate(-90 50 50)">
                <title>{x[j] + " · " + value}</title>
              </circle>
            })}
          </svg>
          <figcaption className="mt-2 wrap-anywhere">{name}</figcaption>
        </figure>
      })}
    </div> : <div className="min-w-0 overflow-x-auto">
      <svg role="img" aria-label={label} aria-describedby={id} viewBox={"0 0 " + (width + 100) + " 203"}
        style={{ minWidth: width + 100 > 420 ? width + 100 : 300 }} className={mono + " w-full fill-current [&_text]:text-[14px] sm:[&_text]:text-[11px]"}>
        <desc id={id}>{descriptions.join(". ")}</desc>
        {[...new Set([high, 0, low])].map(v => <g key={v}>
          <line x1={68} x2={68 + width} y1={py(v)} y2={py(v)} className="stroke-foreground/15" />
          <text x={62} y={py(v) + 4} textAnchor="end">{tick(v)}</text>
        </g>)}
        {numeric ? [...new Set([min, max])].map(v => <text key={v} x={px((x as number[]).indexOf(v))} y={193} textAnchor="middle">{tick(v)}</text>) :
          x.map((v, i) => i % Math.ceil(62 / step) === 0 &&
            <text key={i} x={px(i)} y={193} textAnchor="middle">
              {String(v).length > 7 ? String(v).slice(0, 6) + "…" : v}
            </text>)}
        {series.map(({ name, data }, j) => <g key={j} fill={color(j)}>
          {type === "line" && <polyline points={data.map((v, i) => px(i) + "," + py(v)).join(" ")}
            fill="none" stroke={color(j)} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
          {data.map((v, i) => {
            const info = <title>{name + " · " + x[i] + " · " + v}</title>
            const bar = Math.min(48, step * 0.7 / series.length)
            return type === "bar" ? <rect key={i} x={px(i) + bar * (j - series.length / 2)} y={Math.min(py(v), py(0))}
              width={bar * 0.93} height={Math.abs(py(v) - py(0))} rx="1.5">{info}</rect>
              : <circle key={i} cx={px(i)} cy={py(v)} r="3">{info}</circle>
          })}
        </g>)}
      </svg>
    </div>}
  </div>
}

export default function ChartBlock({ code, children }: { code: string; children: ReactNode }) {
  const t = useT()
  let data: unknown
  try { data = JSON.parse(code) }
  catch { data = null }
  return valid(data) ? <Chart type={data.type} title={data.title} x={data.x} series={data.series} /> : <>
    <p role="alert" className="text-destructive px-3 pt-2 text-xs">{t("图表数据格式错误")}</p>
    {children}
  </>
}
