import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectContains(x, y, rx, ry, rw, rh, rad) {
  const cx = Math.max(rx + rad, Math.min(x, rx + rw - rad));
  const cy = Math.max(ry + rad, Math.min(y, ry + rh - rad));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= rad * rad;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const inv = 1 - alpha;
  buf[idx] = Math.round(r * alpha + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = 255;
}

function renderIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = maskable ? 0.68 : 1.0;
  const offset = (1 - scale) * 0.5;

  const toLocal = (u) => (u - offset) / scale;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const idx = (py * size + px) * 4;
      const u = (px + 0.5) / size;
      const v = (py + 0.5) / size;

      // Subtle deep-navy vertical gradient background
      const bgR = Math.round(15 + v * 7);
      const bgG = Math.round(41 + v * 12);
      const bgB = Math.round(66 + v * 20);

      if (!maskable && !roundedRectContains(u, v, 0, 0, 1, 1, 0.21)) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      rgba[idx] = bgR;
      rgba[idx + 1] = bgG;
      rgba[idx + 2] = bgB;
      rgba[idx + 3] = 255;

      // Supersampled 2x2 sub-pixel anti-aliasing for geometric open-book emblem + accent dot
      let coverBook = 0;
      let coverSpine = 0;
      let coverHalo = 0;
      let coverDot = 0;

      for (const sy of [0.25, 0.75]) {
        for (const sx of [0.25, 0.75]) {
          const lx = toLocal((px + sx) / size);
          const ly = toLocal((py + sy) / size);

          if (roundedRectContains(lx, ly, 0.21, 0.25, 0.58, 0.49, 0.055)) {
            coverHalo += 0.25;
          }
          const inLeftPage = roundedRectContains(lx, ly, 0.255, 0.30, 0.225, 0.39, 0.032);
          const inRightPage = roundedRectContains(lx, ly, 0.52, 0.30, 0.225, 0.39, 0.032);
          if (inLeftPage || inRightPage) {
            coverBook += 0.25;
          }
          if (lx >= 0.478 && lx <= 0.522 && ly >= 0.32 && ly <= 0.67) {
            coverSpine += 0.25;
          }
          const ddx = lx - 0.69;
          const ddy = ly - 0.25;
          if (ddx * ddx + ddy * ddy <= 0.058 * 0.058) {
            coverDot += 0.25;
          }
        }
      }

      if (coverHalo > 0) blendPixel(rgba, idx, 255, 255, 255, coverHalo * 0.14);
      if (coverBook > 0) blendPixel(rgba, idx, 248, 250, 252, coverBook);
      if (coverSpine > 0) blendPixel(rgba, idx, bgR, bgG, bgB, coverSpine * 0.85);
      if (coverDot > 0) blendPixel(rgba, idx, 96, 165, 250, coverDot);
    }
  }

  return encodePng(size, size, rgba);
}

const outputs = [
  { name: 'apple-touch-icon.png', size: 180, maskable: true },
  { name: 'pwa-192x192.png', size: 192, maskable: false },
  { name: 'pwa-512x512.png', size: 512, maskable: false },
  { name: 'pwa-maskable-512x512.png', size: 512, maskable: true },
];

for (const out of outputs) {
  const png = renderIcon(out.size, out.maskable);
  const target = path.join(PUBLIC_DIR, out.name);
  fs.writeFileSync(target, png);
  console.log(`Generated ${out.name} (${png.length} bytes)`);
}
