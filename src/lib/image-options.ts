import type { ImageOptions } from "./types"

export const ratios = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"]
export const resolutions = ["1K", "2K", "4K"]
// 均为 16 的倍数，边长和总像素在官方限制内，比例误差小于 1%。
const landscape: Record<string, string[]> = {
  "1:1": ["1024x1024", "2048x2048", "2880x2880"],
  "3:2": ["1536x1024", "2496x1664", "3520x2352"],
  "4:3": ["1440x1088", "2352x1760", "3312x2480"],
  "16:9": ["1664x928", "2720x1536", "3840x2160"],
  "21:9": ["1920x816", "3120x1344", "3840x1648"],
}

export function sizeOf(ratio: string, resolution = "1K"): string {
  const tier = resolutions.indexOf(resolution)
  if (landscape[ratio]) return landscape[ratio][tier]
  return landscape[ratio.split(":").reverse().join(":")][tier].split("x").reverse().join("x")
}

// 用户选定的比例和清晰度优先。只选清晰度时沿用模型给出的比例。
export function mergeSize(size: string | undefined, choice: { ratio?: string; resolution?: string }) {
  if (!choice.ratio && !choice.resolution) return size
  const own = ratios.flatMap(ratio => resolutions.map(resolution => ({ ratio, resolution })))
    .find(item => sizeOf(item.ratio, item.resolution) === size)
  const ratio = choice.ratio ?? own?.ratio ?? "1:1"
  return sizeOf(ratio, choice.resolution ?? own?.resolution)
}

// 模型可能是渠道自定义的别名。认不出版本时允许选 SVG，由接口报错，尺寸和质量只给通用值。
export function imageAbility(model: string) {
  const match = /(?:^|[/_-])gpt-image-(\d+)(?:\.(\d+))?(?=$|[-./_ ])/i.exec(model)
  const version = match ? Number(match[1]) * 100 + Number(match[2] ?? 0) : undefined
  return {
    vector: version === undefined || version >= 206,
    extended: version !== undefined && version >= 205,
    custom: version !== undefined && version >= 200,
  }
}

export function imageChoices(model: string) {
  const ability = imageAbility(model)
  return {
    format: ["png", "jpeg", "webp", ...ability.vector ? ["svg", "gif"] : []],
    ratio: ability.custom ? ratios : ratios.slice(0, 3),
    resolution: ability.custom ? resolutions : [],
    quality: ["low", "medium", "high", ...ability.extended ? ["xhigh", "max"] : []],
    count: [1, 2, 3, 4, 5, 6, 7, 8],
  }
}

export function validImageOptions(value: unknown, model: string): ImageOptions {
  const selected: ImageOptions = {}
  if (!value || typeof value !== "object") return selected
  const body = value as Record<string, unknown>
  for (const [field, choices] of Object.entries(imageChoices(model))) {
    if ((choices as unknown[]).includes(body[field])) Object.assign(selected, { [field]: body[field] })
  }
  if (selected.format === "gif") {
    const { frameCount, frameDuration } = body
    selected.frameCount = typeof frameCount === "number" && Number.isInteger(frameCount) && frameCount >= 2 && frameCount <= 16 ? frameCount : 9
    selected.frameDuration = typeof frameDuration === "number" && frameDuration % 10 === 0 && frameDuration >= 20 && frameDuration <= 2000 ? frameDuration : 200
  }
  return selected
}
