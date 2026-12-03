// Tests the native host: Chrome's framing, saving screenshots and details.
// Run: node --test test/
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'element-picker-test-'));
const env = { ...process.env, ELEMENT_PICKER_HOME: path.join(tmp, 'home') };
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');

/** Speak Chrome's native messaging framing to the host. */
function host(message) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'host', 'host.mjs')], { env });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', () => {
      const stdout = Buffer.concat(chunks);
      assert.equal(stdout.readUInt32LE(0), stdout.length - 4, 'reply is length-prefixed');
      resolve(JSON.parse(stdout.subarray(4).toString()));
    });
    const body = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    child.stdin.end(Buffer.concat([header, body]));
  });
}

const element = (selector, extra = {}) => ({ tag: 'button', selector, text: 'Save', html: `<button>${selector}</button>`, ...extra });

test('answers a ping', async () => {
  assert.deepEqual(await host({ type: 'ping' }), { ok: true });
});

test('"store" saves screenshots and a detail file', async () => {
  const reply = await host({
    type: 'store',
    note: 'make it green',
    page: { url: 'http://localhost:3000/settings' },
    items: [element('#a', { screenshot: PNG }), element('#b')],
  });
  assert.equal(reply.ok, true);
  assert.equal(fs.readFileSync(reply.screenshots[0]).toString('base64'), PNG);
  assert.equal(reply.screenshots[1], null, 'no screenshot, no file');
  const details = JSON.parse(fs.readFileSync(reply.file, 'utf8'));
  assert.equal(details.note, 'make it green');
  assert.deepEqual(details.items.map((item) => item.selector), ['#a', '#b']);
  assert.equal(details.items[0].screenshot, undefined, 'base64 is not duplicated into the JSON');
  assert.equal(details.items[0].screenshotPath, reply.screenshots[0]);
});

test('files are readable only by the user', async () => {
  const reply = await host({ type: 'store', items: [element('#private', { screenshot: PNG })] });
  assert.equal(fs.statSync(reply.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(reply.screenshots[0]).mode & 0o777, 0o600);
});

test('old files are pruned', async () => {
  const shots = path.join(env.ELEMENT_PICKER_HOME, 'screenshots');
  fs.mkdirSync(shots, { recursive: true });
  const stale = path.join(shots, 'stale.png');
  fs.writeFileSync(stale, 'x');
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  await host({ type: 'store', items: [element('#fresh')] });
  assert.equal(fs.existsSync(stale), false);
});

test('bad input gets an error reply, not a crash', async () => {
  assert.equal((await host({ type: 'store', items: [] })).ok, false);
  assert.equal((await host({ type: 'send', items: [element('#x')] })).ok, false);
  assert.equal((await host({ type: 'sessions' })).ok, false);
});
