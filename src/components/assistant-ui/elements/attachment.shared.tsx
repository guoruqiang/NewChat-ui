"use client"

import { useT } from "@/i18n"
import { type FC, useState } from "react"
import { XIcon, Loader2Icon, AlertCircleIcon } from "lucide-react"
import { AttachmentPrimitive, ComposerPrimitive, MessagePrimitive } from "@assistant-ui/react"
import { Dialog, DialogTitle, DialogContent, DialogTrigger, DialogClose } from "@/components/ui/dialog"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useAttachmentState } from "./attachment-state"
import { cn } from "@/lib/utils"

type AttachmentPreviewProps = {
  src: string
  name: string
}

const AttachmentPreview: FC<AttachmentPreviewProps> = ({ src, name }) => {
  const t = useT()
  const [isLoaded, setIsLoaded] = useState(false)
  return (
    <picture className="contents">
      <img
        src={src}
        alt={t("预览 {name}", { name })}
        className={cn(
          "block h-auto max-h-[80vh] w-auto max-w-full rounded-sm object-contain transition-opacity duration-300 motion-reduce:transition-none",
          isLoaded
            ? "aui-attachment-preview-image-loaded opacity-100"
            : "aui-attachment-preview-image-loading opacity-0",
        )}
        onLoad={() => setIsLoaded(true)}
      />
    </picture>
  )
}

const ChatGPTAttachmentUI: FC = () => {
  const t = useT()
  const { isComposer, notice, src, isImage, name, typeLabel, isUploading, isError, errorMessage } =
    useAttachmentState()
  const status = isError ? t("，处理失败") : isUploading ? t("，正在处理") : ""
  const tile = (
    <TooltipTrigger
      render={<div />}
      className={cn(
        "aui-attachment-tile bg-secondary flex items-center gap-2 overflow-hidden rounded-2xl border dark:bg-white/5",
        isError && "border-destructive/60",
        src ? "cursor-zoom-in" : "cursor-default",
      )}
      role={src ? "button" : "group"}
      tabIndex={0}
      aria-label={`${src ? t("预览") : typeLabel} ${name}${status}`}
    >
      {isImage ? (
        src ? (
          <img className="size-32 rounded-md object-cover" alt={name} src={src} />
        ) : (
          <div className="flex size-12 items-center justify-center rounded-md">
            <AttachmentPrimitive.unstable_Thumb className="text-xs">{t("图片")}</AttachmentPrimitive.unstable_Thumb>
          </div>
        )
      ) : (
        <>
          <div className="bg-background flex size-12 shrink-0 items-center justify-center rounded-[9px] text-[#6b6b6b] dark:bg-[#3a3a3a] dark:text-[#9a9a9a]">
            <AttachmentPrimitive.unstable_Thumb className="max-w-full truncate px-1 text-xs">
              {/\.[^.]+$/.exec(name)?.[0] ?? typeLabel}
            </AttachmentPrimitive.unstable_Thumb>
          </div>
          <span className="min-w-0 max-w-52 pr-4 text-sm">
            <span className="block truncate">{name}</span>
            {notice && <span className="text-muted-foreground block text-xs whitespace-normal">{notice}</span>}
          </span>
        </>
      )}
      {(isUploading || isError) && (
        <div
          aria-hidden
          className={cn(
            "bg-background/60 absolute inset-0 flex items-center justify-center rounded-2xl backdrop-blur-[2px]",
            isError ? "aui-attachment-tile-error" : "aui-attachment-tile-uploading",
          )}
        >
          {isError
            ? <AlertCircleIcon className="text-destructive size-4" />
            : <Loader2Icon className="text-muted-foreground size-4 animate-spin" />}
        </div>
      )}
    </TooltipTrigger>
  )

  return (
    <AttachmentPrimitive.Root className="aui-attachment-root group/attachment relative max-w-full shrink-0">
      <TooltipProvider>
        <Tooltip>
          {src ? (
            <Dialog>
              <DialogTrigger nativeButton={false} render={tile} />
              <DialogContent showCloseButton={false} className="aui-attachment-preview-dialog-content p-2 sm:max-w-3xl">
                <DialogTitle className="sr-only">{t("预览")} {name}</DialogTitle>
                <div className="aui-attachment-preview relative mx-auto flex max-h-[80dvh] w-full items-center justify-center overflow-hidden rounded-sm">
                  <AttachmentPreview src={src} name={name} />
                </div>
                <DialogClose
                  aria-label={t("关闭预览")}
                  className="bg-foreground/60 text-background hover:bg-foreground/80 absolute top-2 right-2 grid size-8 place-items-center rounded-full"
                >
                  <XIcon className="size-5" />
                </DialogClose>
              </DialogContent>
            </Dialog>
          ) : tile}
          <TooltipContent side="top" className="wrap-anywhere">
            <AttachmentPrimitive.Name />
            {errorMessage && <p>{errorMessage}</p>}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {isComposer && (
        <AttachmentPrimitive.Remove
          aria-label={t("移除 {name}", { name })}
          title={t("移除 {name}", { name })}
          className="absolute -top-1.5 -right-1.5 flex size-7 items-center justify-center rounded-full border border-[#e5e5e5] bg-white text-[#6b6b6b] transition-all hover:bg-[#f5f5f5] hover:text-[#0d0d0d] dark:border-[#3a3a3a] dark:bg-[#1a1a1a] dark:text-[#9a9a9a] dark:hover:bg-[#252525] dark:hover:text-white"
        >
          <XIcon className="size-5" />
        </AttachmentPrimitive.Remove>
      )}
    </AttachmentPrimitive.Root>
  )
}

export const UserMessageAttachments: FC = () => (
  <div className="aui-user-message-attachments-end flex max-w-full flex-row flex-wrap justify-end gap-2">
    <MessagePrimitive.Attachments components={{ Attachment: ChatGPTAttachmentUI }} />
  </div>
)

export const ComposerAttachments: FC<{ className?: string }> = ({ className }) => (
  <div className={cn(
    "aui-composer-attachments flex max-h-[30dvh] min-w-0 flex-row flex-wrap gap-2 overflow-auto px-1.5 pt-1.5 pb-2 empty:hidden",
    className,
  )}>
    <ComposerPrimitive.Attachments components={{ Attachment: ChatGPTAttachmentUI }} />
  </div>
)
