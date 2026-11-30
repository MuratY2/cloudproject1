import { mkdir, rm, writeFile, copyFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { INDEX_HTML } from '../src/page.js';

/** Splits the dashboard document into static files so the CDN can serve it with a strict CSP (no inline code). */
const out = new URL('../dist/', import.meta.url);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const style = /<style>([\s\S]*?)<\/style>/.exec(INDEX_HTML);
const script = /<script>([\s\S]*?)<\/script>/.exec(INDEX_HTML);
if (!style?.[1] || !script?.[1]) throw new Error('Dashboard document must contain exactly one <style> and one <script> block.');

const html = INDEX_HTML
  .replace(style[0], '<link rel="stylesheet" href="/app.css" />')
  .replace(script[0], '<script src="/config.js"></script>\n<script src="/auth.js"></script>\n<script src="/app.js"></script>');

await writeFile(new URL('index.html', out), html);
await writeFile(new URL('app.css', out), style[1].trim() + '\n');
await writeFile(new URL('app.js', out), script[1].trim() + '\n');
await build({
  entryPoints: [new URL('../src/auth.ts', import.meta.url).pathname],
  outfile: new URL('auth.js', out).pathname,
  bundle: true, minify: true, format: 'iife', target: 'es2022', platform: 'browser', legalComments: 'none',
});
await copyFile(new URL('../public/config.local.js', import.meta.url), new URL('config.js', out));
process.stdout.write('Built dist/: index.html, app.css, app.js, auth.js, config.js (local placeholder; replaced at deploy)\n');
