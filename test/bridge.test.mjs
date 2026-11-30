// Tests the path Chrome → native host → inbox → Claude Code hook, with
// several sessions in parallel. Run: node --test test/
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-picker-test-'));
const env = {
  ...process.env,
  CLAUDE_PICKER_HOME: path.join(tmp, 'home'),
  CLAUDE_PICKER_SESSIONS_DIR: path.join(tmp, 'sessions'),
};
fs.mkdirSync(env.CLAUDE_PICKER_SESSIONS_DIR, { recursive: true });

function run(script, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'host', script)], { env });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(chunks) }));
    child.stdin.end(stdin);
  });
}

/** Speak Chrome's native messaging framing to the host. */
async function host(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  const { stdout } = await run('host.mjs', Buffer.concat([header, body]));
  assert.equal(stdout.readUInt32LE(0), stdout.length - 4, 'reply is length-prefixed');
  return JSON.parse(stdout.subarray(4).toString());
}

/** Submit a prompt in a session; returns the context the hook attaches. */
async function prompt(sessionId) {
  const { code, stdout } = await run(
    'hook.mjs',
    JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: 'hi', cwd: '/tmp' }),
  );
  assert.equal(code, 0);
  const text = stdout.toString();
  return text ? JSON.parse(text).hookSpecificOutput.additionalContext : '';
}

function registerSession(pid, sessionId, extra = {}) {
  fs.writeFileSync(
    path.join(env.CLAUDE_PICKER_SESSIONS_DIR, `${pid}.json`),
    JSON.stringify({ pid, sessionId, cwd: `/work/${sessionId}`, kind: 'interactive', updatedAt: Date.now(), ...extra }),
  );
}

const element = (selector) => ({ tag: 'button', selector, text: 'Save', html: `<button>${selector}</button>` });
const send = (target, selector, extra = {}) =>
  host({ type: 'send', target, page: { url: 'http://localhost:3000/' }, items: [element(selector)], ...extra });

test('lists only live interactive sessions', async () => {
  registerSession(process.pid, 'live');
  registerSession(999999, 'dead');
  registerSession(process.ppid, 'background', { kind: 'background' });
  const reply = await host({ type: 'sessions' });
  assert.deepEqual(reply.sessions.map((s) => s.sessionId), ['live']);
});

test('each session only receives its own selection', async () => {
  await send({ sessionId: 'A' }, '#for-a');
  await send({ sessionId: 'B' }, '#for-b');
  const [a, b, c] = await Promise.all([prompt('A'), prompt('B'), prompt('C')]);
  assert.match(a, /#for-a/);
  assert.doesNotMatch(a, /#for-b/);
  assert.match(b, /#for-b/);
  assert.doesNotMatch(b, /#for-a/);
  assert.equal(c, '');
});

test('a selection is delivered exactly once', async () => {
  await send({ sessionId: 'A' }, '#once');
  assert.match(await prompt('A'), /#once/);
  assert.equal(await prompt('A'), '');
});

test('"next" goes to exactly one of many racing sessions', async () => {
  for (let round = 0; round < 5; round++) {
    await send('next', `#race-${round}`);
    const results = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map(prompt));
    assert.equal(results.filter((r) => r.includes(`#race-${round}`)).length, 1);
  }
});

test('survives /clear: same process, new session id', async () => {
  registerSession(process.pid, 'before-clear');
  await send({ sessionId: 'before-clear', pid: process.pid }, '#kept');
  registerSession(process.pid, 'after-clear');
  assert.match(await prompt('after-clear'), /#kept/);
});

test('note, components and screenshot reach the context', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  await host({
    type: 'send',
    target: { sessionId: 'A' },
    note: 'make it green',
    page: { url: 'http://localhost:3000/settings', title: 'Settings' },
    viewport: { width: 1440, height: 900 },
    items: [{
      ...element('#shot'),
      framework: 'React',
      components: ['SaveButton', 'PropertyRow'],
      source: '/src/SaveButton.tsx:12',
      rect: { x: 1, y: 2, width: 30, height: 40 },
      screenshot: png,
    }],
  });
  const context = await prompt('A');
  assert.match(context, /make it green/);
  assert.match(context, /SaveButton < PropertyRow/);
  assert.match(context, /\/src\/SaveButton\.tsx:12/);
  const shot = context.match(/Screenshot[^:]*: (\S+\.png)/)[1];
  assert.equal(fs.readFileSync(shot).toString('base64'), png);
});

test('oversized selections stay under the hook output cap', async () => {
  const items = Array.from({ length: 200 }, (_, i) => ({ ...element(`#big-${i}`), html: 'x'.repeat(20000) }));
  await host({ type: 'send', target: { sessionId: 'A' }, items });
  const context = await prompt('A');
  assert.ok(context.length < 10000, `context is ${context.length} chars`);
  assert.match(context, /truncated/);
});

test('context stays lean: opening tag instead of the full HTML', async () => {
  const snippet = '<td data-slot="table-cell" class="p-2"> (1 child: span)';
  await host({
    type: 'send',
    target: { sessionId: 'A' },
    items: [{ ...element('#lean'), snippet, html: `<td>${'<span>bloat</span>'.repeat(500)}</td>`, styles: { color: 'red' } }],
  });
  const context = await prompt('A');
  assert.ok(context.includes(snippet));
  assert.doesNotMatch(context, /bloat|Computed styles/);
  assert.ok(context.length < 900, `context is ${context.length} chars`);
});

test('"store" saves screenshot and details without queueing anything', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const reply = await host({ type: 'store', note: 'n', items: [{ ...element('#copied'), screenshot: png }] });
  assert.equal(reply.ok, true);
  assert.equal(fs.readFileSync(reply.screenshots[0]).toString('base64'), png);
  assert.equal(JSON.parse(fs.readFileSync(reply.file, 'utf8')).items[0].selector, '#copied');
  assert.equal(await prompt('A'), '', 'a copy must not reach any session');
});

test('bad input never blocks a prompt', async () => {
  assert.equal((await host({ type: 'send', target: { sessionId: 'A' }, items: [] })).ok, false);
  const { code, stdout } = await run('hook.mjs', 'not json');
  assert.equal(code, 0);
  assert.equal(stdout.length, 0);
});
