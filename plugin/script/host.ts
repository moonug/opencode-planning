/**
 * Locate the opencode2 host checkout and expose its plugin types.
 *
 * The checkout path differs per machine, so it comes from `OPENCODE2_SOURCE`,
 * then from a sibling `../opencode` / `../opencode-v2`. tsconfig `paths` and
 * Bun's resolver cannot read env vars, hence the generated config.
 */
import { existsSync, realpathSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const PLUGIN_DIR = realpathSync(join(import.meta.dir, ".."))

export const HOST_TSCONFIG = join(PLUGIN_DIR, ".tsconfig.host.json")

export function writeHostTsconfig(): string {
  const hostRoot = resolveHostRoot()
  const hostPath = (path: string) => relative(PLUGIN_DIR, join(hostRoot, path)).split("\\").join("/")

  writeFileSync(
    HOST_TSCONFIG,
    JSON.stringify({
      extends: "./tsconfig.json",
      compilerOptions: {
        paths: {
          "@opencode/plugin": [hostPath("packages/plugin/src/promise/index.ts")],
          "@opencode/plugin/tool": [hostPath("packages/plugin/src/promise/tool.ts")],
          "@opencode/plugin/session": [hostPath("packages/plugin/src/promise/session.ts")],
          "@opencode/plugin/rpc": [hostPath("packages/plugin/src/rpc.ts")],
          "@opencode/plugin/tui": [hostPath("packages/plugin/src/tui/index.ts")],
          "@opencode/plugin/*": [hostPath("packages/plugin/src/promise/*")],
          "@opencode/schema/*": [hostPath("packages/schema/src/*")],
          "@opencode/client/*": [hostPath("packages/client/src/*")],
          "@opencode/ai": [hostPath("packages/ai/src/index.ts")],
          "@opencode/ai/*": [hostPath("packages/ai/src/*")],
        },
      },
    }),
  )
  return hostRoot
}

function resolveHostRoot(): string {
  const candidates = [
    process.env.OPENCODE2_SOURCE ? resolve(process.env.OPENCODE2_SOURCE) : undefined,
    join(PLUGIN_DIR, "../../opencode"),
    join(PLUGIN_DIR, "../../opencode-v2"),
  ].filter((candidate): candidate is string => Boolean(candidate))
  const found = candidates.find((candidate) =>
    existsSync(join(candidate, "packages/plugin/src/tui/index.ts")),
  )
  if (found) return realpathSync(found)
  console.error(
    "host: no opencode2 host checkout with packages/plugin/src/tui. " +
      "Set OPENCODE2_SOURCE to the host repo root (2.4.1 line).\nChecked: " +
      candidates.join(", "),
  )
  process.exit(1)
}

if (import.meta.main) writeHostTsconfig()
