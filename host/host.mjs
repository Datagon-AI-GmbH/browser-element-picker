#!/usr/bin/env node
// Chrome native messaging host. Chrome starts it per request, sends one
// length-prefixed JSON message on stdin and reads one reply from stdout.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { COPIED, INBOX, SHOTS, ensureDirs, listSessions, prune } from './lib.mjs';

const DAY = 24 * 60 * 60 * 1000;

function reply(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

// 'send' queues the selection in the inbox of a session. 'store' only saves it,
// so the clipboard text can point at the screenshots and the detail file.
function handleSelection(message) {
  const { target, items } = message;
  const queue = message.type === 'send';
  if (!Array.isArray(items) || items.length === 0) throw new Error('No elements to send');
  const toNext = target === 'next';
  if (queue && !toNext && !(target && typeof target.sessionId === 'string')) throw new Error('Invalid target');

  ensureDirs();
  prune(SHOTS, 7 * DAY);
  prune(COPIED, 7 * DAY);
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const cleanItems = items.map((item, index) => {
    const { screenshot, ...rest } = item;
    if (typeof screenshot === 'string' && screenshot.length > 0) {
      const file = path.join(SHOTS, `${id}-${index + 1}.png`);
      fs.writeFileSync(file, Buffer.from(screenshot, 'base64'), { mode: 0o600 });
      rest.screenshotPath = file;
    }
    return rest;
  });

  const delivery = {
    id,
    createdAt: Date.now(),
    page: message.page || {},
    viewport: message.viewport || null,
    note: typeof message.note === 'string' ? message.note : '',
    items: cleanItems,
  };
  const screenshots = cleanItems.map((item) => item.screenshotPath || null);

  if (!queue) {
    const file = path.join(COPIED, `${id}.json`);
    fs.writeFileSync(file, JSON.stringify(delivery, null, 2), { mode: 0o600 });
    return { ok: true, id, file, screenshots };
  }

  delivery.target = toNext ? 'next' : { sessionId: target.sessionId, pid: Number(target.pid) || null };
  // Write then rename so a hook never sees a half-written file.
  const tmp = path.join(INBOX, `.tmp-${id}`);
  fs.writeFileSync(tmp, JSON.stringify(delivery, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, path.join(INBOX, `${id}.json`));
  return { ok: true, id, screenshots };
}

function handle(message) {
  switch (message?.type) {
    case 'ping':
      return { ok: true };
    case 'sessions':
      return { ok: true, sessions: listSessions() };
    case 'send':
    case 'store':
      return handleSelection(message);
    default:
      throw new Error(`Unknown message type: ${message?.type}`);
  }
}

let buffer = Buffer.alloc(0);
let answered = false;
process.stdin.on('data', (chunk) => {
  if (answered) return;
  buffer = Buffer.concat([buffer, chunk]);
  if (buffer.length < 4) return;
  const length = buffer.readUInt32LE(0);
  if (buffer.length < 4 + length) return;
  answered = true;
  try {
    reply(handle(JSON.parse(buffer.subarray(4, 4 + length).toString('utf8'))));
  } catch (err) {
    reply({ ok: false, error: String(err?.message || err) });
  }
  process.stdin.pause();
});
process.stdin.on('end', () => process.exit(0));
