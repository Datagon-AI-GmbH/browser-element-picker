// Background (service worker in Chromium, event page in Firefox): injects the
// picker on demand, takes element screenshots and has the native host save them,
// so the copied text can point at the files.
// Firefox has the promise-based `browser`, Chromium only `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;
const NATIVE_HOST = 'com.browser_element_picker.host';
const MAX_SHOT_EDGE = 1400;

async function togglePicker(tab) {
  if (!tab?.id) return;
  try {
    await ext.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['page-probe.js'],
      world: 'MAIN',
    });
    await ext.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] });
  } catch (err) {
    // Browser pages (chrome://, about:) and the add-on stores cannot be scripted.
    console.warn('Browser Element Picker: cannot run on this page.', err);
  }
}

// The keyboard shortcut is bound to _execute_action, so it lands here too.
ext.action.onClicked.addListener(togglePicker);

async function native(message) {
  const response = await ext.runtime.sendNativeMessage(NATIVE_HOST, message);
  if (!response?.ok) throw new Error(response?.error || 'Native host error');
  return response;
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
  const dataUrl = await ext.tabs.captureVisibleTab(windowId, { format: 'png' });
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

/** Saves screenshots and details through the native host and returns the file paths. */
async function handleStore(message, sender) {
  let shots = [];
  let screenshotError = null;
  try {
    shots = await captureElements(sender.tab.windowId, message.rects || [], message.viewport.width);
  } catch (err) {
    screenshotError = String(err?.message || err); // the selection is still worth sending
  }
  const items = message.items.map((item, index) => ({ ...item, screenshot: shots[index] || undefined }));
  const result = await native({
    type: 'store',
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
  await ext.action.setIcon({ tabId, path: iconSet(active ? 'active-' : '') });
  await ext.action.setTitle({
    tabId,
    title: active ? 'Stop picking (Esc)' : 'Pick elements',
  });
  return { ok: true };
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let work;
  if (message?.type === 'state') work = showState(sender.tab.id, Boolean(message.active));
  else if (message?.type === 'store') work = handleStore(message, sender);
  else work = Promise.reject(new Error('Unknown message'));
  work.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // async response
});
