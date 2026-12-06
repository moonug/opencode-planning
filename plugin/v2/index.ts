import { Schema } from "effect"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setBuildModel, planDiag } from "./commands"
import { type Context, type Tool } from "./context"
import { log } from "./helpers"
import { describeHelperFailure, describeTempPrepareFailure } from "../helper-errors"
import { exitPlanMode, type ProviderListEntry } from "./resolution"
import { systemTransform } from "./system-prompt"
import { createModelHistory } from "./model-history"
import { setupWebrev } from "./webrev-server"

const FEEDBACK_HEADER = "User reviewed the plan in their editor and made changes.\nDiff below (lines starting with + are user additions/annotations, - are removals):\n"
const REVISION_PROMPT = "\nRevise the plan to address each annotation, then call plan_review again with the revised plan. When the user closes the editor without making changes, this tool returns an empty/no-diff result and the plan is approved."

export const PlanReviewPlugin = {
  id: "opencode-plan-review",
  setup: async (context: Context) => {
    const lastShownModels = new Map<string, ProviderListEntry[]>()
    const registrations: Array<{ readonly dispose: () => Promise<void> }> = []
    const controller = new AbortController()
    const history = createModelHistory(context, controller.signal)
    const reviews = new Set<Promise<string>>()
    const webrev = await setupWebrev(context)
    const plan_review: Tool = {
      name: "plan_review",
      description: "Review a plan as rendered Markdown in agterm by default. Use mode editor to open $EDITOR instead. In webrev only Submit with no notes approves the plan. Cancel or failure never approves a web review.",
      input: Schema.Struct({ plan: Schema.String, mode: Schema.optional(Schema.Literals(["webrev", "editor"])) }),
      output: Schema.String,
      options: { codemode: false },
      execute: async (input: { plan: string; mode?: "webrev" | "editor" }, toolContext) => {
        const signal = AbortSignal.any([controller.signal, toolContext.signal])
        const useWebrev = input.mode !== "editor"
        const review = useWebrev ? webrev.review(toolContext.sessionID, input.plan, signal).then((result) => {
          if (result.outcome !== "submitted") throw new Error(`Plan not approved: ${result.outcome === "dismissed" ? "review cancelled" : result.text}`)
          return result.text
        }) : runPlanReview(input.plan, signal)
        reviews.add(review)
        const result = await review.finally(() => reviews.delete(review))
        signal.throwIfAborted()
        if (useWebrev ? result !== "" : result.trim() !== "") return textResult(useWebrev
          ? `User submitted these annotations:\n\n${result}\n\nAddress the notes and call plan_review with mode webrev again. The plan is not approved yet.`
          : FEEDBACK_HEADER + result + REVISION_PROMPT)
        const exit = await exitPlanMode(context, history, log, toolContext.sessionID, useWebrev ? "User submitted the web review without notes." : "User closed editor without changes.", signal)
        if (exit.status === "switched") return textResult(`Plan reviewed, no changes. Approved by user. Switched to build agent (${exit.target.providerID}/${exit.target.modelID}).`)
        if (exit.status === "no_model") return textResult("Plan approved, but no build model resolved. Choose one with set_build_model before continuing.")
        return textResult(`Plan approved, but the build handoff failed: ${exit.error}.`)
      },
    }
    const set_build_model: Tool = {
      name: "set_build_model",
      description: "Persist a pinned build model for this Session, or list models when empty.",
      input: Schema.Struct({ model: Schema.optional(Schema.String) }), output: Schema.String, options: { codemode: false },
      execute: async (input: { model?: string }, toolContext) => textResult(await setBuildModel(context, toolContext.sessionID, input.model ?? "", lastShownModels, history, toolContext.signal)),
    }
    const plan_diag: Tool = {
      name: "plan_diag", description: "Show or reset the native per-session Plan/Build model selections.",
      input: Schema.Struct({ reset: Schema.optional(Schema.Boolean) }), output: Schema.String, options: { codemode: false },
      execute: async (input: { reset?: boolean }, toolContext) => textResult(await planDiag(toolContext.sessionID, input.reset === true, history, toolContext.signal)),
    }
    registrations.push(await context.tool.transform((draft) => {
      draft.add(plan_review)
      draft.add(set_build_model)
      draft.add(plan_diag)
    }))
    registrations.push(await context.agent.transform((draft) => {
      draft.update("plan", (agent) => {
        agent.permissions = agent.permissions.filter((rule) => rule.action !== "plan_review" && rule.action !== "plan_exit")
        agent.permissions.push({ action: "plan_review", resource: "*", effect: "allow" }, { action: "plan_exit", resource: "*", effect: "deny" })
      })
      draft.update("build", (agent) => {
        agent.permissions = agent.permissions.filter((rule) => rule.action !== "plan_review" && rule.action !== "plan_exit")
        agent.permissions.push({ action: "plan_review", resource: "*", effect: "allow" }, { action: "plan_exit", resource: "*", effect: "deny" })
      })
    }))
    registrations.push(await context.session.hook("context", async (event) => systemTransform(log, event)))
    registrations.push(await context.session.hook("compaction", async (event) => systemTransform(log, event)))
    return async () => {
      controller.abort()
      await Promise.all([history.dispose(), Promise.allSettled(reviews)])
      await webrev.dispose()
      await Promise.all(registrations.map((registration) => registration.dispose()))
    }
  },
}

export default PlanReviewPlugin

function textResult(text: string) { return { output: text, content: text } }

export async function runPlanReview(planText: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const tmpDir = (() => {
    try { return mkdtempSync(join(tmpdir(), "opencode-plan-review-")) }
    catch (error) { throw new Error(describeTempPrepareFailure(error)) }
  })()
  const tmpPath = join(tmpDir, "plan.md")
  try {
    try { writeFileSync(tmpPath, planText, "utf8") }
    catch (error) { throw new Error(describeTempPrepareFailure(error)) }
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(process.env.PLAN_REVIEW_SCRIPT ?? fileURLToPath(new URL("../bin/plan-review.py", import.meta.url)), ["--file", tmpPath], { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" })
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let failure: Error | undefined
      let killTimer: ReturnType<typeof setTimeout> | undefined
      const stop = (force = false) => {
        if (!child.pid) return
        try {
          if (process.platform === "win32") child.kill(force ? "SIGKILL" : "SIGTERM")
          if (process.platform !== "win32") process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM")
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") failure = error as Error
        }
      }
      const abort = () => {
        stop()
        killTimer = setTimeout(() => stop(true), 500)
      }
      signal.addEventListener("abort", abort, { once: true })
      if (signal.aborted) abort()
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk))
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk))
      // Wait for close even after abort/error so no owned child outlives cleanup.
      child.once("error", (error) => { failure = error })
      child.once("close", (code) => {
        signal.removeEventListener("abort", abort)
        clearTimeout(killTimer)
        if (signal.aborted) return reject(signal.reason)
        if (failure) return reject(new Error(describeHelperFailure(failure)))
        if (code === 0) return resolve(Buffer.concat(stdout).toString("utf8"))
        reject(new Error(describeHelperFailure(new Error(Buffer.concat(stderr).toString("utf8").trim() || `plan-review exited with code ${code}`))))
      })
    })
  } finally { rmSync(tmpDir, { recursive: true, force: true }) }
}
