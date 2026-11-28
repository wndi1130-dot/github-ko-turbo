/**
 * Zero-dependency MV3 Extension Builder
 * - Bundles src/content/* + src/shared/* into a single clean IIFE `dist/content/content_bundle.js`
 *   (Chrome content_scripts run reliably without ES module loader quirks on document_start)
 * - Copies background service worker, shared modules, popup, styles, and manifest
 * - Synthesizes crisp PNG extension icons (16, 48, 128) using Node built-in zlib
 * - Validates JSON & JS syntax with `node --check`
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(srcPath, dstPath) {
  ensureDir(path.dirname(dstPath));
  fs.copyFileSync(srcPath, dstPath);
}

/**
 * Strips static ES import/export syntax for deterministic ordered IIFE bundling.
 * Only used on our own first-party modules in topological order.
 */
function stripModuleSyntax(code, label) {
  let out = code
    // Remove multi-line and single-line `import ... from '...';`
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    // Convert `export const/let/var/function/async function/class` to local declarations
    .replace(/^(\s*)export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '$1')
    // Remove `export { ... };`
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, '');
  return `\n/* ===== ${label} ===== */\n${out.trim()}\n`;
}

function buildContentBundle() {
  const orderedModules = [
    'shared/constants.js',
    'shared/text_guard.js',
    'shared/dictionary.js',
    'content/page_fsm.js',
    'content/dom_translator.js',
    'content/content_translator.js',
    'content/floating_hud.js',
    'content/index.js',
  ];

  const chunks = orderedModules.map((rel) => {
    const abs = path.join(SRC, rel);
    const src = fs.readFileSync(abs, 'utf8');
    return stripModuleSyntax(src, rel);
  });

  const bundle = `/* Built by scripts/build.mjs — GitHub KO Turbo */\n(function () {\n'use strict';\n${chunks.join('\n')}\n})();\n`;
  const outPath = path.join(DIST, 'content', 'content_bundle.js');
  ensureDir(path.dirname(outPath));
  fs.writeFileSync(outPath, bundle, 'utf8');
  return outPath;
}

// --- Pure Node PNG generator (CRC32 + zlib) for crisp extension icons ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a rounded emerald badge icon with a bold geometric "한" / "KO" motif.
 */
function generateIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const r = size * 0.22;

  function setPixel(x, y, red, green, blue, alpha = 255) {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    rgba[i] = red;
    rgba[i + 1] = green;
    rgba[i + 2] = blue;
    rgba[i + 3] = alpha;
  }

  // Draw rounded square background (GitHub green gradient)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = Math.max(r - x, 0, x - (size - 1 - r));
      const dy = Math.max(r - y, 0, y - (size - 1 - r));
      const dist = Math.hypot(dx, dy);
      if (dist <= r + 0.5) {
        const t = y / size;
        const red = Math.round(26 + t * 12);
        const green = Math.round(135 - t * 24);
        const blue = Math.round(62 + t * 18);
        const alpha = dist <= r - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((r + 0.5 - dist) * 255)));
        setPixel(x, y, red, green, blue, alpha);
      }
    }
  }

  // Draw crisp white stylized "한" glyph (ㅎ + ㅏ + ㄴ) scaled to icon size
  const fillRect = (x0, y0, x1, y1) => {
    const ix0 = Math.round(x0 * size);
    const iy0 = Math.round(y0 * size);
    const ix1 = Math.round(x1 * size);
    const iy1 = Math.round(y1 * size);
    for (let y = iy0; y < iy1; y += 1) {
      for (let x = ix0; x < ix1; x += 1) {
        setPixel(x, y, 255, 255, 255, 255);
      }
    }
  };

  const drawRing = (cx, cy, rOuter, rInner) => {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot((x + 0.5) / size - cx, (y + 0.5) / size - cy);
        if (d <= rOuter && d >= rInner) {
          setPixel(x, y, 255, 255, 255, 255);
        }
      }
    }
  };

  // ㅎ top dot + bar + circle
  fillRect(0.31, 0.17, 0.45, 0.24);
  fillRect(0.18, 0.27, 0.58, 0.34);
  drawRing(0.38, 0.48, 0.145, 0.075);

  // ㅏ vertical + right tick
  fillRect(0.66, 0.18, 0.74, 0.63);
  fillRect(0.74, 0.37, 0.85, 0.44);

  // ㄴ bottom batchim
  fillRect(0.24, 0.68, 0.33, 0.85);
  fillRect(0.24, 0.78, 0.76, 0.85);

  // Encode raw scanlines with filter byte 0
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIcons() {
  const iconDir = path.join(DIST, 'icons');
  ensureDir(iconDir);
  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.join(iconDir, `icon${size}.png`), generateIconPng(size));
  }
}

function validateBuild(filesToCheck) {
  const manifestRaw = fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  if (manifest.manifest_version !== 3) {
    throw new Error('manifest_version must be 3');
  }
  for (const file of filesToCheck) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
}

function main() {
  fs.rmSync(DIST, { recursive: true, force: true });
  ensureDir(DIST);

  copyFile(path.join(SRC, 'manifest.json'), path.join(DIST, 'manifest.json'));
  copyFile(path.join(SRC, 'content', 'styles.css'), path.join(DIST, 'content', 'styles.css'));

  // Background + shared ES modules
  for (const rel of [
    'background/service_worker.js',
    'shared/constants.js',
    'shared/text_guard.js',
    'shared/circuit_breaker.js',
    'popup/popup.html',
    'popup/popup.css',
    'popup/popup.js',
  ]) {
    copyFile(path.join(SRC, rel), path.join(DIST, rel));
  }

  const bundlePath = buildContentBundle();
  buildIcons();

  validateBuild([
    bundlePath,
    path.join(DIST, 'background', 'service_worker.js'),
    path.join(DIST, 'popup', 'popup.js'),
  ]);

  const sizeKb = (fs.statSync(bundlePath).size / 1024).toFixed(1);
  console.log(`[build] OK -> ${DIST} (content_bundle.js: ${sizeKb} KB)`);
}

main();
