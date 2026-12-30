// 为网页文件另存 .br 和 .gz，后端按浏览器支持的格式直接发送，不在运行时压缩。
import { availableParallelism } from "node:os"
import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"

const root = resolve(process.argv[2] ?? "dist")
const types = /\.(?:html|js|mjs|css|svg|json|txt|wasm|webmanifest)$/
const smallest = 1024

const files = (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(file => file.isFile() && types.test(file.name) && file.name !== "config.json")
  .map(file => join(file.parentPath, file.name))
// 从最大的开始，免得最后只剩一个大文件在压缩。
const sizes = new Map(await Promise.all(files.map(async file => [file, (await stat(file)).size])))
const queue = files.filter(file => sizes.get(file) >= smallest).sort((a, b) => sizes.get(a) - sizes.get(b))
let before = 0, after = 0, count = 0

async function work() {
  for (let file = queue.pop(); file; file = queue.pop()) {
    const source = await readFile(file)
    const [br, gz] = await Promise.all([
      promisify(brotliCompress)(source, { params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
        [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      } }),
      promisify(gzip)(source, { level: 9 }),
    ])
    // 压缩后没有变小的不保存。
    if (br.length < source.length) await writeFile(file + ".br", br)
    if (gz.length < source.length) await writeFile(file + ".gz", gz)
    before += source.length
    after += Math.min(br.length, source.length)
    count++
  }
}
await Promise.all(Array.from({ length: availableParallelism() }, work))
const mb = size => (size / 1e6).toFixed(1) + " MB"
console.log(`已压缩 ${count} 个文件，${mb(before)} 减到 ${mb(after)}。`)
