# arkDrop

**Send files to any of your drives in one click.**

arkDrop is a small Windows app that connects your Google Drive accounts —
personal, university, work, family — and lets you send files from your
computer to the right drive and folder without opening a browser.
arkDrop is for Google Drive.

Part of the ARK Ecosystem. Current version: **0.5.3** (Google Drive only; first public release was 0.5.0, NSIS installer with in-app auto-update).

## What it does

- **Send files** — drag files in (or choose them), pick a Google account
  and folder, press Send. No Chrome, no Drive website, no hunting for
  the upload button.
- **Explorer right-click** — right-click any file or folder in Windows
  Explorer and choose **Send with arkDrop**; arkDrop opens with your
  selection ready (folders send everything inside them). On Windows 11
  it lives in the classic menu: right-click, then **Show more options**
  (or Shift+right-click). It is only a menu entry — nothing runs in the
  background, so it uses no processor time or memory until clicked.
- **My drives** — all your Google accounts in one place, with real
  storage usage, connect another account, or disconnect.
- **Activity** — real upload progress with live sending speed, plain
  time remaining ("about 2 min left"), a batch summary, and pause,
  resume, cancel, and retry. Up to five files send at the same time. Large files upload in chunks using Google's resumable protocol,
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
built in. In **production installer builds**, the matching desktop app
secret is embedded at compile time (injected by CI from a repository
secret — see "Installer and releases" below), so users simply install
arkDrop and sign in; there is no secret to paste and no JSON to import.
Developer builds embed nothing and fall back to a secret entered once in
**Settings → Google sign-in** (paste it, or import the JSON downloaded
from Google Cloud). Every account's refresh token is stored only in
**Windows Credential Manager** — never in files, settings, logs, or this
repository. Access tokens live in memory only.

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

The Google app is published (**In production**), so anyone can sign in
and sign-ins do not expire after 7 days. Google brand verification (the
arkDrop name and logo on the consent screen) is being completed; until
it is approved, Google may show a generic consent screen.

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

## Installer, releases and auto-update

The Windows installer is an NSIS setup file (per-user install, no admin
rights needed, WebView2 downloaded automatically if missing). It is
built by GitHub Actions on a Windows runner — see
[`.github/workflows/release.yml`](.github/workflows/release.yml).

arkDrop updates itself from GitHub Releases: a few seconds after it
starts it quietly checks
`https://github.com/AbdurRahmanKhan000/arkDrop/releases/latest/download/latest.json`.
If a newer version exists it shows a banner — nothing downloads or
installs until the user clicks **Update now**. The downloaded installer
is verified against the updater public key in
`src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) before it runs,
and accounts/settings are preserved across updates. **Settings →
Updates** also has a manual **Check for updates** button.

### One-time owner setup

1. **Google secret:** repository **Settings → Secrets and variables →
   Actions → New repository secret**, name
   `ARKDROP_GOOGLE_CLIENT_SECRET`, value = the Google desktop client
   secret. It lives only in GitHub's encrypted secret store; never
   committed, printed, or shared in chat.
2. **Updater signing key:** on your own PC, in a clone of this repo, run

   ```powershell
   npx tauri signer generate -w "$env:USERPROFILE\.tauri\arkdrop.key"
   ```

   This creates `arkdrop.key` (private — keep it safe, never commit or
   share it) and `arkdrop.key.pub` (public). Then:
   - Add repository secret `TAURI_SIGNING_PRIVATE_KEY` with the
     **contents** of `arkdrop.key` as the value. If you set a password
     during generation, also add `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
     with that password.
   - Paste the contents of `arkdrop.key.pub` into
     `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`, replacing
     the `REPLACE_WITH_ARKDROP_UPDATER_PUBLIC_KEY` placeholder. The
     public key is safe to commit — it only verifies updates. The
     workflow refuses to build while the placeholder is still there.

   If the private key is ever lost, existing installs can no longer be
   auto-updated (users would reinstall manually once with a build
   carrying a new public key). If it is ever exposed, generate a new
   key pair immediately and ship a manual-download release with the new
   public key.

### Building and releasing

1. **Test build:** **Actions → Build Windows installer → Run workflow**.
   Download the `arkDrop-windows-installer` artifact (setup `.exe`,
   its updater signature `.exe.sig`, and `latest.json`) and test on a
   real Windows PC.
2. **Release:** bump the version everywhere (`package.json`,
   `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `APP_VERSION`
   in `src/App.tsx`), push, then push a matching tag (for example
   `v0.5.0`). The workflow builds the signed installer, generates
   `latest.json`, and creates a **draft** GitHub Release with the
   setup `.exe` and `latest.json` attached. Review the draft, write
   the release notes, then press **Publish release**. Installed copies
   of arkDrop see the update from then on; the website Download button
   points at the latest published release.
3. **Proving the update flow:** install the published version, then
   release the next patch (for example `v0.5.1`) and confirm the older
   install offers, downloads, installs and restarts into it.

Until code signing is in place, Windows SmartScreen may warn on first
run — choose **More info → Run anyway**.

## Website and privacy

- Website: https://abdurrahmankhan000.github.io/arkDrop/
- Privacy policy: https://abdurrahmankhan000.github.io/arkDrop/privacy.html
- Terms of use: https://abdurrahmankhan000.github.io/arkDrop/terms.html

The site source lives in [`docs/`](docs/) and is published with GitHub Pages.

## Roadmap

- **Version 1** — real Google Drive connections (0.2.0), existing
  folders via Google Picker (0.3.0),
  Explorer right-click "Send with arkDrop" (0.5.3), system-tray quick
  drop, and code signing. (Proper NSIS installer: 0.4.0; in-app
  auto-update: 0.5.0.)
- **Version 2** — prompt-based organizing with your own AI key
  (ChatGPT, Claude, Gemini, OpenRouter), preview before applying, full undo.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
