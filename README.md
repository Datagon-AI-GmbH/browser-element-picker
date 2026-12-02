# Claude Element Picker

**Point at the thing you mean.** A Chrome extension that lets you click elements on any web page and copy a precise description of them for **Claude Code**: CSS selector, HTML snippet, React/Vue component names, a source hint, a screenshot and your note. Paste it into Claude Code and it knows exactly which element you mean and where it lives in the code.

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

## Requirements

- macOS or Linux
- Node.js 18 or newer
- Chrome, or another Chromium browser (Chromium, Brave, Edge, Arc)
- [Claude Code](https://claude.com/claude-code), or any other assistant you paste into

## Install (one time, ~2 minutes)

### 1. Clone and run the installer

```sh
git clone https://github.com/Datagon-AI-GmbH/claude-element-picker.git
cd claude-element-picker
node install.mjs
```

The installer registers a small native messaging host with every Chromium browser it finds. The extension uses it to save element screenshots to disk, so the copied text can point at them and Claude can open them.

> **Keep the folder where it is.** The host points at an absolute path in this folder. If you move it, run `node install.mjs` again.

### 2. Load the extension in Chrome

1. Open `chrome://extensions`
2. Turn on **Developer mode** (toggle in the top right)
3. Click **Load unpacked** and select the `extension/` folder of this repo
4. Click the puzzle icon in the toolbar and **pin** “Claude Element Picker”. Its arrow icon then sits right next to the puzzle icon, top right:

![The Claude Element Picker arrow icon pinned in the Chrome toolbar, left of the puzzle icon](docs/images/0-toolbar.png)

## How to use

### 1. Start the picker

Press **⌘ ⇧ E** (Mac) or **Ctrl ⇧ E** (Linux), or click the toolbar icon. The icon turns blue while the picker is on, and a panel opens in the bottom right corner.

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
Screenshot: ~/.claude-picker/screenshots/1764500000000-ab12cd34-1.png

Element 2: <h2> "Settings"
Selector: div > h2
React components: SettingsCard
Source: src/SettingsCard.jsx:31 (line is from the dev bundle, approximate)
HTML: <h2>
Screenshot: ~/.claude-picker/screenshots/1764500000000-ab12cd34-2.png

Details (styles, full HTML): ~/.claude-picker/copied/1764500000000-ab12cd34.json
```

Component names and source hints come from React and Vue dev builds. On production builds and plain HTML you still get selector, HTML, text and screenshot.

## Privacy

Everything stays on your machine. Screenshots and detail files live in `~/.claude-picker/` (readable only by you) and are deleted automatically after 7 days. The extension only runs on a tab when you start it there, and nothing is sent to any server. What leaves your machine is only what you paste somewhere yourself.

## Uninstall

```sh
node install.mjs --remove
```

This removes the native host. Then remove the extension in `chrome://extensions`, and delete `~/.claude-picker/` if you like.

## Troubleshooting

| Problem | Fix |
|---|---|
| Panel says **Copied, but without screenshots** | The native host isn’t reachable. Run `node install.mjs` again, then reload the extension in `chrome://extensions` |
| Nothing happens on ⌘⇧E | The picker can’t run on `chrome://` pages or the Chrome Web Store. Check the shortcut under `chrome://extensions/shortcuts` |
| Broken after a Node update (nvm, fnm, mise …) | Run `node install.mjs` again so it points at the current Node |
| A screenshot is missing | The element must be visible in the viewport when you copy. Scroll it into view first |

**Updating from an earlier version** that had a “Send” button: run `node install.mjs` once. It removes the old Claude Code hook from `~/.claude/settings.json` (a backup is saved as `settings.json.bak-element-picker`).

## Development

```sh
node --test test/            # tests for the native host
open test/demo.html           # React demo page to try the picker on
node tools/make-icons.mjs     # regenerate the toolbar icons
```

How it fits together:

```text
Chrome tab ──► picker.js ──► background.js ──► host/host.mjs ──► ~/.claude-picker/
                  │            (screenshots)    (native messaging)  screenshots + details
                  ▼
              clipboard text with the file paths ──► paste into Claude Code
```

- `extension/picker.js` — picker UI, element description, selector building, clipboard text
- `extension/page-probe.js` — runs in the page to read React/Vue component names and source locations
- `extension/background.js` — element screenshots and native messaging
- `host/host.mjs` — native messaging host: saves screenshots and the detail file
- `install.mjs` — install and uninstall
