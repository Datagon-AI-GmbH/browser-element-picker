#!/usr/bin/env node
// One-time setup: registers the native messaging host with every Chromium browser
// and Firefox it finds. The host saves the element screenshots that the copied
// text points at.
//   node install.mjs            install or update
//   node install.mjs --remove   undo it
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST_NAME = 'com.browser_element_picker.host';
const OLD_HOST_NAMES = ['com.claude_picker.host']; // from the "Claude Element Picker" days
// Absolute, because the browser starts the host with a bare PATH. Prefer a path
// that survives a Node upgrade over the versioned one process.execPath reports.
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

// [browser, folder that shows it is installed, folder the host manifest goes into]
// Chromium browsers read <user data dir>/NativeMessagingHosts; Firefox has its own folder.
const chromium = (name, dir) => [name, dir, path.join(dir, 'NativeMessagingHosts'), 'chromium'];
const BROWSERS = {
  darwin: [
    chromium('Chrome', 'Library/Application Support/Google/Chrome'),
    chromium('Chrome Beta', 'Library/Application Support/Google/Chrome Beta'),
    chromium('Chrome Canary', 'Library/Application Support/Google/Chrome Canary'),
    chromium('Chromium', 'Library/Application Support/Chromium'),
    chromium('Brave', 'Library/Application Support/BraveSoftware/Brave-Browser'),
    chromium('Edge', 'Library/Application Support/Microsoft Edge'),
    chromium('Arc', 'Library/Application Support/Arc/User Data'),
    chromium('Vivaldi', 'Library/Application Support/Vivaldi'),
    ['Firefox', 'Library/Application Support/Firefox', 'Library/Application Support/Mozilla/NativeMessagingHosts', 'firefox'],
  ],
  linux: [
    chromium('Chrome', '.config/google-chrome'),
    chromium('Chromium', '.config/chromium'),
    chromium('Brave', '.config/BraveSoftware/Brave-Browser'),
    chromium('Edge', '.config/microsoft-edge'),
    chromium('Vivaldi', '.config/vivaldi'),
    ['Firefox', '.mozilla', '.mozilla/native-messaging-hosts', 'firefox'],
    ['LibreWolf', '.librewolf', '.librewolf/native-messaging-hosts', 'firefox'],
  ],
};

const readManifest = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));

/** Chromium derives the extension id from the public key in manifest.json. */
function chromiumId() {
  const hash = crypto.createHash('sha256').update(Buffer.from(readManifest().key, 'base64')).digest('hex');
  return Array.from(hash.slice(0, 32), (c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** Firefox uses the id set in browser_specific_settings. */
const firefoxId = () => readManifest().browser_specific_settings.gecko.id;

function installHost() {
  const found = (BROWSERS[process.platform] || [])
    .map(([name, marker, target, kind]) => ({ name, kind, target: path.join(os.homedir(), target), marker: path.join(os.homedir(), marker) }))
    .filter((browser) => fs.existsSync(browser.marker));

  // Old host names first, also on reinstall, so nothing stale is left behind.
  for (const { target } of found) {
    for (const name of remove ? [HOST_NAME, ...OLD_HOST_NAMES] : OLD_HOST_NAMES) {
      fs.rmSync(path.join(target, `${name}.json`), { force: true });
    }
  }
  if (remove) {
    fs.rmSync(WRAPPER, { force: true });
    console.log('Native host removed.');
    return;
  }
  if (found.length === 0) throw new Error('No supported browser found (Chrome, Edge, Brave, Arc, Vivaldi, Chromium, Firefox).');

  fs.writeFileSync(WRAPPER, `#!/bin/sh\nexec "${NODE}" "${path.join(ROOT, 'host', 'host.mjs')}"\n`, { mode: 0o755 });
  const base = { name: HOST_NAME, description: 'Browser Element Picker: saves element screenshots', path: WRAPPER, type: 'stdio' };
  const manifests = {
    chromium: { ...base, allowed_origins: [`chrome-extension://${chromiumId()}/`] },
    firefox: { ...base, allowed_extensions: [firefoxId()] },
  };
  for (const { name, kind, target } of found) {
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, `${HOST_NAME}.json`), `${JSON.stringify(manifests[kind], null, 2)}\n`);
    console.log(`${name}: native host registered`);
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
  const dir = path.join(ROOT, 'extension');
  console.log('\nNow load the extension once (see README for details):');
  console.log(`  Chrome, Edge, Brave, Arc: chrome://extensions → Developer mode → "Load unpacked" → ${dir}`);
  console.log(`  Firefox: about:debugging#/runtime/this-firefox → "Load Temporary Add-on…" → ${path.join(dir, 'manifest.json')}`);
  if (fs.existsSync(path.join(os.homedir(), '.claude-picker'))) {
    console.log('\nOld data folder ~/.claude-picker is no longer used. You can delete it.');
  }
}
