/** @jsxImportSource @opentui/solid */
/** Display authoritative per-agent records without guessing from message history. */
import { Plugin } from "@opencode/plugin/tui"
import { createMemo, For } from "solid-js"
import { listenWebrev } from "./v2/webrev-tui"

type ModelRef = { readonly providerID: string; readonly id: string; readonly variant?: string }

const AGENTS = ["plan", "build"] as const

function modelsForSession(context: Plugin.Context, sessionID: string) {
  const models: Partial<Record<(typeof AGENTS)[number], ModelRef>> = {}
  const pinned: Partial<Record<(typeof AGENTS)[number], boolean>> = {}
  const snapshot = context.ui.model.snapshot()
  const session = context.data.session.get(sessionID)
  const current = snapshot.sessionID === sessionID
  for (const agent of AGENTS) {
    if (current) {
      const selection = snapshot.agentModels[agent]
      if (!selection) continue
      models[agent] = {
        providerID: selection.providerID,
        id: selection.modelID,
        ...(selection.variant ? { variant: selection.variant } : {}),
      }
      pinned[agent] = selection.pinned === true
      continue
    }
    const selection = session?.experimental?.agentModels?.[agent]
    if (!selection) continue
    models[agent] = {
      providerID: selection.model.providerID,
      id: selection.model.id,
      ...(selection.model.variant ? { variant: selection.model.variant } : {}),
    }
    pinned[agent] = selection.pinned === true
  }
  return { active: current ? snapshot.agentID : session?.agent, models, pinned }
}

function modelLabel(context: Plugin.Context, model: ModelRef | undefined) {
  if (!model) return "-"
  const info = context.data.location.model
    .list(context.location)
    ?.find((item) => item.providerID === model.providerID && item.id === model.id)
  return `${info?.name ?? model.id} · ${model.providerID}${model.variant ? ` · ${model.variant}` : ""}`
}

function View(props: { context: Plugin.Context; sessionID: string }) {
  const state = createMemo(() => modelsForSession(props.context, props.sessionID))
  return (
    <box>
      <text>
        <b>Agent models</b>
      </text>
      <For each={AGENTS}>
        {(agent) => (
          <box flexDirection="row" gap={1}>
            <text flexShrink={0}>{state().active === agent ? "▸" : "•"}</text>
            <text wrapMode="word">
              <b>{agent.charAt(0).toUpperCase() + agent.slice(1)}</b> {modelLabel(props.context, state().models[agent])}{state().pinned[agent] ? " [pinned]" : ""}
            </text>
          </box>
        )}
      </For>
    </box>
  )
}

export default Plugin.define({
  id: "plan-review.tui",
  setup(context) {
    const stop = listenWebrev(context)
    const unslot = context.ui.slot({ append: "sidebar.content", render: (props) => <View context={context} sessionID={props.sessionID} /> })
    return () => { stop(); unslot() }
  },
})
