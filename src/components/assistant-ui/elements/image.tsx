"use client";

import { useAui, useAuiState } from "@assistant-ui/react"
import { grantImage } from "@/features/artifacts/grant"
import { branchImage } from "@/lib/api/images"
import { getSession } from "@/lib/api/session"
import { toolOptions, useCurrentModel, useToolPreferences } from "@/lib/chat-options"
import { translate, useT } from "@/i18n"
import {
  memo,
  useState,
  useEffect,
  useCallback,
  useRef,
  type PropsWithChildren,
} from "react";
import { createPortal } from "react-dom";
import { cva, type VariantProps } from "class-variance-authority";
import {
  CopyIcon,
  DownloadIcon,
  ImageIcon,
  ImageOffIcon,
  Loader2Icon,
  RefreshCwIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import type {
  ImageMessagePart,
  ImageMessagePartComponent,
} from "@assistant-ui/react";
import { cn } from "@/lib/utils";
import { hostOf, safeHref } from "../utils/href";

const extensionForMimeType = (mimeType?: string): string => {
  switch (mimeType) {
    case "image/png":
      return "png";
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/svg+xml":
      return "svg";
    default:
      return "png";
  }
};

const dataUriToBlob = (dataUri: string): Blob | null => {
  const commaIndex = dataUri.indexOf(",");
  const meta = commaIndex >= 0 ? dataUri.slice(0, commaIndex) : dataUri;
  const data = commaIndex >= 0 ? dataUri.slice(commaIndex + 1) : "";
  const mime =
    meta.match(/data:([^;]+)/i)?.[1]?.toLowerCase() ??
    "application/octet-stream";
  if (!/;base64/i.test(meta)) {
    const parts: BlobPart[] = [];
    let last = 0;
    for (const match of data.matchAll(/(?:%[\da-f]{2})+/gi)) {
      if (match.index > last) parts.push(data.slice(last, match.index));
      const run = match[0];
      const escaped = new Uint8Array(run.length / 3);
      for (let index = 0; index < escaped.length; index++) {
        escaped[index] = Number.parseInt(
          run.slice(index * 3 + 1, index * 3 + 3),
          16,
        );
      }
      parts.push(escaped);
      last = match.index + run.length;
    }
    parts.push(data.slice(last));
    return new Blob(parts, { type: mime });
  }
  let bytes: string;
  try {
    const base64 = data.replace(/%([\da-f]{2})/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    bytes = atob(base64);
  } catch {
    return null;
  }
  const arr = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
  return new Blob([arr], { type: mime });
};

const mimeFromImage = (image: string): string | undefined =>
  image.match(/^data:([^;,]+)/i)?.[1]?.toLowerCase();

const defaultFilenameFromImage = (image: string): string => {
  const mime = mimeFromImage(image);
  if (mime) return `${translate("图片")}.${extensionForMimeType(mime)}`;
  try {
    const path = new URL(image, document.baseURI).pathname;
    const encodedBasename = path.split("/").pop() ?? "";
    let basename = encodedBasename;
    try {
      basename = decodeURIComponent(encodedBasename);
    } catch {}
    if (/\.(png|jpe?g|webp|gif|svg)$/i.test(basename)) return basename;
  } catch {}
  return translate("图片") + ".png";
};

const safeImageDownloadHref = (image: string): string | null => {
  try {
    const url = new URL(image, document.baseURI);
    return url.protocol === "http:" ||
      url.protocol === "https:" ||
      url.protocol === "blob:"
      ? image
      : null;
  } catch {
    return null;
  }
};

export const downloadImagePart = (
  part: Pick<ImageMessagePart, "image" | "filename">,
): void => {
  if (typeof document === "undefined") return;
  const filename = part.filename ?? defaultFilenameFromImage(part.image);
  const isDataUri = /^data:/i.test(part.image);
  const blob = isDataUri ? dataUriToBlob(part.image) : null;
  if (isDataUri && !blob) return;
  const objectUrl = blob ? URL.createObjectURL(blob) : null;
  const href = objectUrl ?? safeImageDownloadHref(part.image);
  if (!href) return;
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 40_000);
};

const copyImagePart = async (
  part: Pick<ImageMessagePart, "image">,
): Promise<void> => {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof ClipboardItem === "undefined"
  ) {
    throw new Error(translate("当前浏览器无法使用剪贴板。"));
  }
  const image = /^data:image\/(jpeg|webp|gif|svg\+xml);/i.test(part.image)
    ? await (await import("@/lib/image-canvas")).rasterize(part.image) : part.image
  const blob = /^data:/i.test(image)
    ? dataUriToBlob(image)
    : await fetch(part.image).then((r) => r.blob());
  if (!blob) return;
  const mime = mimeFromImage(image) ?? blob.type ?? "image/png";
  await navigator.clipboard.write([new ClipboardItem({ [mime]: blob })]);
};

const imageVariants = cva(
  "aui-image-root relative overflow-hidden rounded-lg",
  {
    variants: {
      variant: {
        outline: "border-border border",
        ghost: "",
        muted: "bg-muted/50",
      },
      size: {
        sm: "max-w-64",
        default: "max-w-96",
        lg: "max-w-[512px]",
        full: "w-full",
      },
    },
    defaultVariants: {
      variant: "outline",
      size: "default",
    },
  },
);

export type ImageRootProps = React.ComponentProps<"div"> &
  VariantProps<typeof imageVariants>;

function ImageRoot({
  className,
  variant,
  size,
  children,
  ...props
}: ImageRootProps) {
  return (
    <div
      data-slot="image-root"
      data-variant={variant}
      data-size={size}
      className={cn(imageVariants({ variant, size, className }))}
      {...props}
    >
      {children}
    </div>
  );
}

type ImagePreviewProps = Omit<React.ComponentProps<"img">, "children"> & {
  containerClassName?: string | undefined;
  ratio?: "auto" | "1:1" | "4:3" | "16:9" | "9:16" | undefined;
  fit?: "cover" | "contain" | undefined;
};

function ImagePreview({
  className,
  containerClassName,
  ratio = "auto",
  fit = "contain",
  onLoad,
  onError,
  alt = translate("图片"),
  src,
  ...props
}: ImagePreviewProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | undefined>(undefined);
  const [errorSrc, setErrorSrc] = useState<string | undefined>(undefined);

  const loaded = loadedSrc === src;
  const error = errorSrc === src;
  const fixedRatio = ratio !== "auto";
  const ratioClassName =
    ratio === "1:1"
      ? "aspect-square"
      : ratio === "4:3"
        ? "aspect-[4/3]"
        : ratio === "16:9"
          ? "aspect-video"
          : ratio === "9:16"
            ? "aspect-[9/16]"
            : undefined;

  useEffect(() => {
    const image = imgRef.current;
    if (typeof src !== "string" || !image?.complete) return;
    if (image.naturalWidth > 0) setLoadedSrc(src);
    else setErrorSrc(src);
  }, [src]);

  return (
    <div
      data-slot="image-preview"
      className={cn(
        "relative",
        fixedRatio ? ratioClassName : "min-h-32",
        containerClassName,
      )}
    >
      {!loaded && !error && (
        <div
          data-slot="image-preview-loading"
          className="bg-muted/50 absolute inset-0 flex items-center justify-center"
        >
          <ImageIcon className="text-muted-foreground size-8 animate-pulse" />
        </div>
      )}
      {error ? (
        <div
          data-slot="image-preview-error"
          className={cn(
            "bg-muted/50 flex min-h-32 items-center justify-center p-4",
            fixedRatio && "absolute inset-0",
          )}
        >
          <ImageOffIcon className="text-muted-foreground size-8" />
        </div>
      ) : (
        // A picture wrapper marks a deliberate native img for the Next.js lint, because
        // next/image needs per-host config for runtime URLs and only exists in Next.js.
        <picture className="contents">
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            className={cn(
              fixedRatio
                ? cn("block h-full w-full", {
                    "object-cover": fit === "cover",
                    "object-contain": fit === "contain",
                  })
                : "block h-auto w-full object-contain",
              !loaded && "invisible",
              className,
            )}
            onLoad={(e) => {
              if (typeof src === "string") setLoadedSrc(src);
              onLoad?.(e);
            }}
            onError={(e) => {
              if (typeof src === "string") setErrorSrc(src);
              onError?.(e);
            }}
            {...props}
          />
        </picture>
      )}
    </div>
  );
}

export type ImageSourceProps = {
  label?: string | undefined;
  url?: string | undefined;
  iconUrl?: string | undefined;
} & React.ComponentProps<"div">;

function ImageSource({
  className,
  label,
  url,
  iconUrl,
  ...props
}: ImageSourceProps) {
  const t = useT()
  const href = safeHref(url);
  const host = hostOf(url);
  const displayLabel = label || host;
  const [failedIconUrl, setFailedIconUrl] = useState<string | undefined>();

  if (!displayLabel) return null;

  const showIcon = iconUrl !== undefined && failedIconUrl !== iconUrl;

  return (
    <div
      data-slot="image-source"
      className={cn(
        "text-muted-foreground flex items-center gap-2 border-t px-2 py-1.5 text-xs",
        className,
      )}
      {...props}
    >
      {showIcon ? (
        <picture className="contents">
          <img
            data-slot="image-source-icon"
            src={iconUrl}
            alt=""
            className="size-4 shrink-0 rounded-sm"
            onError={() => setFailedIconUrl(iconUrl)}
          />
        </picture>
      ) : (
        <span
          data-slot="image-source-icon-fallback"
          aria-hidden="true"
          className="bg-muted flex size-4 shrink-0 items-center justify-center rounded-sm text-[10px] font-medium"
        >
          {displayLabel.charAt(0).toUpperCase()}
        </span>
      )}
      {href ? (
        <a
          data-slot="image-source-label"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-foreground truncate"
        >
          {displayLabel}
          <span className="sr-only">{t("（在新标签页打开）")}</span>
        </a>
      ) : (
        <span data-slot="image-source-label" className="truncate">
          {displayLabel}
        </span>
      )}
    </div>
  );
}

function ImageFilename({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  if (!children) return null;

  return (
    <span
      data-slot="image-filename"
      className={cn(
        "text-muted-foreground block truncate px-2 py-1.5 text-xs",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

type RegionProps = { imageId: string; src: string; close(): void }

function ImageRegion(props: RegionProps) {
  const t = useT()
  const model = useCurrentModel()
  const { disabled } = useToolPreferences()
  const editable = useAuiState(s => !s.thread.isRunning && branchImage(s.thread.messages, props.imageId) === props.src)
  const [size, setSize] = useState<{ width: number; height: number }>()
  if (!editable || !model || !toolOptions(model, disabled).image_generation) return null
  if (props.src.startsWith("data:image/gif;")) return <span className="absolute bottom-5 rounded-lg bg-black/80 p-2 text-sm text-white">
    {t("修改 GIF 时仅使用第一帧，无法框选重画。")}
  </span>
  if (!size) return <button type="button" className="bg-background text-foreground absolute bottom-5 rounded-full px-4 py-2 text-sm"
    onClick={event => {
      event.stopPropagation()
      const image = event.currentTarget.parentElement!.querySelector("img")!
      if (image.naturalWidth) setSize({ width: image.naturalWidth, height: image.naturalHeight })
    }}>{t("编辑区域")}</button>
  return <ImageMask {...props} {...size} />
}

// 可编辑权限变化时与画布一起卸载，不能沿用旧选区。
function ImageMask({ imageId, src, close, width, height }: RegionProps & { width: number; height: number }) {
  const t = useT()
  const aui = useAui()
  const canvas = useRef<HTMLCanvasElement>(null)
  const start = useRef<[number, number]>(undefined)
  const [selected, select] = useState<{ x: number; y: number; width: number; height: number }>()
  const [description, describe] = useState("")
  const [saving, save] = useState(false)
  const [failed, fail] = useState(false)
  useEffect(() => { canvas.current!.focus() }, [])

  function draw(x: number, y: number, w: number, h: number) {
    const ctx = canvas.current!.getContext("2d")!
    ctx.fillRect(0, 0, width, height)
    ctx.clearRect(x, y, w, h)
    select(!start.current && w && h ? { x, y, width: w, height: h } : undefined)
  }

  function drag(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || saving) return
    const target = event.currentTarget
    const rect = target.getBoundingClientRect()
    const x = Math.max(0, Math.min(width, Math.round((event.clientX - rect.left) * width / rect.width)))
    const y = Math.max(0, Math.min(height, Math.round((event.clientY - rect.top) * height / rect.height)))
    if (event.type === "pointerdown") {
      target.setPointerCapture(event.pointerId)
      start.current = [x, y]
    }
    if (!start.current) return
    const [left, top] = start.current
    if (event.type === "pointerup") start.current = undefined
    draw(Math.min(x, left), Math.min(y, top), Math.abs(x - left), Math.abs(y - top))
  }

  function adjust(event: React.KeyboardEvent<HTMLCanvasElement>) {
    if (saving || start.current || event.nativeEvent.isComposing) return
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft")
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp")
    if (!dx && !dy) return
    event.preventDefault()
    if (!selected) return draw(Math.floor(width / 4), Math.floor(height / 4), Math.ceil(width / 2), Math.ceil(height / 2))
    const { x, y, width: w, height: h } = selected
    if (event.shiftKey) draw(x, y, Math.max(1, Math.min(w + dx, width - x)), Math.max(1, Math.min(h + dy, height - y)))
    else draw(Math.max(0, Math.min(x + dx, width - w)), Math.max(0, Math.min(y + dy, height - h)), w, h)
  }

  return <form onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      event.stopPropagation()
      if (event.key === "Enter") event.preventDefault()
    }
  }} className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-y-auto bg-black px-4 text-sm text-white"
    onClick={event => event.stopPropagation()} onSubmit={event => {
      event.preventDefault()
      if (!selected || saving) return
      const session = getSession()
      const target = canvas.current!
      save(true)
      target.toBlob(mask => {
        if (canvas.current !== target || session !== getSession()) return
        if (!mask) {
          fail(true)
          save(false)
          return
        }
        const { messages, isRunning } = aui.thread.getState()
        if (isRunning || branchImage(messages, imageId) !== src) return
        aui.thread.append({ role: "user", content: [{ type: "text", text: description.trim() }],
          runConfig: grantImage(imageId, { mask, region: selected }), metadata: { custom: { partialRevision: true, imageRegion: true } } })
        close()
      }, "image/png")
    }}>
    <span className="text-center">{t("拖动框选要修改的区域")}<br />{t("方向键框选或移动，Shift + 方向键调整大小")}</span>
    {src.startsWith("data:image/svg+xml;") && <span>{t("框选重画会将 SVG 转为 PNG。")}</span>}
    <div className="relative shrink-0" style={{ width: "min(90vw, " + 55 * width / height + "dvh)" }}>
      <img src={src} alt={t("生成的图像")} className="block w-full select-none" draggable={false} />
      <canvas ref={canvas} width={width} height={height} tabIndex={0} aria-label={t("编辑区域")}
        aria-description={t("方向键框选或移动，Shift + 方向键调整大小")} onKeyDown={adjust}
        className="absolute inset-0 size-full cursor-crosshair touch-none opacity-60 focus-visible:outline-2 focus-visible:outline-white"
        onPointerDown={drag} onPointerMove={drag} onPointerUp={drag} onPointerCancel={() => { start.current = undefined; draw(0, 0, 0, 0) }} />
      <span role="status" className="sr-only">{selected && t("左上角 {x}, {y}，宽 {width}，高 {height}", selected)}</span>
    </div>
    <div className="flex w-full max-w-xl items-center gap-2 rounded-[28px] bg-white p-2 text-[#0d0d0d] dark:bg-[#212121] dark:text-[#ececec]">
      <input aria-label={t("描述要做的修改")} placeholder={t("描述要做的修改")} value={description}
        onChange={event => describe(event.target.value)} className="min-w-0 flex-1 bg-transparent px-2 text-base outline-none" />
      <button type="submit" disabled={saving || !selected || !description.trim()}
        className="rounded-full bg-[#0d0d0d] px-3 py-2 text-white disabled:opacity-30 dark:bg-white dark:text-black">{t("局部重画")}</button>
    </div>
    {failed && <p role="alert">{t("无法生成遮罩，请重新框选。")}</p>}
  </form>
}

type ImageZoomProps = PropsWithChildren<{
  imageId?: string;
  onEdit?(): void;
  src: string;
  alt?: string;
}>;

function ImageZoom({ src, imageId, onEdit, alt = translate("图片预览"), children }: ImageZoomProps) {
  const t = useT()
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  const handleOpen = useCallback(() => setIsOpen(true), []);
  const handleClose = useCallback(() => {
    setIsOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        handleClose();
        return;
      }
      if (e.key !== "Tab") return;
      const focusables = overlayRef.current?.querySelectorAll<HTMLElement>(
        'a[href], input, button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const first = focusables?.[0];
      const last = focusables?.[focusables.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) closeRef.current?.focus();
  }, [isOpen]);

  return (
    <>
      <div
        ref={triggerRef}
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.click();
          } else if (e.key === " ") {
            e.preventDefault();
          }
        }}
        onKeyUp={(e) => {
          if (e.key === " ") e.currentTarget.click();
        }}
        role="button"
        tabIndex={0}
        className="aui-image-zoom-trigger cursor-zoom-in"
        aria-label={t("放大图片")}
      >
        {children}
      </div>
      {isOpen &&
        createPortal(
          <div
            ref={overlayRef}
            data-slot="image-zoom-overlay"
            role="dialog"
            aria-modal="true"
            className="aui-image-zoom-overlay fade-in animate-in fixed inset-0 z-50 flex items-center justify-center bg-black/80 duration-200"
            onClick={handleClose}
            aria-label={t("图片预览")}
          >
            <picture className="contents">
              <img
                data-slot="image-zoom-content"
                src={src}
                alt={alt}
                className="aui-image-zoom-content fade-in zoom-in-95 animate-in max-h-[90%] max-w-[90%] cursor-zoom-out object-contain duration-200"
                onClick={(e) => {
                  e.stopPropagation();
                  handleClose();
                }}
              />
            </picture>
            {imageId && <ImageRegion imageId={imageId} src={src} close={() => { handleClose(); onEdit?.() }} />}
            <button
              ref={closeRef}
              type="button"
              aria-label={t("关闭图片预览")}
              onClick={(e) => {
                e.stopPropagation();
                handleClose();
              }}
              className="text-muted-foreground hover:text-foreground bg-background/80 absolute end-4 top-4 rounded-md p-2"
            >
              <XIcon className="size-5" />
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

function ImageGenerating({ className }: { className?: string }) {
  const t = useT()
  return (
    <div
      data-slot="image-generating"
      className={cn(
        "bg-muted/50 flex min-h-32 items-center justify-center p-4",
        className,
      )}
    >
      <Loader2Icon className="text-muted-foreground size-8 animate-spin" />
      <span className="sr-only">{t("正在生成图片…")}</span>
    </div>
  );
}

function ImageContentFilterError({
  className,
  reason,
}: {
  className?: string;
  reason?: string;
}) {
  const t = useT()
  return (
    <div
      data-slot="image-content-filter-error"
      className={cn(
        "bg-muted/50 flex min-h-32 flex-col items-center justify-center gap-2 p-4 text-center",
        className,
      )}
    >
      <ShieldAlertIcon className="text-muted-foreground size-8" />
      <p className="text-sm font-medium">{t("无法生成图片")}</p>
      {reason && <p className="text-muted-foreground text-xs">{reason}</p>}
    </div>
  );
}

export type ImageActionsProps = {
  children?: React.ReactNode;
  part: ImageMessagePart;
  /**
   * Wire to your own generation call to show a regenerate button. The button
   * renders only when this is set and the part carries a `prompt`.
   */
  onRegenerate?: () => void | Promise<void>;
  className?: string;
};

function RegenerateButton({
  onRegenerate,
}: {
  onRegenerate: () => void | Promise<void>;
}) {
  const t = useT()
  const [isRegenerating, setIsRegenerating] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        setIsRegenerating(true);
        try {
          await onRegenerate();
        } catch {
        } finally {
          setIsRegenerating(false);
        }
      }}
      disabled={isRegenerating}
      data-slot="image-regenerate"
      aria-label={t("重新生成图片")}
      className="hover:bg-muted inline-flex size-7 items-center justify-center rounded disabled:opacity-50"
    >
      <RefreshCwIcon
        className={cn("size-4", isRegenerating && "animate-spin")}
      />
    </button>
  );
}

function ImageActions({ part, onRegenerate, className, children }: ImageActionsProps) {
  const t = useT()
  return (
    <div
      data-slot="image-actions"
      className={cn("flex items-center gap-1 p-1", className)}
    >
      <button
        type="button"
        onClick={() => downloadImagePart(part)}
        data-slot="image-download"
        aria-label={t("下载图片")}
        className="hover:bg-muted inline-flex size-7 items-center justify-center rounded"
      >
        <DownloadIcon className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => {
          copyImagePart(part).catch(() => {});
        }}
        data-slot="image-copy"
        aria-label={t("复制图片")}
        className="hover:bg-muted inline-flex size-7 items-center justify-center rounded"
      >
        <CopyIcon className="size-4" />
      </button>
      {onRegenerate && <RegenerateButton onRegenerate={onRegenerate} />}
      {children}
    </div>
  );
}

const ImageImpl: ImageMessagePartComponent = (props) => {
  const t = useT()
  const { image, filename, status } = props;

  if (status?.type === "running") {
    return (
      <ImageRoot>
        <ImageGenerating />
        <ImageFilename>{filename}</ImageFilename>
      </ImageRoot>
    );
  }

  if (status?.type === "incomplete" && status.reason === "content-filter") {
    return (
      <ImageRoot>
        <ImageContentFilterError reason={t("服务提供方已拦截这张图片。")} />
      </ImageRoot>
    );
  }

  return (
    <ImageRoot>
      <ImageZoom src={image} alt={filename || t("图片")}>
        <ImagePreview src={image} alt={filename || t("图片")} />
      </ImageZoom>
      <ImageFilename>{filename}</ImageFilename>
    </ImageRoot>
  );
};

const Image = memo(ImageImpl) as unknown as ImageMessagePartComponent & {
  Root: typeof ImageRoot;
  Preview: typeof ImagePreview;
  Source: typeof ImageSource;
  Filename: typeof ImageFilename;
  Zoom: typeof ImageZoom;
  Actions: typeof ImageActions;
  Generating: typeof ImageGenerating;
  ContentFilterError: typeof ImageContentFilterError;
};

Image.displayName = "Image";
Image.Root = ImageRoot;
Image.Preview = ImagePreview;
Image.Source = ImageSource;
Image.Filename = ImageFilename;
Image.Zoom = ImageZoom;
Image.Actions = ImageActions;
Image.Generating = ImageGenerating;
Image.ContentFilterError = ImageContentFilterError;

export {
  Image,
  ImageRoot,
  ImagePreview,
  ImageSource,
  ImageFilename,
  ImageZoom,
  ImageActions,
  ImageGenerating,
  ImageContentFilterError,
  imageVariants,
};
