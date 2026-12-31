import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'public', 'icons', 'icon.svg');
const outputDir = path.join(root, 'public', 'icons');
const sizes = [16, 32, 48, 128];

const svg = await readFile(source);
await mkdir(outputDir, { recursive: true });

for (const size of sizes) {
  const target = path.join(outputDir, `icon${size}.png`);
  await sharp(svg, { density: Math.max(384, size * 8) })
    .resize(size, size, { fit: 'contain' })
    .png({ compressionLevel: 9 })
    .toFile(target);
  console.log(`generated ${path.relative(root, target)} (${size}x${size})`);
}
