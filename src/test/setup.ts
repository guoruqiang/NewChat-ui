/// <reference types="node" />
import "fake-indexeddb/auto"
import { configureSite } from "../config/site"
import { testConfig } from "./site"
import { webcrypto } from "node:crypto"
import { afterEach, beforeEach, vi } from "vitest"
import { cleanup } from "@testing-library/react"

configureSite(testConfig, location.origin)

if (!crypto.subtle) Object.defineProperty(crypto, "subtle", { value: webcrypto.subtle })
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.IntersectionObserver ??= class {
  root = null
  rootMargin = "0px"
  thresholds = [0]
  scrollMargin = "0px"
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return [] }
}
Element.prototype.scrollTo ??= () => {}
Element.prototype.scrollIntoView ??= () => {}
window.matchMedia ??= (media) => ({
  matches: false, media, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  dispatchEvent: () => false,
})

beforeEach(() => {
  vi.stubGlobal("fetch", () => { throw new Error("请在测试中模拟接口") })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, "", "/")
})
