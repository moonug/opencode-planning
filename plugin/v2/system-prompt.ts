import type { Logger } from "./context"
import type { SessionContext } from "@opencode/plugin/session"

// The host owns the Plan-mode reminder and changed its wrapper from
// <system-reminder> to <system-update>. Match the stable phrase, never the tag,
// and append the plan_review guidance the host reminder lacks.
const MARKER = "You are in Plan mode"
const CLOSE = /<\/(system-update|system-reminder)>/
const HINT =
  "\n\nSubmit the full plan with the plan_review tool, not in chat. " +
  "Revise annotations and call plan_review again. Only an empty submission approves the plan; " +
  "do not implement changes before approval."

export async function systemTransform(_logger: Logger, event: SessionContext): Promise<void> {
  const target = findTarget(event)
  if (!target) return
  event.messages = event.messages.map((message, index) => {
    if (index !== target.message) return message
    return {
      ...message,
      content: message.content.map((part, partIndex) =>
        partIndex === target.part && part.type === "text" ? { ...part, text: addHint(part.text) } : part,
      ),
    }
  }) as typeof event.messages
}

// Only the latest reminder is touched: older ones are history, and rewriting
// them would move the cached prompt prefix every turn.
function findTarget(event: SessionContext): { message: number; part: number } | undefined {
  for (let message = event.messages.length - 1; message >= 0; message--) {
    const content = event.messages[message]?.content ?? []
    for (let part = content.length - 1; part >= 0; part--) {
      const block = content[part]
      if (block?.type !== "text") continue
      if (!block.text.includes(MARKER) || block.text.includes("plan_review")) continue
      return { message, part }
    }
  }
  return undefined
}

function addHint(text: string): string {
  return CLOSE.test(text) ? text.replace(CLOSE, `${HINT}\n</$1>`) : text + HINT
}
