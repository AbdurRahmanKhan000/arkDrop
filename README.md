# arkDrop

**Send files to any of your drives in one click.**

arkDrop is a small Windows app that connects your Google Drive accounts —
personal, university, work, family — and lets you send files from your
computer to the right drive and folder without opening a browser.
OneDrive support is coming in a later version.

Part of the ARK Ecosystem. Current version: **0.3.0**.

## What it does

- **Send files** — drag files in (or choose them), pick a Google account
  and folder, press Send. No Chrome, no Drive website, no hunting for
  the upload button.
- **My drives** — all your Google accounts in one place, with real
  storage usage, connect another account, or disconnect.
- **Activity** — real upload progress with pause, resume, cancel, and
  retry. Large files upload in chunks using Google's resumable protocol,
  so a dropped connection continues where it stopped.
- **Organize** *(coming in version 2)* — describe how a drive should be
  tidied ("group my photos by month, give documents clear names"), review
  the plan, and approve it. Uses your own AI account key. Nothing is ever
  deleted or moved without your approval, and every change can be undone.

## Design

Native Windows look, like Microsoft's own apps: Segoe UI Variable,
NavigationView-style pane, Mica-like surfaces, one restrained accent colour,
and light, dark, and system themes. Plain, familiar language throughout —
made for everyone, not just technical people.

## Google setup and privacy

arkDrop is registered with Google as a desktop app. Its public app ID is
built in; the matching **app secret is entered once by the owner** in
**Settings → Google app secret** (paste it, or import the JSON downloaded
from Google Cloud). The secret and every account's refresh token are
stored only in **Windows Credential Manager** — never in files, settings,
logs, or this repository. Access tokens live in memory only.

Sign-in happens on Google's own page in your browser (OAuth 2.0 with
PKCE and a loopback redirect); arkDrop never sees your password. There
is **no arkDrop server**: files go straight from your computer to Google.

arkDrop requests only Google's non-sensitive `drive.file` permission
(plus basic profile/email to label accounts). That means it can see and
manage **only folders and files it created itself, plus existing folders
you explicitly add** — never your whole Drive. This is deliberate: least
privilege, and no restricted-scope verification burden.

### Adding existing folders (Google Picker)

On the Send screen, **New folder** creates a fresh folder in Drive, and
**Add existing folder** opens Google Picker in your browser so you can
grant arkDrop access to a folder that already exists (for example a
semester folder). Added folders are marked "Existing", stay in the list
per account across restarts, and can be removed from arkDrop at any time
(the folder itself is never touched). Only the folder ID and name are
stored locally.

One-time setup for the app owner: in Google Cloud console, open
**APIs & Services → Library**, enable the **Google Picker API** in the
arkDrop project, and wait a minute before first use.

While the Google app is in **testing mode**, only listed test users can
sign in and sign-in lasts about **7 days**; arkDrop then asks you to
reconnect the account. Publishing the app (with Google brand
verification) removes that limit.

## Build from source

You need Node.js 20+, Rust (stable), and — on Windows — the WebView2 runtime
(already included with Windows 11).

```bash
npm install
python3 tools/generate-icons.py   # app icons (needs Pillow)
npm test                          # interface logic tests
npm run build                     # type-check + build the interface
npm run tauri dev                 # run the desktop app
npm run tauri build               # build the Windows installer (.exe)
```

> **Production exe warning:** always build the release exe with
> `npm run tauri build`, or with Cargo's default features enabled
> (`custom-protocol`, see `src-tauri/Cargo.toml`) after `npm run build`.
> The `custom-protocol` feature embeds the interface from `dist/` into the
> exe. A plain `cargo build` with default features disabled produces a
> *development* binary that tries to load `http://localhost:1420` and shows
> "localhost refused to connect" on any computer without the dev server.
> (That exact mistake shipped in 0.1.0 and was fixed in 0.1.1.)

Rust core tests:

```bash
cd src-tauri && cargo test
```

## Website and privacy

- Website: https://abdurrahmankhan000.github.io/arkDrop/
- Privacy policy: https://abdurrahmankhan000.github.io/arkDrop/privacy.html
- Terms of use: https://abdurrahmankhan000.github.io/arkDrop/terms.html

The site source lives in [`docs/`](docs/) and is published with GitHub Pages.

## Roadmap

- **Version 1** — real Google Drive connections (0.2.0), existing
  folders via Google Picker (0.3.0), OneDrive,
  Explorer right-click "Send with arkDrop", system-tray quick drop,
  proper installer and code signing.
- **Version 2** — prompt-based organizing with your own AI key
  (ChatGPT, Claude, Gemini, OpenRouter), preview before applying, full undo.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
