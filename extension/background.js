// Background (service worker in Chromium, event page in Firefox): injects the
// picker on demand, takes element screenshots and saves them with the downloads
// API, so the copied text can point at the files.
// Firefox has the promise-based `browser`, Chromium only `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;
const FOLDER = 'browser-element-picker'; // inside the browser's download folder
const DOWNLOAD_TIMEOUT = 10000;
const MAX_SHOT_EDGE = 1400;

/** Turns the picker on or off in every frame of the tab that can be scripted. */
function setAllFrames(tabId, on) {
  return ext.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      func: (value) => window.__elementPicker?.setActive(value),
      args: [on],
    })
    .catch(() => {});
}

async function togglePicker(tab) {
  if (!tab?.id) return;
  const tabId = tab.id;
  try {
    // The top frame must work; it holds the panel.
    await ext.scripting.executeScript({ target: { tabId }, files: ['page-probe.js'], world: 'MAIN' });
    await ext.scripting.executeScript({ target: { tabId }, files: ['picker.js'] });
  } catch (err) {
    // Browser pages (chrome://, about:) and the add-on stores cannot be scripted.
    console.warn('Browser Element Picker: cannot run on this page.', err);
    return;
  }
  // Child frames are a bonus: a frame the extension may not script is picked as a whole.
  const allFrames = { tabId, allFrames: true };
  await ext.scripting.executeScript({ target: allFrames, files: ['page-probe.js'], world: 'MAIN' }).catch(() => {});
  await ext.scripting.executeScript({ target: allFrames, files: ['picker.js'] }).catch(() => {});
  const [top] = await ext.scripting.executeScript({
    target: { tabId },
    func: () => window.__elementPicker.toggle(),
  });
  if (top?.result) await setAllFrames(tabId, true);
}

// The keyboard shortcut is bound to _execute_action, so it lands here too.
ext.action.onClicked.addListener(togglePicker);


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
    shots.push(await canvas.convertToBlob({ type: 'image/png' }));
  }
  bitmap.close();
  return shots;
}

/** Resolves with the absolute path once the download is on disk. */
function whenDownloaded(id) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const finish = (error, file) => {
      clearTimeout(timer);
      ext.downloads.onChanged.removeListener(onChanged);
      if (error) reject(error);
      else resolve(file);
    };
    const check = async () => {
      const [item] = await ext.downloads.search({ id });
      if (item?.state === 'complete') finish(null, item.filename);
      else if (item?.state === 'interrupted') finish(new Error(`Download failed: ${item.error || 'interrupted'}`));
    };
    const onChanged = (delta) => {
      if (delta.id === id && delta.state) check();
    };
    ext.downloads.onChanged.addListener(onChanged);
    timer = setTimeout(() => finish(new Error('Download timed out')), DOWNLOAD_TIMEOUT);
    check();
  });
}

/**
 * Writes a blob to <downloads>/browser-element-picker/<name> and returns its path.
 * The entry is then erased from the browser's download list; the file stays.
 */
async function save(blob, name) {
  // Firefox's event page has object URLs; Chromium's service worker does not.
  const objectUrl = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null;
  const url = objectUrl || `data:${blob.type};base64,${await toBase64(blob)}`;
  try {
    const id = await ext.downloads.download({
      url,
      filename: `${FOLDER}/${name}`,
      saveAs: false,
      conflictAction: 'uniquify',
    });
    const file = await whenDownloaded(id);
    await ext.downloads.erase({ id }).catch(() => {});
    return file;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/** Saves the element screenshots and a detail file, and returns their paths. */
async function handleStore(message, sender) {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  let shots = [];
  let screenshotError = null;
  try {
    shots = await captureElements(sender.tab.windowId, message.rects || [], message.viewport.width);
  } catch (err) {
    screenshotError = String(err?.message || err); // the selection is still worth copying
  }
  const screenshots = [];
  for (const [index, shot] of message.items.entries()) {
    screenshots.push(shots[index] ? await save(shots[index], `${id}-${index + 1}.png`) : null);
  }
  const details = {
    id,
    createdAt: Date.now(),
    page: message.page || {},
    viewport: message.viewport || null,
    note: typeof message.note === 'string' ? message.note : '',
    items: message.items.map((item, index) => ({ ...item, screenshotPath: screenshots[index] || undefined })),
  };
  const json = new Blob([JSON.stringify(details, null, 2)], { type: 'application/json' });
  const file = await save(json, `${id}.json`);
  return { ok: true, id, file, screenshots, screenshotError };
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

/** Passes a message from one frame's picker to another's, saying which frame sent it. */
async function relay(message, sender) {
  const payload = { ...message.payload, fromFrame: sender.frameId };
  await ext.tabs.sendMessage(sender.tab.id, payload, { frameId: message.frameId ?? 0 }).catch(() => {});
  return { ok: true };
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let work;
  if (message?.type === 'state') work = showState(sender.tab.id, Boolean(message.active));
  else if (message?.type === 'store') work = handleStore(message, sender);
  else if (message?.type === 'whoami') work = Promise.resolve({ ok: true, frameId: sender.frameId });
  else if (message?.type === 'stop-all') work = setAllFrames(sender.tab.id, false).then(() => ({ ok: true }));
  else if (message?.type === 'relay') work = relay(message, sender);
  else work = Promise.reject(new Error('Unknown message'));
  work.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // async response
});
