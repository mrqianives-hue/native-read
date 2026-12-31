import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { buildExtension } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function collectFiles(dir, base = dir, files = {}) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(full, base, files);
    } else {
      const relative = path.relative(base, full).split(path.sep).join('/');
      files[relative] = new Uint8Array(await readFile(full));
    }
  }
  return files;
}

const dist = await buildExtension();
const manifest = JSON.parse(await readFile(path.join(dist, 'manifest.json'), 'utf8'));
const files = await collectFiles(dist);
const zipped = zipSync(files, { level: 9 });
const releaseDir = path.join(root, 'release');
await mkdir(releaseDir, { recursive: true });
const outFile = path.join(releaseDir, `native-read-v${manifest.version}.zip`);
await writeFile(outFile, zipped);
console.log(`Packaged ${path.relative(root, outFile)} (${(zipped.byteLength / 1024).toFixed(1)} KB, ${Object.keys(files).length} files)`);
