// Service worker: injects the picker on demand, takes screenshots and talks
// to the native host that hands selections to Claude Code.
const NATIVE_HOST = 'com.claude_picker.host';
const MAX_SHOT_EDGE = 1400;

async function togglePicker(tab) {
  if (!tab?.id) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['page-probe.js'],
      world: 'MAIN',
    });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] });
  } catch (err) {
    // chrome:// pages, the Web Store and similar cannot be scripted.
    console.warn('Claude Element Picker: cannot run on this page.', err);
  }
}

// The keyboard shortcut is bound to _execute_action, so it lands here too.
chrome.action.onClicked.addListener(togglePicker);

function native(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST, message, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!response?.ok) reject(new Error(response?.error || 'Native host error'));
      else resolve(response);
    });
  });
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** One capture of the visible tab, cropped once per element rect. */
async function captureElements(windowId, rects, viewportWidth) {
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = bitmap.width / viewportWidth;
  const pad = 6;
  const shots = [];
  for (const rect of rects) {
    if (!rect) {
      shots.push(null);
      continue;
    }
    const sx = Math.max(0, Math.floor((rect.x - pad) * scale));
    const sy = Math.max(0, Math.floor((rect.y - pad) * scale));
    const sw = Math.min(bitmap.width - sx, Math.ceil((rect.width + 2 * pad) * scale));
    const sh = Math.min(bitmap.height - sy, Math.ceil((rect.height + 2 * pad) * scale));
    if (sw < 2 || sh < 2) {
      shots.push(null);
      continue;
    }
    const shrink = Math.min(1, MAX_SHOT_EDGE / sw, MAX_SHOT_EDGE / sh);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw * shrink)), Math.max(1, Math.round(sh * shrink)));
    canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    shots.push(await toBase64(await canvas.convertToBlob({ type: 'image/png' })));
  }
  bitmap.close();
  return shots;
}

/** 'send' queues the selection for a session, 'store' only saves it and returns the file paths. */
async function handleTransfer(message, sender) {
  let shots = [];
  let screenshotError = null;
  try {
    shots = await captureElements(sender.tab.windowId, message.rects || [], message.viewport.width);
  } catch (err) {
    screenshotError = String(err?.message || err); // the selection is still worth sending
  }
  const items = message.items.map((item, index) => ({ ...item, screenshot: shots[index] || undefined }));
  const result = await native({
    type: message.type,
    target: message.target,
    note: message.note,
    page: message.page,
    viewport: message.viewport,
    items,
  });
  return { ok: true, id: result.id, file: result.file, screenshots: result.screenshots, screenshotError };
}

const iconSet = (prefix) =>
  Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${prefix}${size}.png`]));

/** Blue pointer while the picker is on in that tab, grey outline otherwise. */
async function showState(tabId, active) {
  await chrome.action.setIcon({ tabId, path: iconSet(active ? 'active-' : '') });
  await chrome.action.setTitle({
    tabId,
    title: active ? 'Stop picking (Esc)' : 'Pick an element for Claude Code',
  });
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let work;
  if (message?.type === 'state') work = showState(sender.tab.id, Boolean(message.active));
  else if (message?.type === 'sessions') work = native({ type: 'sessions' });
  else if (message?.type === 'send' || message?.type === 'store') work = handleTransfer(message, sender);
  else work = Promise.reject(new Error('Unknown message'));
  work.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // async response
});
