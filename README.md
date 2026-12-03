# Browser Element Picker

**Point at the thing you mean.** A browser extension for **Chrome, Firefox, Edge, Brave, Arc and Vivaldi** that lets you click elements on any web page and copy a precise description of them for **Claude Code**: CSS selector, HTML snippet, React/Vue component names, a source hint, a screenshot and your note. Paste it into Claude Code and it knows exactly which element you mean and where it lives in the code.

No more “the button at the top right, no, the other one”.

![Two elements picked on a React page, with the picker panel open](docs/images/2-selected.png)

---

## Contents

- [Requirements](#requirements)
- [Install (one time, ~2 minutes)](#install-one-time-2-minutes)
- [How to use](#how-to-use)
- [What gets copied](#what-gets-copied)
- [Privacy](#privacy)
- [Uninstall](#uninstall)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [License](#license)

## Requirements

- macOS or Linux
- Node.js 18 or newer
- Chrome, Edge, Brave, Arc, Vivaldi, Chromium, or Firefox 128 or newer
- [Claude Code](https://claude.com/claude-code), or any other assistant you paste into

## Install (one time, ~2 minutes)

### 1. Clone and run the installer

```sh
git clone https://github.com/Datagon-AI-GmbH/browser-element-picker.git
cd browser-element-picker
node install.mjs
```

The installer registers a small native messaging host with every supported browser it finds (Chromium-based ones and Firefox). The extension uses it to save element screenshots to disk, so the copied text can point at them and Claude can open them.

> **Keep the folder where it is.** The host points at an absolute path in this folder. If you move it, run `node install.mjs` again.

### 2. Load the extension

The same `extension/` folder works in all supported browsers.

#### Chrome, Edge, Brave, Arc, Vivaldi

1. Open the extensions page: `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`)
2. Turn on **Developer mode**
3. Click **Load unpacked** and select the `extension/` folder of this repo
4. Click the puzzle icon in the toolbar and **pin** “Browser Element Picker”. Its arrow icon then sits right next to the puzzle icon, top right:

![The Browser Element Picker arrow icon pinned in the toolbar, left of the puzzle icon](docs/images/0-toolbar.png)

#### Firefox

Firefox only installs signed add-ons permanently. There are two ways:

**Quick (until Firefox restarts):**

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…** and select `extension/manifest.json`
3. Click the puzzle icon in the toolbar, then the gear next to “Browser Element Picker” → **Pin to Toolbar**

Firefox removes temporary add-ons when it quits, so repeat this after a restart.

**Permanent:** use [Firefox Developer Edition](https://www.mozilla.org/firefox/developer/) or Nightly, which can install unsigned add-ons:

1. In `about:config`, set `xpinstall.signatures.required` to `false`
2. Run `node tools/pack.mjs` (creates `dist/browser-element-picker-<version>.zip`)
3. In `about:addons`, click the gear → **Install Add-on From File…** and select that zip

For regular Firefox, the zip can be signed as an unlisted add-on on [addons.mozilla.org](https://addons.mozilla.org/developers/) and then installed the same way.

## How to use

### 1. Start the picker

Press **⌘ ⇧ E** (Mac) or **Ctrl ⇧ E** (Linux), or click the toolbar icon. (To change the shortcut: `chrome://extensions/shortcuts` in Chromium browsers; in Firefox `about:addons` → gear → **Manage Extension Shortcuts**.) The icon turns blue while the picker is on, and a panel opens in the bottom right corner.

### 2. Pick elements

Move the mouse over the page. The element under the cursor gets a blue outline and a label with its tag and size.

![Hovering a button highlights it](docs/images/1-hover.png)

| Action | What it does |
|---|---|
| **Click** | Select the element. Click again to deselect. You can pick as many as you like. |
| **↑** | Move the highlight to the parent element, e.g. from a label to its whole card |
| **↓** | Move back down |
| **Esc** | Close the picker |

Clicks are swallowed while the picker is on, so you can pick buttons and links without triggering them.

### 3. Add a note and copy

<img src="docs/images/3-panel.png" alt="The picker panel with two picked elements and a note" width="380" align="right">

Each picked element shows up as a chip with its component name, tag and text.

The cursor jumps into the **note** field after your first click, so you can type right away what you want, e.g. *“make the save buttons smaller”*. The note is optional.

Press **Enter** (or click **Copy**). The description is on your clipboard and the picker closes.

<br clear="right">

### 4. Paste into Claude Code

Switch to your Claude Code session and paste with **⌘ V** / **Ctrl V**. Add a word or two if the note doesn’t say it all, and send.

### Typical flow

```text
⌘⇧E  →  click element(s)  →  type note  →  Enter  →  ⌘V in Claude Code  →  Enter
```

## What gets copied

Lean text: what Claude needs to find the code, plus file paths to a screenshot of each element and to a JSON file with attributes, computed styles and the full HTML. Claude opens those only when it needs them. For the example above:

```text
Page: http://localhost:5173/settings
Note: Make the save buttons smaller and align the heading left

Element 1: <button> "Save (0)"
Selector: div:nth-of-type(2) > button[data-testid="save-Tolerance"]
React components: SaveButton < PropertyRow < SettingsCard
Source: src/SettingsCard.jsx:25 (line is from the dev bundle, approximate)
HTML: <button class="primary" data-testid="save-Tolerance">
Screenshot: ~/.browser-element-picker/screenshots/1764500000000-ab12cd34-1.png

Element 2: <h2> "Settings"
Selector: div > h2
React components: SettingsCard
Source: src/SettingsCard.jsx:31 (line is from the dev bundle, approximate)
HTML: <h2>
Screenshot: ~/.browser-element-picker/screenshots/1764500000000-ab12cd34-2.png

Details (styles, full HTML): ~/.browser-element-picker/copied/1764500000000-ab12cd34.json
```

Component names and source hints come from React and Vue dev builds. On production builds and plain HTML you still get selector, HTML, text and screenshot.

## Privacy

Everything stays on your machine. Screenshots and detail files live in `~/.browser-element-picker/` (readable only by you) and are deleted automatically after 7 days. The extension only runs on a tab when you start it there, and nothing is sent to any server. What leaves your machine is only what you paste somewhere yourself.

## Uninstall

```sh
node install.mjs --remove
```

This removes the native host from all browsers. Then remove the extension in the browser (`chrome://extensions`, or `about:addons` in Firefox), and delete `~/.browser-element-picker/` if you like.

## Troubleshooting

| Problem | Fix |
|---|---|
| Panel says **Copied, but without screenshots** | The native host isn’t reachable. Run `node install.mjs` again (with the browser installed), then reload the extension |
| Nothing happens on ⌘⇧E | The picker can’t run on browser pages (`chrome://`, `about:`) or the add-on stores. Check whether another extension or the browser uses the shortcut, and change it (see [Start the picker](#1-start-the-picker)) |
| Firefox: the add-on is gone | Temporary add-ons are removed when Firefox quits. Load it again, or install it permanently (see [Firefox](#firefox)) |
| Broken after a Node update (nvm, fnm, mise …) | Run `node install.mjs` again so it points at the current Node |
| A screenshot is missing | The element must be visible in the viewport when you copy. Scroll it into view first |

**Updating from “Claude Element Picker”:** pull, run `node install.mjs` once and reload the extension. The installer replaces the old native host and removes the Claude Code hook that early versions added to `~/.claude/settings.json` (a backup is saved as `settings.json.bak-element-picker`). The old data folder `~/.claude-picker/` can be deleted.

## Development

```sh
node --test test/            # tests for the native host
open test/demo.html           # React demo page to try the picker on
node tools/make-icons.mjs     # regenerate the toolbar icons
node tools/pack.mjs           # zip the extension into dist/ (for Firefox signing or stores)
```

How it fits together:

```text
Browser tab ──► picker.js ──► background.js ──► host/host.mjs ──► ~/.browser-element-picker/
                  │            (screenshots)    (native messaging)  screenshots + details
                  ▼
              clipboard text with the file paths ──► paste into Claude Code
```

- `extension/picker.js` — picker UI, element description, selector building, clipboard text
- `extension/page-probe.js` — runs in the page to read React/Vue component names and source locations
- `extension/background.js` — element screenshots and native messaging (service worker in Chromium, event page in Firefox; uses `browser.*` where available, else `chrome.*`)
- `host/host.mjs` — native messaging host: saves screenshots and the detail file
- `install.mjs` — install and uninstall, for Chromium browsers and Firefox

## License

[MIT](LICENSE)
