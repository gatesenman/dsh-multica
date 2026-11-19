#!/usr/bin/env node
/**
 * Stable link target for the `dsh-team` bin, forwarding to the build product.
 *
 * pnpm creates a workspace package's bin link only when the link target exists
 * at install time; `lib/bin.js` is a build product, so this committed file is
 * the link target and forwards to it when the command runs.
 * @module @deepseek-ai/dsh-team-cli/bin
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const entry = new URL('./lib/bin.js', import.meta.url)
if (!existsSync(fileURLToPath(entry))) {
  process.stderr.write('dsh-team: lib/bin.js is missing — run `pnpm run build` first\n')
  process.exit(1)
}
await import(entry.href)
