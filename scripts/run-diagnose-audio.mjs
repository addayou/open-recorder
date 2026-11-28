/**
 * Runs the audio-vs-window-capture diagnosis inside Electron.
 */

import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

async function main() {
  const outfile = join(process.cwd(), '.diagnose-audio-runner.cjs')

  await build({
    entryPoints: ['scripts/diagnose-audio.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'esbuild'],
    outfile,
    logLevel: 'silent'
  })

  const electronPath = require('electron')
  const child = spawn(electronPath, [outfile], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      NODE_PATH: join(process.cwd(), 'node_modules')
    }
  })

  const code = await new Promise((resolve) => child.on('exit', resolve))
  await rm(outfile, { force: true })
  process.exit(code ?? 1)
}

main().catch((error) => {
  console.error('[diagnose:audio] runner failed:', error)
  process.exit(1)
})
