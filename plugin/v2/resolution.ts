import { type ModelRef } from "../model-store"
import { fromModel, type History, type Selection } from "./model-history"
import type { Context, Logger } from "./context"

export type ExitResult =
  | { status: "switched"; target: ModelRef; source: string }
  | { status: "no_model" }
  | { status: "prompt_failed"; error: string }

export interface ProviderListEntry {
  providerID: string
  providerName?: string
  modelID: string
  displayName?: string
  variants: string[]
}

export function parseModelString(text: string): ModelRef | undefined {
  const match = text.trim().match(/^([^/\s]+)\/(.+)$/)
  if (!match) return undefined
  return { providerID: match[1]!, modelID: match[2]! }
}

export async function listAvailableModels(context: Context, signal?: AbortSignal): Promise<ProviderListEntry[]> {
  return (await context.model.list(undefined, signal ? { signal } : undefined)).data
    .filter((model) => model.status !== "deprecated")
    .map((model) => ({
      providerID: model.providerID,
      modelID: model.id,
      displayName: model.name,
      variants: model.variants.map((variant) => variant.id),
  }))
}

function isAvailable(models: ProviderListEntry[], target: ModelRef) {
  return models.some((item) => item.providerID === target.providerID && item.modelID === target.modelID && (!target.variant || item.variants.includes(target.variant)))
}

export function formatProviderList(entries: ProviderListEntry[]): string {
  if (!entries.length) return "  (no providers found - check opencode config)"
  return entries.map((entry, index) => `  ${index + 1}. ${entry.providerID}/${entry.modelID}${entry.displayName ? ` (${entry.displayName})` : ""}`).join("\n")
}

export async function resolveBuildModel(context: Context, state: Selection, signal: AbortSignal) {
  const selected = state.record.build
  if (selected) {
    const target = selected.model
    const models = await listAvailableModels(context, signal)
    return { target: isAvailable(models, target) ? target : undefined, source: "Session build selection" }
  }
  const agent = await context.agent.get({ agentID: "build" }, { signal })
  signal.throwIfAborted()
  const configured = agent.data.model && fromModel(agent.data.model)
  if (configured) {
    const models = await listAvailableModels(context, signal)
    return { target: isAvailable(models, configured) ? configured : undefined, source: "agent.build.model" }
  }
  const config: { model?: ModelRef } = {}
  const observation = await context.model.transform((editor) => {
    const value = editor.default.get()
    if (value) config.model = fromModel({ id: value.modelID, providerID: value.providerID })
  })
  try {
    signal.throwIfAborted()
    if (!config.model) return { target: undefined, source: "no build model" }
    const models = await listAvailableModels(context, signal)
    return { target: isAvailable(models, config.model) ? config.model : undefined, source: "config.model" }
  } finally { await observation.dispose() }
}

export async function exitPlanMode(context: Context, history: History, log: Logger, sessionID: string, summary: string, signal: AbortSignal): Promise<ExitResult> {
  return history.synchronized(sessionID, async (state): Promise<ExitResult> => {
    signal.throwIfAborted()
    const { target, source } = await resolveBuildModel(context, state, signal)
    if (!target) return { status: "no_model" }
    if (!state.record.build) state.record = { ...state.record, build: { model: target } }
    await state.commit()
    const stages = [
      { name: "switch to the build agent", run: () => context.session.switchAgent({ sessionID, agent: "build" }, { signal }) },
      { name: "set the build model", run: () => context.session.switchModel({ sessionID, model: { providerID: target.providerID, id: target.modelID, ...(target.variant ? { variant: target.variant } : {}) } }, { signal }) },
      { name: "deliver the proceed prompt", run: () => context.session.synthetic({ sessionID, text: `Plan approved. ${summary} Build model: ${target.providerID}/${target.modelID} (source: ${source}). Proceed with implementation.`, delivery: "steer", resume: true }, { signal }) },
    ]
    for (const stage of stages) {
      signal.throwIfAborted()
      try { await stage.run(); signal.throwIfAborted() }
      catch (cause) {
        signal.throwIfAborted()
        const error = `failed to ${stage.name}: ${String(cause)}`
        await log("error", error)
        return { status: "prompt_failed", error }
      }
    }
    return { status: "switched", target, source }
  }, true, signal)
}
