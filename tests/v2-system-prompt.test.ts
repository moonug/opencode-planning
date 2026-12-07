import { strict as assert } from "node:assert"
import { test } from "bun:test"
import { systemTransform } from "../plugin/v2/system-prompt"

const reminder = (tag: "system-update" | "system-reminder") =>
  `<${tag}>
You are in Plan mode. Discuss the plan with the user directly in the conversation. Do not create or update plan files unless the user explicitly asks you to; when they do, write them only in:
/Users/x/.opencode/plan

Do not modify any other files or ask a subagent to do so.

You remain in Plan mode until the user switches agents. If the user asks you to implement changes, do not do so. Tell them they need to switch agents.
</${tag}>`

function eventWith(text: string) {
  return { messages: [{ role: "user", content: [{ type: "text", text }] }] } as never
}

const textOf = (event: never) => (event as any).messages[0].content[0].text as string
const log = async () => {}

test("adds plan_review guidance to the 2.4.1 plan reminder", async () => {
  const event = eventWith(reminder("system-update"))
  await systemTransform(log, event)
  assert.ok(textOf(event).includes("plan_review"), textOf(event))
  assert.ok(textOf(event).includes("</system-update>"), textOf(event))
  assert.ok(textOf(event).includes("/Users/x/.opencode/plan"), textOf(event))
})

test("handles the legacy reminder and stays idempotent", async () => {
  const event = eventWith(reminder("system-reminder"))
  await systemTransform(log, event)
  const once = textOf(event)
  await systemTransform(log, event)
  assert.equal(textOf(event), once)
  assert.equal((once.match(/Submit the full plan/g) ?? []).length, 1, once)
})

test("leaves unrelated text alone", async () => {
  const event = eventWith("just a plan")
  await systemTransform(log, event)
  assert.equal(textOf(event), "just a plan")
})
