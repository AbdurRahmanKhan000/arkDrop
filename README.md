<div align="center">

<img src="docs/logo.svg" alt="arkDrop logo" width="96" height="96">

# arkDrop

**Send files to your Google Drive in one click — without opening Drive in a browser.**

[![Latest release](https://img.shields.io/github/v/release/AbdurRahmanKhan000/arkDrop)](https://github.com/AbdurRahmanKhan000/arkDrop/releases/latest)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D4.svg)](#download-and-install)

[Website](https://abdurrahmankhan000.github.io/arkDrop/) ·
[Download](https://abdurrahmankhan000.github.io/arkDrop/) ·
[Releases](https://github.com/AbdurRahmanKhan000/arkDrop/releases) ·
[Privacy policy](https://abdurrahmankhan000.github.io/arkDrop/privacy.html) ·
[Report an issue](https://github.com/AbdurRahmanKhan000/arkDrop/issues)

</div>

arkDrop is a small Windows desktop app for people who use more than one
Google account — personal, university, work, family. Connect your
accounts once, then send any file from your PC to the right account and
folder in one click. No browser, no Drive website, no sync folders.

Current version: **0.5.3**. arkDrop works with **Google Drive only**.

Screenshots are on the [website](https://abdurrahmankhan000.github.io/arkDrop/#screenshots).

## Features

- **Multiple Google accounts** — connect as many Google Drive accounts
  as you need and switch between them in one window, with a real
  storage meter for each account.
- **One-click sending** — drag files in (or choose them), pick the
  account and folder, press **Send**.
- **Explorer right-click** — right-click any file or folder in Windows
  Explorer and choose **Send with arkDrop**; the app opens with your
  selection ready. Folders send everything inside them. On Windows 11
  the entry is in the classic menu: right-click, then **Show more
  options** (or Shift+right-click). It is only a menu entry — nothing
  runs in the background, so it uses no processor time or memory until
  clicked.
- **Your folders, your choice** — create a new Drive folder from inside
  arkDrop, or add an existing folder through Google's own folder
  picker. Added folders stay in the list per account and can be
  removed from arkDrop at any time; the folder itself is never touched.
- **Nothing overwritten** — if a file with the same name is already in
  the destination folder, arkDrop warns you before sending. Sending
  keeps both files.
- **Clear progress** — up to five files send at the same time, each
  with live speed and plain time remaining ("about 2 min left"), plus
  a batch summary. Pause, resume, cancel, and retry are included.
  Large files upload in chunks using Google's resumable protocol, so
  a dropped connection continues where it stopped instead of starting
  over.
- **Automatic updates** — arkDrop checks quietly after it starts and
  shows a banner when a new version is available. Nothing downloads or
  installs until you choose **Update now**; your accounts and settings
  are preserved.
- **Native Windows design** — a familiar Microsoft-style layout with
  light, dark, and system themes, and plain language throughout.
- **About page** — developer introduction and links, inside the app
  under **Settings → About**.

## Download and install

Download the latest installer from the
[website](https://abdurrahmankhan000.github.io/arkDrop/) — the
Download button starts the installer directly — or from
[GitHub Releases](https://github.com/AbdurRahmanKhan000/arkDrop/releases/latest).

Run `arkDrop_<version>_x64-setup.exe`. The installer is per-user, so no
admin rights are needed, and it fetches the WebView2 runtime
automatically if your PC does not have it.

> **SmartScreen note:** the installer is not code-signed yet, so
> Windows may show "Windows protected your PC" on first run. Choose
> **More info → Run anyway**. Updates delivered inside the app are
> signature-verified before they install.

## How it works

1. **Connect an account.** Sign-in happens on Google's own page in your
   browser. arkDrop never sees your password.
2. **Choose where files go.** Pick the account, then a folder arkDrop
   created or an existing folder you added.
3. **Send.** Drag files in, or right-click them in Explorer and choose
   **Send with arkDrop**. Watch progress in Activity until every file
   shows **Sent**.

There is no arkDrop server. Files go straight from your PC to Google.

## Privacy

- arkDrop requests only Google's non-sensitive `drive.file` permission
  (plus basic profile and email, used to label your accounts). That
  means it can see and manage **only files and folders it created
  itself, plus existing folders you explicitly add** — never your
  whole Drive.
- Sign-in uses OAuth 2.0 with PKCE and a loopback redirect, on
  Google's own page.
- Refresh tokens are stored only in **Windows Credential Manager** —
  never in files, settings, logs, or this repository. Access tokens
  live in memory only.
- The Google app is published (**In production**), so anyone can sign
  in. Google brand verification is under review; until it is approved,
  the sign-in screen may show a generic name instead of the arkDrop
  logo. Sign-in itself works normally.

Full details: [privacy policy](https://abdurrahmankhan000.github.io/arkDrop/privacy.html)
· [terms of use](https://abdurrahmankhan000.github.io/arkDrop/terms.html)

## Development

arkDrop is built with [Tauri 2](https://tauri.app/) (Rust core),
React, TypeScript, and Vite.

You need Node.js 20+, Rust (stable), and — on Windows — the WebView2
runtime (already included with Windows 11).

```bash
npm install
npm test              # interface logic tests
npm run build         # type-check + build the interface
npm run tauri dev     # run the desktop app
npm run tauri build   # build the Windows installer (.exe)
```

Rust core tests:

```bash
cd src-tauri && cargo test
```

App icons are generated from `public/logo.svg` during the release
build; for a local installer build, generate them first with
`npx tauri icon public/logo.svg -o src-tauri/icons`.

> **Production exe warning:** build the release exe with
> `npm run tauri build`, or with Cargo's default features enabled
> (`custom-protocol`, see `src-tauri/Cargo.toml`) after
> `npm run build`. The `custom-protocol` feature embeds the interface
> from `dist/` into the exe. A development binary without it tries to
> load `http://localhost:1420` and shows "localhost refused to
> connect" on any computer without the dev server. (That exact mistake
> shipped in 0.1.0 and was fixed in 0.1.1.)

### Google sign-in in development builds

The public Google app ID is built in. Production installer builds
embed the matching desktop app secret at compile time, injected by CI
from the `ARKDROP_GOOGLE_CLIENT_SECRET` GitHub Actions secret, so
users simply install arkDrop and sign in — there is nothing to paste
and no JSON to import.

Developer builds embed nothing. To sign in from a dev build, enter the
secret once in **Settings → Google sign-in** (paste it, or import the
JSON downloaded from Google Cloud). Secrets are never committed to
this repository.

## Releases

Releases are built by GitHub Actions on a Windows runner — see
[`.github/workflows/release.yml`](.github/workflows/release.yml).
The workflow needs three repository secrets (names only; values live
in GitHub's encrypted secret store):

- `ARKDROP_GOOGLE_CLIENT_SECRET` — Google desktop client secret,
  embedded at compile time.
- `TAURI_SIGNING_PRIVATE_KEY` — updater signing key. If it is lost,
  existing installs can no longer auto-update; if it is exposed,
  generate a new key pair and ship a manual-download release.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — its password, if one was set.

To release: bump the version everywhere (`package.json`,
`src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `APP_VERSION` in
`src/App.tsx`), push, then push a matching tag such as `v0.5.3`. The
workflow runs the tests, builds the NSIS installer, signs it for
auto-update, generates `latest.json`, and creates a **draft** GitHub
Release with the setup `.exe` and `latest.json` attached. Review the
draft, write the release notes, then publish. Installed copies see the
update from then on, and the website Download button resolves to the
latest published release automatically.

A test build without a release: **Actions → Build Windows installer →
Run workflow**, then download the `arkDrop-windows-installer` artifact.

## Roadmap

- **Organize (version 2)** — describe how a drive should be tidied
  ("group my photos by month, give documents clear names"), preview
  the plan, and approve it before anything changes. It will use your
  own AI account key (for example ChatGPT or Claude) — no model runs
  on your PC and there is no arkDrop server. Nothing is deleted
  automatically, and every change can be undone.
- Code signing, so the SmartScreen warning goes away.
- Smaller improvements based on user feedback, such as persistent
  Activity history and nested folder creation.

arkDrop is Google Drive only. OneDrive support is not planned at this
time.

## Contributing

Bug reports and ideas are welcome in
[GitHub Issues](https://github.com/AbdurRahmanKhan000/arkDrop/issues).
If you send a pull request, please keep changes focused, run
`npm test` and `npm run build` first, and never commit secrets,
tokens, or personal screenshots.

## Licence

[Apache-2.0](LICENSE).

## Author

**Abdur Rahman Khan** — developer in Peshawar, Pakistan, and a Software
Engineering student at the University of Engineering and Technology
Peshawar. arkDrop is part of the **ARK Ecosystem**, a set of small,
practical tools built in the open.

- Website: https://abdurrahmankhan000.github.io/arkDrop/
- GitHub: https://github.com/AbdurRahmanKhan000
- LinkedIn: https://www.linkedin.com/in/abdur-rahman-khan-a51ba33ab/
- Portfolio: https://portfolio-arkmfk.vercel.app/
