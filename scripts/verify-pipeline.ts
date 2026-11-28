/**
 * Headless proof that the encode pipeline produces a real, playable MP4.
 *
 * Feeds synthetic frames through the exact encoder + muxer stack the app uses,
 * at several resolutions, and checks each output is a structurally valid MP4.
 * The 1080p case is the important one: a hardcoded H.264 level 3.1 codec string
 * silently fails there, which is what this guards against.
 *
 * Screen capture itself is excluded on purpose: macOS requires an interactive
 * permission grant that cannot be automated.
 *
 * Run with: npm run verify:pipeline
 */

import { app, BrowserWindow } from 'electron'
import { writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'

const PAGE = `<!doctype html><html><body><script src="./.verify-probe.bundle.js"></script></body></html>`

const PROBE_SOURCE = `
import { Muxer, ArrayBufferTarget } from 'mp4-muxer'

const CANDIDATES = [
  { codec: 'avc1.42001f', maxSamples: 1280 * 720 },
  { codec: 'avc1.420028', maxSamples: 1920 * 1080 },
  { codec: 'avc1.42002a', maxSamples: 2048 * 1088 },
  { codec: 'avc1.420033', maxSamples: 4096 * 2160 }
]

async function selectAvcCodec(width, height, bitrate, framerate) {
  const samples = width * height
  for (const candidate of CANDIDATES.filter((c) => c.maxSamples >= samples)) {
    const result = await VideoEncoder.isConfigSupported({ codec: candidate.codec, width, height, bitrate, framerate }).catch(() => null)
    if (result?.supported) return candidate.codec
  }
  throw new Error('no supported codec for ' + width + 'x' + height)
}

async function encodeAt(width, height) {
  const FPS = 30
  const SECONDS = 1
  const bitrate = 8_000_000
  const codec = await selectAvcCodec(width, height, bitrate, FPS)

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory'
  })

  let chunks = 0
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { muxer.addVideoChunk(chunk, meta); chunks++ },
    error: (e) => { console.error('encoder error', e) }
  })

  encoder.configure({ codec, width, height, bitrate, framerate: FPS, avc: { format: 'avc' } })

  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  const total = FPS * SECONDS
  const intervalUs = Math.round(1000000 / FPS)

  for (let i = 0; i < total; i++) {
    ctx.fillStyle = '#101820'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#3b82f6'
    ctx.fillRect((i / total) * (width - 120), height / 2 - 60, 120, 120)
    const frame = new VideoFrame(canvas, { timestamp: i * intervalUs, duration: intervalUs })
    encoder.encode(frame, { keyFrame: i === 0 })
    frame.close()
  }

  await encoder.flush()
  encoder.close()
  muxer.finalize()

  const bytes = new Uint8Array(muxer.target.buffer)
  let hasMoov = false
  for (let i = 0; i < bytes.length - 4; i++) {
    if (bytes[i] === 0x6d && bytes[i+1] === 0x6f && bytes[i+2] === 0x6f && bytes[i+3] === 0x76) { hasMoov = true; break }
  }

  return {
    width, height, codec, chunks,
    byteLength: bytes.length,
    ftyp: String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]),
    hasMoov,
    bytes: Array.from(bytes)
  }
}

async function probe() {
  const results = []
  for (const [w, h] of [[640, 360], [1280, 720], [1920, 1080]]) {
    try {
      results.push({ ok: true, ...(await encodeAt(w, h)) })
    } catch (error) {
      results.push({ ok: false, width: w, height: h, reason: String(error) })
    }
  }
  return results
}

window.__probe = probe
`

async function main(): Promise<void> {
  const dir = process.cwd()
  const bundlePath = join(dir, '.verify-probe.bundle.js')
  const pagePath = join(dir, '.verify-page.html')

  await build({
    stdin: { contents: PROBE_SOURCE, resolveDir: dir, loader: 'ts' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    outfile: bundlePath,
    logLevel: 'silent'
  })
  await writeFile(pagePath, PAGE)

  const win = new BrowserWindow({ show: false })
  await win.loadFile(pagePath)
  await new Promise((resolve) => setTimeout(resolve, 600))

  const results: Array<{
    ok: boolean
    width: number
    height: number
    codec?: string
    chunks?: number
    byteLength?: number
    ftyp?: string
    hasMoov?: boolean
    bytes?: number[]
    reason?: string
  }> = await win.webContents.executeJavaScript('window.__probe()')

  let allPassed = true
  console.log('')
  console.log('resolution   codec           frames  bytes      ftyp  moov  result')

  for (const result of results) {
    const label = `${result.width}x${result.height}`.padEnd(12)

    if (!result.ok) {
      allPassed = false
      console.log(`${label} ${'-'.padEnd(15)} ${'-'.padEnd(7)} ${'-'.padEnd(10)} ${'-'.padEnd(5)} ${'-'.padEnd(5)} FAIL`)
      console.log(`  reason: ${result.reason}`)
      continue
    }

    const passed =
      (result.chunks ?? 0) > 0 && result.ftyp === 'ftyp' && result.hasMoov === true && (result.byteLength ?? 0) > 5000

    if (!passed) allPassed = false

    console.log(
      `${label} ${(result.codec ?? '').padEnd(15)} ${String(result.chunks).padEnd(7)} ${String(result.byteLength).padEnd(10)} ${(result.ftyp ?? '').padEnd(5)} ${String(result.hasMoov).padEnd(5)} ${passed ? 'PASS' : 'FAIL'}`
    )

    if (result.width === 1920) {
      const outPath = join(dir, 'verify-output.mp4')
      await writeFile(outPath, Buffer.from(result.bytes ?? []))
      console.log(`  1080p output written to ${outPath}`)
    }
  }

  await rm(bundlePath, { force: true })
  await rm(pagePath, { force: true })

  console.log('')
  console.log('RESULT:', allPassed ? 'PASS' : 'FAIL')
  app.exit(allPassed ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[verify] threw:', error)
  app.exit(1)
})
