# Browser Element Picker

**Point at the thing you mean.** A browser extension for **Chrome, Firefox, Edge, Brave, Arc and Vivaldi** that lets you click elements on any web page and copy a precise description of them for **Claude Code**: CSS selector, HTML snippet, React/Vue component names, a source hint, a screenshot and your note. Paste it into Claude Code and it knows exactly which element you mean and where it lives in the code.

No more “the button at the top right, no, the other one”.

![Two elements picked on a React page, with the picker panel open](docs/images/2-selected.png)

---

## Contents

- [Requirements](#requirements)
- [Install (one time, ~1 minute)](#install-one-time-1-minute)
- [How to use](#how-to-use)
- [What gets copied](#what-gets-copied)
- [Where the files go](#where-the-files-go)
- [Privacy](#privacy)
- [Uninstall](#uninstall)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [License](#license)

## Requirements

- Chrome, Edge, Brave, Arc, Vivaldi, Chromium, or Firefox 128 or newer, on macOS, Windows or Linux
- Nothing else: no Node, no install script, nothing running in the background
- [Claude Code](https://claude.com/claude-code), or any other assistant you paste into

## Install (one time, ~1 minute)

### 1. Download the extension

**[⬇ Download browser-element-picker.zip](https://github.com/Datagon-AI-GmbH/browser-element-picker/releases/latest/download/browser-element-picker.zip)** (latest release) and unzip it. You get a folder `browser-element-picker` with a `manifest.json` inside.

Move that folder somewhere it can stay, e.g. your home folder: the browser loads the extension from it, so don’t delete it afterwards.

<details>
<summary>Prefer git?</summary>

```sh
git clone https://github.com/Datagon-AI-GmbH/browser-element-picker.git
```

Then use the `extension/` folder of the clone wherever this guide says “the unzipped folder”. To update, `git pull` and reload the extension.
</details>

### 2. Load it into your browser

#### Chrome, Edge, Brave, Arc, Vivaldi

1. Open the extensions page: `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`)
2. Turn on **Developer mode**
3. Click **Load unpacked** and select the unzipped `browser-element-picker` folder
4. Click the puzzle icon in the toolbar and **pin** “Browser Element Picker”. Its arrow icon then sits right next to the puzzle icon, top right:

![The Browser Element Picker arrow icon pinned in the toolbar, left of the puzzle icon](docs/images/0-toolbar.png)

#### Firefox

Firefox only installs signed add-ons permanently. There are two ways:

**Quick (until Firefox restarts):**

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…** and select the `manifest.json` in the unzipped folder (or simply the downloaded zip)
3. Click the puzzle icon in the toolbar, then the gear next to “Browser Element Picker” → **Pin to Toolbar**

Firefox removes temporary add-ons when it quits, so repeat this after a restart.

**Permanent:** use [Firefox Developer Edition](https://www.mozilla.org/firefox/developer/) or Nightly, which can install unsigned add-ons:

1. In `about:config`, set `xpinstall.signatures.required` to `false`
2. In `about:addons`, click the gear → **Install Add-on From File…** and select the downloaded `browser-element-picker.zip`

For regular Firefox, the same zip can be signed as an unlisted add-on on [addons.mozilla.org](https://addons.mozilla.org/developers/) and then installed the same way.

## How to use

### 1. Start the picker

Press **⌘ ⇧ E** (Mac) or **Ctrl ⇧ E** (Windows, Linux), or click the toolbar icon. (To change the shortcut: `chrome://extensions/shortcuts` in Chromium browsers; in Firefox `about:addons` → gear → **Manage Extension Shortcuts**.) The icon turns blue while the picker is on, and a panel opens in the bottom right corner.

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

Elements inside iframes can be picked like any other, also when the iframe comes from another origin. The copied text names the iframe's URL, and the selector applies inside that iframe's document. If the extension may not run in an iframe, the iframe is picked as a whole and the label says *contents not accessible*.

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
Screenshot: ~/Downloads/browser-element-picker/1764500000000-ab12cd34-1.png

Element 2: <h2> "Settings"
Selector: div > h2
React components: SettingsCard
Source: src/SettingsCard.jsx:31 (line is from the dev bundle, approximate)
HTML: <h2>
Screenshot: ~/Downloads/browser-element-picker/1764500000000-ab12cd34-2.png

Details (styles, full HTML): ~/Downloads/browser-element-picker/1764500000000-ab12cd34.json
```

Component names and source hints come from React and Vue dev builds. On production builds and plain HTML you still get selector, HTML, text and screenshot.

## Where the files go

Screenshots and the detail file are saved with the browser’s own download function into **`browser-element-picker/` inside your download folder** (usually `~/Downloads/browser-element-picker/`). They are removed from the browser’s download list right away, so they don’t clutter it; the files stay. Delete the folder whenever you like.

## Privacy

Everything stays on your machine. The extension only runs on a tab when you start it there, and nothing is sent to any server. It asks for access to all websites only so that it can also run inside iframes from other sites; it does nothing on a page until you start it. What leaves your machine is only what you paste somewhere yourself.

## Uninstall

Remove the extension in the browser (`chrome://extensions`, or `about:addons` in Firefox) and delete `browser-element-picker/` from your download folder.

## Troubleshooting

| Problem | Fix |
|---|---|
| Panel says **Copied, but without screenshots** | The browser could not save the files; the panel shows why. Check that downloads are allowed and that the download folder is writable |
| The browser asks where to save each file | Turn off “Ask where to save each file” in the browser’s download settings |
| Claude Code can’t read the screenshot | On macOS, allow your terminal app to access the Downloads folder (System Settings → Privacy & Security → Files and Folders) |
| Nothing happens on ⌘⇧E | The picker can’t run on browser pages (`chrome://`, `about:`) or the add-on stores. Check whether another extension or the browser uses the shortcut, and change it (see [Start the picker](#1-start-the-picker)) |
| Firefox: the add-on is gone | Temporary add-ons are removed when Firefox quits. Load it again, or install it permanently (see [Firefox](#firefox)) |
| An iframe is picked as a whole | The extension may not run in it. Firefox: allow the add-on on all websites (`about:addons` → the add-on → Permissions). Browser pages and add-on stores inside an iframe stay closed. You can always open the iframe's URL in its own tab and pick there |
| A screenshot is missing | The element must be visible in the viewport when you copy. Scroll it into view first |

**Updating:** download the new zip, replace the contents of your folder with it, and click the reload arrow on the extension in `chrome://extensions` (Firefox: load it again).

**Updating from a version before 0.3** (which needed `node install.mjs`): additionally run `node tools/remove-old-install.mjs` once from a clone of the repo. It removes the native host and the Claude Code hook that older versions installed.

## Development

```sh
open test/demo.html           # React demo page to try the picker on
                              # test/iframes.html: same-origin, nested and cross-origin iframes
                              # (serve test/ over http://localhost:PORT/ so the last one is cross-origin)
node tools/make-icons.mjs     # regenerate the toolbar icons
node tools/pack.mjs           # zip the extension into dist/browser-element-picker.zip (release asset, Firefox signing, stores)
```

How it fits together:

```text
Browser tab ──► picker.js ──► background.js ──► downloads API ──► ~/Downloads/browser-element-picker/
                  │            (screenshots)                       screenshots + details
                  ▼
              clipboard text with the file paths ──► paste into Claude Code
```

- `extension/picker.js` — picker UI, element description, selector building, clipboard text. Runs in every frame: the top frame holds the panel and draws all highlights; a child frame reports its hovered and picked elements (details through the background, geometry up the frame chain with `postMessage`, each parent adding its iframe's offset)
- `extension/page-probe.js` — runs in the page to read React/Vue component names and source locations
- `extension/background.js` — element screenshots, saving them with the downloads API (service worker in Chromium, event page in Firefox; uses `browser.*` where available, else `chrome.*`)

## License

[MIT](LICENSE)
