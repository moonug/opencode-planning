import { strict as assert } from "node:assert"
import { test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PlanReviewPlugin } from "../plugin/v2/index"
import type { Context, Tool } from "../plugin/v2/context"

process.env.EDITOR = "true"
delete process.env.AGTERM_SESSION_ID

test("legacy plugin exposes a server entrypoint", async () => {
  const module = await import("../plugin/index")
  assert.equal(module.default.id, "opencode-plan-review")
  assert.equal(typeof module.default.server, "function")

  const loader = await import("../../opencode/packages/opencode/src/plugin/shared.ts")
  const spec = new URL("../plugin/index.ts", import.meta.url).href
  const plugin = loader.readV1Plugin(module, spec, "server", "detect")
  assert.ok(plugin)
  const id = await loader.resolvePluginId("file", spec, spec, loader.readPluginId(plugin.id, spec))
  assert.equal(id, "opencode-plan-review")
})

test("legacy server initializes the plan_review tool", async () => {
  const previousHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), "plan-review-plugin-test-"))
  process.env.HOME = home
  const metadata = {
    planReviewModels: {
      build: { providerID: "provider", modelID: "model", source: "picker", at: 1 },
    },
  }
  const prompts: unknown[] = []
  const client = {
    app: { log: async () => undefined },
    session: {
      get: async () => ({ data: { metadata } }),
      update: async (input: { body: { metadata: typeof metadata } }) => Object.assign(metadata, input.body.metadata),
      messages: async () => ({ data: [] }),
      prompt: async (input: unknown) => void prompts.push(input),
    },
  }
  const shell = () => ({ text: async () => "" })

  try {
    const module = await import("../plugin/index")
    const hooks = await module.default.server({ client, $: shell, serverUrl: new URL("http://localhost:4096") } as never)
    assert.equal(typeof hooks.tool?.plan_review?.execute, "function")
    await hooks.config?.({ experimental: {}, agent: { plan: {}, build: {} } })
    const result = await hooks.tool.plan_review.execute({ plan: "# Plan\n" }, { sessionID: "ses_legacy" })
    assert.ok(result.includes("Switched to build agent"))
    assert.deepEqual((prompts[0] as { body: { agent: string; model: unknown } }).body, {
      agent: "build",
      model: { providerID: "provider", modelID: "model" },
      noReply: true,
      parts: [{ type: "text", text: "Plan approved. User closed editor without changes. Build model: provider/model (source: TUI explicit picker (build)). Proceed with implementation." }],
    })
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})

test("legacy helper spawn failures surface a non-empty error", async () => {
  const previousHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), "plan-review-plugin-test-"))
  process.env.HOME = home
  const client = {
    app: { log: async () => undefined },
    session: {
      get: async () => ({ data: { metadata: {} } }),
      update: async () => ({ data: null }),
      messages: async () => ({ data: [] }),
      prompt: async () => undefined,
    },
  }
  const serverUrl = new URL("http://localhost:4096")

  const bogusHelper = join(home, "bogus-helper.txt")
  writeFileSync(bogusHelper, "this is not an executable\n")

  try {
    const module = await import("../plugin/index")

    // ses_f6f600deeffe: a stalled macfuse/arc worktree mount makes the helper
    // spawn fail. opencode records the thrown message verbatim, so an empty
    // message leaves the model and the user with nothing to act on.
    process.env.PLAN_REVIEW_SCRIPT = bogusHelper
    const hooks = await module.default.server({ client, $: {} as never, serverUrl } as never)
    await assert.rejects(
      hooks.tool.plan_review.execute({ plan: "# Plan\n" }, { sessionID: "ses_error" } as never),
      (error: Error) => {
        assert.ok(error.message.includes("plan-review helper failed"), error.message)
        assert.ok(/(ENOENT|EACCES|ENOEXEC)/.test(error.message), error.message)
        assert.ok(error.message.includes("macfuse"), error.message)
        return true
      },
    )

    // The exact defect: an error carrying no message must still surface text.
    const failScript = join(home, "fail-helper.sh")
    writeFileSync(failScript, "#!/bin/sh\nexit 3\n")
    chmodSync(failScript, 0o755)
    process.env.PLAN_REVIEW_SCRIPT = failScript
    await assert.rejects(
      hooks.tool.plan_review.execute({ plan: "# Plan\n" }, { sessionID: "ses_error_nameless" } as never),
      (error: Error) => {
        assert.ok(error.message.trim().length > 0)
        assert.ok(error.message.includes("plan-review helper failed"), error.message)
        assert.ok(error.message.includes("exit 3"), error.message)
        return true
      },
    )
  } finally {
    delete process.env.PLAN_REVIEW_SCRIPT
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})

test("abort kills the helper and a concurrent review is refused", async () => {
  const previousHome = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), "plan-review-plugin-test-"))
  process.env.HOME = home
  const client = {
    app: { log: async () => undefined },
    session: {
      get: async () => ({ data: { metadata: {} } }),
      update: async () => ({ data: null }),
      messages: async () => ({ data: [] }),
      prompt: async () => undefined,
    },
  }
  const pidfile = join(home, "helper.pid")
  const sleepHelper = join(home, "sleep-helper.sh")
  writeFileSync(sleepHelper, `#!/bin/sh\necho $$ > "${pidfile}"\nexec sleep 30\n`)
  chmodSync(sleepHelper, 0o755)
  process.env.PLAN_REVIEW_SCRIPT = sleepHelper

  const waitFor = async (predicate: () => boolean): Promise<boolean> => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return true
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return false
  }
  const readPid = () => {
    try {
      return Number(readFileSync(pidfile, "utf8").trim())
    } catch {
      return 0
    }
  }

  try {
    const module = await import("../plugin/index")
    const hooks = await module.default.server({ client, $: {} as never, serverUrl: new URL("http://localhost:4096") } as never)

    // Aborted plan_review must kill the helper, not orphan it on the tty.
    const abortController = new AbortController()
    const abortedReview = hooks.tool.plan_review.execute(
      { plan: "# Plan\n" },
      { sessionID: "ses_abort", abort: abortController.signal } as never,
    )
    assert.ok(await waitFor(() => readPid() > 0), "helper never started (no pidfile)")

    // A second review while the editor is open refuses instead of stacking.
    await assert.rejects(
      hooks.tool.plan_review.execute({ plan: "# Plan\n" }, { sessionID: "ses_second" } as never),
      (error: Error) => {
        assert.ok(error.message.includes("already in progress"), error.message)
        return true
      },
    )

    const pid = readPid()
    abortController.abort()
    await assert.rejects(abortedReview, (error: Error) => {
      assert.ok(error.message.includes("aborted"), error.message)
      return true
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.throws(() => process.kill(pid, 0), "helper pid still alive after abort")
  } finally {
    delete process.env.PLAN_REVIEW_SCRIPT
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})

test("V2 plugin registers tools, captures models, transforms context, and switches", async () => {
const entries = new Map<string, unknown>()
const hooks = new Map<string, (event: unknown) => Promise<void> | void>()
const tools = new Map<string, Tool>()
const transitions: Array<{ type: string; value: unknown }> = []
const agents: Array<{ id: string; permissions: Array<{ action: string; resource: string; effect: string }> }> = [
  { id: "plan", permissions: [] },
  { id: "build", permissions: [] },
]

const context = {
  options: {},
  agent: {
    get: async () => ({ model: { providerID: "provider", id: "model" } }),
    transform: async (callback: (draft: unknown) => void) => {
      callback({
        list: () => agents,
        get: (id: string) => agents.find((agent) => agent.id === id),
        default: () => undefined,
        update: (id: string, update: (agent: (typeof agents)[number]) => void) => {
          const agent = agents.find((item) => item.id === id)
          if (agent) update(agent)
        },
        remove: () => undefined,
      })
      return { dispose: async () => undefined }
    },
  },
  catalog: {
    model: {
      list: async () => ({ data: [{ providerID: "provider", id: "model", name: "Model", status: "active" }] }),
      default: async () => ({ data: { providerID: "provider", id: "model" } }),
    },
  },
  session: {
    get: async (input: { sessionID: string }) =>
      input.sessionID === "ses_picker" ? { agent: "build", model: { providerID: "anthropic", id: "claude-4" } } : {},
    messages: async () => [],
    prompt: async () => undefined,
    synthetic: async (input: unknown) => transitions.push({ type: "synthetic", value: input }),
    switchAgent: async (input: unknown) => transitions.push({ type: "agent", value: input }),
    switchModel: async (input: unknown) => transitions.push({ type: "model", value: input }),
    instructions: {
      entry: {
        list: async () => Array.from(entries, ([key, value]) => ({ key, value })),
        put: async ({ key, value }: { key: string; value: unknown }) => void entries.set(key, value),
        remove: async ({ key }: { key: string }) => void entries.delete(key),
      },
    },
    hook: async (name: string, callback: (event: unknown) => Promise<void> | void) => {
      hooks.set(name, callback)
      return { dispose: async () => void hooks.delete(name) }
    },
  },
  tool: {
    transform: async (callback: (draft: { add: (tool: Tool) => void }) => void) => {
      callback({ add: (tool) => void tools.set(tool.name, tool) })
      return { dispose: async () => void tools.clear() }
    },
  },
  // Real envelope verified against the generated client types:
  // SessionModelSelected = { type: "session.model.selected", data: { sessionID, model } }.
  // Yields exactly one event, then parks until the plugin aborts its subscription.
  event: {
    subscribe: (options?: { signal?: AbortSignal }) => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "session.model.selected",
          data: { sessionID: "ses_picker", model: { providerID: "anthropic", id: "claude-4" } },
        }
        await new Promise<void>((resolve) => {
          if (options?.signal?.aborted) return resolve()
          options?.signal?.addEventListener("abort", () => resolve(), { once: true })
        })
      },
    }),
  } as unknown as Context["event"],
} satisfies Context

const cleanup = await PlanReviewPlugin.setup(context)
assert.equal(tools.size, 3)
assert.ok(tools.has("plan_review"))
assert.ok(tools.has("set_build_model"))
assert.ok(tools.has("plan_diag"))

// Picker capture: the host event carries no agent, so the plugin attributes it
// to the session's current agent via session.get (the fake returns "build").
await new Promise((resolve) => setTimeout(resolve, 20))
const pickerRecord = entries.get("planReviewModels") as {
  build?: { providerID?: string; modelID?: string; source?: string }
}
assert.equal(pickerRecord.build?.source, "picker")
assert.equal(pickerRecord.build?.modelID, "claude-4")

// Ported from the superseded plugin/v2.ts: plan and build may both call plan_review.
const planRules = agents.find((agent) => agent.id === "plan")!.permissions.map((rule) => `${rule.action}:${rule.effect}`)
assert.ok(planRules.includes("plan_review:allow"), planRules.join(","))
assert.ok(planRules.includes("plan_exit:deny"), planRules.join(","))
const buildRules = agents.find((agent) => agent.id === "build")!.permissions.map((rule) => `${rule.action}:${rule.effect}`)
assert.ok(buildRules.includes("plan_review:allow"), buildRules.join(","))
assert.ok(buildRules.includes("plan_exit:deny"), buildRules.join(","))

await hooks.get("model.request")?.({
  sessionID: "ses_smoke",
  agent: "build",
  model: { providerID: "provider", id: "model" },
  kind: "primary",
})
const modelRecord = entries.get("planReviewModels") as { build?: { source?: string } }
assert.equal(modelRecord.build?.source, "chat")

const contextEvent = {
  sessionID: "ses_smoke",
  agent: "plan",
  system: [{ type: "text" as const, text: "Use plan_exit when finished." }],
}
await hooks.get("context")?.(contextEvent)
assert.ok(contextEvent.system[0].text.includes("plan_review"))
assert.equal(contextEvent.system.length, 2)

const result = await tools.get("plan_review")?.execute({ plan: "# Plan\n" }, { sessionID: "ses_smoke" })
assert.ok(result?.includes("Switched to build agent"))
assert.deepEqual(transitions.map((item) => item.type), ["agent", "model", "synthetic"])

await cleanup?.()
})
