# Open Recorder

A screen recorder for **Windows and macOS** with no account, no login, no
trial timer, no recording-length cap, and no watermark. Everything is recorded
and encoded on your own machine; nothing is uploaded.

Built as a clean-room alternative to commercial recorders whose free tier caps
recording length and stamps a watermark on the output.

## What it does

- Record a **full display**, a **single window**, or a **dragged region**
- **Pause and resume** during a recording
- **Microphone** and **system audio**, mixed into one track
- Choose **frame rate** (15/24/30/60) and **bitrate** (4–20 Mbps)
- Writes a plain, seekable **H.264 MP4** that any editor accepts
- **English and Chinese UI**, switchable in-app and remembered across launches

## What it deliberately does not do

- No login, registration, or account of any kind
- No membership tiers, feature locks, or usage telemetry
- No watermark, no resolution cap, no duration cap
- No bundled ads or upsell prompts

## Requirements

- Node.js 20 or newer (developed on 22.23.5)
- Windows 10/11, or macOS 12.3+ (system audio capture needs macOS 13+)

## Getting started

```bash
npm install
npm run dev
```

To build the production bundles:

```bash
npm run build
```

## Packaging

### macOS

```bash
npm run dist:mac    # -> release/*.dmg (arm64 + x64)
```

### Windows

Windows builds **must be produced on Windows.** electron-builder does not
support cross-compiling a Windows target from macOS: the packaging step stalls
while fetching `winCodeSign` (its download host is frequently unreachable from
mainland China) and the NSIS installer additionally needs Wine, which is not
installed by default.

On a Windows machine with Node.js 20+:

```powershell
npm install
npm run dist:win        # NSIS installer + portable exe
npm run dist:win:dir    # unpacked folder only, fastest smoke test
```

Output lands in `release/`:

| File | What it is |
|---|---|
| `Open Recorder-0.1.0-x64.exe` | NSIS installer, per-user, choose install dir |
| `Open Recorder-0.1.0-x64.exe` (portable target) | single runnable exe, no install |

If downloads are slow, point both mirrors at npmmirror first:

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
npm run dist:win
```

Keep the project path free of non-ASCII characters; some packaging tools still
mishandle Unicode paths.

> If you would rather not keep a Windows machine around, see
> [`.github/workflows/build-windows.yml`](.github/workflows/build-windows.yml),
> which builds the installer on GitHub's Windows runners.

### Notes that only apply to Windows

- The x64 target is pinned in `package.json`. Without it, building on an Apple
  Silicon Mac silently produces an ARM64 binary that will not run on most PCs.
- The title bar drops its 88 px left gutter (reserved for macOS traffic lights),
  which would otherwise appear as an unexplained gap below the native frame.
- `app.getPath('videos')` can throw on some Windows installs, so the save dialog
  falls back through `documents` and `home` before `temp`.
- Microphone capture needs the *Microphone* permission under
  Settings → Privacy & security → Microphone. System audio uses WASAPI loopback
  and needs no extra grant.

### Icons

```bash
npm run icons       # regenerates build/icon.ico, icon.icns, icon.png
```

The icons are generated from code in `scripts/make-icons.py` — no Pillow or
ImageMagick required — so they stay reproducible without binary assets in git.

## Verifying the encode pipeline

Screen capture needs an interactive OS permission grant, so it cannot be
exercised non-interactively. The encoder and muxer can be, and that is what
matters most for output correctness:

```bash
npm run verify:pipeline         # encoder + muxer at 360p / 720p / 1080p
npm run verify:region           # region picker: overlay window, styles, drag → rectangle
npm run verify:decoder-config   # chunk metadata and the empty-take guard
npm run verify:frames           # real captured frames through the crop + encode path
npm run verify:recording        # end-to-end: capture → crop → encode → mux → MP4 bytes
```

`verify:pipeline` feeds synthetic frames through the same `VideoEncoder` +
`mp4-muxer` path the app uses and checks each output is a structurally valid
MP4 (`ftyp` + `moov`). The 1080p case is the one that catches an H.264 level too
low for the frame size.

`verify:region` opens the real picker window, asserts the shade layer actually
covers the viewport, then synthesises a drag and checks the returned rectangle
is in display-local CSS pixels. This exists because a missing stylesheet once
made the overlay invisible while every IPC call still succeeded — the failure
looked like "the button does nothing".

`verify:decoder-config` pins down how `mp4-muxer` learns the H.264
`decoderConfig`. Only one chunk per track carries it, and the muxer dereferences
it unconditionally when building the sample description. A take that encodes no
frames therefore reaches `finalize()` with a null config and throws
`Cannot read properties of null (reading 'colorSpace')`. The recorder now checks
this before finalizing and reports an empty take as such; the test asserts that
failure mode still exists so the guard cannot be removed silently.

`verify:frames` captures real screen frames and pushes them through the crop and
encode path, including crops that fall outside the frame. This covers the failure
where every frame was rejected and the pump swallowed the errors, leaving the
timer at 00:00 with nothing to save.

`verify:recording` is the only full-path check: it records real frames for about
a second and asserts the result is a non-empty MP4, at full-screen size, at a
short region size, at a very thin region, and at a region near the frame edge.

### Sample timestamps

Two rules the muxer and encoder each enforce, both of which fail silently when
broken:

- `mp4-muxer` requires the **first sample at timestamp 0**. Feeding wall-clock
  offsets straight from capture throws *"The first chunk must have a timestamp of
  0"* inside the encoder's output callback, so the encoder reports success while
  every sample is discarded. The recorder subtracts the first frame's timestamp.
- `VideoEncoder` requires **strictly increasing** timestamps. Two frames inside
  the same millisecond collide and stall the encoder permanently; timestamps are
  bumped by 1µs when needed.

Crop rectangles are also snapped to even coordinates. YUV 4:2:0 stores colour at
half resolution, so an odd `visibleRect` origin throws *"y is not sample-aligned
in plane 1"* — which is what a hand-drawn region frequently produces.

Inspect the 1080p encode with:

`src/renderer/src/avc.ts` chooses the level from the *macroblock-aligned* frame
size, not the nominal one. A 2940×1912 display becomes 2944×1920 (5.65M samples),
which is nearly triple the level 4.0 ceiling of 2.1M — comparing nominal sizes
passes that check and then the encoder rejects the configuration outright with
`NotSupportedError`. On such a screen the recorder picks level 5.1; a small
region still gets level 3.1.

For reference:

| Resolution | Coded (aligned) | Level chosen |
|---|---|---|
| 640×360 | 640×368 | 3.1 `avc1.42001f` |
| 1280×720 | 1280×720 | 3.1 |
| 1920×1080 | 1920×1088 | 4.0 `avc1.420028` |
| 2940×1912 | 2944×1920 | 5.1 `avc1.420033` |

Inspect the 1080p encode with:

```bash
ffprobe -v error -show_entries stream=codec_name,profile,level,width,height,nb_frames \
  -of default=noprint_wrappers=1 verify-output.mp4
```

Expected: `codec_name=h264`, `width=1920`, `height=1080`, `level=40`.

## Architecture

```
src/
  main/index.ts        Electron main process: window, source enumeration,
                       region-picker overlay, save dialog, display-media handler,
                       native menu, language persistence
  preload/index.ts     contextBridge API surface (no node access in renderer)
  shared/i18n.ts       Message catalogue + lookup used by both processes
  renderer/
    index.html         main UI window
    overlay.html       full-screen region picker (second window)
    src/recorder.ts    WebCodecs encoder + MP4 muxer
    src/avc.ts         Picks an H.264 level that matches the frame size
    src/i18n.ts        Renderer-side language cache and switch helper
    src/main.ts        UI state, stream acquisition, audio mixing
    src/overlay.ts     drag-to-select rectangle logic
```

### Localization

All user-visible text lives in `src/shared/i18n.ts`, shared by the main process
(the native menu and save dialog) and the renderer (the DOM). Two rules keep it
honest:

- Messages are looked up by key with `{named}` placeholders, so the layout never
  depends on word order.
- The main process owns the choice. The renderer asks for it at startup and
  persists changes through IPC, so the menu and the window cannot disagree.

The starting language follows a saved preference, then the OS locale, then
English. To add a language, add one dictionary to `src/shared/i18n.ts` and one
entry to `LANGUAGES`; TypeScript fails the build if any key is missing.

### Why the H.264 level is chosen at runtime

The level byte in `avc1.PPCCLL` is a hard capability ceiling. `avc1.42001f` is
level 3.1, which cannot encode above 1280×720 — using one fixed string silently
breaks every 1080p capture. `src/avc.ts` maps the output resolution to the
smallest level that covers it and confirms the choice with
`VideoEncoder.isConfigSupported` before recording starts, so an unsupported
build fails immediately instead of mid-capture.

### Why WebCodecs instead of MediaRecorder

`MediaRecorder` produces fragmented output whose MP4 support varies between
Electron versions, and some editors refuse those files. Driving
`VideoEncoder`/`AudioEncoder` directly and muxing with `mp4-muxer` yields one
plain MP4 on both platforms from identical code, with no native module and no
ffmpeg dependency.

### Why region capture crops frames

Constraining the capture itself to a rectangle is not portable across
platforms. Instead the whole display is captured and each `VideoFrame` is
re-wrapped with a `visibleRect` before encoding — one code path everywhere.

### Frame timestamps

Screen capture is event-driven: a static screen emits no frames. Timestamps
therefore come from wall-clock elapsed time, rebased so the first sample starts
at zero, and every frame carries an explicit `duration` so the muxer knows how
long the last frame should stay visible. See [Sample timestamps](#sample-timestamps)
for the two hard rules involved.

## Platform notes

- **macOS** requires *Screen Recording* permission
  (System Settings → Privacy & Security → Screen Recording). Grant it to the
  app and restart. System audio needs macOS 13+.
- **Windows** captures system audio through loopback, which works on the
  default playback device. Microphone capture requires *Microphone* permission
  in Settings → Privacy.

## License

MIT
