#!/usr/bin/env node
// Thin launcher. Prefers the compiled build in dist/, falls back to the
// TypeScript entry via tsx for `npm run dev`-style use.
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const distEntry = resolve(here, '../dist/cli/main.js');

async function load() {
  if (existsSync(distEntry)) {
    return import(pathToFileURL(distEntry).href);
  }
  // Dev fallback: run the TS source through tsx if the build is absent.
  const { register } = await import('tsx/esm/api');
  register();
  return import(pathToFileURL(resolve(here, '../src/cli/main.ts')).href);
}

const mod = await load();
const code = await mod.main(process.argv);
process.exit(code);
