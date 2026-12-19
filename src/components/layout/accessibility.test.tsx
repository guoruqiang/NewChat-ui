import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test } from "vitest"
import { ImageActions, ImageGenerating, ImageZoom } from "@/components/assistant-ui/elements/image"
import { AudioPlayer, VideoPlayer } from "@/components/assistant-ui/elements/media-player"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { SidebarProvider, SidebarRail, SidebarTrigger } from "@/components/ui/sidebar"

test("抽屉、对话框和侧栏的图标按钮都有中文名称", async () => {
  const sheet = render(
    <Sheet open><SheetContent><SheetTitle>对话记录</SheetTitle></SheetContent></Sheet>,
  )
  expect(await screen.findByRole("button", { name: "关闭" })).toBeDefined()
  sheet.unmount()
  const dialog = render(
    <Dialog open>
      <DialogContent><DialogTitle>设置</DialogTitle><DialogFooter showCloseButton /></DialogContent>
    </Dialog>,
  )
  expect(await screen.findAllByRole("button", { name: "关闭" })).toHaveLength(2)
  dialog.unmount()
  render(<SidebarProvider><SidebarTrigger /><SidebarRail /></SidebarProvider>)
  expect(screen.getAllByRole("button", { name: "展开或收起侧栏" })).toHaveLength(2)
})

test("图片生成、预览和操作使用中文提示", () => {
  const image = "data:image/png;base64,AA=="
  render(<>
    <ImageGenerating />
    <ImageZoom src={image}><span>缩略图</span></ImageZoom>
    <ImageActions part={{ type: "image", image }} onRegenerate={() => {}} />
  </>)
  expect(screen.getByText("正在生成图片…")).toBeDefined()
  for (const name of ["下载图片", "复制图片", "重新生成图片"]) {
    expect(screen.getByRole("button", { name })).toBeDefined()
  }
  fireEvent.click(screen.getByRole("button", { name: "放大图片" }))
  expect(screen.getByRole("dialog", { name: "图片预览" })).toBeDefined()
  fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("音视频播放控件和错误提示使用中文", () => {
  const { container } = render(<>
    <AudioPlayer src="https://example.invalid/a.mp3" />
    <VideoPlayer src="https://example.invalid/v.mp4" />
  </>)
  expect(screen.getByRole("button", { name: "播放视频" })).toBeDefined()
  expect(screen.getByRole("button", { name: "播放音频" })).toBeDefined()
  const progress = screen.getByRole("slider", { name: "播放进度" })
  expect(progress.getAttribute("aria-valuetext")).toContain("已播放")
  const audio = container.querySelector("audio")!
  fireEvent.play(audio)
  expect(screen.getByRole("button", { name: "暂停音频" })).toBeDefined()
  fireEvent.error(audio)
  expect(screen.getByRole("alert").textContent).toContain("无法播放这段音频")
})
