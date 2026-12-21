import type { useFolder } from "@/features/workspace-folder/entry"
import { useT } from "@/i18n"
import { useRef } from "react"
import { BotIcon, FolderIcon, FileTextIcon, PaperclipIcon, PencilIcon, PlusIcon, SlidersHorizontalIcon } from "lucide-react"
import { useLogin } from "@/components/layout/login-context"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { CurrentAssistant } from "@/features/assistants/assistant-picker"
import { useSettings } from "@/components/layout/settings-context"
import { useComposerFilePicker } from "./attachment.aui"
import { TooltipIconButton } from "./tooltip-icon-button"
import { ModeItems, ToolItems } from "./chat-tools"

export function ComposerMenu({ signedIn, workspace }: { signedIn: boolean; workspace?: ReturnType<typeof useFolder> }) {
  const t = useT()
  const login = useLogin()
  const upload = useComposerFilePicker()
  const trigger = useRef<HTMLButtonElement>(null)
  const settings = useSettings()

  function show(category: "chat" | "assistants", customPrompt = false) {
    if (signedIn && settings) settings.open({ category, customPrompt, finalFocus: trigger })
    else login()
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={trigger}
        render={
          <TooltipIconButton
            type="button"
            tooltip={t("添加附件或设置对话")}
            side="top"
            aria-label={t("添加附件或设置对话")}
            className="flex size-9 shrink-0 items-center justify-center rounded-full text-[#5d5d5d] transition-colors hover:bg-black/[0.07] hover:text-[#5d5d5d] dark:text-[#cdcdcd] dark:hover:bg-white/15 dark:hover:text-[#cdcdcd]"
          />
        }
      >
        <PlusIcon className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-56 max-w-[calc(100vw-2rem)] rounded-xl p-1.5 [&_[role=menuitem]]:min-h-9 [&_[role=menuitem]]:gap-2.5 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:px-3"
      >
        <DropdownMenuGroup>
          {!signedIn && <DropdownMenuLabel>{t("登录后可用")}</DropdownMenuLabel>}
          <DropdownMenuItem disabled={signedIn && upload.disabled} onClick={signedIn ? upload.open : login}>
            <PaperclipIcon />{upload.label}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {signedIn && <ModeItems />}
        {signedIn && workspace?.enabled && <DropdownMenuGroup>
          <DropdownMenuItem disabled={workspace.running || workspace.busy} onClick={workspace.open}>
            <FolderIcon />{t("打开文件夹")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={workspace.running || workspace.busy} onClick={workspace.review}>
            <FileTextIcon />{t("审查改动")}
          </DropdownMenuItem>
        </DropdownMenuGroup>}
        {signedIn && <ToolItems />}
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => show("assistants")}>
            <BotIcon />{t("选择助手")}
            {signedIn && <CurrentAssistant />}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => show("assistants", true)}>
            <PencilIcon />{t("自定义提示词")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => show("chat")}>
            <SlidersHorizontalIcon />{t("对话设置")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
