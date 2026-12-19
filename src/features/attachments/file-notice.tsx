import { site } from "@/config/site"

export function FileNotice({ message }: { message: string }) {
  return <span>{message}
    {site.appUrl && message.includes("上限") && (
      <a className="ml-1 underline" href={site.appUrl} target="_blank" rel="noopener noreferrer">大文件请使用 app</a>
    )}
  </span>
}
