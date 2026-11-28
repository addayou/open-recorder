/**
 * Runs the encode-pipeline verification inside Electron.
 *
 * esbuild bundling of the runner itself is avoided by building to a temp file
 * outside the project and then launching Electron against it, so the esbuild
 * JavaScript API keeps its path to its own binary.
 */

import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

async function main() {
  const outfile = join(process.cwd(), '.verify-runner.cjs')

  await build({
    entryPoints: ['scripts/verify-pipeline.ts'],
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
      // The runner lives in the project so a `require('esbuild')` from inside
      // the Electron main process resolves against this node_modules.
      NODE_PATH: join(process.cwd(), 'node_modules')
    }
  })

  const code = await new Promise((resolve) => child.on('exit', resolve))
  await rm(outfile, { force: true })
  process.exit(code ?? 1)
}

main().catch((error) => {
  console.error('[verify] runner failed:', error)
  process.exit(1)
})
