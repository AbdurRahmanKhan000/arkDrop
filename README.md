# arkDrop

**Send files to any of your drives in one click.**

arkDrop is a small Windows app that connects your Google Drive and OneDrive
accounts — personal, university, work, family — and lets you send files from
your computer to the right drive and folder without opening a browser.

Part of the ARK Ecosystem. Current version: **0.1.1** (demo mode, see below).

## What it does

- **Send files** — drag files in, choose a drive and folder, press Send.
  No Chrome, no Drive website, no hunting for the upload button.
- **My drives** — all your accounts in one place, with friendly names and
  storage shown at a glance.
- **Activity** — upload progress with pause, resume, cancel, and retry.
  Large files upload in chunks, so a dropped connection resumes instead of
  starting over.
- **Organize** *(coming in version 2)* — describe how a drive should be
  tidied ("group my photos by month, give documents clear names"), review
  the plan, and approve it. Uses your own AI account key. Nothing is ever
  deleted or moved without your approval, and every change can be undone.

## Design

Native Windows look, like Microsoft's own apps: Segoe UI Variable,
NavigationView-style pane, Mica-like surfaces, one restrained accent colour,
and light, dark, and system themes. Plain, familiar language throughout —
made for everyone, not just technical people.

## Honest status: demo mode

Version 0.1.1 ships the complete interface with clearly labelled **demo
accounts** so the whole flow can be explored and judged. Real sign-in needs
the app to be registered with Google and Microsoft first; the public client
IDs then go in **Settings → Connecting real accounts**. The foundations are
already in place and unit tested:

- OAuth 2.0 with PKCE and a loopback redirect (sign-in happens in your
  browser; arkDrop never sees your password)
- Least-privilege scopes (`drive.file` for Google, `Files.ReadWrite` for
  Microsoft)
- Resumable chunked-upload planning for both providers
- Upload queue state machine with pause/resume/retry rules

There is **no arkDrop server**. Files go straight from your computer to your
drive, and account tokens belong in Windows Credential Manager.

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

## Roadmap

- **Version 1** — real Google Drive and OneDrive connections, one-click
  sending to any account/folder, Explorer right-click "Send with arkDrop",
  system-tray quick drop.
- **Version 2** — prompt-based organizing with your own AI key
  (ChatGPT, Claude, Gemini, OpenRouter), preview before applying, full undo.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
