import { sameModel, serializeWrite, type ModelRef } from "../model-store"
import type { Context } from "./context"

export type Agent = "plan" | "build"
export type ModelsRecord = Partial<Record<Agent, { model: ModelRef; pinned?: boolean }>>
export type Selection = { record: ModelsRecord; commit: () => Promise<void> }

export function createModelHistory(context: Context, signal: AbortSignal) {
  const pending = new Set<Promise<unknown>>()
  async function synchronized<T>(sessionID: string, mutate: (state: Selection) => Promise<T>, persist = true, requestSignal?: AbortSignal): Promise<T> {
    const operation = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal
    const task = serializeWrite(sessionID, async () => {
      operation.throwIfAborted()
      const session = await context.session.get({ sessionID }, { signal: operation })
      operation.throwIfAborted()
      const record: ModelsRecord = {}
      for (const agent of ["plan", "build"] as const) {
        const selection = session.experimental?.agentModels?.[agent]
        if (!selection) continue
        record[agent] = {
          model: fromModel(selection.model),
          ...(selection.pinned ? { pinned: true } : {}),
        }
      }
      let committed = { ...record }
      const state: Selection = {
        record,
        commit: async () => {
          await Promise.all((["plan", "build"] as const).flatMap((agent) => {
            const next = state.record[agent]
            const previous = committed[agent]
            if (!previous && !next) return []
            if (previous && next && previous.pinned === next.pinned && sameModel(previous.model, next.model)) return []
            return [(async () => {
              operation.throwIfAborted()
              await context.session.agentModel.select({
                sessionID,
                agentID: agent,
                model: next ? toModel(next.model) : null,
                ...(next?.pinned ? { pinned: true } : {}),
              }, { signal: operation })
              operation.throwIfAborted()
            })()]
          }))
          committed = { ...state.record }
        },
      }
      const before = JSON.stringify(record)
      const result = await mutate(state)
      operation.throwIfAborted()
      if (persist || before !== JSON.stringify(state.record)) await state.commit()
      return result
    })
    pending.add(task)
    return task.finally(() => pending.delete(task))
  }

  return {
    synchronized,
    dispose: async () => { await Promise.allSettled(pending) },
    pin: (sessionID: string, model: ModelRef, requestSignal?: AbortSignal) => synchronized(sessionID, async (state) => {
      state.record = { ...state.record, build: { model, pinned: true } }
    }, true, requestSignal),
    reset: (sessionID: string, requestSignal?: AbortSignal) => synchronized(sessionID, async (state) => { state.record = {} }, true, requestSignal),
  }
}

export type History = ReturnType<typeof createModelHistory>

export function fromModel(model: { providerID: string; id: string; variant?: string }): ModelRef {
  return { providerID: model.providerID, modelID: model.id, ...(model.variant && model.variant !== "default" ? { variant: model.variant } : {}) }
}

function toModel(model: ModelRef) {
  return { providerID: model.providerID, id: model.modelID, ...(model.variant ? { variant: model.variant } : {}) }
}
