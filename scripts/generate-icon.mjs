import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const buildDir = path.join(rootDir, 'build');

/**
 * Tactile book-emblem SVG for EpubPrep:
 * Warm archival cream cover with forest-green cloth spine (#1F4E43)
 * and subtle terracotta silk bookmark ribbon (#B4653E).
 */
const ICON_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bgCloth" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#275E51"/>
      <stop offset="100%" stop-color="#173C33"/>
    </linearGradient>
    <linearGradient id="creamPage" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FBF6EC"/>
      <stop offset="100%" stop-color="#E7DAC4"/>
    </linearGradient>
    <linearGradient id="spineShadow" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#0F2A24" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#0F2A24" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="ribbonGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#C9734B"/>
      <stop offset="100%" stop-color="#9A4E2C"/>
    </linearGradient>
  </defs>

  <!-- Outer rounded cloth book board -->
  <rect x="28" y="28" width="456" height="456" rx="92" fill="url(#bgCloth)"/>
  <rect x="34" y="34" width="444" height="444" rx="86" fill="none" stroke="#5AB39C" stroke-opacity="0.22" stroke-width="4"/>

  <!-- Subtle spine groove on left -->
  <rect x="92" y="76" width="38" height="360" rx="10" fill="#123029"/>
  <rect x="130" y="76" width="18" height="360" fill="url(#spineShadow)"/>

  <!-- Stacked cream pages block -->
  <rect x="128" y="88" width="286" height="336" rx="22" fill="#D4C5AC"/>
  <rect x="124" y="80" width="284" height="336" rx="20" fill="url(#creamPage)" stroke="#B7A384" stroke-width="4"/>

  <!-- Spine binding stitches -->
  <rect x="124" y="80" width="24" height="336" rx="6" fill="#1F4E43" fill-opacity="0.14"/>
  <line x1="148" y1="84" x2="148" y2="412" stroke="#9D8A6E" stroke-opacity="0.45" stroke-width="3"/>

  <!-- Silk bookmark ribbon -->
  <path d="M324 80 H366 V228 L345 206 L324 228 Z" fill="url(#ribbonGrad)"/>

  <!-- Book typography lines (EPUB emblem) -->
  <rect x="176" y="136" width="124" height="18" rx="9" fill="#1F4E43"/>
  <rect x="176" y="170" width="96" height="12" rx="6" fill="#6F5E4B" fill-opacity="0.65"/>

  <!-- Checkmark medallion confirming clean/validated EPUB -->
  <circle cx="272" cy="306" r="62" fill="#1F4E43"/>
  <circle cx="272" cy="306" r="54" fill="none" stroke="#EFE6D5" stroke-opacity="0.28" stroke-width="3"/>
  <path d="M244 307 L263 326 L302 284" fill="none" stroke="#FBF6EC" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;

/**
 * Packs multiple PNG buffers into a valid Windows .ico container (ICONDIR + ICONDIRENTRY[] + PNG payloads).
 */
function buildIcoFromPngs(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);

  // ICONDIR header
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = icon
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  const buffers = [header];

  entries.forEach(({ size, buffer }, index) => {
    const entryOffset = 6 + index * 16;
    const dim = size >= 256 ? 0 : size;
    header.writeUInt8(dim, entryOffset); // width
    header.writeUInt8(dim, entryOffset + 1); // height
    header.writeUInt8(0, entryOffset + 2); // color palette
    header.writeUInt8(0, entryOffset + 3); // reserved
    header.writeUInt16LE(1, entryOffset + 4); // color planes
    header.writeUInt16LE(32, entryOffset + 6); // bits per pixel
    header.writeUInt32LE(buffer.byteLength, entryOffset + 8); // image size
    header.writeUInt32LE(offset, entryOffset + 12); // offset
    offset += buffer.byteLength;
    buffers.push(buffer);
  });

  return Buffer.concat(buffers);
}

async function main() {
  await fs.mkdir(buildDir, { recursive: true });
  const svgBuffer = Buffer.from(ICON_SVG.trim(), 'utf8');

  // 512x512 master PNG icon
  const png512 = await sharp(svgBuffer).resize(512, 512).png().toBuffer();
  await fs.writeFile(path.join(buildDir, 'icon.png'), png512);

  // Multi-resolution Windows ICO (16, 24, 32, 48, 64, 128, 256)
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const entries = await Promise.all(
    sizes.map(async (size) => ({
      size,
      buffer: await sharp(svgBuffer).resize(size, size).png().toBuffer(),
    }))
  );

  const icoBuffer = buildIcoFromPngs(entries);
  await fs.writeFile(path.join(buildDir, 'icon.ico'), icoBuffer);

  console.log(
    `App icons generated: build/icon.png (${png512.byteLength} B), build/icon.ico (${icoBuffer.byteLength} B, ${sizes.join('/')} px)`
  );
}

main().catch((err) => {
  console.error('Failed to generate app icons:', err);
  process.exit(1);
});
