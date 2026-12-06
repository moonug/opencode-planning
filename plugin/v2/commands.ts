import type { Context, Logger } from "./context"
import type { History } from "./model-history"
import { formatProviderList, listAvailableModels, parseModelString, type ProviderListEntry } from "./resolution"

export async function setBuildModel(
  context: Context,
  sessionID: string,
  argument: string,
  lastShownModels: Map<string, ProviderListEntry[]>,
  history: History,
  signal: AbortSignal,
): Promise<string> {
  const number = Number(argument)
  if (argument !== "" && Number.isInteger(number) && number > 0) {
    const entry = (lastShownModels.get(sessionID) ?? [])[number - 1]
    if (!entry) return `Model index ${number} is out of range. Call \`set_build_model\` with no arguments to refresh the list.`
    await history.pin(sessionID, { providerID: entry.providerID, modelID: entry.modelID }, signal)
    return `Build model set to \`${entry.providerID}/${entry.modelID}\` (pinned for this session).`
  }

  if (argument !== "") {
    const model = parseModelString(argument)
    if (!model) return `Invalid model format \`${argument}\`. Expected \`provider/model-id\`.`
    // The model may pass any provider/model-id shape; validate against the
    // catalog so a typo does not get pinned and only surface as a resolution
    // failure at approval time.
    const known = await listAvailableModels(context)
    if (!known.some((e) => e.providerID === model.providerID && e.modelID === model.modelID))
      return `Unknown model \`${argument}\`. Call \`set_build_model\` with no arguments to list available models.`
    await history.pin(sessionID, model, signal)
    return `Build model set to \`${model.providerID}/${model.modelID}\` (pinned for this session).`
  }

  const entries = await listAvailableModels(context)
  lastShownModels.set(sessionID, entries)
  return [
    "# set-build-model picker",
    `Available models (${entries.length}):`,
    "",
    formatProviderList(entries),
    "",
    "Reply with `set_build_model <number>` or `set_build_model <provider>/<model-id>`.",
  ].join("\n")
}

export async function planDiag(sessionID: string, reset: boolean, history: History, signal: AbortSignal): Promise<string> {
  if (reset) {
    await history.reset(sessionID, signal)
    return "Plan and Build Session selections cleared."
  }
  return history.synchronized(sessionID, async (state) => [
    "# plan-diag",
    `sessionID: \`${sessionID}\``,
    ...(["plan", "build"] as const).map((agent) => {
      const pick = state.record[agent]
      return `${agent}: ${pick ? `${pick.model.providerID}/${pick.model.modelID}${pick.model.variant ? ` (${pick.model.variant})` : ""}${pick.pinned ? " [pinned]" : " [session selection]"}` : "(empty)"}`
    }),
  ].join("\n"), false, signal)
}

export async function sendSynthetic(context: Context, sessionID: string, text: string): Promise<void> {
  await context.session.synthetic({ sessionID, text, delivery: "steer", resume: true })
}

export function logCommandFailure(logger: Logger, command: string, error: unknown): void {
  void logger("error", `${command} failed: ${(error as Error)?.message ?? String(error)}`)
}
