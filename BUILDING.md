# Building Tomo

Tomo does not ship the AI engine. On first start it downloads [Hermes Agent](https://github.com/NousResearch/hermes-agent)
at the commit pinned in `scripts/hermes-pin.env`, checks the archive's SHA-256, and installs it into Tomo's data folder
with the [uv](https://docs.astral.sh/uv/) that ships with the app (`scripts/uv-pin.json`, hash-checked when building;
`uv sync --frozen` checks every dependency against Hermes' `uv.lock`). An app update keeps the installed engine unless
the pin changes. Installers are therefore small and the same for every Hermes-unchanged release.

Hermes' browser runtime (agent-browser) is installed by Tomo itself from the package pinned in `scripts/hermes-pin.env`
(the same one Hermes' `pm/lock.json` pins), because Hermes' package manager would add its own ~170 MB Chromium; Tomo
drives the installed Chrome or Edge instead (`src/main/engine/agent-browser.ts`).

Faster first start: a **complete engine bundle** per platform (source, uv's package cache, the Python download,
agent-browser and, on Windows, Git) on Tomo's mirror, pinned by SHA-256 in `src/main/engine/bundles.json`. The app
downloads that one file and installs offline; without a pinned bundle, or when anything fails, it installs online as
above.

## Common steps

Requirements: Node.js 22+, Git (on Windows: Git for Windows; the shell scripts run in Git Bash, or use the `.cmd`
twins below in cmd).

```sh
source scripts/dev-env.sh         # project-local caches (Git Bash on Windows)
npm install
npm run dev                       # the app installs the AI engine into .dev/tomo-data/engine itself, as an installed app does
npm test && npm run typecheck && npm run lint
```

Development handles the engine exactly like an installed app (`src/main/engine/installer.ts`): the first start
installs it (from the mirror's bundle) with progress in the window, a pin change shows the update screen, a new engine
that does not start is rolled back. The only difference is the place of the data folder. `.dev/` holds:

- `tomo-data/`: development's data folder, laid out exactly like an installed app's (`%LOCALAPPDATA%\Tomo`,
  `~/Library/Application Support/Tomo`): `engine/`, `hermes/` (with `tools/`), `cache/`, `browser-profile/`,
  `settings.json`, `secrets.bin`, `logs/`;
- `cache/`: caches of the build tools (Electron, electron-builder, npm, uv) and the plugin tests' Python;
- `test-venv/`: the plugin tests' environment (`npm run test:py` creates it).
`npm run dev` fetches Tomo's uv into `build/uv` first when it is missing. The integration tests use the same engine
(`test/setup/engine.ts` installs or updates it before they run); `npm run test:unit` needs none.

npm 12 and later skip dependency install scripts by default, so Electron's binary is not downloaded. Run
`node node_modules/electron/install.js` once after `npm install` (or `npm ci`).

Windows without Git Bash (cmd): the same steps with the `.cmd` scripts.

```bat
npm ci
node node_modules\electron\install.js
scripts\dev.cmd                 &rem the .dev\ environment, then npm run dev
```

`call scripts\dev-env.cmd` sets the environment in the current cmd window (like `source scripts/dev-env.sh`).

Downloads go to Tomo's mirror first (`https://tomo.gakuen.ac/downloads`: app updates, the Hermes archive, tomo-packs
`main`; the same files as on GitHub) and to GitHub when the mirror is unreachable or lacks a file
(`src/main/net/sources.ts`; `TOMO_MIRROR_URL` points elsewhere, an empty value skips the mirror). Checks never depend
on the mirror: pinned SHA-256 for Hermes, `pack.lock` for packs, `sha512` in `latest*.yml` for app updates.

School packs are not part of the app and Tomo never reads them from a local folder, in development either: the
pack choice reads tomo-packs `main` (through the mirror), downloads the chosen pack and updates it from `main` later
(`src/main/pack/remote.ts`: catalog `lock_sha256`, every file checked against `pack.lock`). To try a pack change in
Tomo, merge it into `main` (and sync the mirror), or — maintainers — upload the working tree to the mirror's
`packs/indev` and start Tomo with `npm run dev:indev` (Windows cmd: `scripts\dev-indev.cmd`; any build:
`TOMO_PACKS_CHANNEL=indev`). That channel exists only on the mirror; there is no GitHub fallback for it. e2e tests serve fixture packs from a local stand-in mirror
(`test/helpers/pack-mirror.mjs`, `TOMO_MIRROR_URL`).

## GakuenAI

GakuenAI is offered first in the key sheet; its URL is `GAKUEN_URL` in `src/main/setup/providers.ts`
(`https://ai.gakuen.ac/v1`, OpenAI Responses protocol). `GAKUEN_URL` in the environment points Tomo elsewhere (the e2e
tests use it for the stub model). A key is still needed: the student enters it.

## macOS

```sh
npm run dist:mac                  # → release/Tomo-<version>-arm64.dmg (unsigned)
test/e2e/install-dmg.sh           # installs into a temporary folder and walks first run to a first answer
```

Signed builds: set `mac.identity` to your Developer ID Application certificate, `mac.hardenedRuntime: true` and the
notarisation options of electron-builder on the release machine (not in this repository); sign with a secure
timestamp so the app keeps opening after the certificate expires, then notarise and staple.

## Windows

On a Windows 10/11 x64 PC, in Git Bash (uv can be a single `uv.exe` on PATH; `core.autocrlf` may stay on — the
shell scripts are checked out with LF through `.gitattributes`):

```sh
npm run dist:win                  # → release/Tomo-Setup-<version>.exe (unsigned, per-user install) + release/win-unpacked
TOMO_E2E_APP="$(cygpath -w "$PWD/release/win-unpacked/Tomo.exe")" TOMO_E2E_PACK=shonan-it node test/e2e/first-run.mjs
# nothing outlives Tomo: quit and hard kill with the browser and a background command running (needs network)
TOMO_E2E_APP="$(cygpath -w "$PWD/release/win-unpacked/Tomo.exe")" TOMO_E2E_PACK=shonan-it node test/e2e/quit.mjs
```

Then check on that PC:

1. The installer runs without administrator rights and Tomo starts.
2. First run reaches "Tomo is ready" (Microsoft Edge is found; the engine starts).
3. A question gets an answer; Settings → About shows the engine as ready.
4. The terminal tool works (Hermes needs Git Bash; if it reports "No shell found", install Git for Windows).

Unsigned installers show a SmartScreen warning; sign with your code-signing certificate on the release machine.

### Portable build

```sh
npm run dist:win:portable          # → release/Tomo-Portable-<version>.zip (after the installer build)
```

The zip holds `Tomo-Portable-<version>/Tomo.exe` (a small launcher, `build-resources/portable/launcher.cs`, compiled
with the C# compiler that ships with Windows), `App/` (the app with `portable.json`) and `Data/`. The app keeps all of
its data in `Data/` and protects the secret store with a password the student sets on first start (no DPAPI, since
the folder moves between computers). Portable builds do not update themselves: Tomo reports a newer release and the
student replaces `App/`. `node test/e2e/portable.mjs` checks the password flow (simulated with `TOMO_PORTABLE_ROOT`
on any OS).

### Uninstalling

The uninstaller asks once whether to delete the student's data in `%LOCALAPPDATA%\Tomo` (default: keep it); updates
and silent uninstalls (`/S`) never delete it (`build-resources/installer.nsh`).

## Releases and automatic updates

Pushing a version tag builds Tomo in GitHub Actions (`.github/workflows/release.yml`, macOS arm64 + Windows x64) and
uploads the installers and the update feeds (`latest-mac.yml`, `latest.yml`) to a **draft** release. Publishing the
draft ships the update: installed apps check at start and every 6 hours, download in the background and install when
Tomo quits (Settings → About shows the state and offers "Restart now"). macOS applies updates only to signed apps.

### Repository secrets (Settings → Secrets and variables → Actions)

| Secret | Value |
|---|---|
| `MAC_CERT_P12_BASE64` | your *Developer ID Application* certificate **with its private key**, exported from Keychain Access as `.p12`, then `base64 -i cert.p12 \| pbcopy` |
| `MAC_CERT_PASSWORD` | the password you set when exporting the `.p12` |
| `APPLE_ID` | the Apple Account e-mail of the developer team |
| `APPLE_APP_SPECIFIC_PASSWORD` | an app-specific password from account.apple.com → Sign-In and Security |
| `APPLE_TEAM_ID` | your 10-character Team ID (developer.apple.com → Membership) |

Without the macOS secrets the workflow still builds, unsigned (no automatic updates on macOS). The certificate is
given to the macOS job only. Windows builds are always unsigned (SmartScreen warns once); updates work regardless.

### Making a release

```sh
npm version 0.1.1 --no-git-tag-version   # updates package.json
git commit -am "chore: release 0.1.1"
git tag v0.1.1 && git push && git push origin v0.1.1
```

Then open the draft release, check that it has the `.dmg`, `-mac.zip`, `latest-mac.yml`, `Tomo-Setup-<version>.exe`,
`latest.yml` and the `.blockmap` files, and press **Publish**. A new Hermes pin in the release is installed by the app's
engine step after the update.

After a Hermes pin change, build the engine bundles before the release, on each target (macOS arm64, Windows x64):

```sh
node scripts/fetch-uv.mjs && node scripts/make-engine-bundle.mjs --write   # → release/engine-bundle/<commit12>-<target>.tar.gz
```

Commit `src/main/engine/bundles.json` with both entries and upload exactly those files to the mirror's
`downloads/hermes/bundle/`. The opt-in test `TOMO_TEST_BUNDLE=<file> npx vitest run test/integration/engine-bundle.test.ts`
installs from a file (`TOMO_TEST_BUNDLE=mirror`: from the mirror with the pinned hash).

### Checking an update locally

`node test/e2e/update-check.mjs <installed app binary> <folder with a newer build>` serves the folder as an update feed
(e.g. built with `-c.extraMetadata.version=<higher> -c.directories.output=.dev/release-next`) and reports the states; delete `.dev/release-next` afterwards.
