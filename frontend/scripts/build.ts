import { copyFile, cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const out = new URL('../dist/', import.meta.url);
await mkdir(out, { recursive: true });

for (const file of ['index.html', 'app.css', 'auth-redirect.html']) {
  await copyFile(new URL('../public/' + file, import.meta.url), new URL(file, out));
}
await copyFile(new URL('../public/config.local.js', import.meta.url), new URL('config.js', out));
await cp(new URL('../public/fonts/', import.meta.url), new URL('fonts/', out), { recursive: true });
await build({
  entryPoints: ['app.ts', 'auth-redirect.ts'].map(file => fileURLToPath(new URL('../src/' + file, import.meta.url))),
  outdir: fileURLToPath(out),
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  platform: 'browser',
  legalComments: 'none',
});
