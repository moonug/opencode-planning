#!/usr/bin/env bun
/**
 * `tsc --noEmit` for this plugin, against the REAL opencode2 host types.
 *
 * `./host.ts` resolves the host checkout and writes the tsconfig `paths`. tsc
 * also walks the host sources; a few of them do not compile under our stricter
 * options (`packages/ai`), which is noise: those are not our contract and we do
 * not touch them. This wrapper keeps every diagnostic EXCEPT the ones whose
 * file lives in the checkout, and fails if anything of ours is reported.
 */
import { spawnSync } from "node:child_process"
import { realpathSync, unlinkSync } from "node:fs"
import { join, relative } from "node:path"
import { HOST_TSCONFIG, writeHostTsconfig } from "./host"

const PLUGIN_DIR = realpathSync(join(import.meta.dir, ".."))
const DIAGNOSTIC = /^\S.*\(\d+,\d+\): error TS\d+/

const hostRoot = writeHostTsconfig()

let result
try {
  result = spawnSync("bunx", ["tsc", "--noEmit", "-p", HOST_TSCONFIG], {
    encoding: "utf8",
    cwd: PLUGIN_DIR,
  })
} finally {
  unlinkSync(HOST_TSCONFIG)
}

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`

// Diagnostics span multiple lines; only the header carries the file path.
const blocks: string[][] = []
for (const line of output.split("\n")) {
  if (DIAGNOSTIC.test(line)) blocks.push([line])
  else if (blocks.length > 0 && /^\s+\S/.test(line)) blocks[blocks.length - 1]!.push(line)
}

const hostPrefix = relative(PLUGIN_DIR, hostRoot).split("\\").join("/") + "/"
const inHost = (line: string) => line.includes(hostPrefix) || line.includes(hostRoot + "/")
const ours = blocks.filter((block) => !inHost(block[0]!))
const hostNoise = blocks.length - ours.length

if (result.error) {
  console.error(`typecheck: could not run tsc: ${result.error.message}`)
  process.exit(1)
}

if (ours.length > 0) {
  for (const block of ours) console.error(block.join("\n"))
  console.error(`\ntypecheck: ${ours.length} error(s) in plugin code`)
  process.exit(1)
}

if (hostNoise > 0) {
  console.log(`typecheck: ok (${hostNoise} pre-existing diagnostic(s) ignored inside ${hostRoot})`)
} else {
  console.log("typecheck: ok")
}
