/**
 * Verifies the frame-encoding path against real captured frames.
 *
 * Reproduces the two conditions that produced "timer stuck at 00:00, then stop
 * throws": a window source, and a crop rectangle that does not fit the frame it
 * is applied to. Both used to make every frame fail to encode, and the pump
 * swallowed those failures, so the encoder emitted nothing.
 *
 * Run with: npm run verify:frames
 */

import { app, BrowserWindow, desktopCapturer, session } from 'electron'
import { join } from 'node:path'

interface Case {
  name: string
  ok: boolean
  detail: string
}

async function main(): Promise<void> {
  app.on('window-all-closed', () => undefined)

  const all = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 0, height: 0 }
  })

  const screenSource = all.find((s) => s.id.startsWith('screen:'))
  if (!screenSource) {
    console.error('[frames] no screen source available')
    app.exit(1)
    return
  }

  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => callback({ video: screenSource!, audio: false }),
    { useSystemPicker: false }
  )

  const win = new BrowserWindow({
    width: 900,
    height: 700,
    show: false,
    webPreferences: { preload: join(process.cwd(), 'out', 'preload', 'index.js'), sandbox: false }
  })
  await win.loadFile(join(process.cwd(), 'out', 'renderer', 'index.html'))
  await new Promise((r) => setTimeout(r, 900))

  const result = await win.webContents.executeJavaScript(`(async () => {
    const out = { source: null, cases: [], errors: [] }

    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    const track = stream.getVideoTracks()[0]
    const settings = track.getSettings()
    out.source = {
      width: settings.width, height: settings.height,
      frameRate: settings.frameRate, label: track.label
    }

    const processor = new MediaStreamTrackProcessor({ track })
    const reader = processor.readable.getReader()

    // Collect a few real frames up front so every case encodes the same input.
    const frames = []
    for (let i = 0; i < 4; i++) {
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((r) => setTimeout(() => r({ timeout: true }), 2000))
      ])
      if (!value || done) break
      frames.push(value)
    }
    if (frames.length === 0) {
      out.errors.push('no frames were delivered by the capture track')
      return out
    }

    const first = frames[0]
    const W = Math.max(2, Math.floor(first.displayWidth / 2) * 2)
    const H = Math.max(2, Math.floor(first.displayHeight / 2) * 2)

    /** Mirrors recorder.stampFrame, including its clamping. */
    function stamp(source, crop, ts) {
      const base = source.visibleRect ?? {
        x: 0, y: 0, width: source.displayWidth, height: source.displayHeight
      }
      if (!crop || crop.width <= 0 || crop.height <= 0) {
        return new VideoFrame(source, { timestamp: ts, duration: 33333 })
      }
      const maxWidth = base.width
      const maxHeight = base.height
      const x = Math.min(Math.max(0, crop.x - base.x), Math.max(0, maxWidth - 2))
      const y = Math.min(Math.max(0, crop.y - base.y), Math.max(0, maxHeight - 2))
      const width = Math.max(2, Math.min(crop.width, maxWidth - x))
      const height = Math.max(2, Math.min(crop.height, maxHeight - y))
      return new VideoFrame(source, {
        timestamp: ts, duration: 33333,
        visibleRect: { x: base.x + x, y: base.y + y, width, height }
      })
    }

    // Same level table and macroblock alignment as src/renderer/src/avc.ts.
    const LEVELS = [
      { codec: 'avc1.42001f', area: 3600 * 256, mbps: 108000 },
      { codec: 'avc1.420020', area: 5120 * 256, mbps: 216000 },
      { codec: 'avc1.420028', area: 8192 * 256, mbps: 245760 },
      { codec: 'avc1.42002a', area: 8704 * 256, mbps: 522240 },
      { codec: 'avc1.420032', area: 22080 * 256, mbps: 589824 },
      { codec: 'avc1.420033', area: 36864 * 256, mbps: 983040 },
      { codec: 'avc1.420034', area: 36864 * 256, mbps: 2073600 }
    ]
    const align16 = (v) => Math.ceil(v / 16) * 16

    async function pickCodec(w, h, bitrate, fps) {
      const area = align16(w) * align16(h)
      const mbps = (area / 256) * fps
      for (const l of LEVELS) {
        if (l.area < area || l.mbps < mbps) continue
        const r = await VideoEncoder.isConfigSupported({
          codec: l.codec, width: w, height: h, bitrate, framerate: fps
        }).catch(() => null)
        if (r && r.supported) return l.codec
      }
      return null
    }

    async function encode(name, crop, outW, outH) {
      let chunks = 0
      let withConfig = 0
      const errs = []
      let enc
      try {
        const codec = await pickCodec(outW, outH, 4000000, 30)
        if (!codec) {
          out.cases.push({ name, chunks: 0, withConfig: 0, codec: null, errors: ['no level covers this size'], ok: false })
          return
        }
        out.cases.push
        enc = new VideoEncoder({
          output: (chunk, meta) => {
            chunks++
            if (meta && meta.decoderConfig) withConfig++
          },
          error: (e) => errs.push(String(e))
        })
        enc.configure({
          codec, width: outW, height: outH,
          bitrate: 4000000, framerate: 30, avc: { format: 'avc' }
        })
        let ts = 0
        for (const f of frames) {
          const s = stamp(f, crop, ts)
          enc.encode(s, { keyFrame: ts === 0 })
          s.close()
          ts += 33333
        }
        await enc.flush()
        enc.close()
        out.cases.push({
          name, chunks, withConfig, codec, errors: errs,
          ok: chunks > 0 && withConfig > 0 && errs.length === 0
        })
      } catch (e) {
        errs.push('threw: ' + String(e))
        try { enc && enc.close() } catch {}
        out.cases.push({ name, chunks, withConfig, codec: null, errors: errs, ok: false })
      }
    }

    // 1. Whole frame, no crop — the window-source path after the fix.
    await encode('no crop (window source)', null, W, H)

    // 2. A crop that fits comfortably.
    await encode('crop within bounds', { x: 20, y: 20, width: 400, height: 300 }, 400, 300)

    // 3. A crop that starts outside the frame — the case that used to throw.
    await encode('crop offset past edge', { x: W + 500, y: H + 500, width: 400, height: 300 }, W, H)

    // 4. A crop larger than the frame — also used to be invalid.
    await encode('crop larger than frame', { x: 0, y: 0, width: W * 3, height: H * 3 }, W, H)

    frames.forEach((f) => f.close())
    try { await reader.cancel() } catch {}
    stream.getTracks().forEach((t) => t.stop())
    return out
  })()`)

  const cases: Case[] = (result.cases ?? []).map(
    (c: { name: string; ok: boolean; chunks: number; withConfig: number; codec: string | null; errors: string[] }) => ({
      name: c.name,
      ok: c.ok,
      detail: `codec=${c.codec} chunks=${c.chunks} config=${c.withConfig}${c.errors.length ? ' errors=' + c.errors.join('; ') : ''}`
    })
  )

  console.log('')
  console.log('source:', JSON.stringify(result.source))
  console.log('')
  console.log('case                              result  detail')
  let passed = cases.length > 0
  for (const c of cases) {
    if (!c.ok) passed = false
    console.log(`${c.name.padEnd(33)} ${(c.ok ? 'PASS' : 'FAIL').padEnd(7)} ${c.detail}`)
  }
  if (result.errors?.length) {
    passed = false
    console.log('')
    console.log('errors:')
    for (const e of result.errors) console.log('  - ' + e)
  }

  console.log('')
  console.log('RESULT:', passed ? 'PASS' : 'FAIL')
  app.exit(passed ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[frames] threw:', error)
  app.exit(1)
})
