import { useT } from "@/i18n"
import { useAui, useAuiState } from "@assistant-ui/react"
import { previewNotice, previewUrls } from "@/lib/api/image-preview"
import { getSession } from "@/lib/api/session"
import { Image } from "./image"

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
          : <Image.Actions part={{ type: "image", image }} />}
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
