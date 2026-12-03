#!/usr/bin/env node
// Zips extension/ into dist/browser-element-picker-<version>.zip, the format
// Firefox add-on signing (addons.mozilla.org) and the Chrome Web Store take.
//   node tools/pack.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
const out = path.join(ROOT, 'dist', `browser-element-picker-${version}.zip`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '.*'], { cwd: path.join(ROOT, 'extension'), stdio: 'inherit' });
console.log(out);
