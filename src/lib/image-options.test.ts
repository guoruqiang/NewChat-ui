import { expect, test } from "vitest"
import { imageAbility, mergeSize, ratios, resolutions, sizeOf } from "./image-options"

test("尺寸表符合像素、比例和步长限制，单选清晰度也有效", () => {
  for (const ratio of ratios) for (const resolution of resolutions) {
    const [w, h] = sizeOf(ratio, resolution).split("x").map(Number)
    expect(w % 16 + h % 16).toBe(0)
    expect(Math.max(w, h)).toBeLessThanOrEqual(3840)
    expect(w * h).toBeGreaterThanOrEqual(655360)
    expect(w * h).toBeLessThanOrEqual(8294400)
    const [x, y] = ratio.split(":").map(Number)
    expect(Math.abs(w / h * y / x - 1)).toBeLessThan(0.01)
  }
  expect(mergeSize("auto", { resolution: "4K" })).toBe("2880x2880")
  expect(mergeSize("1024x1536", { resolution: "2K" })).toBe("1664x2496")
  expect(mergeSize("auto", {})).toBe("auto")
})

test("图像能力按实际版本和别名决定", () => {
  expect(imageAbility("gpt-image-1.5").custom).toBe(false)
  expect(imageAbility("gpt-image-2")).toEqual({ custom: true, extended: false, vector: false })
  expect(imageAbility("openai/gpt-image-2.5-2026-01-01")).toEqual({ custom: true, extended: true, vector: false })
  expect(imageAbility("gpt-image-2.6-flare").vector).toBe(true)
  expect(imageAbility("channel")).toEqual({ custom: false, extended: false, vector: true })
})
