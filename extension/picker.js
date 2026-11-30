// Content script (isolated world), injected on demand. Hover highlights an
// element, click selects it, the panel sends the selection to a Claude Code
// session through the background worker. Injecting it again toggles it off.
(() => {
  if (window.__claudePicker) {
    window.__claudePicker.toggle();
    return;
  }

  const ACCENT = '#d97757'; // panel
  const BLUE = '#3b82f6'; // highlight on the page
  const TAG_HEIGHT = 26;
  const STYLE_PROPS = [
    'display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'font-weight',
    'line-height', 'padding', 'margin', 'border', 'border-radius', 'gap', 'flex-direction',
    'justify-content', 'align-items', 'opacity', 'z-index',
  ];
  const STYLE_DEFAULTS = {
    position: 'static', opacity: '1', 'z-index': 'auto', gap: 'normal', margin: '0px', padding: '0px',
    'border-radius': '0px', 'background-color': 'rgba(0, 0, 0, 0)', 'flex-direction': 'row',
    'justify-content': 'normal', 'align-items': 'normal',
  };

  let active = false;
  let host = null; // shadow host that holds all picker UI
  let root = null;
  let hoverEl = null;
  let hoverTrail = []; // elements we walked up from with ArrowUp
  let selected = []; // [{ el, info }]
  let sessions = [];
  let sessionError = null;
  let frame = 0;
  let busy = false;
  let defaultAction = 'copy'; // what Enter does: 'copy' or 'send'; the choice is stored

  // ---------- describing an element ----------

  const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

  function isUnique(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  // Generated ids (React useId, Radix, long numbers) change between renders.
  const stableId = (id) => id && id.length < 60 && !/^:|^radix-|^headlessui-|^react-|\d{4,}/.test(id);

  function segment(el) {
    const tag = el.localName;
    for (const attr of ['data-testid', 'data-test', 'data-cy']) {
      const value = el.getAttribute(attr);
      if (value) return `${tag}[${attr}="${CSS.escape(value)}"]`;
    }
    const parent = el.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter((child) => child.localName === tag);
      if (sameTag.length > 1) return `${tag}:nth-of-type(${sameTag.indexOf(el) + 1})`;
    }
    return tag;
  }

  function buildSelector(el) {
    if (stableId(el.id) && isUnique(`#${CSS.escape(el.id)}`)) return `#${CSS.escape(el.id)}`;
    const parts = [];
    for (let cur = el; cur && cur.nodeType === 1 && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur !== el && stableId(cur.id) && isUnique(`#${CSS.escape(cur.id)}`)) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      parts.unshift(segment(cur));
      if (parts.length >= 2 && isUnique(parts.join(' > '))) break;
    }
    return parts.join(' > ');
  }

  // Ask the main-world probe for framework info (see page-probe.js).
  function probeFramework(el) {
    try {
      el.setAttribute('data-claude-probe', '1');
      document.dispatchEvent(new CustomEvent('claude-picker-probe'));
      const raw = el.getAttribute('data-claude-probe-result');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    } finally {
      el.removeAttribute('data-claude-probe');
      el.removeAttribute('data-claude-probe-result');
    }
  }

  /** The opening tag plus a one-line hint about the children: enough to grep the source for. */
  function snippet(el) {
    const attrs = [];
    for (const attr of Array.from(el.attributes)) {
      if (attr.name === 'style' || attr.name.startsWith('data-claude-probe')) continue;
      attrs.push(`${attr.name}="${clip(attr.value, attr.name === 'class' ? 160 : 60)}"`);
      if (attrs.length >= 8) break;
    }
    const open = `<${el.localName}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
    const count = el.children.length;
    if (count === 0) return open;
    const tags = Array.from(new Set(Array.from(el.children, (child) => child.localName))).slice(0, 5).join(', ');
    return `${open} (${count} ${count === 1 ? 'child' : 'children'}: ${tags})`;
  }

  function describe(el) {
    const framework = probeFramework(el); // first: it must not see our own attributes in the HTML
    const attributes = {};
    for (const attr of Array.from(el.attributes).slice(0, 25)) {
      if (attr.name === 'style' || attr.name.startsWith('data-claude-probe')) continue;
      attributes[attr.name] = clip(attr.value, 200);
    }
    const computed = getComputedStyle(el);
    const styles = {};
    for (const prop of STYLE_PROPS) {
      const value = computed.getPropertyValue(prop);
      if (value && value !== STYLE_DEFAULTS[prop]) styles[prop] = clip(value, 120);
    }
    const rect = el.getBoundingClientRect();
    return {
      tag: el.localName,
      selector: buildSelector(el),
      text: clip((el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(), 1000),
      snippet: snippet(el),
      html: clip(el.outerHTML, 20000), // only for the detail file
      attributes,
      styles,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      framework: framework?.framework || null,
      components: framework?.components || [],
      source: framework?.source || null,
    };
  }

  function shortLabel(info) {
    const name = info.components[0] ? `${info.components[0]} · ` : '';
    const text = info.text ? ` "${clip(info.text, 24)}"` : '';
    return `${name}<${info.tag}>${text}`;
  }

  /** Clipboard text. `stored` carries the screenshot and detail file paths, when the host saved them. */
  function asText(note, stored) {
    const lines = [`Page: ${location.href}`];
    if (note) lines.push(`Note: ${note}`);
    selected.forEach(({ info }, index) => {
      lines.push('', `Element ${index + 1}: <${info.tag}>${info.text ? ` "${clip(info.text, 120)}"` : ''}`);
      lines.push(`Selector: ${info.selector}`);
      if (info.components.length) lines.push(`${info.framework} components: ${info.components.join(' < ')}`);
      if (info.source) lines.push(`Source: ${info.source}`);
      lines.push(`HTML: ${info.snippet}`);
      if (stored?.screenshots?.[index]) lines.push(`Screenshot: ${stored.screenshots[index]}`);
    });
    if (stored?.file) lines.push('', `Details (styles, full HTML): ${stored.file}`);
    return lines.join('\n');
  }

  // ---------- UI ----------

  const CSS_TEXT = `
    :host { all: initial; }
    .box { position: fixed; pointer-events: none; z-index: 2147483646; box-sizing: border-box; }
    .hover { border: 2px solid ${BLUE}; }
    .picked { border: 2px solid ${BLUE}; background: ${BLUE}1f; }
    .tag { position: fixed; pointer-events: none; z-index: 2147483647; background: #1f1f1f; color: #9aa0a6;
      font: 500 12px/18px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 4px 9px; border-radius: 8px;
      box-shadow: 0 2px 8px rgba(0,0,0,.35); white-space: nowrap; max-width: 60vw; overflow: hidden;
      text-overflow: ellipsis; }
    .tag .name { color: #8ab4f8; margin-right: 8px; }
    .panel { position: fixed; right: 16px; bottom: 16px; width: 340px; z-index: 2147483647;
      background: #1f1e1d; color: #f5f4ef; border: 1px solid #3d3b38; border-radius: 12px;
      box-shadow: 0 12px 40px rgba(0,0,0,.45); padding: 12px;
      font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .panel * { box-sizing: border-box; font-family: inherit; }
    .head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; margin-bottom: 8px; }
    .hint { color: #a8a39a; font-size: 11px; font-weight: 400; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; max-height: 96px; overflow: auto; }
    .chip { display: inline-flex; align-items: center; gap: 4px; background: #33312e; border-radius: 6px;
      padding: 2px 4px 2px 8px; font: 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; max-width: 100%; }
    .chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chip button { all: unset; cursor: pointer; padding: 0 4px; color: #a8a39a; }
    .chip button:hover { color: #fff; }
    .empty { color: #a8a39a; margin-bottom: 8px; }
    label { display: block; color: #a8a39a; font-size: 11px; margin: 6px 0 3px; }
    select, textarea { width: 100%; background: #141413; color: #f5f4ef; border: 1px solid #3d3b38;
      border-radius: 8px; padding: 7px 8px; font-size: 13px; outline: none; }
    select:focus, textarea:focus { border-color: ${ACCENT}; }
    textarea { resize: vertical; min-height: 54px; }
    .row { display: flex; gap: 8px; margin-top: 10px; }
    .btn { all: unset; cursor: pointer; text-align: center; padding: 7px 12px; border-radius: 8px;
      font-weight: 600; font-size: 13px; background: #33312e; color: #f5f4ef; }
    .btn.primary { flex: 1; order: -1; background: ${ACCENT}; color: #fff; }
    .mode { display: flex; align-items: center; gap: 6px; margin-top: 10px; color: #a8a39a; font-size: 11px; }
    .mode button { all: unset; cursor: pointer; padding: 2px 8px; border-radius: 6px; background: #2a2927; color: #a8a39a; }
    .mode button.on { background: #55514b; color: #fff; }
    .btn[disabled] { opacity: .45; cursor: default; }
    .msg { margin-top: 8px; font-size: 12px; color: #a8a39a; white-space: pre-wrap; }
    .msg.err { color: #ff9b8a; }
    .msg.ok { color: #9fd8a4; }
  `;

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    for (const child of children) node.append(child);
    return node;
  }

  function buildUi() {
    host = document.createElement('claude-element-picker');
    root = host.attachShadow({ mode: 'closed' });
    root.append(el('style', { textContent: CSS_TEXT }));
    root.append(el('div', { className: 'boxes' }));
    root.append(el('div', { className: 'box hover', hidden: true }));
    root.append(el('div', { className: 'tag', hidden: true }, [
      el('span', { className: 'name' }),
      el('span', { className: 'size' }),
    ]));

    const panel = el('div', { className: 'panel' }, [
      el('div', { className: 'head' }, [
        el('span', { textContent: 'Send to Claude Code' }),
        el('span', { className: 'hint', textContent: 'Esc closes · ↑ parent element' }),
      ]),
      el('div', { className: 'chips' }),
      el('label', { textContent: 'Session' }),
      el('select', { className: 'session' }),
      el('label', { textContent: 'Note (optional)' }),
      el('textarea', { className: 'note' }),
      el('div', { className: 'row' }, [
        el('button', { className: 'btn send' }),
        el('button', { className: 'btn copy' }),
      ]),
      el('div', { className: 'mode' }, [
        el('span', { textContent: 'Enter key:' }),
        el('button', { className: 'mode-copy', textContent: 'Copy' }),
        el('button', { className: 'mode-send', textContent: 'Send' }),
      ]),
      el('div', { className: 'msg' }),
    ]);
    root.append(panel);

    root.querySelector('.send').addEventListener('click', send);
    root.querySelector('.copy').addEventListener('click', copy);
    root.querySelector('.session').addEventListener('change', (event) => {
      chrome.storage.local.set({ [`target:${location.origin}`]: event.target.value });
    });
    for (const action of ['copy', 'send']) {
      root.querySelector(`.mode-${action}`).addEventListener('click', () => {
        defaultAction = action;
        chrome.storage.local.set({ defaultAction });
        renderMode();
      });
    }
    document.documentElement.append(host);
  }

  function place(box, rect) {
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  }

  // Runs every frame while active so boxes follow scrolling and layout shifts.
  function draw() {
    if (!active) return;
    const hoverBox = root.querySelector('.hover');
    const tag = root.querySelector('.tag');
    if (hoverEl && hoverEl.isConnected) {
      const rect = hoverEl.getBoundingClientRect();
      place(hoverBox, rect);
      hoverBox.hidden = false;
      tag.hidden = false;
      tag.querySelector('.size').textContent = `${Math.round(rect.width)}×${Math.round(rect.height)}`;
      // Above the element; below it when there is no room, inside for full-height elements.
      const above = rect.top - TAG_HEIGHT - 6;
      const below = rect.bottom + 6;
      const top = above >= 4 ? above : below + TAG_HEIGHT <= innerHeight - 4 ? below : Math.max(4, rect.top + 6);
      tag.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - 120))}px`;
      tag.style.top = `${top}px`;
    } else {
      hoverBox.hidden = true;
      tag.hidden = true;
    }
    const boxes = root.querySelector('.boxes');
    selected = selected.filter((entry) => entry.el.isConnected);
    while (boxes.children.length < selected.length) boxes.append(el('div', { className: 'box picked' }));
    while (boxes.children.length > selected.length) boxes.lastChild.remove();
    selected.forEach((entry, index) => place(boxes.children[index], entry.el.getBoundingClientRect()));
    frame = requestAnimationFrame(draw);
  }

  function setHover(target) {
    hoverEl = target;
    if (target) root.querySelector('.tag .name').textContent = target.localName; // size follows in draw()
  }

  // Lets the toolbar icon show whether the picker is on in this tab.
  function reportState() {
    try {
      chrome.runtime.sendMessage({ type: 'state', active }).catch(() => {});
    } catch {
      // extension was reloaded; nothing to tell
    }
  }

  function renderChips() {
    const chips = root.querySelector('.chips');
    chips.replaceChildren();
    if (selected.length === 0) {
      chips.append(el('div', { className: 'empty', textContent: 'Click an element. More clicks add more elements.' }));
    }
    selected.forEach((entry, index) => {
      const remove = el('button', { textContent: '×', title: 'Remove' });
      remove.addEventListener('click', () => {
        selected.splice(index, 1);
        renderChips();
      });
      chips.append(el('div', { className: 'chip', title: entry.info.selector }, [
        el('span', { textContent: shortLabel(entry.info) }),
        remove,
      ]));
    });
    root.querySelector('.send').disabled = selected.length === 0 || busy;
    root.querySelector('.copy').disabled = selected.length === 0;
  }

  const runDefault = () => (defaultAction === 'send' ? send() : copy());

  /** The default action is the highlighted button and what Enter does. */
  function renderMode() {
    for (const action of ['copy', 'send']) {
      const isDefault = action === defaultAction;
      const label = action === 'copy' ? 'Copy' : 'Send';
      const button = root.querySelector(`.btn.${action}`);
      button.classList.toggle('primary', isDefault);
      button.textContent = isDefault ? `${label} ↵` : label;
      root.querySelector(`.mode-${action}`).classList.toggle('on', isDefault);
    }
    root.querySelector('.note').placeholder =
      `e.g. "reduce the spacing" — Enter ${defaultAction === 'send' ? 'sends' : 'copies'}`;
  }

  function message(text, kind = '') {
    const node = root.querySelector('.msg');
    node.textContent = text;
    node.className = `msg ${kind}`;
  }

  function sessionLabel(session) {
    const dir = session.cwd.split('/').filter(Boolean).pop() || session.cwd;
    const name = session.name && session.name !== dir ? `${session.name} — ` : '';
    const state = session.status === 'busy' ? ' · busy' : '';
    return `${name}${dir}${state}`;
  }

  async function loadSessions() {
    const select = root.querySelector('.session');
    const response = await chrome.runtime.sendMessage({ type: 'sessions' }).catch((err) => ({ ok: false, error: String(err) }));
    sessions = response?.ok ? response.sessions : [];
    sessionError = response?.ok ? null : response?.error || 'unknown error';
    select.replaceChildren();
    for (const session of sessions) {
      select.append(el('option', { value: session.sessionId, textContent: sessionLabel(session), title: session.cwd }));
    }
    select.append(el('option', { value: 'next', textContent: 'Next prompt (any session)' }));
    if (sessionError) {
      message(`No connection to Claude Code: ${sessionError}\nRun "node install.mjs", then reload the extension. Copy still works.`, 'err');
    } else if (sessions.length === 0) {
      message('No running Claude Code session found.');
    }
    const key = `target:${location.origin}`;
    const stored = (await chrome.storage.local.get(key))[key];
    // Last choice for this site if that session still runs, else the most recently active one.
    if (stored && Array.from(select.options).some((option) => option.value === stored)) select.value = stored;
  }

  // ---------- actions ----------

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  /**
   * Hands the selection to the background worker, which screenshots each element
   * and passes everything to the native host: 'send' queues it for a session,
   * 'store' only saves the files so their paths can go into the clipboard text.
   */
  async function transmit(type, extra) {
    // Fresh geometry, and no picker UI in the screenshot.
    const items = selected.map(({ el: node, info }) => {
      const rect = node.getBoundingClientRect();
      return { ...info, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    });
    const rects = items.map(({ rect }) => {
      const visible = rect.width > 0 && rect.height > 0 && rect.x + rect.width > 0 && rect.y + rect.height > 0 &&
        rect.x < innerWidth && rect.y < innerHeight;
      return visible ? rect : null;
    });
    host.style.display = 'none';
    await nextFrame();
    await nextFrame();
    const response = await chrome.runtime
      .sendMessage({
        type,
        ...extra,
        items,
        rects,
        page: { url: location.href, title: document.title },
        viewport: { width: innerWidth, height: innerHeight },
      })
      .catch((err) => ({ ok: false, error: String(err) }));
    if (host) host.style.display = '';
    return response;
  }

  async function writeClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The async API needs a focused document; the old command does not.
      const area = el('textarea', { value: text });
      root.append(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      if (!copied) throw new Error('Clipboard not available');
    }
  }

  async function send() {
    if (busy || selected.length === 0) return;
    busy = true;
    renderChips();
    message('Sending …');
    const choice = root.querySelector('.session').value;
    const session = sessions.find((entry) => entry.sessionId === choice);
    const target = session ? { sessionId: session.sessionId, pid: session.pid } : 'next';
    const note = root.querySelector('.note').value.trim();
    const response = await transmit('send', { target, note });
    busy = false;
    if (!response?.ok) {
      renderChips();
      message(`Send failed: ${response?.error || 'unknown error'}`, 'err');
      return;
    }
    stop(); // closing is the confirmation; on failure the panel stays open with the error
  }

  async function copy() {
    if (busy || selected.length === 0) return;
    busy = true;
    const note = root.querySelector('.note').value.trim();
    // Without the native host there is no screenshot, the text is still worth copying.
    const stored = await transmit('store', { note });
    busy = false;
    try {
      await writeClipboard(asText(note, stored?.ok ? stored : null));
      stop();
    } catch (err) {
      renderChips();
      message(`Copy failed: ${err.message}`, 'err');
    }
  }

  // ---------- page events ----------

  const fromPicker = (event) => event.composedPath().includes(host);

  function onMove(event) {
    if (fromPicker(event)) {
      setHover(null);
      return;
    }
    const target = event.composedPath()[0];
    if (target instanceof Element && target !== hoverEl) {
      hoverTrail = [];
      setHover(target);
    }
  }

  // Swallow every pointer event so the page does not react to the pick.
  function onPointer(event) {
    if (fromPicker(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    const target = hoverEl || event.composedPath()[0];
    if (!(target instanceof Element)) return;
    const existing = selected.findIndex((entry) => entry.el === target);
    if (existing >= 0) selected.splice(existing, 1);
    else selected.push({ el: target, info: describe(target) });
    renderChips();
    // Ready to type a note right away; Enter then runs the default action.
    if (existing < 0) focusNote();
    if (!sessionError) message('');
  }

  /**
   * Puts the cursor in the note field and keeps it there. Pages with a chat box or a
   * modal often pull focus back to their own input, so check again shortly after.
   */
  function focusNote(attempt = 0) {
    const note = root?.querySelector('.note');
    if (!active || !note) return;
    if (root.activeElement !== note) note.focus({ preventScroll: true });
    if (attempt < 3) setTimeout(() => focusNote(attempt + 1), 60);
  }

  // The page must not notice focus moving into the picker: focus traps and inputs
  // that refocus themselves on blur would take it straight back.
  function onFocusMove(event) {
    if (event.target === host || event.relatedTarget === host) event.stopImmediatePropagation();
  }

  /** Keys typed inside the panel. Listeners inside the panel never see them (see onKey). */
  function onPanelKey(event) {
    const note = root.querySelector('.note');
    if (event.key === 'Escape') {
      stop();
    } else if (root.activeElement !== note) {
      // buttons and the session list keep their normal keyboard behaviour
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      runDefault();
    } else if (note.value === '' && walkHover(event.key)) {
      event.preventDefault(); // the note has focus after a pick, the arrows should still work
    }
  }

  function onKey(event) {
    if (fromPicker(event)) {
      // Stop here, before any listener of the page: type-to-focus shortcuts and
      // hotkeys would otherwise react to what the user types into the note.
      event.stopImmediatePropagation();
      if (event.type === 'keydown') onPanelKey(event);
      return;
    }
    if (event.type !== 'keydown') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    } else if (event.key === 'Enter' && selected.length > 0 && !event.isComposing) {
      // Works without clicking into the panel first: pick, Enter, done.
      event.preventDefault();
      event.stopImmediatePropagation();
      runDefault();
    } else if (walkHover(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  /** ArrowUp moves the highlight to the parent, ArrowDown back. Returns whether it moved. */
  function walkHover(key) {
    if (key === 'ArrowUp' && hoverEl?.parentElement && hoverEl.parentElement !== document.documentElement) {
      hoverTrail.push(hoverEl);
      setHover(hoverEl.parentElement);
      return true;
    }
    if (key === 'ArrowDown' && hoverTrail.length) {
      setHover(hoverTrail.pop());
      return true;
    }
    return false;
  }

  const KEY_EVENTS = ['keydown', 'keyup', 'keypress'];
  const FOCUS_EVENTS = ['focusin', 'focusout', 'focus', 'blur'];
  const POINTER_EVENTS = ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu', 'dblclick'];

  function start() {
    if (active) return;
    active = true;
    selected = [];
    hoverEl = null;
    buildUi();
    renderMode();
    renderChips();
    loadSessions();
    chrome.storage.local.get('defaultAction').then((stored) => {
      if (!active || !['copy', 'send'].includes(stored.defaultAction)) return;
      defaultAction = stored.defaultAction;
      renderMode();
    });
    window.addEventListener('mousemove', onMove, true);
    for (const type of KEY_EVENTS) window.addEventListener(type, onKey, true);
    for (const type of FOCUS_EVENTS) window.addEventListener(type, onFocusMove, true);
    for (const type of POINTER_EVENTS) window.addEventListener(type, onPointer, true);
    frame = requestAnimationFrame(draw);
    reportState();
  }

  function stop() {
    if (!active) return;
    active = false;
    reportState();
    cancelAnimationFrame(frame);
    window.removeEventListener('mousemove', onMove, true);
    for (const type of KEY_EVENTS) window.removeEventListener(type, onKey, true);
    for (const type of FOCUS_EVENTS) window.removeEventListener(type, onFocusMove, true);
    for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, true);
    host?.remove();
    host = null;
    root = null;
    selected = [];
  }

  window.__claudePicker = { toggle: () => (active ? stop() : start()) };
  start();
})();
