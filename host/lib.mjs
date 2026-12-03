// Shared paths and helpers for the native host.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = process.env.ELEMENT_PICKER_HOME || path.join(os.homedir(), '.browser-element-picker');
export const SHOTS = path.join(HOME, 'screenshots');
export const COPIED = path.join(HOME, 'copied'); // detail files behind clipboard copies

export function ensureDirs() {
  for (const dir of [SHOTS, COPIED]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Delete files older than maxAgeMs in dir. Best effort. */
export function prune(dir, maxAgeMs) {
  const cutoff = Date.now() - maxAgeMs;
  try {
    for (const file of fs.readdirSync(dir)) {
      const full = path.join(dir, file);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
      } catch {
        // skip
      }
    }
  } catch {
    // skip
  }
}
