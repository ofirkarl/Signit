# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**תענה לי תמיד בעברית.** Always reply to the user in Hebrew.

## What this is

A static site served from GitHub Pages at `https://ofirkarl.github.io/Signit/`. It has no build step, package manager, linter, or tests. Each app is plain HTML and inline JS, and libraries load from CDNs (pdf.js 3.11.174 and pdf-lib 1.17.1 from cdnjs). All UI text, comments and user-facing errors are in Hebrew, and the UI is RTL (`lang="he" dir="rtl"`).

**Goal: one app with an opening screen.** Signit should be a single installable app with two features, car agreements and documents. Its home screen offers both. Right now the repo still holds two separate apps plus a legacy redirect, and the merge is in progress. An earlier merge (`000c824`) was undone by the split in `09458a5`, which the owner did not want, so do not restore that split. The step-by-step merge plan and its progress are in [PLAN.md](PLAN.md). Read it before working on the merge, and update it when a step is done. The car app's Apps Script server code is in `apps-script-car/` and is linked to its Apps Script project with clasp (`.clasp.json`). To send changes back, run `clasp.cmd push` inside `apps-script-car/`; on this PC plain `clasp` fails because PowerShell blocks `.ps1` scripts. Pushing does not create a new deployment version: after `clasp.cmd push`, run `clasp.cmd deploy -i AKfycbwkRY7gk8Uo_HlLFHNnGC19u1iJUJ1xxnpzMhSNRAWUPCg0hB9fH5ALpTo6cWo-7UUO -d "<what changed>"`, which updates the live deployment in place and keeps its `/exec` URL. Before pushing, check that the live code still matches the last commit: `clasp clone <scriptId>` into a temp folder and compare. The car screens live in `app/car.js` and `app/car.css`, copied from the old `Index.html.html` and run inside a shadow root on `#carHost`. `SignitCar.mount()` mounts the owner screens. `SignitCar.sign()` mounts the customer signing screen, which `index.html` opens for `?c=<deployment>&id=&t=` (`CARSIGN`). Edit `app/car.js` directly, not the old file. The car app makes its own signing links from `ScriptApp.getService().getUrl()`, so those links point straight at script.google.com and do not go through this site. `Index.html.html` is the Apps Script file `Index`, named the way clasp names it, so keep that name.

- `/` (`index.html`, `sw.js`, `manifest.webmanifest`): **Signit מסמכים**, the documents PWA. You open a PDF (file picker, Android share target, or `launchQueue` file handler), it auto-detects fields, you fill and sign, then save to the device, share, save to Drive, or send to someone else to sign. It also has an AI agent that summarizes employment terms.
- `apps-script/` (`Code.gs`, `appsscript.json`): the Google Apps Script backend for the documents app.
- `car/`: a thin installable shell for a separate car-agreement app that lives entirely in Apps Script and is **not in this repo**. `car/index.html` stores a private `…/exec?k=…` URL in localStorage (`signit_owner_url`) and shows it in a full-screen iframe. `#u=<url>` sets the URL and `#reset` clears it.
- `docs/`: the old location of the documents app. `docs/index.html` redirects to `../` and keeps the query string so old signing links still work. `docs/sw.js` unregisters itself. Keep both files working. (The README still says the app lives in `docs/`, which is out of date.)

## Main app (`index.html`)

This is a single ~1000-line file: CSS in `<style>`, then one inline `<script>` wrapped in a `{ … }` block. Code is dense and minified-style (single-letter helpers `$`, `$$`, `esc`, `LS`). Global state lives in `S`.

- **Two modes, picked from the URL.** `MODE = 'signer'` when `?s=<deploymentId>&d=<docId>&t=<token>` are all present. Otherwise it is `'owner'`. Signer mode hides `.own` elements, calls the server's `/exec` URL built from `s` with no owner key, and only uses `getDoc`/`submitSigned`. Signing links are built by `signLink()`.
- **Server calls.** `api(fn, ...args)` POSTs `{fn, args}` as `text/plain` to the Apps Script `/exec` URL. The `text/plain` content type avoids a CORS preflight, so keep it. `own(fn, ...)` puts the owner key first in `args`. The server URL and key are stored in localStorage as `sd.server`.
- **Local persistence.** localStorage keys use the prefixes `pf.*` (profile, signature/initials PNG data URLs, agent prompt settings) and `sd.server`. The in-progress document draft is saved in IndexedDB `signitdocs`, store `d`, key `draft`.
- **Field detection.** `detectPage`, `scanPage`, `findBlanks`, `lineLabel` and related functions rasterize each page and find blank lines/boxes. They label fields from nearby pdf.js text using the Hebrew/English regex tables `RULES`, `TYPES` and `OTHER`. `OTHER` marks fields that belong to the other party, which become the signer's fields when sending.
- **Output.** `buildPdf()` uses pdf-lib. It strips AcroForm fields and draws every value as an embedded PNG (text goes through `textPng` on a canvas, so Hebrew renders in the Heebo font).
- **Navigation.** Views, sheets and the field panel are layered on `history.pushState` so the Android back button closes them in order (`show`/`go`/`pushLayer`/`closeSheet`/`closeField`).
- **Agent.** `sumPrompt()` builds a Hebrew prompt that asks for strict JSON. `parseJSON`/`repairJSON` tolerate truncated output. Scanned PDFs are sent as page JPEGs (`pageImages`).

### Versioning and updates (important when editing)

- Bump `const BUILD='…'` in `index.html` on every change. `checkUpdate()` refetches `./` and compares `BUILD` to show the "update available" bar.
- Bump `CACHE` in `sw.js` (e.g. `signit-v3`) when the shell file list or caching behavior changes. `sw.js` is network-first for same-origin files and cache-first for the CDN/font hosts. It also handles the `POST …/share-target` share flow by stashing the file in cache `sd-shared` and redirecting to `./?shared=1`. Do not delete the `sd-shared` cache on activate.
- The service worker only registers over `https:`.

## Backend (`apps-script/Code.gs`)

- `doPost` dispatches through the `API` object map. A new server function must be added to `API` to be callable. Owner functions call `checkKey_(k)` first. The signer functions `getDoc` and `submitSigned` instead check the per-document `token`.
- Storage is all in Drive. The root folder is `Signit - מסמכים`, with subfolders for system data (`settings.json`, one `d_<id>.json` record per document) and per-document folders holding the PDFs. Folder IDs, `OWNER_KEY` and `ANTHROPIC_KEY` are Script Properties.
- `ask()` proxies to the Anthropic Messages API so the API key never reaches the client. The model is set in `const MODEL`. If the API returns 400, it retries without `output_config`.
- Deploying is manual. Code in this repo does **not** deploy automatically. After editing `Code.gs`, the user must paste it into the Apps Script editor and use Deploy → Manage deployments → edit → New version, which keeps the same `/exec` URL. First-time setup is to run `setup()`, which logs the owner key, then deploy as a Web app (Execute as: Me, access: Anyone). The app's settings take the `/exec` URL and the owner key.
