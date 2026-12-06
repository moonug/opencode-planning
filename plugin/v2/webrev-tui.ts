import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin/tui"
import { WebrevRpc, type outcomes } from "./webrev-rpc"

type Outcome = { outcome: typeof outcomes.Type; text: string }

export async function runWebrev(plan: string, signal: AbortSignal): Promise<Outcome> {
  const dir = mkdtempSync(join(tmpdir(), "planning-webrev-"))
  const file = join(dir, "plan.md")
  try {
    writeFileSync(file, plan, { mode: 0o600 })
    const script = fileURLToPath(new URL("../webrev/scripts/webrev.py", import.meta.url))
    return await new Promise((resolve) => {
      execFile("python3", [script, "review", file, "--title", "Plan review"], { signal, env: { ...process.env, TMPDIR: dir } }, (error, stdout, stderr) => {
        if (!error) resolve({ outcome: "submitted", text: stdout })
        else if (error.code === 2) resolve({ outcome: "dismissed", text: "" })
        else resolve({ outcome: "error", text: stderr.trim() || error.message })
      })
    })
  } finally {
    // shortcut: Keep the HTML after an interrupt so an open page still renders.
    // Remove it by page identity when agterm supports closing that exact page.
    if (signal.aborted) rmSync(file, { force: true })
    else rmSync(dir, { force: true, recursive: true })
  }
}

export function listenWebrev(context: Plugin.Context) {
  if (process.platform !== "darwin" || !process.env.AGTERM_SESSION_ID || !process.env.AGTERM_PANE_ID) return () => undefined
  const rpc = context.client.rpc(WebrevRpc)
  const active = new Map<string, AbortController>()
  const cancel = rpc.events.on("cancel", ({ data }) => active.get(data.id)?.abort())
  const review = rpc.events.on("review", async ({ data, location }) => {
    const route = context.ui.router.current()
    if (route.type !== "session" || route.sessionID !== data.sessionID || active.size) return
    const controller = new AbortController()
    active.set(data.id, controller)
    try {
      const { plan } = await rpc.claim({ id: data.id }, { location, signal: controller.signal })
      if (plan === null || controller.signal.aborted) return
      const current = context.ui.router.current()
      const result = current.type === "session" && current.sessionID === data.sessionID
        ? await runWebrev(plan, controller.signal).catch((error) => ({ outcome: "error" as const, text: String(error) }))
        : { outcome: "error" as const, text: "The TUI changed sessions before the review opened." }
      if (!controller.signal.aborted) await rpc.finish({ id: data.id, ...result }, { location })
    } catch (error) {
      if (!controller.signal.aborted) console.error("webrev RPC failed", error)
    } finally { active.delete(data.id) }
  })
  return () => {
    cancel()
    review()
    for (const controller of active.values()) controller.abort()
  }
}
