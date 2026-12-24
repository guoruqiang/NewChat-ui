import { useT } from "@/i18n"
import { useAui, useAuiState } from "@assistant-ui/react"
import { previewNotice, previewUrls } from "@/lib/api/image-preview"
import { getSession } from "@/lib/api/session"
import { EllipsisIcon } from "lucide-react"
import { useState } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { grantImage } from "@/features/artifacts/grant"
import { toolOptions, useCurrentModel, useImageMode, useToolPreferences } from "@/lib/chat-options"
import { imageMeta } from "@/lib/image-data"
import { imageChoices } from "@/lib/image-options"
import { imageRefs } from "@/runtime/image-refs"
import { downloadImagePart, Image } from "./image"

// Safari 的画布不能编码 WebP，会改为返回 PNG。不支持时不显示这个选项。
const canEncode = (type: string) => document.createElement("canvas").toDataURL("image/" + type).startsWith("data:image/" + type)

function Actions({ id, image }: { id: string; image: string }) {
  const aui = useAui()
  const t = useT()
  const mode = useImageMode()
  const model = useCurrentModel()
  const { disabled } = useToolPreferences()
  const [failed, fail] = useState(false)
  const [open, show] = useState(false)
  const ready = useAuiState(s => !s.thread.isRunning && !s.thread.isDisabled)
  const editable = ready && !!model && toolOptions(model, disabled).image_generation
  const refs = open && editable ? imageRefs(aui.thread.getState().messages) : []
  const index = refs.findIndex(ref => ref.imageId === id)
  const meta = imageMeta(refs[index]?.meta)
  const missing = meta?.refs?.some(ref => !refs.slice(0, index).some(source => source.id === ref))
  function redraw(ratio?: string) {
    if (aui.thread.getState().isRunning || !meta || missing) return
    const text = ratio ? t("将比例改为 {ratio}", { ratio }) : t("重新生成图片")
    aui.thread.append({ role: "user", content: [{ type: "text", text }],
      runConfig: grantImage(id, { change: { ratio } }), metadata: { custom: { partialRevision: true, imageAction: true } } })
  }
  async function download(type: "png" | "jpeg" | "webp") {
    fail(false)
    try {
      const { rasterize } = await import("@/lib/image-canvas")
      downloadImagePart({ image: await rasterize(image, { type }) })
    } catch { fail(true) }
  }
  return <>
    <DropdownMenu open={open} onOpenChange={show}>
      <DropdownMenuTrigger aria-label={t("图片操作")} className="hover:bg-muted inline-flex size-7 items-center justify-center rounded">
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-44 rounded-xl">
        {editable && mode.available && <DropdownMenuItem onClick={() => {
          mode.choose(true, id)
          requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-chat-input]")?.focus())
        }}>{t("继续修改")}</DropdownMenuItem>}
        {meta && <>
          <DropdownMenuItem disabled={missing} onClick={() => redraw()}>{t("重新生成图片")}</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={missing}>{t("换比例")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>{imageChoices(meta.model).ratio.map(ratio =>
              <DropdownMenuItem key={ratio} onClick={() => redraw(ratio)}>{ratio}</DropdownMenuItem>)}</DropdownMenuSubContent>
          </DropdownMenuSub>
          {missing && <p className="text-muted-foreground px-2 py-1 text-xs">{t("参考图已不在当前分支。")}</p>}
        </>}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{t("下载为")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {(["png", "jpeg", "webp"] as const).filter(canEncode).map(type =>
              <DropdownMenuItem key={type} onClick={() => download(type)}>{type === "webp" ? "WebP" : type.toUpperCase()}</DropdownMenuItem>)}
            {image.startsWith("data:image/svg+xml;") && <DropdownMenuItem onClick={() => downloadImagePart({ image })}>SVG</DropdownMenuItem>}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {image.startsWith("data:image/gif;") && <p className="text-muted-foreground px-2 py-1 text-xs">{t("修改 GIF 时仅使用第一帧，无法框选重画。")}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
    {failed && <span role="alert" className="text-xs">{t("图片转换失败，请下载原图。")}</span>}
  </>
}

function Picture({ image, remote }: { image: string; remote?: boolean }) {
  const t = useT()
  const query = useAui().part.query
  const message = useAuiState(s => s.message.id)
  const imageId = !remote && query?.type === "index" ? message + ":" + query.index : undefined
  return (
    <div className="my-3 max-w-md">
      <Image.Root>
        <Image.Zoom imageId={imageId} src={image} alt={t("生成的图像")}>
          <Image.Preview src={image} alt={t("生成的图像")} referrerPolicy="no-referrer" />
        </Image.Zoom>
        {remote
          ? <a href={image} target="_blank" rel="noopener noreferrer" download className="text-sm underline">{t("打开原图下载")}</a>
          : <Image.Actions part={{ type: "image", image }}>
            {imageId && <Actions id={imageId} image={image} />}
          </Image.Actions>}
      </Image.Root>
    </div>
  )
}

function TemporaryPictures() {
  const t = useT()
  const urls = useAuiState(s => previewUrls(getSession(), s.threadListItem.remoteId, s.message.id))
  return <>
    {urls?.map((url, index) => <Picture key={index} image={url} remote />)}
    <p role="status" className="text-muted-foreground mt-1 text-sm">{t(previewNotice)}</p>
  </>
}

export default function GeneratedImage({ image }: { image?: string }) {
  return image ? <Picture image={image} /> : <TemporaryPictures />
}
