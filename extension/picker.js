// Content script (isolated world), injected on demand into every frame of the tab.
// Hover highlights an element, click selects it, Copy puts a description for
// Claude Code on the clipboard (with paths to the screenshots it saved).
//
// The top frame owns the UI: the panel, the selection and every highlight box.
// A picker in a child frame only listens: it reports hovered and picked elements
// to the top frame. Element details go through the background (runtime messages,
// which the page never sees); only geometry goes up the frame chain with
// postMessage, so every parent frame can add its iframe's offset.
//
// This file only defines the picker; the background turns it on and off with
// window.__elementPicker.toggle() / setActive().
(() => {
  if (window.__elementPicker) return;

  // Firefox has the promise-based `browser`, Chromium only `chrome`.
  const ext = globalThis.browser ?? globalThis.chrome;
  const IS_TOP = window === window.top;
  const GEO_PREFIX = '__elementPickerGeo:';
  const KEY = Math.random().toString(36).slice(2); // this frame's picker, in geometry messages
  const REMOTE_HOVER_MS = 300; // a child's hover is gone when it stops reporting
  const REMOTE_STALE_MS = 1000; // older child geometry is not used for screenshots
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
  let host = null; // shadow host that holds all picker UI (top frame only)
  // Covers an iframe the picker cannot run in. It sits outside the closed shadow root:
  // composedPath() of a page-level listener does not show what is inside one.
  let shield = null;
  let root = null;
  let hoverEl = null;
  let hoverTrail = []; // elements we walked up from with ArrowUp
  // Top frame: [{ el, info }] for its own elements, [{ key, frameId, id, info }] for a child frame's.
  // Child frame: [{ el, id, info }].
  let selected = [];
  let remote = new Map(); // top frame: child picker KEY -> { at, hoverAt, frameId, hover, picks }
  let scripted = new WeakSet(); // windows of child frames whose picker has reported in
  let frameId = null; // this frame's id in the tab, from the background
  let nextId = 1;
  let lastGeoEmpty = false;
  let frame = 0;
  let busy = false;

  // ---------- messaging ----------

  function send(message) {
    try {
      return ext.runtime.sendMessage(message).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension was reloaded
    }
  }

  /** Sends `payload` to the picker in frame `to` (0 is the top frame), through the background. */
  const relay = (to, payload) => send({ type: 'relay', frameId: to, payload });

  // ---------- geometry ----------

  const toRect = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });

  function clipRect(r, bounds) {
    if (!r) return null;
    const x = Math.max(r.x, bounds.x);
    const y = Math.max(r.y, bounds.y);
    const right = Math.min(r.x + r.width, bounds.x + bounds.width);
    const bottom = Math.min(r.y + r.height, bounds.y + bounds.height);
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
  }

  const viewportRect = () => ({ x: 0, y: 0, width: innerWidth, height: innerHeight });

  /** Where an iframe's document is drawn, in this frame's viewport: inside its border and padding. */
  function contentBox(frameEl) {
    const rect = frameEl.getBoundingClientRect();
    const style = getComputedStyle(frameEl);
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padTop = parseFloat(style.paddingTop) || 0;
    return {
      x: rect.x + frameEl.clientLeft + padLeft,
      y: rect.y + frameEl.clientTop + padTop,
      width: frameEl.clientWidth - padLeft - (parseFloat(style.paddingRight) || 0),
      height: frameEl.clientHeight - padTop - (parseFloat(style.paddingBottom) || 0),
    };
  }

  /** Child frame: reports its hover and picks to the parent, every frame while there is something to show. */
  function postGeo() {
    let hover = null;
    if (hoverEl?.isConnected) {
      const rect = hoverEl.getBoundingClientRect();
      hover = {
        tag: hoverEl.localName,
        width: rect.width,
        height: rect.height,
        rect: clipRect(toRect(rect), viewportRect()),
      };
    }
    const picks = selected.map(({ el: node, id }) => ({
      id,
      rect: clipRect(toRect(node.getBoundingClientRect()), viewportRect()),
    }));
    const empty = !hover && picks.length === 0;
    if (empty && lastGeoEmpty) return; // the parent already knows there is nothing
    lastGeoEmpty = empty;
    const data = { key: KEY, frameId, hover, picks };
    window.parent.postMessage(GEO_PREFIX + JSON.stringify(data), '*');
  }

  /** Geometry from a child frame: move it into this frame's viewport, then keep it (top) or pass it up. */
  function onGeo(event) {
    if (typeof event.data !== 'string' || !event.data.startsWith(GEO_PREFIX) || !event.source) return;
    const frameEl = Array.from(document.querySelectorAll('iframe, frame')).find(
      (node) => node.contentWindow === event.source,
    );
    if (!frameEl) return;
    let data;
    try {
      data = JSON.parse(event.data.slice(GEO_PREFIX.length));
    } catch {
      return;
    }
    if (!data || typeof data.key !== 'string' || !Array.isArray(data.picks)) return;
    scripted.add(event.source);
    const box = contentBox(frameEl);
    const move = (r) => r && clipRect({ x: r.x + box.x, y: r.y + box.y, width: r.width, height: r.height }, box);
    if (data.hover) data.hover.rect = move(data.hover.rect);
    for (const pick of data.picks) pick.rect = move(pick.rect);
    if (!IS_TOP) {
      window.parent.postMessage(GEO_PREFIX + JSON.stringify(data), '*');
      return;
    }
    const now = performance.now();
    const previous = remote.get(data.key);
    remote.set(data.key, {
      at: now,
      hoverAt: data.hover ? (previous?.hover ? previous.hoverAt : now) : 0,
      frameId: data.frameId,
      hover: data.hover,
      picks: new Map(data.picks.map((pick) => [pick.id, pick.rect])),
    });
  }

  /** Top frame: the child frame the mouse is in, if any. */
  function remoteHover() {
    const now = performance.now();
    let best = null;
    for (const entry of remote.values()) {
      if (!entry.hover || now - entry.at > REMOTE_HOVER_MS) continue;
      if (!best || entry.hoverAt > best.hoverAt) best = entry;
    }
    return best;
  }

  /** Top frame: an element's rect in the top viewport, wherever it lives. */
  function rectOf(entry, maxAge = Infinity) {
    if (entry.el) return toRect(entry.el.getBoundingClientRect());
    const geo = remote.get(entry.key);
    if (!geo || performance.now() - geo.at > maxAge) return null;
    return geo.picks.get(entry.id) || null;
  }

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
      el.setAttribute('data-element-picker-probe', '1');
      document.dispatchEvent(new CustomEvent('element-picker-probe'));
      const raw = el.getAttribute('data-element-picker-probe-result');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    } finally {
      el.removeAttribute('data-element-picker-probe');
      el.removeAttribute('data-element-picker-probe-result');
    }
  }

  /** The opening tag plus a one-line hint about the children: enough to grep the source for. */
  function snippet(el) {
    const attrs = [];
    for (const attr of Array.from(el.attributes)) {
      if (attr.name === 'style' || attr.name.startsWith('data-element-picker-probe')) continue;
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
      if (attr.name === 'style' || attr.name.startsWith('data-element-picker-probe')) continue;
      attributes[attr.name] = clip(attr.value, 200);
    }
    const computed = getComputedStyle(el);
    const styles = {};
    for (const prop of STYLE_PROPS) {
      const value = computed.getPropertyValue(prop);
      if (value && value !== STYLE_DEFAULTS[prop]) styles[prop] = clip(value, 120);
    }
    return {
      tag: el.localName,
      frame: IS_TOP ? null : location.href, // the selector is relative to this document
      selector: buildSelector(el),
      text: clip((el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(), 1000),
      snippet: snippet(el),
      html: clip(el.outerHTML, 20000), // only for the detail file
      attributes,
      styles,
      rect: toRect(el.getBoundingClientRect()), // replaced with top-viewport geometry when stored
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
      if (info.frame) lines.push(`In iframe: ${info.frame}`);
      lines.push(`Selector: ${info.selector}${info.frame ? ' (inside the iframe document)' : ''}`);
      if (info.components.length) lines.push(`${info.framework} components: ${info.components.join(' < ')}`);
      if (info.source) lines.push(`Source: ${info.source}`);
      lines.push(`HTML: ${info.snippet}`);
      if (stored?.screenshots?.[index]) lines.push(`Screenshot: ${stored.screenshots[index]}`);
    });
    if (stored?.file) lines.push('', `Details (styles, full HTML): ${stored.file}`);
    return lines.join('\n');
  }

  // ---------- UI (top frame) ----------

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
    textarea { width: 100%; background: #141413; color: #f5f4ef; border: 1px solid #3d3b38;
      border-radius: 8px; padding: 7px 8px; font-size: 13px; outline: none; }
    textarea:focus { border-color: ${ACCENT}; }
    textarea { resize: vertical; min-height: 54px; }
    .row { display: flex; gap: 8px; margin-top: 10px; }
    .btn { all: unset; cursor: pointer; text-align: center; padding: 7px 12px; border-radius: 8px;
      font-weight: 600; font-size: 13px; background: #33312e; color: #f5f4ef; }
    .btn.primary { flex: 1; background: ${ACCENT}; color: #fff; }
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
    host = document.createElement('browser-element-picker');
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
        el('span', { textContent: 'Pick elements' }),
        el('span', { className: 'hint', textContent: 'Esc closes · ↑ parent element' }),
      ]),
      el('div', { className: 'chips' }),
      el('label', { textContent: 'Note (optional)' }),
      el('textarea', { className: 'note', placeholder: 'e.g. "reduce the spacing" — Enter copies' }),
      el('div', { className: 'row' }, [
        el('button', { className: 'btn primary copy', textContent: 'Copy ↵' }),
      ]),
      el('div', { className: 'msg' }),
    ]);
    root.append(panel);

    root.querySelector('.copy').addEventListener('click', copy);
    document.documentElement.append(host);

    shield = document.createElement('browser-element-picker-shield');
    shield.attachShadow({ mode: 'closed' });
    document.documentElement.append(shield);
  }

  function placeShield(rect) {
    const box = rect || { x: 0, y: 0, width: 0, height: 0 };
    shield.style.cssText = [
      'all: initial', 'position: fixed', 'z-index: 2147483645', 'cursor: default',
      `display: ${rect ? 'block' : 'none'}`, `left: ${box.x}px`, `top: ${box.y}px`,
      `width: ${box.width}px`, `height: ${box.height}px`,
    ].map((rule) => `${rule} !important`).join('; ');
  }

  function place(box, rect) {
    box.hidden = !rect;
    if (!rect) return;
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  }

  /** Top frame, every animation frame: hover box and tag, then one box per selected element. */
  function drawTop() {
    const hoverBox = root.querySelector('.hover');
    const tag = root.querySelector('.tag');
    // The mouse is either in a child frame (which reports its hover) or in this document.
    let hover = null;
    const inChild = remoteHover();
    if (inChild) {
      hover = { tag: inChild.hover.tag, width: inChild.hover.width, height: inChild.hover.height, rect: inChild.hover.rect };
    } else if (hoverEl?.isConnected) {
      const rect = toRect(hoverEl.getBoundingClientRect());
      hover = { tag: hoverEl.localName, width: rect.width, height: rect.height, rect };
    }
    // A frame without a picker (one the extension may not script) would take the mouse
    // for itself; a shield over it keeps the events here, so it is picked as a whole.
    const unscripted = !inChild && isUnscriptedFrame(hoverEl);
    placeShield(unscripted ? hover.rect : null);
    if (unscripted) hover.tag += ' (contents not accessible)';
    if (hover?.rect) {
      const { rect } = hover;
      place(hoverBox, rect);
      tag.hidden = false;
      tag.querySelector('.name').textContent = hover.tag;
      tag.querySelector('.size').textContent = `${Math.round(hover.width)}×${Math.round(hover.height)}`;
      // Above the element; below it when there is no room, inside for full-height elements.
      const above = rect.y - TAG_HEIGHT - 6;
      const below = rect.y + rect.height + 6;
      const top = above >= 4 ? above : below + TAG_HEIGHT <= innerHeight - 4 ? below : Math.max(4, rect.y + 6);
      tag.style.left = `${Math.max(4, Math.min(rect.x, innerWidth - 120))}px`;
      tag.style.top = `${top}px`;
    } else {
      hoverBox.hidden = true;
      tag.hidden = true;
    }

    const before = selected.length;
    selected = selected.filter((entry) => !entry.el || entry.el.isConnected);
    if (selected.length !== before) renderChips();
    const boxes = root.querySelector('.boxes');
    while (boxes.children.length < selected.length) boxes.append(el('div', { className: 'box picked' }));
    while (boxes.children.length > selected.length) boxes.lastChild.remove();
    selected.forEach((entry, index) => place(boxes.children[index], rectOf(entry)));
  }

  /** Top frame: an iframe whose document has no picker reporting from it. */
  function isUnscriptedFrame(node) {
    if (!node?.isConnected || (node.localName !== 'iframe' && node.localName !== 'frame')) return false;
    return !node.contentWindow || !scripted.has(node.contentWindow);
  }

  /** Child frame, every animation frame: drop removed elements, report geometry upwards. */
  function drawChild() {
    for (const entry of selected) {
      if (!entry.el.isConnected) relay(0, { cmd: 'unpick', key: KEY, id: entry.id });
    }
    selected = selected.filter((entry) => entry.el.isConnected);
    postGeo();
  }

  // Runs every frame while active so boxes follow scrolling and layout shifts.
  function draw() {
    if (!active) return;
    if (IS_TOP) drawTop();
    else drawChild();
    frame = requestAnimationFrame(draw);
  }

  // Lets the toolbar icon show whether the picker is on in this tab.
  function reportState() {
    if (IS_TOP) send({ type: 'state', active });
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
        if (!entry.el) relay(entry.frameId, { cmd: 'unpick', id: entry.id });
        renderChips();
      });
      const title = entry.info.frame ? `${entry.info.selector}\nin ${entry.info.frame}` : entry.info.selector;
      chips.append(el('div', { className: 'chip', title }, [
        el('span', { textContent: shortLabel(entry.info) }),
        remove,
      ]));
    });
    root.querySelector('.copy').disabled = selected.length === 0 || busy;
  }

  function message(text, kind = '') {
    const node = root.querySelector('.msg');
    node.textContent = text;
    node.className = `msg ${kind}`;
  }

  // ---------- actions (top frame) ----------

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  /**
   * Hands the selection to the background worker, which screenshots each element
   * and saves them to the download folder, so their paths can go into the clipboard text.
   */
  async function store(note) {
    // Fresh geometry, in the top viewport, and no picker UI in the screenshot.
    const items = selected.map((entry) => {
      const rect = rectOf(entry, REMOTE_STALE_MS);
      return { ...entry.info, rect: rect || null };
    });
    const rects = items.map(({ rect }) => {
      const visible = rect && rect.width > 0 && rect.height > 0 && rect.x + rect.width > 0 &&
        rect.y + rect.height > 0 && rect.x < innerWidth && rect.y < innerHeight;
      return visible ? rect : null;
    });
    host.style.display = 'none';
    placeShield(null);
    await nextFrame();
    await nextFrame();
    const response = await ext.runtime
      .sendMessage({
        type: 'store',
        note,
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

  async function copy() {
    if (busy || selected.length === 0) return;
    busy = true;
    const note = root.querySelector('.note').value.trim();
    // If saving fails there are no screenshots, the text is still worth copying.
    const stored = await store(note);
    busy = false;
    try {
      await writeClipboard(asText(note, stored?.ok ? stored : null));
      if (stored?.ok) {
        stop(); // closing is the confirmation
      } else {
        message(`Copied, but without screenshots: ${stored?.error || 'saving failed'}`, 'err');
        setTimeout(stop, 4000);
      }
    } catch (err) {
      renderChips();
      message(`Copy failed: ${err.message}`, 'err');
    }
  }

  /** Top frame: a child frame picked or dropped one of its elements. */
  function onChildPick(payload, from) {
    if (payload.cmd === 'pick') {
      selected.push({ key: payload.key, frameId: from, id: payload.id, info: payload.info });
      renderChips();
      focusNote();
      message('');
    } else {
      selected = selected.filter((entry) => entry.el || entry.key !== payload.key || entry.id !== payload.id);
      renderChips();
    }
  }

  // Commands relayed by the background from another frame of this tab.
  ext.runtime.onMessage.addListener((payload) => {
    if (!active || !payload?.cmd) return;
    if (IS_TOP) {
      if (payload.cmd === 'pick' || payload.cmd === 'unpick') onChildPick(payload, payload.fromFrame);
      else if (payload.cmd === 'stop') stop();
      else if (payload.cmd === 'copy') copy();
    } else if (payload.cmd === 'unpick') {
      selected = selected.filter((entry) => entry.id !== payload.id);
    } else if (payload.cmd === 'walk') {
      walkHover(payload.key);
    }
  });

  // ---------- page events ----------

  const onShield = (event) => Boolean(shield) && event.composedPath().includes(shield);
  const fromPicker = (event) => Boolean(host) && event.composedPath().includes(host);

  function setHover(target) {
    hoverEl = target;
  }

  function onMove(event) {
    if (fromPicker(event)) {
      setHover(null);
      return;
    }
    if (onShield(event)) return; // still over the same frame
    const target = event.composedPath()[0];
    if (target instanceof Element && target !== hoverEl) {
      hoverTrail = [];
      setHover(target);
    }
  }

  // The mouse left this document (into the parent frame or out of the window).
  function onLeave(event) {
    if (!event.relatedTarget) {
      hoverTrail = [];
      setHover(null);
    }
  }

  // Swallow every pointer event so the page does not react to the pick.
  function onPointer(event) {
    if (fromPicker(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    const target = hoverEl || (onShield(event) ? null : event.composedPath()[0]);
    if (!(target instanceof Element)) return;
    const existing = selected.findIndex((entry) => entry.el === target);
    if (!IS_TOP) {
      if (existing >= 0) {
        const [entry] = selected.splice(existing, 1);
        relay(0, { cmd: 'unpick', key: KEY, id: entry.id });
      } else {
        const entry = { el: target, id: nextId++, info: describe(target) };
        selected.push(entry);
        relay(0, { cmd: 'pick', key: KEY, id: entry.id, info: entry.info });
      }
      return;
    }
    if (existing >= 0) selected.splice(existing, 1);
    else selected.push({ el: target, info: describe(target) });
    renderChips();
    // Ready to type a note right away; Enter then copies.
    if (existing < 0) focusNote();
    message('');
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
    if (host && (event.target === host || event.relatedTarget === host)) event.stopImmediatePropagation();
  }

  /** Keys typed inside the panel. Listeners inside the panel never see them (see onKey). */
  function onPanelKey(event) {
    const note = root.querySelector('.note');
    if (event.key === 'Escape') {
      stop();
    } else if (root.activeElement !== note) {
      // the button keeps its normal keyboard behaviour
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      copy();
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
    let handled = true;
    if (event.key === 'Escape') {
      if (IS_TOP) stop();
      else relay(0, { cmd: 'stop' });
    } else if (event.key === 'Enter' && !event.isComposing && (!IS_TOP || selected.length > 0)) {
      // Works without clicking into the panel first: pick, Enter, done.
      if (IS_TOP) copy();
      else relay(0, { cmd: 'copy' });
    } else {
      handled = walkHover(event.key);
    }
    if (handled) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  /** ArrowUp moves the highlight to the parent, ArrowDown back. Returns whether it moved. */
  function walkHover(key) {
    if (key !== 'ArrowUp' && key !== 'ArrowDown') return false;
    const inChild = IS_TOP ? remoteHover() : null;
    if (inChild && inChild.frameId != null) {
      relay(inChild.frameId, { cmd: 'walk', key }); // the highlight is in that frame
      return true;
    }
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
    remote = new Map();
    scripted = new WeakSet();
    hoverEl = null;
    hoverTrail = [];
    lastGeoEmpty = false;
    if (IS_TOP) {
      buildUi();
      renderChips();
    } else {
      send({ type: 'whoami' }).then((reply) => {
        if (reply?.ok) frameId = reply.frameId;
      });
    }
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseover', onMove, true); // entering an iframe fires no mousemove here
    document.addEventListener('mouseout', onLeave, true);
    window.addEventListener('message', onGeo, true);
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
    window.removeEventListener('mouseover', onMove, true);
    document.removeEventListener('mouseout', onLeave, true);
    window.removeEventListener('message', onGeo, true);
    for (const type of KEY_EVENTS) window.removeEventListener(type, onKey, true);
    for (const type of FOCUS_EVENTS) window.removeEventListener(type, onFocusMove, true);
    for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, true);
    host?.remove();
    host = null;
    shield?.remove();
    shield = null;
    root = null;
    selected = [];
    remote = new Map();
    hoverEl = null;
    if (IS_TOP) send({ type: 'stop-all' }); // the pickers in child frames stop too
  }

  window.__elementPicker = {
    toggle: () => {
      if (active) stop();
      else start();
      return active;
    },
    setActive: (on) => (on ? start() : stop()),
  };
})();
