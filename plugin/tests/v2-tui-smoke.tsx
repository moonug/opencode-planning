/** @jsxImportSource @opentui/solid */
import "@opentui/solid/preload"
import { testRender } from "@opentui/solid"
import plugin from "../tui-v2"

// Real host shape: context = { options, location, client, data, keymap, ui },
// ui.model.snapshot() holds the authoritative per-agent selections and
// ui.slot({ append, render }) contributes the sidebar.
delete process.env.AGTERM_SESSION_ID
delete process.env.AGTERM_PANE_ID

let slot: { append: string } | undefined
let render: ((props: { sessionID: string }) => unknown) | undefined
const cleanup = plugin.setup({
  options: {},
  location: { directory: "/workspace" },
  client: {},
  keymap: {},
  data: {
    session: { get: () => ({ agent: "plan" }) },
    location: {
      model: {
        list: () => [
          { providerID: "ya-glm", id: "glm", name: "GLM" },
          { providerID: "openai", id: "gpt-5", name: "GPT-5" },
        ],
      },
    },
  },
  ui: {
    model: {
      snapshot: () => ({
        sessionID: "ses_test",
        agentID: "plan",
        agentModels: {
          plan: { providerID: "ya-glm", modelID: "glm", pinned: true },
          build: { providerID: "openai", modelID: "gpt-5" },
        },
      }),
    },
    slot: (input: { append: string; render: (props: { sessionID: string }) => unknown }) => {
      slot = input
      render = input.render
      return () => {}
    },
  },
} as never)

if (plugin.id !== "plan-review.tui" || !render) throw new Error("TUI plugin did not register its sidebar slot")
if (slot?.append !== "sidebar.content") throw new Error(`TUI plugin registered slot ${slot?.append}, expected sidebar.content`)
const app = await testRender(() => render!({ sessionID: "ses_test" }), { width: 50, height: 8 })
try {
  await app.renderOnce()
  const frame = app.captureCharFrame()
  if (!["Agent models", "Plan GLM · ya-glm", "Build GPT-5 · openai"].every((text) => frame.includes(text)))
    throw new Error(`TUI model summary did not render expected state:\n${frame}`)
} finally {
  cleanup?.()
  app.renderer.destroy()
}

console.log("V2 TUI smoke: ok")
