import { useT } from "@/i18n"
import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export function Choice({ label, value, choices, onChange }: {
  label: string
  value: string
  choices: Record<string, string>
  onChange(value: string): void
}) {
  const t = useT()
  return (
    <div className="flex items-center justify-between gap-2 py-4">
      <span className="font-medium">{label}</span>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t("{label}，{value}", { label, value: choices[value] })}
          render={<Button variant="outline" size="lg" className="rounded-full px-4" />}
        >
          {choices[value]} <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-32 rounded-xl">
          <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
            {Object.entries(choices).map(([id, text]) => (
              <DropdownMenuRadioItem closeOnClick key={id} value={id} className="min-h-9 px-3">{text}</DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
