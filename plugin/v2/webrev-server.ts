import { randomUUID } from "node:crypto"
import type { Context } from "./context"
import { WebrevRpc, type outcomes } from "./webrev-rpc"

type Outcome = { outcome: typeof outcomes.Type; text: string }

export async function setupWebrev(context: Context) {
  const pending = new Map<string, { plan: string; claim: () => void; finish: (result: Outcome) => void; claimed: boolean }>()
  const rpc = await context.rpc.register(WebrevRpc, {
    async claim({ id }) {
      const request = pending.get(id)
      if (!request || request.claimed) return { plan: null }
      request.claimed = true
      request.claim()
      return { plan: request.plan }
    },
    async finish({ id, outcome, text }) {
      const request = pending.get(id)
      if (!request?.claimed) return { accepted: false }
      pending.delete(id)
      request.finish({ outcome, text })
      return { accepted: true }
    },
  })
  return {
    dispose: () => rpc.dispose(),
    async review(sessionID: string, plan: string, signal: AbortSignal): Promise<Outcome> {
      signal.throwIfAborted()
      const id = randomUUID()
      const result = Promise.withResolvers<Outcome>()
      const abort = () => result.reject(signal.reason)
      const timer = setTimeout(() => result.resolve({ outcome: "error", text: "No agterm TUI received the review. Open this session on your Mac." }), 5000)
      pending.set(id, { plan, claimed: false, claim: () => clearTimeout(timer), finish: result.resolve })
      signal.addEventListener("abort", abort, { once: true })
      void rpc.events.emit("review", { id, sessionID }).catch(result.reject)
      try { return await result.promise }
      finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", abort)
        if (pending.delete(id)) await rpc.events.emit("cancel", { id }).catch((error) => console.error("webrev cancellation notification failed", error))
      }
    },
  }
}
