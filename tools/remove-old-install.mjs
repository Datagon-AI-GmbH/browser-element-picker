#!/usr/bin/env node
// Versions before 0.3 needed a native messaging host (and, early on, a Claude
// Code hook). The extension no longer uses either. This removes what those
// versions installed; it is safe to run more than once.
//   node tools/remove-old-install.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST_NAMES = ['com.browser_element_picker.host', 'com.claude_picker.host'];
const HOST_DIRS = {
  darwin: [
    'Library/Application Support/Google/Chrome',
    'Library/Application Support/Google/Chrome Beta',
    'Library/Application Support/Google/Chrome Canary',
    'Library/Application Support/Chromium',
    'Library/Application Support/BraveSoftware/Brave-Browser',
    'Library/Application Support/Microsoft Edge',
    'Library/Application Support/Arc/User Data',
    'Library/Application Support/Vivaldi',
  ].map((dir) => path.join(dir, 'NativeMessagingHosts')).concat('Library/Application Support/Mozilla/NativeMessagingHosts'),
  linux: [
    '.config/google-chrome',
    '.config/chromium',
    '.config/BraveSoftware/Brave-Browser',
    '.config/microsoft-edge',
    '.config/vivaldi',
  ].map((dir) => path.join(dir, 'NativeMessagingHosts')).concat('.mozilla/native-messaging-hosts', '.librewolf/native-messaging-hosts'),
};

let removed = 0;
for (const dir of HOST_DIRS[process.platform] || []) {
  for (const name of HOST_NAMES) {
    const file = path.join(os.homedir(), dir, `${name}.json`);
    if (fs.existsSync(file)) {
      fs.rmSync(file);
      console.log(`Removed ${file}`);
      removed++;
    }
  }
}
const wrapper = path.join(ROOT, 'host', 'run-host.sh');
if (fs.existsSync(wrapper)) {
  fs.rmSync(wrapper);
  console.log(`Removed ${wrapper}`);
  removed++;
}

// The Claude Code hook from the first version. Leaves everything else in the settings untouched.
const settingsFile = path.join(os.homedir(), '.claude', 'settings.json');
if (fs.existsSync(settingsFile)) {
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const isOurs = (group) => group.hooks?.some((hook) => hook.command?.includes(path.join('host', 'hook.mjs')));
  const groups = settings.hooks?.UserPromptSubmit;
  if (Array.isArray(groups) && groups.some(isOurs)) {
    const backup = `${settingsFile}.bak-element-picker`;
    if (!fs.existsSync(backup)) fs.copyFileSync(settingsFile, backup);
    const kept = groups.filter((group) => !isOurs(group));
    if (kept.length) settings.hooks.UserPromptSubmit = kept;
    else delete settings.hooks.UserPromptSubmit;
    if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
    const tmp = `${settingsFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
    fs.renameSync(tmp, settingsFile);
    console.log(`Removed the old Claude Code hook from ${settingsFile}`);
    removed++;
  }
}

for (const old of ['.claude-picker', '.browser-element-picker']) {
  if (fs.existsSync(path.join(os.homedir(), old))) console.log(`Old data folder ~/${old} is no longer used. You can delete it.`);
}
console.log(removed ? 'Done.' : 'Nothing from an old install found.');
