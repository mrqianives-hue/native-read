import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist', 'native-read');
const publicDir = path.join(root, 'public');

async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

export async function buildExtension() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await cp(publicDir, dist, { recursive: true });

  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      background: 'src/background/index.js',
      content: 'src/content/index.js',
      options: 'src/options/options.js',
    },
    outdir: dist,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome109'],
    charset: 'utf8',
    legalComments: 'none',
    sourcemap: false,
    minify: false,
    logLevel: 'silent',
    metafile: true,
  });

  const manifest = JSON.parse(await readFile(path.join(dist, 'manifest.json'), 'utf8'));
  const required = [
    'manifest.json',
    'background.js',
    'content.js',
    'options.html',
    'options.css',
    'options.js',
    'icons/icon16.png',
    'icons/icon32.png',
    'icons/icon48.png',
    'icons/icon128.png',
  ];

  for (const file of required) {
    const size = await fileSize(path.join(dist, file));
    if (!size) throw new Error(`构建产物缺少文件：${file}`);
  }

  const warnings = result.warnings || [];
  for (const warning of warnings) console.warn('esbuild:', warning.text);

  console.log(`Built NativeRead v${manifest.version} → ${path.relative(root, dist)}`);
  for (const file of required) {
    console.log(`  ${file.padEnd(24)} ${(await fileSize(path.join(dist, file)) / 1024).toFixed(1)} KB`);
  }
  return dist;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildExtension();
}
