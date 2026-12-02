#!/usr/bin/env node
// One-time setup: registers the native messaging host with Chrome, which saves
// the element screenshots that the copied text points at.
//   node install.mjs            install or update
//   node install.mjs --remove   undo it
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST_NAME = 'com.claude_picker.host';
// Absolute, because Chrome starts the host with a bare PATH. Prefer a path that
// survives a Node upgrade over the versioned one process.execPath reports.
const NODE =
  ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].find((candidate) => {
    try {
      return fs.realpathSync(candidate) === fs.realpathSync(process.execPath);
    } catch {
      return false;
    }
  }) || process.execPath;
const WRAPPER = path.join(ROOT, 'host', 'run-host.sh');
const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const remove = process.argv.includes('--remove');

const BROWSER_DIRS = {
  darwin: [
    'Library/Application Support/Google/Chrome',
    'Library/Application Support/Google/Chrome Beta',
    'Library/Application Support/Google/Chrome Canary',
    'Library/Application Support/Chromium',
    'Library/Application Support/BraveSoftware/Brave-Browser',
    'Library/Application Support/Microsoft Edge',
    'Library/Application Support/Arc/User Data',
  ],
  linux: ['.config/google-chrome', '.config/chromium', '.config/BraveSoftware/Brave-Browser', '.config/microsoft-edge'],
};

/** Chrome derives the extension id from the public key in manifest.json. */
function extensionId() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
  const hash = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
  return Array.from(hash.slice(0, 32), (c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

function installHost() {
  const dirs = (BROWSER_DIRS[process.platform] || [])
    .map((dir) => path.join(os.homedir(), dir))
    .filter((dir) => fs.existsSync(dir));
  if (remove) {
    for (const dir of dirs) fs.rmSync(path.join(dir, 'NativeMessagingHosts', `${HOST_NAME}.json`), { force: true });
    fs.rmSync(WRAPPER, { force: true });
    console.log('Native host removed.');
    return;
  }
  if (dirs.length === 0) throw new Error('No Chromium-based browser profile directory found.');
  fs.writeFileSync(WRAPPER, `#!/bin/sh\nexec "${NODE}" "${path.join(ROOT, 'host', 'host.mjs')}"\n`, { mode: 0o755 });
  const manifest = {
    name: HOST_NAME,
    description: 'Claude Element Picker: saves element screenshots',
    path: WRAPPER,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId()}/`],
  };
  for (const dir of dirs) {
    const target = path.join(dir, 'NativeMessagingHosts');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, `${HOST_NAME}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Native host registered: ${path.join(target, `${HOST_NAME}.json`)}`);
  }
}

/**
 * Earlier versions added a UserPromptSubmit hook to Claude Code's settings.
 * Take it out again if it is there; leave everything else untouched.
 */
function removeOldHook() {
  if (!fs.existsSync(SETTINGS)) return;
  const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  const isOurs = (group) => group.hooks?.some((hook) => hook.command?.includes(path.join('host', 'hook.mjs')));
  const groups = settings.hooks?.UserPromptSubmit;
  if (!Array.isArray(groups) || !groups.some(isOurs)) return;

  const backup = `${SETTINGS}.bak-element-picker`;
  if (!fs.existsSync(backup)) fs.copyFileSync(SETTINGS, backup);
  const kept = groups.filter((group) => !isOurs(group));
  if (kept.length) settings.hooks.UserPromptSubmit = kept;
  else delete settings.hooks.UserPromptSubmit;
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  const tmp = `${SETTINGS}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, SETTINGS);
  console.log(`Removed the old Claude Code hook from ${SETTINGS}`);
}

installHost();
removeOldHook();
if (!remove) {
  console.log(`\nExtension id: ${extensionId()}`);
  console.log(`Load it once: chrome://extensions → Developer mode → "Load unpacked" → ${path.join(ROOT, 'extension')}`);
}
