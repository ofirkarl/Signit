# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**תענה לי תמיד בעברית.** Always reply to the user in Hebrew.

## What this is

A static site served from GitHub Pages at `https://signit.ofiwan.com/` (custom domain, file `CNAME`; DNS is a CNAME `signit` → `ofirkarl.github.io` in Cloudflare, DNS only). The old address `ofirkarl.github.io/Signit/…` redirects there with path and query. On that redirect the old `sw.js` (`moveOut`) hands the device's localStorage to the new address in `#mig=`, received by the small script at the top of `index.html`; keep both while old installs exist. It has no build step, package manager, linter, or tests. Each app is plain HTML and inline JS, and libraries load from CDNs (pdf.js 3.11.174 and pdf-lib 1.17.1 from cdnjs). All UI text, comments and user-facing errors are in Hebrew, and the UI is RTL (`lang="he" dir="rtl"`).

**One app with an opening screen.** Signit is a single installable app with two features, car agreements and documents, offered on its home screen. An earlier split (`09458a5`) was not wanted by the owner, so never split it again. The merge plan, its history and what is still untested are in [PLAN.md](PLAN.md); update it when you finish work.

- `/` (`index.html`, `sw.js`, `manifest.webmanifest`): the app. Home view `#v-home`, documents view `#v-docs`, car view `#v-car`, settings. `#car`, `#docs`, `#settings` open a view directly. The documents part opens a PDF (file picker, Android share target, or `launchQueue`), auto-detects fields, fills and signs, then saves, shares, saves to Drive, or sends to someone else to sign. It also has an AI agent that summarizes employment terms.
- `shared/core.js` (`window.SignitShared`): code used by both parts, loaded before the inline script and cached by `sw.js`: `post(url, fn, args)` (the Apps Script call, throws `OFFLINE`/`BAD_SERVER`) and `trimInk(canvas, pad)`.
- `app/car.js`, `app/car.css`: the car screens, loaded lazily (`?b=BUILD`) and run inside a shadow root on `#carHost`, so their CSS and ids do not clash with the documents UI. `SignitCar.mount()` mounts the owner screens (agreements, customer list with autocomplete, photos, settings). `SignitCar.sign()` mounts the customer signing screen, which `index.html` opens for `?c=<deploymentId>&id=&t=` (`CARSIGN`). Owner signing links are built client-side by `signitLink()` from the owner's private link. The private `…/exec?k=…` link is stored in localStorage `signit_owner_url` (parsed by `carParse`). Photos are resized to JPEG in the browser (HEIC via the pinned `heic-to` library) and uploaded in batches with `uploadPhotos`.
- `apps-script/` (`Code.js`, `appsscript.json`): the Apps Script backend for documents (project "Signit Docs"), linked with clasp like the car server.
- `apps-script-car/` (`Code.js`, `appsscript.json`): the Apps Script backend for car agreements, JSON only. Its `doGet` only serves small pages that send old links to Signit (an old `?id=&t=` signing link gets a button to the same agreement; the browser blocks an automatic jump out of the Apps Script iframe). It is linked with clasp (`.clasp.json`, scriptId `1_X7Ix5Xufi6orn1mMgsZSf6uPASPvtG8fXguon41TcsYlGZ-yUbUsz5D`). To deploy: first `clasp clone <scriptId>` into a temp folder and check the live code matches the last commit; then inside `apps-script-car/` run `clasp.cmd push` and `clasp.cmd deploy -i AKfycbwkRY7gk8Uo_HlLFHNnGC19u1iJUJ1xxnpzMhSNRAWUPCg0hB9fH5ALpTo6cWo-7UUO -d "<what changed>"`, which updates the live deployment in place and keeps its `/exec` URL. On this PC plain `clasp` fails because PowerShell blocks `.ps1` scripts. Server functions must be listed in `API`; owner functions call `checkKey_(k)`, signer functions (`getSign`, `listPhotos`, `getImage`, `submitSign`) check the agreement token. `submitSign` requires an email or WhatsApp delivery choice. Customers are kept in `customers.json`.
- `car/`, `docs/`: old addresses that only redirect. `car/index.html` goes to `../#car` (still honours `#u=<private link>` and `#reset`); `docs/index.html` goes to `../` and keeps the query string so old document signing links work. Each folder's `sw.js` unregisters itself. Keep these files working.

## Main app (`index.html`)

This is a single ~1000-line file: CSS in `<style>`, then one inline `<script>` wrapped in a `{ … }` block. Code is dense and minified-style (single-letter helpers `$`, `$$`, `esc`, `LS`). Global state lives in `S`.

- **Two modes, picked from the URL.** `MODE = 'signer'` when `?s=<deploymentId>&d=<docId>&t=<token>` are all present. The short form `?p=<docId 8 hex><token>` is expanded at startup with the fixed documents deployment `DEF_DEP`; `signLink()` builds the short form when the owner's server is `DEF_DEP`. Otherwise it is `'owner'`. Signer mode hides `.own` elements, calls the server's `/exec` URL built from `s` with no owner key, and only uses `getDoc`/`submitSigned`. Signing links are built by `signLink()`.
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

## Backend (`apps-script/Code.js`)

- `doPost` dispatches through the `API` object map. A new server function must be added to `API` to be callable. Owner functions call `checkKey_(k)` first. The signer functions `getDoc` and `submitSigned` instead check the per-document `token`.
- Storage is all in Drive. The root folder is `Signit - מסמכים`, with subfolders for system data (`settings.json`, one `d_<id>.json` record per document) and per-document folders holding the PDFs. Folder IDs, `OWNER_KEY` and `ANTHROPIC_KEY` are Script Properties.
- `ask()` proxies to the Anthropic Messages API so the API key never reaches the client. The model is set in `const MODEL`. If the API returns 400, it retries without `output_config`.
- Deploy with clasp, like the car server. scriptId `1GwSFkTtURQEfqaQmJ-Md9JZDtICzA_otIQ2JDOHAuVew00ismVfgJDzK` (`apps-script/.clasp.json`), live deployment `AKfycbwBO2kp24K1sOg98LaOHV9lekwpoXeFnV4a8VW2C242ribgbuZwtgwy0kaxBW8qu-qz` (the user's documents app points at its `/exec`). First `clasp clone <scriptId>` into a temp folder and check the live code matches the last commit; then inside `apps-script/` run `clasp.cmd push` and `clasp.cmd deploy -i <deploymentId> -d "<what changed>"`, which keeps the `/exec` URL. The manifest has no explicit `oauthScopes` (Google infers them), matching the live project. First-time setup is to run `setup()`, which logs the owner key, then deploy as a Web app (Execute as: Me, access: Anyone).
