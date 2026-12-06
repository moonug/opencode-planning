import { strict as assert } from "node:assert"
import { test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.EDITOR = "true"
delete process.env.AGTERM_SESSION_ID

test("legacy plugin exposes a server entrypoint", async () => {
  const module = await import("../plugin/index")
  assert.equal(module.default.id, "opencode-plan-review")
  assert.equal(typeof module.default.server, "function")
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

test("V2 plugin exports a promise plugin entrypoint", async () => {
  const module = await import("../plugin/server")
  assert.equal(module.default.id, "opencode-plan-review")
  assert.equal(typeof module.default.setup, "function")
})
