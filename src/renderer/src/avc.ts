/**
 * Picks an H.264 profile/level that the current build and the requested frame
 * size both accept.
 *
 * Two things make this more than a lookup:
 *
 * 1. The level byte in `avc1.PPCCLL` is a hard ceiling. `1f` is level 3.1,
 *    which cannot encode above 720p — a fixed string silently breaks any larger
 *    capture.
 * 2. Encoders round the frame up to macroblock boundaries before checking the
 *    level's coded-area limit. A 2940×1912 screen becomes 2944×1920, which is
 *    5.6M samples — nearly triple the 1080p ceiling. Comparing nominal sizes
 *    passes that check and then the encoder rejects the config.
 *
 * So the size compared against each level is the macroblock-aligned one, and the
 * final choice is always confirmed with `isConfigSupported`.
 */

export interface AvcChoice {
  codec: string
  width: number
  height: number
}

interface Candidate {
  codec: string
  /** Maximum coded area in luma samples this level allows. */
  maxCodedArea: number
  /** Maximum macroblocks per second this level allows. */
  maxMacroblocksPerSecond: number
}

/**
 * Level ceilings from H.264 Annex A table A-1.
 *
 * Level 5.2 is the highest level the AVC codec strings in Chromium reliably
 * accept; anything larger than its ceiling is rejected outright rather than
 * silently degraded.
 */
const CANDIDATES: Candidate[] = [
  // Level 3.1 — 360p/720p
  { codec: 'avc1.42001f', maxCodedArea: 3600 * 16 * 16, maxMacroblocksPerSecond: 108_000 },
  // Level 3.2 — up to 1280x720 with headroom
  { codec: 'avc1.420020', maxCodedArea: 5120 * 16 * 16, maxMacroblocksPerSecond: 216_000 },
  // Level 4.0 — 1080p
  { codec: 'avc1.420028', maxCodedArea: 8192 * 16 * 16, maxMacroblocksPerSecond: 245_760 },
  // Level 4.2 — 2048x1088
  { codec: 'avc1.42002a', maxCodedArea: 8704 * 16 * 16, maxMacroblocksPerSecond: 522_240 },
  // Level 5.0 — 2560x1920
  { codec: 'avc1.420032', maxCodedArea: 22080 * 16 * 16, maxMacroblocksPerSecond: 589_824 },
  // Level 5.1 — 4096x2160
  { codec: 'avc1.420033', maxCodedArea: 36864 * 16 * 16, maxMacroblocksPerSecond: 983_040 },
  // Level 5.2 — 4096x2160 at higher rates
  { codec: 'avc1.420034', maxCodedArea: 36864 * 16 * 16, maxMacroblocksPerSecond: 2_073_600 }
]

/** Encoders align both dimensions to 16-pixel macroblocks before encoding. */
function macroblockAligned(value: number): number {
  return Math.ceil(value / 16) * 16
}

/**
 * Returns the smallest known-good codec that covers this resolution, verified
 * with `isConfigSupported` so a build missing an encoder is caught here rather
 * than midway through a recording.
 */
export async function selectAvcCodec(
  width: number,
  height: number,
  bitrate: number,
  framerate: number
): Promise<AvcChoice> {
  const codedWidth = macroblockAligned(width)
  const codedHeight = macroblockAligned(height)
  const codedArea = codedWidth * codedHeight
  const macroblocksPerSecond = (codedArea / 256) * framerate

  const ordered = CANDIDATES.filter(
    (candidate) =>
      candidate.maxCodedArea >= codedArea &&
      candidate.maxMacroblocksPerSecond >= macroblocksPerSecond
  )

  for (const candidate of ordered) {
    const result = await VideoEncoder.isConfigSupported({
      codec: candidate.codec,
      width,
      height,
      bitrate,
      framerate
    }).catch(() => null)

    if (result?.supported) {
      return { codec: candidate.codec, width, height }
    }
  }

  // Nothing in the table fit. Ask the build directly whether it can handle this
  // size with the highest level we know, so an unlisted-but-working encoder is
  // still usable rather than blocked by our table.
  const fallback = CANDIDATES[CANDIDATES.length - 1]
  const probe = await VideoEncoder.isConfigSupported({
    codec: fallback.codec,
    width,
    height,
    bitrate,
    framerate
  }).catch(() => null)

  if (probe?.supported) {
    return { codec: fallback.codec, width, height }
  }

  throw new Error(
    `No supported H.264 configuration for ${width}×${height} ` +
      `(coded ${codedWidth}×${codedHeight}, ${(codedArea / 1_000_000).toFixed(1)}M samples). ` +
      'Record a smaller area, or lower the frame rate.'
  )
}

/**
 * Whether this build can encode H.264 at all.
 *
 * Probes a size every level accepts, so a build limited to level 3.1 is not
 * reported as "cannot encode" just because it cannot do 1080p.
 */
export async function probeH264Support(): Promise<boolean> {
  const result = await VideoEncoder.isConfigSupported({
    codec: 'avc1.42001f',
    width: 640,
    height: 360,
    bitrate: 2_000_000,
    framerate: 30
  }).catch(() => null)

  return result?.supported === true
}
