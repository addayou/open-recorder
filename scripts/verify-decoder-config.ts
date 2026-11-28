/**
 * Reproduces and guards the `decoderConfig` failure at mux time.
 *
 * `mp4-muxer` reads `track.info.decoderConfig.colorSpace` unconditionally when
 * it writes the `stsd` box. That field is only populated from the `meta` of a
 * chunk that actually carries a `decoderConfig`, so if none ever does, the
 * muxer dereferences null and finalize() throws:
 *
 *   TypeError: Cannot read properties of null (reading 'colorSpace')
 *
 * The recording UI surfaced exactly that message. These cases pin down which
 * encoder configurations produce meta, so the recorder can refuse early instead
 * of failing after the user has finished a take.
 *
 * Run with: npm run verify:decoder-config
 */

import { app, BrowserWindow } from 'electron'
import { writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'

const PAGE = `<!doctype html><html><body><script src="./.dc-probe.bundle.js"></script></body></html>`

const PROBE = `
import { Muxer, ArrayBufferTarget } from 'mp4-muxer'

/** Encodes a short clip and reports what meta each chunk carried. */
async function probe(codec, width, height, useCanvas) {
  const FPS = 30
  const CHUNKS = 12
  const intervalUs = Math.round(1000000 / FPS)

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory'
  })

  let withConfig = 0
  let withoutConfig = 0
  let firstMetaKeys = null
  let error = null

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const hasConfig = !!(meta && meta.decoderConfig)
      if (hasConfig) withConfig++; else withoutConfig++
      if (firstMetaKeys === null) {
        firstMetaKeys = meta ? Object.keys(meta) : null
      }
      try {
        muxer.addVideoChunk(chunk, meta)
      } catch (e) {
        error = String(e)
      }
    },
    error: (e) => { error = 'encoder: ' + String(e) }
  })

  encoder.configure({
    codec, width, height, bitrate: 2000000, framerate: FPS,
    avc: { format: 'avc' }
  })

  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')

  for (let i = 0; i < CHUNKS; i++) {
    ctx.fillStyle = '#101820'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#3b82f6'
    ctx.fillRect(i * 8, 20, 60, 60)

    const frame = new VideoFrame(canvas, { timestamp: i * intervalUs, duration: intervalUs })
    encoder.encode(frame, { keyFrame: i === 0 })
    frame.close()
  }

  await encoder.flush()
  encoder.close()

  let finalizeError = null
  let bytes = 0
  try {
    muxer.finalize()
    bytes = muxer.target.buffer.byteLength
  } catch (e) {
    finalizeError = String(e)
  }

  return {
    codec, width, height,
    withConfig, withoutConfig, firstMetaKeys,
    error, finalizeError, bytes
  }
}

async function run() {
  const results = []
  const cases = [
    ['avc1.42001f', 640, 360],
    ['avc1.420028', 1920, 1080],
    ['avc1.420033', 2560, 1440]
  ]
  for (const [codec, w, h] of cases) {
    try {
      results.push(await probe(codec, w, h, true))
    } catch (e) {
      results.push({ codec, width: w, height: h, error: 'threw: ' + String(e) })
    }
  }

  // A muxer that received no chunks at all reproduces the reported crash: this
  // is what the recorder used to reach whenever a take encoded no frames.
  let emptyFinalize = 'did not throw'
  try {
    const emptyMuxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: 'avc', width: 640, height: 360 },
      fastStart: 'in-memory'
    })
    emptyMuxer.finalize()
  } catch (e) {
    emptyFinalize = String(e)
  }

  return { results, emptyFinalize }
}

window.__run = run
`

async function main(): Promise<void> {
  const dir = process.cwd()
  const bundlePath = join(dir, '.dc-probe.bundle.js')
  const pagePath = join(dir, '.dc-page.html')

  await build({
    stdin: { contents: PROBE, resolveDir: dir, loader: 'ts' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    outfile: bundlePath,
    logLevel: 'silent'
  })
  await writeFile(pagePath, PAGE)

  const win = new BrowserWindow({ show: false })
  await win.loadFile(pagePath)
  await new Promise((r) => setTimeout(r, 500))

  const { results, emptyFinalize } = await win.webContents.executeJavaScript('window.__run()')

  console.log('')
  console.log('codec          size       meta+cfg  meta-none  firstMetaKeys             finalize')
  let allGood = true
  for (const r of results) {
    const size = `${r.width}x${r.height}`
    const keys = r.firstMetaKeys === null ? 'meta was undefined' : JSON.stringify(r.firstMetaKeys)
    const finalize = r.finalizeError ? 'THREW: ' + r.finalizeError : `ok (${r.bytes} bytes)`

    const caseOk = !r.finalizeError && (r.withConfig ?? 0) > 0
    if (!caseOk) allGood = false

    console.log(
      `${(r.codec ?? '?').padEnd(14)} ${size.padEnd(10)} ${String(r.withConfig ?? '-').padEnd(9)} ${String(r.withoutConfig ?? '-').padEnd(10)} ${keys.padEnd(25)} ${finalize}`
    )
    if (r.error) console.log(`   note: ${r.error}`)
  }

  // Confirms the failure mode we now guard against, so the guard cannot be
  // removed as "dead code" later without this test going red.
  const reproducesNullRead = /colorSpace/.test(String(emptyFinalize))
  if (!reproducesNullRead) allGood = false

  console.log('')
  console.log('empty-take finalize:', emptyFinalize)
  console.log(
    'reproduces the reported null colorSpace read:',
    reproducesNullRead ? 'YES (guard is required)' : 'NO — assumption changed'
  )

  await rm(bundlePath, { force: true })
  await rm(pagePath, { force: true })

  console.log('')
  console.log('RESULT:', allGood ? 'PASS' : 'FAIL')
  app.exit(allGood ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[decoder-config] threw:', error)
  app.exit(1)
})
