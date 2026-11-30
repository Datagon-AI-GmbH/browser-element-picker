#!/usr/bin/env node
// Claude Code UserPromptSubmit hook. Attaches the elements that were picked
// in Chrome for THIS session to the prompt being submitted.
// It must never block a prompt: every failure ends in a silent exit 0.
import fs from 'node:fs';
import path from 'node:path';
import { DONE, INBOX, ensureDirs, formatDelivery, pidForSession, prune } from './lib.mjs';

const DAY = 24 * 60 * 60 * 1000;
const MAX_CONTEXT = 9000;

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return null;
  }
}

function claim(sessionId) {
  let files;
  try {
    files = fs.readdirSync(INBOX).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
  } catch {
    return [];
  }
  if (files.length === 0) return [];

  const myPid = pidForSession(sessionId);
  const claimed = [];
  for (const file of files) {
    const source = path.join(INBOX, file);
    let delivery;
    try {
      delivery = JSON.parse(fs.readFileSync(source, 'utf8'));
    } catch {
      continue; // claimed by another session in the meantime
    }
    const target = delivery.target;
    const mine =
      target === 'next' ||
      target?.sessionId === sessionId ||
      // Same terminal after /clear or /resume: the session id changed, the process did not.
      (myPid && target?.pid === myPid);
    if (!mine) continue;

    // rename is atomic: when two sessions race for a "next" delivery, one wins.
    const dest = path.join(DONE, file);
    try {
      fs.renameSync(source, dest);
    } catch {
      continue;
    }
    claimed.push({ delivery, file: dest });
  }
  return claimed;
}

function main() {
  const input = readStdin();
  if (!input || input.hook_event_name !== 'UserPromptSubmit' || !input.session_id) return;

  ensureDirs();
  const claimed = claim(input.session_id);
  if (claimed.length === 0) return;
  prune(DONE, 7 * DAY);

  let context = claimed.map(({ delivery, file }) => formatDelivery(delivery, file)).join('\n\n---\n\n');
  if (context.length > MAX_CONTEXT) {
    context =
      `${context.slice(0, MAX_CONTEXT)}\n… [truncated — read the JSON files for the rest: ` +
      `${claimed.map((c) => c.file).join(', ')}]`;
  }

  // additionalContext is invisible in the terminal, so tell the user what was attached.
  const count = claimed.reduce((sum, { delivery }) => sum + delivery.items.length, 0);
  const notes = claimed.map(({ delivery }) => delivery.note).filter(Boolean);
  const summary =
    `Chrome Element Picker: ${count} ${count === 1 ? 'element' : 'elements'} attached to this prompt` +
    (notes.length ? ` — note: ${notes.join(' | ').slice(0, 300)}` : '');

  process.stdout.write(
    JSON.stringify({
      systemMessage: summary,
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
    }),
  );
}

try {
  main();
} catch {
  // never block the prompt
}
process.exit(0);
