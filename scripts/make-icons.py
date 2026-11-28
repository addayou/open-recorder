#!/usr/bin/env python3
"""
Generates the Windows .ico and macOS .icns app icons from one drawn source.

No Pillow or ImageMagick: the PNGs are produced by drawing directly into a
raw RGBA buffer, encoding with zlib, and wrapping the results in ICO and ICNS
containers. Both formats are simple enough that this avoids a build dependency
for a file that changes twice a year.
"""

import struct
import sys
import zlib
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent.parent / 'build'

# Sizes Windows Explorer actually asks for, plus the 256 px one NSIS needs.
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
ICNS_SIZES = [(16, 'icp4'), (32, 'icp5'), (64, 'icp6'), (128, 'ic07'), (256, 'ic08'), (512, 'ic09')]


def blend(dst, src, alpha):
    """Alpha-composites src over dst in place, both premultiplied-by-alpha RGBA."""
    inv = 1.0 - alpha
    for i in range(3):
        dst[i] = int(src[i] * alpha + dst[i] * inv + 0.5)


def draw_icon(size):
    """
    Draws a rounded dark tile with a blue record button and a white ring.

    Geometry is expressed as fractions of `size` so every rendition matches.
    """
    buf = [[0, 0, 0, 0] for _ in range(size * size)]

    radius = size * 0.225
    for y in range(size):
        for x in range(size):
            px, py = x + 0.5, y + 0.5

            # Rounded-rectangle coverage with a short anti-aliasing ramp.
            dx = max(radius - px, px - (size - radius), 0.0)
            dy = max(radius - py, py - (size - radius), 0.0)
            corner = (dx * dx + dy * dy) ** 0.5
            if corner > radius:
                continue
            edge = min(radius - corner, 1.0) if corner > radius - 1 else 1.0
            if corner > radius - 1:
                edge = max(0.0, (radius - corner) / 1.0)
            else:
                edge = 1.0
            if edge <= 0:
                continue

            # Base tile: deep slate with a subtle vertical gradient.
            t = y / max(1, size - 1)
            r = int(18 + 10 * t)
            g = int(24 + 12 * t)
            b = int(34 + 16 * t)
            dst = buf[y * size + x]
            dst[0], dst[1], dst[2], dst[3] = r, g, b, int(255 * edge)

            cx = cy = size / 2.0
            dist = ((px - cx) ** 2 + (py - cy) ** 2) ** 0.5

            ring_outer, ring_inner = size * 0.335, size * 0.295
            dot_radius = size * 0.195

            if ring_inner <= dist <= ring_outer:
                a = 1.0
                if dist > ring_outer - 1:
                    a = max(0.0, (ring_outer - dist))
                if dist < ring_inner + 1:
                    a = min(a, max(0.0, dist - ring_inner))
                if a > 0:
                    blend(dst, (255, 255, 255), a * edge)

            if dist <= dot_radius:
                a = 1.0
                if dist > dot_radius - 1:
                    a = max(0.0, dot_radius - dist)
                if a > 0:
                    # Slight vertical gradient keeps it from looking flat.
                    shade = 1.0 - 0.12 * ((py - (cy - dot_radius)) / (2 * dot_radius))
                    blend(dst, (int(59 * shade), int(130 * shade), int(246 * shade)), a * edge)

    return buf


def png_encode(size, pixels):
    """Minimal RGBA PNG encoder: filter type 0 per scanline, zlib-compressed."""
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        row = pixels[y * size:(y + 1) * size]
        for r, g, b, a in row:
            raw += bytes((r, g, b, a))

    def chunk(tag, data):
        out = struct.pack('>I', len(data)) + tag + data
        return out + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)
    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', ihdr)
        + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
        + chunk(b'IEND', b'')
    )


def build_pngs():
    rendered = {}
    for size in sorted(set(ICO_SIZES + [s for s, _ in ICNS_SIZES])):
        rendered[size] = png_encode(size, draw_icon(size))
    return rendered


def write_ico(rendered, path):
    """ICO with PNG-compressed entries, supported since Windows Vista."""
    sizes = ICO_SIZES
    header = struct.pack('<HHH', 0, 1, len(sizes))
    entries, blobs = b'', b''
    offset = len(header) + 16 * len(sizes)

    for size in sizes:
        data = rendered[size]
        dim = 0 if size >= 256 else size
        entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(data), offset)
        blobs += data
        offset += len(data)

    path.write_bytes(header + entries + blobs)


def write_icns(rendered, path):
    """ICNS with PNG payloads under the modern type codes."""
    body = b''
    for size, code in ICNS_SIZES:
        data = rendered[size]
        body += code.encode('ascii') + struct.pack('>I', len(data) + 8) + data
    path.write_bytes(b'icns' + struct.pack('>I', len(body) + 8) + body)


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    rendered = build_pngs()

    write_ico(rendered, OUT_DIR / 'icon.ico')
    write_icns(rendered, OUT_DIR / 'icon.icns')
    (OUT_DIR / 'icon.png').write_bytes(rendered[512])

    print(f'icon.ico   {len(ICO_SIZES)} sizes  {(OUT_DIR / "icon.ico").stat().st_size} bytes')
    print(f'icon.icns  {len(ICNS_SIZES)} sizes  {(OUT_DIR / "icon.icns").stat().st_size} bytes')
    print(f'icon.png   512x512    {(OUT_DIR / "icon.png").stat().st_size} bytes')


if __name__ == '__main__':
    sys.exit(main())
