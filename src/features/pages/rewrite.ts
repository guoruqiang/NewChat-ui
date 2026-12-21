import { replaceRange, selectionPrompt, type Revision } from "@/features/artifacts/selection"
import { requestText, type TextRequest } from "@/runtime/model-adapter"
import { redactCredentials } from "@/runtime/tasks/redact"

export async function rewrite(request: TextRequest, original: string, selected: Revision, instruction: string, signal?: AbortSignal) {
  const prompt = selectionPrompt(false) + "\n" + JSON.stringify({ instruction, text: selected.text })
  const replacement = await requestText(request, prompt, "改写失败。", signal)
  return replaceRange(original, selected, redactCredentials(replacement, request.session.apiKey))
}
