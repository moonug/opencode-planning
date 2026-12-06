import type { Logger } from "./context"
import type { SessionContext } from "@opencode/plugin/session"

const PREFIX = "<system-reminder>\nYou are in Plan mode. Discuss the plan with the user directly in the conversation. Do not create or update plan files unless the user explicitly asks you to; when they do, write them only in:\n"
const SUFFIX = "\n\nDo not modify any other files or ask a subagent to do so.\n\nYou remain in Plan mode until the user switches agents. If the user asks you to implement changes, do not do so. Tell them they need to switch agents.\n</system-reminder>"

export async function systemTransform(_logger: Logger, event: SessionContext): Promise<void> {
  event.messages = event.messages.map((message) => ({ ...message,
    content: message.content.map((part) => {
      if (part.type !== "text" || !part.text.startsWith(PREFIX) || !part.text.endsWith(SUFFIX)) return part
      const directory = part.text.slice(PREFIX.length, -SUFFIX.length)
      if (!directory || directory.includes("\n")) return part
      return { ...part, text: `<system-reminder>\nYou are in Plan mode. Do not create or update plan files unless the user explicitly asks you to; when they do, write them only in:\n${directory}\n\nDo not modify any other files or ask a subagent to do so.\n\nSubmit the full plan with the plan_review tool, not in chat. Use the default web review unless the user requests mode editor. Do not switch to editor on cancellation or failure. Revise annotations and call plan_review again in the same mode. In editor mode an empty diff approves the plan. In webrev mode only Submit with no notes approves it. Do not implement changes before approval.\n</system-reminder>` }
    }),
  })) as typeof event.messages
}
