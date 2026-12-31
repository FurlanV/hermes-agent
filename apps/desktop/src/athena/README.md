# Athena branding (SickKids)

This folder turns the Hermes desktop app into **Athena**, made by SickKids, at
build time. It lives on the fork's Athena branch as a small diff kept inside
`apps/desktop`. No Python changes: the hermes runtime is unmodified.

`branding.json` is the one place to change names, ids, publisher and colours.

## Build

```sh
export PATH="$HOME/.nvm/versions/node/v26.13.0/bin:$PATH"   # Node >= 26, pnpm 12 via corepack
pnpm install --frozen-lockfile                              # once, at the repo root
apps/desktop/src/athena/scripts/build-mac-dev.sh            # ~3 min; prints release/mac-arm64/Athena.app
```

The build is unsigned (`CSC_IDENTITY_AUTO_DISCOVERY=false`, `--dir`, no
publish). Signing and notarization are planned separately (P09).

To run it against the pinned hermes, start it through the Athena launcher
(`athena/client/installer/macos/dev/athena-desktop.sh`), which sets
`HERMES_HOME` and `HERMES_DESKTOP_HERMES` and execs
`Athena.app/Contents/MacOS/Athena`. A Finder launch inherits neither; an app
that then finds no hermes says "Athena is not installed on this computer. Run
Athena Setup." and exits (R02 slice 04, below). `build-mac-dev.sh --launch`
does both steps when `ATHENA_REPO` (or `ATHENA_DESKTOP_LAUNCHER`) is set.

## Windows build

`.github/workflows/athena-desktop-windows.yml` ("Athena Desktop Windows build")
builds the Athena variant for Windows x64 on a GitHub-hosted `windows-2025`
runner. It runs on a push to `feature/friends-build` or `release/**` that
touches `apps/desktop/**` or the workflow, and on dispatch once the file is on
`main`. It is unsigned and reads no secret. It is not an MSIX, which needs a
trusted signing certificate (P09).

1. `scripts/athena-copies.mjs --check`: the bundled athena copies equal
   `athena-copies.json` (below).
2. `pnpm run build`, then `pnpm run builder --dir --publish never --win --x64`
   with `HERMES_DESKTOP_VARIANT=athena`.
3. The folder holds `Athena.exe` (no `Hermes.exe` or `electron.exe`) whose
   version info says ProductName `Athena` and CompanyName `SickKids`.
   `scripts/check-packed-app.mjs` then checks that its icon is `assets/icon.ico`
   image for image (and that file is not the stock Hermes icon), that the
   install stamp says `brand: athena`, and that the built bundles carry the
   bundled trusted keys and catalog.
4. It uploads one file, `Athena-<version>-win-x64.zip`. `<version>` is the
   dispatch input, else `<desktop package version>-<short commit>`. The zip
   holds one top folder, `Athena/`, with `Athena/Athena.exe`; the installer
   extracts it to `%LOCALAPPDATA%\Athena\app\Athena\`. The run summary lists
   its sha256.

`check-packed-app.mjs` also takes a macOS app (without the exe checks):
`node apps/desktop/src/athena/scripts/check-packed-app.mjs apps/desktop/release/mac-arm64/Athena.app`.

## Linux build

`.github/workflows/athena-desktop-linux.yml` ("Athena Desktop Linux build")
builds the Athena variant for Linux x64 on a GitHub-hosted `ubuntu-22.04`
runner. It runs on a push to `feature/straightforward-install` or `release/**`
that touches `apps/desktop/**` or the workflow, and on dispatch once the file is
on `main`. It is unsigned and reads no secret. It is not an AppImage, which
needs FUSE that WSL and HPC nodes often lack.

1. `scripts/athena-copies.mjs --check`, as in the Windows build.
2. `pnpm run build`, then `pnpm run builder --dir --publish never --linux --x64`
   with `HERMES_DESKTOP_VARIANT=athena`. It must run on Linux: node-pty has no
   Linux prebuild and the packaging scripts refuse another OS's target.
3. `scripts/check-packed-app.mjs apps/desktop/release/linux-unpacked`: the
   folder holds an executable `Athena` (no `Hermes`, `hermes` or `electron`),
   the packed `package.json` says name and productName `Athena` and desktopName
   `ca.sickkids.athena`, `resources/icon.ico` and the window icon
   (`resources/app.asar.unpacked/dist/apple-touch-icon.png`) are the Athena
   ones, the install stamp says `brand: athena`, and the built bundles carry the
   bundled trusted keys and catalog. An ELF binary has no version strings or
   icon, so these stand in for the Windows exe checks.
4. node-pty's `pty.node` is in the folder, and no binary in it needs a glibc
   newer than 2.35 (Ubuntu 22.04).
5. It uploads one file, `Athena-<version>-linux-x64.tar.gz`, with `<version>`
   as in the Windows build. The tar holds one top folder, `Athena/`, with the
   binary at `Athena/Athena`. The run summary lists its sha256, the glibc it
   needs and the shared libraries the binary links.

`Athena/chrome-sandbox` is not setuid in a tar a user extracts. Where the kernel
refuses unprivileged user namespaces, the app starts only with `--no-sandbox`
on its command line (`electron/linux-sandbox-relaunch.ts`).

## Bundled athena copies

The build bundles four athena files: the catalog (`catalog/catalog.json`), the
trusted keys and the default client config (both in
`electron/athena/bundled-config-data.ts`), and the feature registry export
(`electron/athena/features.json`). athena is private and this fork is public,
so CI here cannot read athena. `athena-copies.json` is athena's side instead:
for each file, its athena path, the fork copy, and the sha256 of the athena
file. The two copies embedded in TypeScript also carry `json_sha256`, the
sha256 of their canonical JSON: keys sorted, no whitespace, UTF-8 (Python:
`json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False)`).

```sh
node apps/desktop/src/athena/scripts/athena-copies.mjs --check                 # fork copies vs the manifest
node apps/desktop/src/athena/scripts/athena-copies.mjs --check --athena ../athena  # and athena's files
node apps/desktop/src/athena/scripts/athena-copies.mjs --write --athena ../athena  # after copying new athena files
```

After a new catalog, key, default config or feature export lands in athena,
copy it here, run `--write` and commit both. athena's CI checks its own files
against the same manifest (read from the fork commit `hermes.lock` pins), so a
copy that drifts on either side fails a check. `athena-copies.test.ts` runs
both scripts.

## Icons

`assets/source/sickkids-logo.svg` is a byte copy of
`athena/shared/logo/The_Hospital_for_Sick_Children_Logo.svg` (the athena
repo is the source of truth; `branding.json` pins its sha256 as `logoSha256`).
The logo is a wordmark with no separable emblem, so the square mark is the
full wordmark on a rounded tile on the macOS icon grid:

- `assets/source/athena-mark.svg`: white tile, logo colours (the app icon);
- `assets/source/athena-mark-dark.svg`: Athena dark tile, wordmark reversed to white.

The mark is pending sign-off from SickKids communications.

```sh
apps/desktop/src/athena/scripts/make-icons.sh          # rewrite every icon file
apps/desktop/src/athena/scripts/make-icons.sh --check  # fail if any icon is stale
```

It renders with `rsvg-convert`, packs `.icns` with `iconutil` and `.ico`
with a few lines of Python, and writes over the upstream paths
(`assets/icon.*`, `assets/icon-dark.*`, `assets/icon-mac.png`, the
`assets/icon.icon` layers and `public/apple-touch-icon.png`). Output is
byte-for-byte repeatable. The Icon Composer package keeps the upstream
`icon.json`; electron-builder compiles it only with `actool` from Xcode 26,
otherwise it packs `icon.icns` alone (which `after-pack.mjs` restores anyway).
The Windows MSIX tiles in `assets/appx/` stay stock (the Windows build is an
unpacked zip, not an MSIX).

## Colours and splash

- `theme.ts` is the `athena` skin, built from `branding.colors` (neutrals are
  mixed from foreground into background). It is the default skin
  (`DEFAULT_SKIN_NAME`), so a fresh profile paints Athena; other skins stay
  pickable in Settings. Its typography sets `fontUrl: ''` so the Nous skin's
  Google Fonts stylesheet underneath is never fetched.
- `index.html` pre-paints the Athena background (`#ffffff` / `#0b1f33` until
  the first theme apply stores the real one), sets `theme-color` and the page
  title, so the first window shows no white flash.
- `brand-plugin.tsx` (bundled through `src/plugins/athena-brand/plugin.tsx`)
  contributes `splash.tsx` to `chat.empty` with the lowest order, so cards
  other plugins add to that area, such as the Athena sign-in card, render
  below it. The thread shows the `chat.empty` slot on a fresh draft too, in
  place of core's intro and its wing; the Intro Splash toggle in Settings
  still turns it off. A stock build keeps core's, and the plugin adds nothing.
- `boot-mark.ts` draws the wordmark and the name on the page shown when the
  window cannot load (`src/lib/boot-failure.ts`), where a stock build has the
  wing. Everything in it is inline: the app's files may be what failed.

## SickKids instead of Nous Research

`nous-inventory.md` lists every Nous mention in `apps/desktop` with its kind
and action (replace / hide / keep, D05's rules), generated from the upstream
base by `scripts/nous-inventory.mjs`:

```sh
node apps/desktop/src/athena/scripts/nous-inventory.mjs          # regenerate
node apps/desktop/src/athena/scripts/nous-inventory.mjs --check  # stale? unclassified? replace left?
```

- **Replace**: maker / publisher / ids now read `branding.json` (About panel
  copyright through the identity, `package.json` author and copyright, MSIX
  publisher, Linux maintainer, Windows exe metadata). Docs and support links on
  the demo path point at `supportUrl` through `strings.ts`.
- **Hide**: Nous-hosted services are never renamed. `strings.ts`
  (`hideNousServices`) filters the Nous Portal provider at its choke points:
  `sortProviders` (every OAuth provider list, onboarding and Settings), the
  onboarding key form's featured row, and the Settings key groups. Free-tier,
  billing and cloud surfaces only appear with a Nous account, which the Athena
  profile never enables (`nous.guest: false`). Rows marked `p10` are off the
  demo path and not patched yet.
- **Keep**: MIT licence and copyright credits, comments, identifiers, tests,
  developer docs, and the stock-variant fallback literals.

## What the `athena` variant changes

`HERMES_DESKTOP_VARIANT=athena` selects a bootstrap-shaped build (no bundled
payload) with:

| Value                           | Athena                                      | Stock                     |
| ------------------------------- | ------------------------------------------- | ------------------------- |
| app / bundle id                 | `ca.sickkids.athena`                        | `com.nousresearch.hermes` |
| display / executable name       | `Athena`                                    | `Hermes`                  |
| userData                        | `~/Library/Application Support/Athena`      | `…/Hermes`                |
| update feed                     | none (`channel: null`, no `app-update.yml`) | GitHub / R2               |
| install stamp `updateMechanism` | `external` (MDM owns updates)               | `self`                    |
| MSIX publisher display name     | `SickKids`                                  | `Nous Research`           |

`artifactNamePascal` is `SickKidsAthena`, deliberately different from
`appNamePascal` (`Athena`). That difference is how the runtime
(`electron/product-identity.ts`) decides to pin its own userData and app
name, and how the builder sets `productName` before `main.ts` runs. The
`hermes://` protocol scheme and the `hermes` CLI name stay.

The MSIX publisher subject (`msixPublisher`) and `supportUrl` are staged
placeholders until the SickKids code-signing certificate and help page exist.

## Upstream files touched

Keep the diff to these, plus this folder (D05 › Upstream files touched).

| File                                                                                                                           | Change                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `product-identity.cjs`                                                                                                         | `athena` variant read from `branding.json`                                                                                                                                                                        |
| `scripts/write-build-stamp.mjs`                                                                                                | `athena` → `updateMechanism: 'external'`, payload `bootstrap`, stamp field `brand: 'athena'`                                                                                                                      |
| `scripts/bundle-electron-main.mjs`                                                                                             | Re-derive the `athena` identity from the stamp's `brand` (the stamp payload stays `bootstrap`). Not in D05's original list; needed so the baked runtime identity is Athena, not Hermes                            |
| `electron-builder.config.cjs`                                                                                                  | MSIX publisher from `branding.json`                                                                                                                                                                               |
| `assets/icon.{icns,ico,png}`, `assets/icon-dark.{icns,ico,png}`, `assets/icon-mac.png`, `assets/icon.icon/Assets/*.png`        | Binary replace by `make-icons.sh`                                                                                                                                                                                 |
| `public/apple-touch-icon.png`                                                                                                  | Binary replace by `make-icons.sh`                                                                                                                                                                                 |
| `electron/main.ts`                                                                                                             | The four main-window `title: 'Hermes'` literals → `APP_NAME`; the Windows AUMID fallback → the identity `appId`                                                                                                   |
| `electron/challenge-window.ts`                                                                                                 | Window title from the identity display name. Not in D05's list; it was the last `'Hermes'` window-title literal in the main process                                                                               |
| `index.html`                                                                                                                   | Title, `theme-color`, pre-paint fallback colours                                                                                                                                                                  |
| `src/themes/presets.ts`                                                                                                        | Register the `athena` skin; `DEFAULT_SKIN_NAME = 'athena'`                                                                                                                                                        |
| `src/themes/{backend-sync,classic-skin,persist-accent}.test.*`                                                                 | Read the default skin from `DEFAULT_SKIN_NAME` instead of hard-coding `'nous'`                                                                                                                                    |
| `src/components/assistant-ui/thread/index.tsx`                                                                                 | Fresh draft shows the `chat.empty` slot (the Athena splash) instead of core's intro, in the Athena build only. Not in D05's list: `chat.empty` only mounts for existing sessions, so the splash could not reach the launch screen otherwise |
| `src/plugins/athena-brand/plugin.tsx`                                                                                          | New: one-line re-export that joins the bundled-plugin glob                                                                                                                                                        |
| `product-identity.d.cts`                                                                                                       | Optional `copyright` field (Athena variant only)                                                                                                                                                                  |
| `package.json`                                                                                                                 | `author: "SickKids"`, `copyright` crediting Hermes Agent (MIT)                                                                                                                                                    |
| `electron-builder.config.cjs`                                                                                                  | Athena `copyright` and Linux maintainer from `branding.json`                                                                                                                                                      |
| `electron/main.ts`                                                                                                             | About panel copyright from the identity (two places)                                                                                                                                                              |
| `scripts/set-exe-identity.mjs`                                                                                                 | Windows exe name, company and copyright from `branding.json` for the Athena variant                                                                                                                               |
| `src/components/onboarding/providers.tsx`                                                                                      | `sortProviders` drops hidden (Nous) providers: the choke point for every OAuth provider list                                                                                                                      |
| `src/components/onboarding/index.tsx`                                                                                          | No featured Nous row on the key form; custom-endpoint docs link → `supportUrl`                                                                                                                                    |
| `src/app/settings/constants.ts`                                                                                                | Hidden provider key groups filtered (Nous Portal)                                                                                                                                                                 |
| `src/lib/docs.ts`, `src/lib/error-surface.ts`, `src/app/chat/sidebar/section-states.tsx`, `src/components/version-details.tsx` | Docs / support / commit links → `supportUrl`                                                                                                                                                                      |

## Managed client (F02)

The managed client (F02) narrows what Settings, the pickers and the backend
calls offer, per role, from an admin-signed client config. Its code lives in
`src/athena/managed/` (renderer) and `electron/athena/` (main), with small
hooks into upstream files. Every hook is a no-op until a later slice installs
a real filter.

- `managed/features.ts`: the feature filter (`$featureFilter`, allow-all by
  default). `setFeatureFilter` installs one; `useFeatureFilter` subscribes.
- `managed/settings-entries.ts`: the stable entry ids every Settings list is
  filtered by, and one helper per list. Ids: `settings:<view>` for a page
  (`?tab=`), `settings:<view>/<page>` for a subpage or sub-view
  (`?page=`, `?pview=`, `?kview=`, `?bview=`), `config-field:<key>` for a
  config field, and the search rows' own ids (`setting:<view>.<kebab>`,
  `credential:<KEY>`, `plugin:desktop:<id>`, `plugin:agent:<key>`). A denied
  page takes its children, fields and search rows with it.
- Seams that refuse, not just hide (allow-all today):
  - REST, IPC and deep links in main: `electron/athena/policy-seams.ts`
    (`setMainPolicySeams`). A refused REST call resolves a sentinel that
    preload rethrows as `refused_by_policy: rest <METHOD> <path>`; a refused IPC
    channel is never registered (`GUARDED_IPC_CHANNELS`: plugin install,
    Hermes Cloud, updates; web access is REST only); a refused deep link is
    dropped with a log line.
  - JSON-RPC in the renderer: `managed/rpc-seam.ts` (`setRpcPolicy`), asked
    first by `HermesGateway.request`, so desktop plugins' `host.request` and
    `requestProfile` pass it too. The renderer dials the gateway's `/api/ws`
    itself; main only mints the one-use ticket, so main never sees JSON-RPC.
  - `managed/policy-refusal.ts`: `PolicyRefusedError` (`code`, `kind`,
    `target`); `PolicyRefusedError.from(error)` reads a bridged REST refusal.
- `managed/models.ts`: the one model-options selector. Every picker (composer
  menu, picker dialog, Edit Models, the Settings model selects) lists
  `modelPickerProviders(catalog, customModels)` (catalog plus remembered custom
  ids) and offers `modelPickerCustomCandidate` as its typed-id row;
  `/model <id>` asks `isModelSelectable`. The policy (`setModelPolicy`:
  `selectable` per model, `customIds` on/off, optional `rows`) allows
  everything without a client config. `allowsCustomModelIds` gates the
  "Add custom model…" / "Custom model…" entries.
  `model-selector-scope.test.ts` fails if a UI file merges custom ids itself.
- The role's models (slice 20): `managed/model-policy.ts` follows
  `$clientConfig` (`models` section, read by `electron/athena/model-policy.ts`,
  shared with main). Under `managed.models: enforce` the selector's `rows` are
  one row per provider that serves a visible `models.allowed` id, with exactly
  that provider's ids in config order (built from the config, not hermes's
  cached discovery; `hidden` entries such as `mock` stay callable but are
  never listed; every other provider, and every other model of a listed
  provider, dropped). Each entry carries the provider that serves it
  (F05 slice 02): `models.allowed[].provider`, default `gateway`, mapped to
  the hermes provider by `MODEL_PROVIDERS` (`gateway` → the Model gateway,
  `bridge` → `custom:athena-vllm`, `gateway-chat` → `custom:athena-gateway-chat`);
  an entry whose provider the build does not know is not on the list. A pick names the provider of its own entry or
  none: a gateway model on `athena-vllm`, or a local model on the gateway, is
  refused.
  Custom ids are off, and `/model <id>` outside the list answers
  "Not available for your role" (`/model reset` passes). Labels go through
  `managed/model-labels.ts` into `modelDisplayParts`; notes are a
  `modelMenu.row` badge. A pick outside the list is also refused at the
  JSON-RPC seam (`config.set key=model`, `/model`, `session.model`) and the
  Settings default at main's REST seam (`POST /api/model/set`), each
  recorded (`kind: "model"`). `report`: nothing narrowed, each outside pick
  recorded `allowed_in_report`; `off`: stock. A new `config_version` drops
  the cached `model-options` queries.
- Chat-only models (F13 slice 17): a gateway model whose upstream serves no
  Responses API is `models.allowed[].provider: gateway-chat` (athena's admin
  API sets it from the model registry). Hermes fixes the API mode per
  provider, so athena's applier puts it on a second provider,
  `custom:athena-gateway-chat`: the Profile gateway entry's address and
  `key_cmd` on `chat_completions`. Here it is one more `MODEL_PROVIDERS` entry
  ("Athena gateway (chat)"): its own picker row, a pick on its own provider
  passes, a pick on `athena-gateway` or outside the list is refused and
  recorded at both seams, and it may be the role default. A build before it
  leaves the model out and keeps the others.
  Tests: `electron/athena/model-gateway-chat.test.ts`; athena's
  `tests/hook_sequence/test_chat_only_model.py` runs the hermes turns.
- A gateway model is listed once managed scope declares it (F13 slice 18).
  The Shipper stores a new signed config, then rewrites hermes managed scope
  after its catalog and package syncs, and hermes refuses a pick of a gateway
  model its provider does not declare. So main also reads the managed
  `config.yaml` (`electron/athena/managed-scope.ts`; the folder is
  `HERMES_MANAGED_DIR`, else `$HERMES_HOME/athena/managed`) with the other
  inputs, every second, into each snapshot as `managedScope`: the ids declared
  on `providers.athena-gateway.models` and `providers.athena-gateway-chat.models`
  (dict keys, or an older applier's list) and `model.default`. Under
  `managed.models: enforce` the role's list is the config's list less the
  `gateway` / `gateway-chat` entries not declared on their own provider, in
  the renderer and at main's REST seam alike (`snapshotModelsState`). So a new
  model appears from the first poll after the applier wrote the file, a
  removed one leaves with the config, a pick of an undeclared one is refused
  and recorded like any model off the list, and hidden entries and bridge
  models are not filtered. While the config's new default is not declared,
  the default is managed scope's `model.default` (what hermes starts on)
  if it is still listed. Without the file (missing, unparseable) the config's
  list stands; `report` and `off` are not narrowed. A new declaration also
  drops the cached model options. Tests: `electron/athena/managed-scope.test.ts`
  (fixtures in `electron/athena/fixtures/managed-scope/`, written by athena's
  applier), `managed/model-declared.test.ts`; athena's
  `tests/hook_sequence/test_model_metadata.py` shows hermes refusing the pick
  before the declaration and taking it right after.
- Local models (F05 slice 05): a bridge model (`models.allowed[].provider:
bridge`) is a model on a server only the laptop reaches, through the HPC
  bridge, on hermes's second provider `custom:athena-vllm`.
  - It is on the role's list only while three things hold: the config's
    `local_models.enabled`, feature row `F05`, and a live bridge record.
    Otherwise it is in no picker, a pick of it is refused and recorded at both
    seams, and an open session on it moves to the role default like a session
    on a removed model (below), with the same toast.
  - Hermes knows it by the model server's name (`local_models.models.<id>.name`),
    not by the config's id. `ManagedModelEntry.id` is that name (what pickers
    list, a pick sends, a session reports and the reasoning levels are looked
    up by); `configId` is the config's id. For a gateway model the two are
    equal. The row is hermes's `athena-vllm` row, or one made up as "Local
    models"; the label and note are the admin's.
  - A bridge model is never the default (`ManagedModels.default`), and a
    hidden one, or one `local_models.models` does not name, is never offered:
    managed scope pins neither. Settings › Model's default select lists the
    main provider's models only, so it does not offer one either.
  - The bridge record: `electron/athena/hpc-bridge-record.ts` reads
    `$HERMES_HOME/athena/hpc-bridge.json` (athena's format,
    `client/profiles/README.md` › "Local models: the second provider"; stale
    means absent: unreadable, not loopback, not a port, or its `pid` is gone).
    Main puts it in every client-config snapshot as `hpcBridge` (`{address,
port, connectedAt}`, absent while there is none) and polls it with the
    other inputs, every second, so the bridge coming or going is pushed to
    every window and to main's own REST seam like a config change.
    `ManagedModels.localModels` (`on`, `bridgeUp`, `configured`) says what the
    config offers while the bridge is down.
  - Tests: `electron/athena/model-provider.test.ts`,
    `electron/athena/hpc-bridge-record.test.ts`,
    `managed/local-models.test.tsx`; athena's
    `tests/hook_sequence/test_local_model_live.py` runs a real hermes turn on
    the local model against a stand-in server and reads its captured events.
- The HPC bridge (F05 slice 06): `electron/athena/hpc-bridge.ts`. While local
  models are on, Electron main keeps one SSH connection to the config's
  `local_models.login_host:login_port` (22 when absent) and forwards a loopback
  port to `target_host:target_port`. Slice 06 signs in with a key only; the
  password sign-in is slice 07's, below.
  - **Library: `ssh2` 1.17.0, MIT licence** (plan question Q1), with its
    dependencies `asn1` (MIT), `bcrypt-pbkdf` (BSD-3-Clause), `safer-buffer`
    (MIT) and `tweetnacl` (Unlicense). It is plain JavaScript on `node:crypto`
    and is bundled into main by esbuild: the packed app needs no
    `node_modules` entry and no native addon. Its two optional native pieces
    are left out by `overrides` in the root `pnpm-workspace.yaml`
    (`ssh2>cpu-features`, `ssh2>nan`: `-`), and its install script, which only
    compiles an optional cipher addon, is denied there by name (`allowBuilds:
ssh2: false`), so no build host needs a compiler (macOS, Windows, CI).
    ssh2 reads CommonJS's `__dirname` while it loads, which main's ES-module
    bundle does not have: the bridge loads it on the first connection attempt
    (`loadSsh2`), never at startup. `hpc-bridge-bundle.test.ts` builds a bundle
    with main's options and runs the forward through it.
  - When it runs: feature row `F05` on, `local_models.enabled` true, the hosts
    named, a host key pinned for the login host, and a key on this laptop.
    Otherwise nothing is contacted. It follows every snapshot (switch off →
    closed), stops on quit, and reconnects after a wake (`powerMonitor`
    `resume`) and when `net.isOnline()` turns true again.
  - The login host's key: `electron/athena/hpc-bridge-host-keys.ts` is the
    pin table bundled in the build, `{"<host>[:<port>]": [<key line or
SHA256:… fingerprint>, …]}`. It pins one key for
    `login5.ccm.sickkids.ca`, recorded on 2026-11-13 from the owner's
    known_hosts (`SHA256:FJ3J1rGZ1+eFtI8vkGwfITtOQ1sBZ1zCh1Bd90p4yU8`) and
    still to be compared with what HPC support publishes. A host with no
    entry, or an empty list, is never contacted (`host_key_unknown`).
    The key the host presents is checked before any authentication is sent;
    another key ends the connection (`host_key_mismatch`). Nothing is trusted
    on first use. With a configured key only public-key authentication is
    offered.
  - The user's key comes through one seam, `BridgeKeyProvider`
    (`hpc-bridge-keys.ts`): `() => {username, privateKey, passphrase?} | null`.
    A later, optional "install a key" step would plug in there. The only
    source today is for development, honoured
    only where dev overrides are (`ATHENA_DEV_OVERRIDES=1`, not a managed
    release): `ATHENA_HPC_BRIDGE_KEY_FILE` + `ATHENA_HPC_BRIDGE_USER`, and
    `ATHENA_HPC_BRIDGE_HOST_KEYS_FILE` (a JSON pin table merged over the
    build's, for a stand-in login host). With no key and no password held:
    `no_key`.
  - The local port: `127.0.0.1` only, chosen once and kept in
    `$HERMES_HOME/athena/hpc-bridge-port.json` (`{"port": N}`), used again
    while it is free so hermes's pinned address does not change per launch.
  - The bridge record (`hpc-bridge-record.ts`, athena's format): written
    (atomically, 0600, this process's pid) when the forward is up, removed the
    moment the connection is lost and on quit. After each change main re-reads
    it into the client-config snapshot at once and runs `athena config apply`
    (`AthenaToolPrefs.applyConfig`, queued with the Capabilities toggles,
    debounced 250 ms).
  - Recovery: keepalives every 5 s (two missed = lost), then retries after
    0.5, 1, 2, 4, 8 and 15 s (15 s repeats), each giving up after 10 s: back
    within 30 s of the login host answering again. A refused key
    (`auth_failed`) is not retried until a config change, a key change or
    `connect()`; a host-key mismatch is asked again once a minute.
  - IPC, all under row `F05` (`ipc:athena:hpc-bridge:*`, so not registered
    while the row is off, and each call asks the row again under
    `managed.features: report`): `athena:hpc-bridge:status`, `:connect`,
    `:disconnect` (invoke; each answers the status), and
    `athena:hpc-bridge:changed` (main → every window). Preload exposes them as
    `window.athenaDesktop.hpcBridge` (`status()`, `connect()`, `disconnect()`,
    `onChanged(cb)`; types in `hpc-bridge-types.ts`). The status is
    `{state, reason?, since, port?}` with `state` one of `off` (`feature_off`,
    `switch_off`, `not_configured`, `disconnected`), `no_key`
    (`key_unreadable`), `host_key_unknown`, `connecting`, `connected` (with
    `port`), `down` (`host_key_mismatch`, `auth_failed`, `unreachable`,
    `timeout`, `connection_lost`, `local_port_unavailable`,
    `ssh_unavailable`). `disconnect` holds until `connect` or the next launch.
  - Tests: `electron/athena/hpc-bridge.test.ts` (a stand-in SSH login node and
    model server in-process, loopback only: `hpc-bridge.test-helper.ts`) and
    `hpc-bridge-bundle.test.ts`.
- More than one model server, with a key (F05 slice 12). The config may name
  several model servers behind the login host: the default one
  (`local_models.target_host`/`target_port`, id `default`, no key) and each
  entry of `local_models.servers` (`{host, port, key?}` by id);
  `local_models.models.<id>.server` says which one a bridge model is on. A
  config for the one default server reads and behaves as before.
  - **One connection, one forward per server** (`bridgePlan` in
    `hpc-bridge.ts`), each on its own kept loopback port.
    `hpc-bridge-port.json` is `{"port": <default>, "servers": {"<id>": N}}`
    (`{"port": N}` with the default server alone, as before).
  - **Each server has its own state.** After signing in, the bridge asks the
    login host for each server once: a channel opened and closed, nothing sent
    to the model server. A server that does not answer within 5 s
    (`probeTimeoutMs`), or whose loopback port cannot be opened, is `down` on
    its own and is asked for again on the retry backoff (0.5 s … 15 s); the
    others work meanwhile. A request that fails on a server that was up marks
    it down the same way. `connected` is announced once a first server
    answers, or once all have been asked.
  - **Status**: slice 06's fields, plus `servers: {"<id>": {state, port?,
reason?}}` while `connected`, with `state` one of `checking`, `up`,
    `down` (`target_unreachable`, `local_port_unavailable`). The top-level
    `port` is the default server's forward, absent while that server is down.
    A change in `servers` alone does not move `since`.
  - **The bridge record is version 2**: `{version: 2, address, pid,
connected_at, port?, servers: {"<id>": {port}}}`, listing the servers
    whose forward is up; `port` repeats the default server's while it is up
    (what version 1 had). It is rewritten when one server comes or goes and
    removed when none is up. Readers (`readBridgeRecord`, athena's
    `read_record`) take a version 1 record as the default server alone, drop
    an entry whose id or port is not one, and treat a record with no usable
    server as stale. The snapshot's `hpcBridge` gains `servers` (`{"<id>":
port}`) and its `port` is optional; `bridgePorts()` reads either form.
  - **One hermes provider per server** (`bridgeProviderFor` in
    `model-policy.ts`, athena's `bridge_provider`): `custom:athena-vllm` for
    the default server, `custom:athena-local-<id>` for another. A bridge
    model is on the list only while its own server's forward is up
    (`bridgeState(snapshot.hpcBridge)` → `ManagedModelsState.serversUp`), on
    its own server's row, and a pick of it is accepted only on that provider.
    `ManagedModelEntry.server` is the server's id.
    `ManagedModels.localModels` gains `serversUp` and `leftOut`: bridge models
    this build can never offer, with the reason (`server_unknown`: the config
    does not list the server; `key_type_unknown`: its key source is not
    `shared`). Sessions on a model whose server went away move through the
    same auto-switch as any removed model.
  - **The key never reaches the Desktop's state.** A server's API key rides
    the signed config (`key: {type: shared, value}`). `client-config.ts`
    takes the value out of every document the moment it is verified
    (`withoutModelServerKeys`: only `key.type` stays), so no snapshot, window,
    log line, status file, policy decision or bridge status can carry it. The
    Desktop does not need it, and neither does hermes's configuration:
    `athena config apply` writes a command, not the key, as the provider's
    credential in hermes managed scope
    (`key_cmd: <athena> local-model-key <server id>`, `api_key: ''`). Hermes
    runs it when it calls the server, and `athena local-model-key` prints the
    key from the verified signed file. The bridge only forwards bytes.
    Hermes's own `GET /api/config` answers the merged configuration, managed
    scope included, with a provider's `api_key` unmasked; the provider has
    none, so a window that asks for the configuration record (Settings)
    receives the command, never the key. athena's
    `tests/hook_sequence/test_local_model_live.py` checks that against a
    running hermes: the keyed server gets the key as its bearer, and no
    hermes endpoint and no file under the Profile carries it.
  - Tests: `electron/athena/hpc-bridge-servers.test.ts` (two stand-in model
    servers behind the stand-in login node, one of them refusing requests
    without a marker key: both up, either one down, one coming back, one
    going away, the model gate per server, and the marker absent from the
    log, the statuses, the record, the port file, the snapshot and the
    decisions file), `hpc-bridge-record.test.ts` and
    `managed/model-servers.test.tsx` (the pickers, the JSON-RPC seam and the
    auto-switch per server). Athena's `tests/hook_sequence/test_local_model_live.py`
    runs real hermes turns against two stand-in model servers.
- Signing in with the HPC password (F05 slice 07). Owner decision,
  2026-11-13: the bridge signs in to the login host with the user's HPC user
  name and password. No key is generated or installed; nothing is written on
  the HPC.
  - **Precedence.** A configured key (`BridgeKeyProvider`, slice 06) is used
    when there is one, as before, and a password entered beside it is dropped
    unused. Without a key the bridge needs the password; until one is entered
    the status is `no_key` with `credential: none`.
  - **The password** lives in one private field (`BridgePassword` in
    `electron/athena/hpc-bridge-user.ts`) in Electron main's memory, for the
    app's run. A reconnect after a drop, a sleep or a network change signs in
    again from memory and asks nothing. It is forgotten on quit, on
    Disconnect, when local models go off (the switch or the row), when the
    remembered user name is forgotten, and the moment the login host refuses
    it. It is never written to a file, a log line, a status, the bridge
    record, a snapshot or a message to a window, and it never goes to the
    Athena server or a model server. The holder prints as `[password]`.
  - **How it is sent.** Only after the host key matched a pin (ssh2 runs the
    authentication handler after `hostVerifier`). First `none`, which asks
    the login host for its methods and carries the user name only; then the
    password once: as `password` authentication when the host takes it, else
    as the answer to a `keyboard-interactive` request with exactly one hidden
    prompt whose text asks for a password. It is never sent twice in one
    sign-in, so a wrong password costs the account one failed attempt.
    Anything else the host asks for (a second prompt, several prompts, a
    visible prompt, a verification code, a partial success, a password
    change) ends the sign-in with `auth_unsupported`.
  - **Refused.** `auth_failed` and `auth_unsupported` are not retried: the
    password is forgotten, the loopback listeners close, and the status has
    `credential: none`. A wake or a `connect()` does not contact the login
    host again; only a new sign-in does.
  - **The user name** is not a secret. Once the login host has accepted a
    sign-in it is remembered in `$HERMES_HOME/athena/hpc-bridge-user.json`
    (`{"username": "<name>"}`, 0600, beside `hpc-bridge-port.json`), so the
    next launch asks for the password only. A refused sign-in writes nothing.
  - **Status** gains `credential` (`key`, `password` or `none`: what main
    holds now) and `username` (the one in use, else the remembered one).
  - **IPC** (row `F05`, as the others): `athena:hpc-bridge:connect` takes an
    optional `{username, password}`. With it main keeps the password, connects
    and answers once the attempt has settled (`connected`, or `down` with the
    reason); without it, it connects with what main holds.
    `athena:hpc-bridge:disconnect` also forgets the password.
    `athena:hpc-bridge:forget-user` removes the remembered user name; the
    password goes with it and a bridge opened with it closes. Preload:
    `hpcBridge.connect(signIn?)`, `hpcBridge.forgetUser()`.
  - **The renderer** (`managed/local-models.ts`, `local-models-dialog.tsx`).
    `$hpcBridge` follows main's status. While local models are on, every
    picker lists the role's local models whether or not they are connected
    (`pickerModels`); the gate is unchanged, so one that is not connected is
    still refused at both seams. A pick of one that is not connected never
    reaches hermes: the first line of the app's `selectModel`
    (`offerLocalModelConnect`) keeps the pick and offers the connection. With
    nothing held (or after a refusal) that is the dialog, mounted once in
    `wiring.tsx`; with a password or key held it asks main to connect. A build
    that pins no host key for the login host says so and never asks for a
    password. Once the model is callable the kept pick is made through the
    app's own pick, 1.5 s after it is listed (hermes learns the provider from
    `athena config apply` just after the list changes) and only if the
    primary composer is still on the same session. Cancel drops it.
  - **The dialog** says "Local models run on the HPC. To use them, Athena
    signs in to the HPC from this computer with your HPC account." and "Your
    password is kept only while Athena is open and is never saved.", with the
    fields "HPC username" (the remembered one filled in) and "HPC password".
    Where the password can be saved on this computer (F19 slice 15, below)
    it has a "Save on this computer" checkbox and says that instead.
    On Connect the password leaves the field and goes to main once; the
    field is empty from then on, whatever main answers, and closing the dialog
    unmounts the form. No store, storage or log in the renderer holds it.
    Messages for a failed sign-in are in `SIGN_IN_ERRORS`.
  - Not covered: an Electron crash dump is a copy of main's memory and would
    contain the password while it is held. Crash reporting is not started by
    this code.
  - Tests: `electron/athena/hpc-bridge-password.test.ts` (a stand-in login
    node that takes a password, by `password` or by keyboard prompt: sign-in,
    reconnect without asking, relaunch, wrong password, a changed password,
    a second factor, the host key checked first, key precedence, Disconnect,
    Forget, and a marker password searched for in every file under the
    Profile and the app data folder, the log, every message to a window, the
    IPC answers and the snapshot) and `managed/local-models-connect.test.tsx`
    (the dialog, the kept pick, and the marker absent from the page and every
    store after the dialog closes).
- The status of local models, and disconnecting (F05 slice 08):
  `managed/local-models-status.ts` (the words) and
  `managed/local-models-settings.tsx` (where they show).
  - **Next to each local model.** The composer menu's row badge
    (`rowBadges` in `managed/model-policy.ts`, the `modelMenu.row` slot the
    admin's note uses) and a tag on the picker dialog's row
    (`AthenaLocalModelStatus`): "Connected" (in the menu, after the admin's
    note: "On the HPC · Connected"), "Connecting…", "Not connected", or the
    reason alone: "Login node unreachable", "Password refused", "Model server
    not answering", "Host key mismatch". The menu works a row's badge out when
    the contribution changes, so the policy registers it again on every bridge
    status: an open menu follows the bridge. Edit Models lists the model
    without a status.
  - **A model's status** is the connection's, narrowed by its own model
    server (`status.servers[<id>]`): one server down leaves the others
    "Connected". Reasons, from main's: `unreachable`, `timeout`,
    `connection_lost` → login node unreachable; `auth_failed` → password
    refused; `host_key_mismatch` → host key mismatch; a server's
    `target_unreachable` → model server not answering.
  - **A pick while not connected** offers to connect (slice 07's
    `offerConnect`): the dialog when main holds nothing or the password was
    refused; a reconnect when it holds a password or key; and with the
    connection up but the model's server down, the note "<label> is not
    connected: model server not answering. Athena keeps trying." The pick
    waits up to two minutes and is made when the server answers.
  - **Settings › Model, "Local models"** (`AthenaLocalModelsSettings`, shown
    only while local models are on for the role): "Connection to the HPC"
    with the status in full ("Connected as <user>", "Not connected: password
    refused") and Connect or Disconnect; one line per local model; and
    "Remembered HPC username" with Forget. Disconnect closes the forwards and
    forgets the password, so the next pick shows the dialog; the models stay
    listed as "Not connected". Forget removes the remembered name and, with
    it, the sign-in.
  - **Within 30 seconds.** Main pushes every status
    (`athena:hpc-bridge:changed`) and the snapshot without or with the bridge
    record; the renderer shows each at once. Main notices a dead link within
    10 s and is back within 25 s of the login node answering (slice 06's
    timings). A model server that stops while the connection is up is noticed
    at the next request to it, not by a timer; one that comes back is asked
    for every 15 s at most.
  - **A session on a local model whose bridge is not up** (plan question
    Q11; `reconcileModelSessions` in `managed/model-switch.tsx`). While the
    bridge is on its way (connecting, a server being checked, or main
    retrying with a password or key it holds) the session is left alone for
    up to 30 s from the status's `since` (`localModelGrace`); at launch,
    before main has answered, the 30 s count from when the window started to
    follow the bridge. When nothing is on its way (a new launch, where main
    holds no password yet; a refused password; Disconnect; a host-key
    mismatch; the model's server down) or the 30 s are over, the session
    moves to the role default as for a removed model, and the toast says
    "<label> is not connected. Switched to <default>." with a Connect button:
    it offers the connection and, once the model is callable, moves that
    session back. A local model is never a default and never the target of a
    move.
  - Tests: `managed/local-models-status.test.tsx`; the pushes and the 30 s
    arithmetic in `electron/athena/hpc-bridge-password.test.ts`.
- A removed model (slice 21): `managed/model-switch.tsx`. On every config or
  session change, each idle open session (the primary composer, draft
  included, and every tile in `$sessionStates`) whose model id left the list
  is switched once to the role default (first listed model if the default is
  hidden) through the controller's own `selectModel` (`config.set key=model
… --provider <the target entry's provider>`, sent as slice 08's fenced
  `session.mutate`). A busy session waits for its turn to end. One toast per
  session ("GPT-6 Sol is no longer available. Switched to GPT-6 Luna.").
  With no listed model left, or a failed switch for the active session, a
  `composer.top` banner and a first-in-chain `composer.middleware` say "No
  model available. Contact your administrator." and cancel sends (slash
  commands pass).
- Reasoning effort per model (slice 23): `managed/model-reasoning.ts`. Under
  `managed.models: enforce`, the options content the composer reasoning pill
  and each model row's submenu share (`ModelOptionsContent`), Settings ›
  Model's reasoning select and `/reasoning` offer only the selected model's
  `reasoning.levels` (`none` is the Thinking toggle, the rest the effort
  radio). A model with only `none` (or not on the list) reads "Not available
  for this model yet" (the pill shows Off). `models.reasoning_control: off`
  hides the pill and the Settings row and `/reasoning` answers "Reasoning
  effort is not available." (the display words show/hide still run).
  `useManagedReasoningReset` (`managed/model-reasoning-reset.ts`, kept apart
  so the menus do not load the session stores; mounted by the controller) resets, once per
  session, model and level, any level the session's model does not offer to
  that model's default (`applyModelPreset`, the pill's own write); an empty
  level is checked as the profile default it inherits. `report`/`off`:
  stock.

- The signed client config (slice 14):
  - Electron main (`electron/athena/client-config.ts`) reads
    `$HERMES_HOME/athena/client-config.jws` (stored by `athena config sync`)
    and re-verifies it with the bundled keys (`electron/athena/bundled-config-data.ts`, a copy of athena's `trusted-keys.json`):
    signature, `typ: athena-client-config+jws`, `aud: athena-desktop`, the
    schema major, `sub` = the signed-in `oid` (from `token.json`: an `oid` key,
    else the access token's `oid` claim) and no `config_version` below the
    highest seen. A bad file keeps the last good copy (until 7 days past its
    expiry); no file means the bundled default
    (the same file, a copy of `client-config.default.json`). Never the CLI's
    unsigned `client-config.json`.
  - It polls the inputs every second and pushes each new snapshot to every
    window: `athena:client-config:snapshot` (sendSync, read by preload before
    the first paint), `athena:client-config:get` (invoke),
    `athena:client-config:changed` (push). The renderer reads them through
    `window.athenaDesktop.clientConfig` (`electron/athena/preload-bridge.ts`)
    into `managed/client-config.ts` (`$clientConfig`).
  - Main writes `$HERMES_HOME/athena/desktop-status.json`
    (`dev_overrides_active`, `config_version_seen`, `updated_at`) for the
    Shipper's heartbeat. `config_version_seen` is also the replay floor across
    restarts.
  - Dev override: with `ATHENA_DEV_OVERRIDES=1` and a build that is not a
    managed release, `ATHENA_DEV_OVERRIDES_FILE` (default
    `~/athena-demo/athena-overrides.json`) is merged on top (dicts merge, lists
    replace). `ATHENA_MANAGED_RELEASE=1` at build time stamps
    `athenaManagedRelease: true` into the install stamp, and such a build
    ignores the override. The demo build is not a managed release.
  - Settings › About shows "Managed by TCAG · role researcher · config v118 (server)" (`branding.team`).
  - The bundled copies must match the athena repo
    (`shared/athena_schemas/src/athena_schemas/data/`); `client-config.test.ts`
    compares them when a checkout is present (`ATHENA_REPO`).

- The feature registry (slice 15): `electron/athena/feature-registry.ts`,
  shared by main and the renderer (no imports). One row per line of the
  plan's audit (S01–S124 with the a/b splits), then the rows later plans
  added (`F05`, local models over the HPC bridge, off by default; its entries
  are the `athena:hpc-bridge:*` IPC channels): its mark (`keep`, `disable`,
  `remove`), its build default (keep → on, disable → off, remove → no flag,
  always off) and the entry ids that reach it: `settings:<view>[/<page>]`,
  `config-field:<key>`, `setting:<view>.<kebab>`, `credential:<KEY>`,
  `settings-control:<name>` (an id ending in `*` is a prefix). An entry stays
  while any row listing it is on; an entry no row lists is left alone.
  - Flags: build default < bundled default config < server config < dev
    override; main layers the documents, `featureStates(config)` reads
    `features` (exceptions, `"on"`/`"off"`). `managed.features: report` and
    `off` turn filtering off (remove rows stay off); see slice 19 below.
  - `managed/feature-policy.ts` installs `featureEntryFilter(config)` as the
    feature filter on every `$clientConfig` change (build defaults until the
    first snapshot, and on hosts with no Electron bridge).
  - In-page rows: `managed/hidden-rows.ts` hides refused `setting:` and
    `credential:` rows by their DOM ids (`setting-field-…`,
    `credential-key-…`) with one `<style>`; controls with no id use
    `managed/feature-gate.tsx` (`<FeatureGate entry="settings-control:…">`) or
    `useFeatureEntry`.
  - Route guard: `managed/settings-route-guard.ts` sends a refused `?tab=`
    (or a refused `page`, sub-view, `field`, `setting` or `key`) to the
    Settings home with a quiet notice; a page whose default sub-view is refused
    opens its first allowed child (Providers → Local models).
  - Export: `electron/athena/features.json` (`{schema_version, source,
features: [{id, mark, default, area, title}]}`) is generated from the
    registry; `feature-registry.test.ts` fails when it is stale
    (`ATHENA_WRITE_FEATURES=1` rewrites it), when the athena copy
    (`shared/athena_schemas/src/athena_schemas/data/features.json`) differs, or
    when a mark differs from the plan's audit table (with the OKF bundle
    present, `ATHENA_OKF`). The admin API refuses unknown ids and remove rows
    with 422.
  - `managed/settings-registry.test.tsx` drives every Settings row through
    the real nav, palette, search, field lists, in-page rows and route guard.
  - `client-config.e2e.test.ts` (opt-in, `ATHENA_E2E=1`) runs admin API →
    `athena config sync` → main's verifier → filter on the compose stack.

- Entry points outside Settings (slice 16) use the same registry and filter,
  with more entry kinds: `keybind:<action>`, `route:<path>`,
  `command-center:<tab|button>`, `palette:<row id>`, `statusbar:<item id>`,
  `nav:<sidebar row>`, `slash:<command>`, `error-action:<id>`,
  `deep-link:<kind>`, `plugin:<id>`, `pane:<id>`, `dialog:<name>`.
  - `electron/athena/app-locations.ts` (pure, shared): the entries an in-app
    path or an OS deep link reaches (`/settings?…` → the Settings entries,
    `/cron` → `route:/cron`, `/command-center?section=usage` →
    `command-center:usage`, `hermes://<kind>/…` → `deep-link:<kind>`).
  - Main: `electron/athena/main-policy.ts` installs the deep-link seam on every
    snapshot; `handleDeepLink` drops a refused link with
    `[deeplink] refused by policy`.
  - Renderer: `managed/entry-points.ts` (shortcuts, open targets, palette,
    status bar, slash commands, error-card buttons, toast buttons) and
    `managed/entry-point-guards.ts` (the app route guard, the sidebar rows
    through core's `sidebarNav.prefs` area, the terminal pane, flagged bundled
    plugins: Bot Mode stays listed but off).
  - A refused slash command answers "Not available in Athena." and is not
    offered in the popover; a refused shortcut drops out of Settings ›
    Keyboard Shortcuts and its chord does nothing.
  - `managed/entry-points.test.tsx` drives every such row off and on, the
    deep links, toasts, slash replies, Bot Mode and the terminal, and holds a
    tripwire on each upstream hook.

- The curated catalog in Capabilities (slice 28): while `managed.tools` is
  `enforce` or `report`, `CapabilitiesView` renders `catalog/catalog-page.tsx`
  instead of the Skills, Plugins, Connectors and Toolsets tabs (`off`, or no
  client config at all, keeps the stock page).
  - `catalog/catalog.json` is a byte copy of athena's
    `client/catalog/catalog.json`; `catalog-bundle.test.ts` compares them when
    a checkout is present (`ATHENA_REPO`). Re-copy it after
    `athena-build-catalog`.
  - The page gets the catalog only through `catalog/catalog-source.ts`
    `currentCatalog()` (F03 slice 02), which asks main's
    `electron/athena/catalog-source.ts` `currentCatalogSource()` over
    `athena:catalog:snapshot|get` (installed with the client config). Both
    answer `source: bundled` today; the signed remote catalog (F03 slice 19)
    fills them in. The page's footer shows the catalog version and source.
  - Cards are the config's `tools.available` (in that order, grouped by the
    entry's `group`): title, version, summary, the "Sends:" line from
    `permissions.data`, and a switch. `locked_on` entries and entries with
    `user_toggle: false` say "Managed" with no switch; `status: experimental`
    shows a badge. On/off mirrors the applier (`tool_pins.is_on`).
  - A switch calls `window.athenaDesktop.tools.set(id, on)` →
    `athena:tool-prefs:set` → `electron/athena/tool-prefs.ts`, which runs
    `athena config tool <id> on|off` (writes `$HERMES_HOME/athena/tool-prefs.json`
    and re-applies managed scope), one toggle at a time. The CLI is
    `ATHENA_CLI` (the dev launcher sets it), else `athena` on the PATH the app
    was launched with (captured before the login-shell PATH merge). With no CLI,
    main writes the file in the CLI's format and the next sync applies it.
    `athena:tool-prefs:get` reads the file.
  - Sources (F11, `catalog/part-switches.tsx`): a package whose catalog entry
    declares `parts` expands ("Sources") to one row per part with its label,
    summary and a switch → `tools.setPart(id, part, on)` →
    `athena:tool-prefs:set-part` → `athena config tool <id>/<part> on|off`
    (`enabled["<id>/<part>"]` in the same file). While the package is off its
    source switches are disabled. A source the administrator locked for the
    role (`tools.parts.locked_on`/`locked_off`, or the package in
    `tools.locked_on`) shows its locked state, disabled, with "Set by your
    administrator". On/off mirrors `tool_pins.part_on`
    (`catalog/catalog-parts.ts`).
  - Learned skills (`catalog/learned-skills.tsx`): local skills that managed
    scope leaves on and the catalog did not install, viewed through
    `/api/skills/content` and deleted with the stock archive
    (`DELETE /api/learning/node`). No add, import, URL or editor.
  - "Ask Research IT" shows only when the config has `tools.request_url`.

- Backend refusals (slice 17): a disabled feature is refused, not just
  hidden. Rows also list their backend surfaces: `rest:<path>`,
  `rest:<METHOD> <path>` and `rest:WRITE <path>` (any method but GET/HEAD),
  `rpc:<method>` and `rpc:<method>/<action>` (the `config.set` key, a
  `*.manage` action, the `command.dispatch` name), `ipc:<channel>`,
  `env:<KEY>` (an /api/env write of a key no `credential:` entry names) and
  `devtools:open`. `electron/athena/backend-policy.ts` (pure, shared) turns a
  call into the entries it reaches and decides it with the same flags.
  - Main (`main-policy.ts`, every snapshot): `hermes:api` refuses a REST call
    reaching a refused entry; a refused IPC channel is unregistered and comes
    back when its row turns on (`policy-seams.ts` tracks every registration of
    an `ipc:` channel: `guardedIpcMain`, or any `ipcMain.handle`/`on` once
    `ipc-guard-install.ts`, the first import of `main.ts`, wrapped
    `ipcMain`); DevTools (S65) do not open from F12, the inspect chord or the
    View menu item (hidden, rebuilt on change), and DevTools opened any other
    way close again.
  - Always refused, in every mode: `PUT`/`DELETE /api/env` of
    `HERMES_MANAGED_DIR`, `HERMES_MANAGED`, `HERMES_HOME`,
    `PYTEST_CURRENT_TEST` and any `ATHENA_*` variable (spike 05: the app's own
    env editor could unpin the running daemon).
  - Renderer (`managed/feature-policy.ts`): the JSON-RPC seam refuses a
    method or action reaching a refused entry, so a desktop plugin's
    `host.request` is refused too; `command.dispatch` / `slash.exec` also ask
    `slash:<command>`.
  - Config keys: `features.json` exports each row's `config_keys` (its
    `config-field:` entries; `*` is a prefix). `athena config apply` pins the
    keys of every row that is off in managed scope, at the Athena value, so
    Import config, Reset to defaults and hand-made `PUT /api/config` cannot
    change them; a row turned on is unpinned on the next sync.
  - Desktop settings a row pins (`managed/desktop-pins.ts`): S36 holds inline
    embeds at `off`; S87 refuses `hermes:secret-storage:set`; S65 is DevTools.
  - Refusals are appended to `$HERMES_HOME/athena/policy-decisions.jsonl`
    (`policy-decisions.ts`; the renderer sends its own over
    `athena:policy-decision`).
  - Tests: `electron/athena/backend-policy.test.ts` and
    `managed/backend-refusal.test.tsx` send every surface of every row that is
    off by default (off → refused, on → through, remove → refused even "on").

- Removed features (slice 18): the 22 `remove` rows are left out of the Athena
  variant. A remove row has no flag: `featureStates` keeps it off whatever the
  server config, the dev override or `managed.features: off` say (main logs
  `features.<id> = "on" ignored`; the admin API refuses it with 422). Its UI is
  not mounted (pages, controls and dialogs ask their entry: stock onboarding,
  the free-tier dialog, notice strip and terms bar, the usage-stats consent,
  Hermes Cloud in the mode control, the diagnostics upload, "Check now",
  Advanced Delegation's install), its IPC handlers are not registered, and its
  REST, JSON-RPC and config keys are refused and pinned as in slice 17.
  Opening Settings no longer reads `billing.state` / `subscription.state`.
  - **Bringing a removed feature back** is a registry change and a build:
    change the row's mark in `electron/athena/feature-registry.ts` from
    `remove` to `disable` (or `keep`), regenerate `features.json`
    (`ATHENA_WRITE_FEATURES=1`) and copy it to athena, update the plan's audit
    table (the mark test reads it), rebuild. No upstream code was deleted.
  - Variant-gated: `electron/athena/variant.ts` tells the Athena variant (the
    install stamp's `brand: "athena"`, or the baked `ca.sickkids.athena` app
    id) from a stock build. In a stock build every snapshot says
    `variant: "stock"` and the managed client is inert: allow-all filter,
    JSON-RPC and main seams, no pins.
  - Startup egress: `managed/nous-egress.test.ts` classifies every main and
    renderer source naming a Nous host and checks each fetch is shut in the
    Athena variant; athena's `tests/hook_sequence/test_egress.py` runs the
    gateway daemon headless with a socket audit hook through a connected chat
    and a Settings walk and sees only loopback.
  - Tests: `managed/removed-features.test.tsx`.

- Master switches and report mode (slice 19): `managedMode(config, area)`
  (`electron/athena/feature-registry.ts`) reads `managed.features`,
  `managed.models` and `managed.tools` (`enforce` | `report` | `off`; missing
  or unknown is `enforce`), for slices 20 and 27 too. For features:
  - `enforce`: hide and refuse (slices 15-18), and record each refusal;
  - `report`: hide and refuse nothing (remove rows stay out), pin nothing
    (`athena config apply` pins only remove rows), and record each _use_ of a
    feature an `enforce` config would refuse as `allowed_in_report`;
  - `off`: stock behaviour for features, nothing recorded.
  - A list (nav, palette, search, the key map, card buttons) asks the
    visibility filter; a use asks the decider: REST, IPC (each invoke of a
    tracked channel), DevTools and deep links in main; JSON-RPC, slash
    commands, shortcuts and page opens (the route guards) in the renderer
    (`managed/feature-use.ts`, `decideUse`). Slash suggestions are a list
    (`isSlashCommandOffered`).
  - Records: Electron main appends one JSON line per decision to
    `$HERMES_HOME/athena/policy-decisions.jsonl`:
    `{"ts", "source": "desktop", "kind": "feature", "id": <row>, "action":
"refused"|"allowed_in_report", "mode", "surface", "target"}` (the renderer
    sends its own over `athena:policy-decision`; main validates and stamps
    them). The same feature decision within 5 s is written once (one use
    crosses several surfaces; pages poll), a refusal once per 10 min (the
    stock app polls some refused methods in the background). Past 1 MiB the
    file starts over.
    The athena Shipper tails it into `athena:policy_decision` events
    (`athena_guard` writes the same file with `source: "guard"`).
  - Tests: `electron/athena/report-mode.test.ts`, `managed/report-mode.test.tsx`;
    `managed/settings-lists.test.tsx` checks that with every master switch
    `off` the Settings nav and palette equal the D05 lists less the removed
    features.

- Tool install paths closed (slice 29): every way to add a skill, plugin,
  connector or MCP server follows `managed.tools`, not a feature row, so a row
  turned on (Bot Mode, S123) does not reopen the installs it offers.
  `electron/athena/tool-install-policy.ts` (pure, shared) is the deny table;
  `backendDecider(config)` asks the feature rows first, then the table, and
  is the decider main's seams and the renderer's JSON-RPC seam use. Under
  `enforce` a call is refused and recorded (`"kind": "tool"`, `id` the
  table row, e.g. `install:skill-hub`); under `report` it goes through and is
  recorded as `allowed_in_report`; `off` is stock.
  - The table: `install:skill-hub` (`/api/skills/hub/*`, `skills.manage`
    install/search/browse/inspect, `hermes://skill/…`), `install:skill-write`
    (`POST /api/skills`, `PUT /api/skills/content`), `install:plugin`
    (`plugins.manage` install/inspect/update/update_all/auto_update/remove,
    `plugins.catalog.lookup`, `hermes://plugin/…`, `plugin-agent`, `install`),
    `install:desktop-plugin` (`plugins.manage` install_desktop/remove_desktop,
    IPC `hermes:plugin:probe`/`installDesktop`/`removeDesktop`,
    `hermes://plugin-desktop/…`, any disk `plugin.js` not on the list),
    `install:mcp-server` (`POST`/`PUT /api/mcp/servers`, `PUT
/api/mcp/servers/{name}/enabled`, `DELETE /api/mcp/servers/{name}`,
    `/api/mcp/catalog/install`, `mcp.servers.add`/`remove`, `hermes://mcp/…`),
    `install:connector` (`connectors.*`, `hermes://connections/…`),
    `install:raw-config` (writes to `/api/config/raw`), `install:toolsets`
    (`PUT /api/tools/toolsets/{name}`, its `post-setup`, `tools.configure`).
    Profile import stays under S122. Left open: `PUT /api/config` (managed
    scope pins `mcp_servers`, `plugins`, `skills` and the toolsets),
    toggles of what is installed, `mcp.servers.test`/`set_api_key`/`oauth.*`.
  - IPC: `ipc-guard-install.ts` also tracks the install channels, so they are
    not registered under `enforce` and come back with the next snapshot.
  - Renderer (`managed/tool-installs.tsx`): the plugin install dialog, the
    MCP and skill deep-link confirmations and the plugin catalog lookup (so no
    fetch of the Nous-hosted feed) ask `toolInstallAllowed('ui:…')`; the
    `manage_catalog` and `manage_connections` chat cards render as a plain tool
    row, and the setup chat's plugins and connectors beats show no card and
    answer "nothing added", while `managed.tools` is `enforce`.
  - Desktop plugins (`managed/desktop-plugin-gate.ts`): bundled plugins are
    the build and never pass here. A `desktop-plugins/<folder>/plugin.js` is
    evaluated only when the sha256 of its source is in
    `managed/desktop-plugins.json` and it declares the id listed with it (today
    only `athena`); anything else is ignored with `[athena] desktop plugin …
ignored` and the refusal recorded (`report` loads it and records the load).
    A switch change re-checks every loaded plugin. The list is part of the
    build: `node src/athena/scripts/desktop-plugin-hash.mjs --write` builds
    athena's `client/desktop-plugins/athena` in a temporary copy (its own
    `build.mjs` and pinned esbuild; the output is byte-stable) and records the
    hash; `--check` (also run by `desktop-plugin-gate.test.ts` with a checkout)
    fails when it is stale. A developer's rebuilt plugin loads under the dev
    override `managed: {tools: "report"}`.
  - Tests: `electron/athena/tool-install-policy.test.ts` (every REST, IPC and
    deep-link install call, enforce / report / off),
    `managed/tool-installs.test.tsx` (every JSON-RPC install call, the
    dialogs, cards and beats), `managed/bot-mode-installs.test.tsx` (Bot Mode
    on: its hub and MCP add are refused), `managed/desktop-plugin-gate.test.ts`
    (a dropped-in `plugin.js` does not load; the built Athena plugin does).

### Upstream files touched (F02)

Keep the F02 diff to these, plus `src/athena/**` and `electron/athena/**`.
`managed/diff-scope.test.ts` fails when the branch touches anything else
(paths are relative to `apps/desktop/`; the base is `feature/athena-demo`,
override with `ATHENA_F02_BASE`).

| File                                                         | Change                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/settings/index.tsx`                                 | Nav groups go through `filterSettingsNav`; subpage children read the live filter; the Athena route guard; Export / Import / Reset ask the filter                                                                                                                                                                                                                                                                                                    |
| `src/app/settings/subpages.ts`                               | `settingsSubpages` (every subpage registry) asks the filter                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/app/settings/helpers.ts`                                | `sectionFieldEntries` (config section field lists, page and search) asks per field                                                                                                                                                                                                                                                                                                                                                                  |
| `src/app/settings/use-settings-search.ts`                    | Every settings-search list goes through `allowedSettingsSearchEntries`                                                                                                                                                                                                                                                                                                                                                                              |
| `src/app/command-palette/index.tsx`                          | Settings rows (root and Settings page) ask the filter                                                                                                                                                                                                                                                                                                                                                                                               |
| `electron/main.ts`                                           | `hermes:api` asks the REST seam first; `handleDeepLink` asks the deep-link seam before routing; Hermes Cloud and updates channels register through `guardedIpcMain`                                                                                                                                                                                                                                                                                 |
| `electron/fs-ipc.ts`                                         | Plugin install channels (`hermes:plugin:probe`, `hermes:plugin:installDesktop`) register through `guardedIpcMain`                                                                                                                                                                                                                                                                                                                                   |
| `electron/preload.ts`                                        | `api` turns a REST refusal sentinel into the rejection (`unwrapPolicyRefusal`)                                                                                                                                                                                                                                                                                                                                                                      |
| `src/api/client.ts`                                          | `HermesGateway.request` asks the JSON-RPC seam first                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/app/shell/model-catalog-menu.tsx`                       | Composer model menu rows and its typed-id row come from the model-options selector                                                                                                                                                                                                                                                                                                                                                                  |
| `src/components/model-picker.tsx`                            | Model picker dialog rows and its typed-id row come from the selector                                                                                                                                                                                                                                                                                                                                                                                |
| `src/components/model-visibility-dialog.tsx`                 | Edit Models rows and its typed-id row come from the selector                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/app/settings/model-settings.tsx`                        | Settings model selects (default model, auxiliary, MoA) read the selector's rows; the Provider row and Speed ask the filter                                                                                                                                                                                                                                                                                                                          |
| `src/app/settings/fallback-models-field.tsx`                 | Fallback model rows read the selector                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/app/settings/delegation-model-provider-field.tsx`       | Subagent model rows read the selector                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/app/session/hooks/use-prompt-actions/slash.ts`          | `/model <id>` asks `isModelSelectable` before running on the backend                                                                                                                                                                                                                                                                                                                                                                                |
| `electron/main.ts`                                           | Installs the Athena client config (`installAthenaClientConfig`) before the guarded channels register                                                                                                                                                                                                                                                                                                                                                |
| `electron/preload.ts`                                        | Exposes `window.athenaDesktop` (`exposeAthenaBridge`)                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/main.tsx`                                               | Imports `athena/managed/boot` (follow main's client config) before the first render                                                                                                                                                                                                                                                                                                                                                                 |
| `src/app/settings/about-settings.tsx`                        | The "Managed by TCAG · role … · config v…" line     under the version; update channel, backend update card and inline Uninstall ask the filter                                                                                                                                                                                                                                                                                                      |
| `scripts/write-build-stamp.mjs`                              | `ATHENA_MANAGED_RELEASE=1` stamps `athenaManagedRelease: true` (no dev overrides)                                                                                                                                                                                                                                                                                                                                                                   |
| `src/app/settings/profile-scope.tsx`                         | The "Applies to" chips ask the filter (S04)                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/app/settings/config-settings.tsx`                       | Run onboarding again (S68) and Share usage stats (S49) ask the filter                                                                                                                                                                                                                                                                                                                                                                               |
| `src/app/settings/appearance-settings.tsx`                   | Marketplace theme results (S24) ask the filter                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/app/hooks/use-keybinds.ts`                              | A refused shortcut (`keybind:<id>`) does nothing, from a chord or a plugin's `runAction`                                                                                                                                                                                                                                                                                                                                                            |
| `src/app/settings/keybind-settings.tsx`                      | Refused shortcuts drop out of the key map                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/lib/hermes-open-target.ts`                              | `resolveHermesOpenPath` resolves a refused in-app path to nothing                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/app/shell/hooks/use-overlay-routing.ts`                 | The Athena app route guard (refused page → new chat)                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/app/shell/hooks/use-statusbar-items.tsx`                | Status-bar items go through `allowedStatusbarItems`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/app/command-palette/index.tsx`                          | Palette groups go through `allowedPaletteGroups` (row id and its shortcut)                                                                                                                                                                                                                                                                                                                                                                          |
| `src/app/session/hooks/use-prompt-actions/slash.ts`          | A refused slash command answers "Not available in Athena."                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/lib/desktop-slash-commands.ts`                          | Refused slash commands are not suggested                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/components/assistant-ui/thread/assistant-message.tsx`   | Error-card buttons into refused features are not offered                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/store/notifications.ts`                                 | Recovery buttons are tagged with what they open; refused ones are left off the toast                                                                                                                                                                                                                                                                                                                                                                |
| `src/app/command-center/index.tsx`                           | Command Center tabs and the Restart / Update buttons ask the filter                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/contrib/plugins-store.ts`                               | A plugin the policy refuses (`plugin:<id>`) never activates; `pluginPolicyHandle` for live switching                                                                                                                                                                                                                                                                                                                                                |
| `src/app/right-sidebar/terminal/reveal-focus.ts`             | The terminal pane opens only while `pane:terminal` is allowed                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/store/profile.ts`                                       | `requestProfileCreate` asks the filter                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/store/profile-share.ts`                                 | `runImportProfileFlow` asks the filter                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/app/profiles/create-profile-dialog.tsx`                 | The create/import dialog opens only while allowed                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/store/send-diagnostics.ts`                              | `requestSendDiagnostics` asks the filter                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/app/capabilities/index.tsx`                             | `CapabilitiesView` renders the Athena catalog page while `managed.tools` is enforce or report; the stock view is `StockCapabilitiesView`, unchanged (slice 28)                                                                                                                                                                                                                                                                                      |
| `electron/main.ts`                                           | Installs the Capabilities tool switches (`installAthenaToolPrefs`, `athena:tool-prefs:get`/`set`) (slice 28)                                                                                                                                                                                                                                                                                                                                        |
| `electron/main.ts`                                           | Imports `athena/ipc-guard-install` first (policy IPC channels follow the flags); `toggleDevTools`, `devtools-opened` and the View menu's DevTools item ask the DevTools seam; the menu is rebuilt on a policy change (slice 17)                                                                                                                                                                                                                     |
| `src/app/settings/config-field.tsx`                          | `ConfigField` returns `athenaConfigField(…)` when it gives a control: Max agent steps (`agent.max_turns`) takes 10 to the role's `models.max_turns_limit` (`managed/max-turns-field.tsx`, slice 24)                                                                                                                                                                                                                                                 |
| `src/app/contrib/wiring.tsx`                                 | Stock onboarding (S109) is not decided or mounted; the usage-stats consent (S49) and free-tier sign-in (S110) dialogs are not mounted (slice 18)                                                                                                                                                                                                                                                                                                    |
| `src/app/contrib/controller.tsx`                             | The free-tier terms bar asks `dialog:portal-terms` (S110, slice 18)                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/app/chat/composer/status-stack/index.tsx`               | The free-tier notice and usage-stats consent strips ask the filter (S110, S49, slice 18)                                                                                                                                                                                                                                                                                                                                                            |
| `src/app/settings/gateway-settings.tsx`                      | Each connection-mode card asks its entry; Hermes Cloud (S84) is not offered (slice 18)                                                                                                                                                                                                                                                                                                                                                              |
| `src/app/settings/delegation/routing-section.tsx`            | Routing follows S13; Advanced Delegation's catalog install (S14) is not offered (slice 18)                                                                                                                                                                                                                                                                                                                                                          |
| `src/components/update-status.tsx`                           | "Check now" asks `settings-control:updates-check-now` (S69/S105, slice 18)                                                                                                                                                                                                                                                                                                                                                                          |
| `src/app/update-error-report.tsx`                            | The diagnostics upload to Nous is not offered (S117, slice 18)                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/components/error-boundary.tsx`                          | The crash screen's Send diagnostics is not offered (S117, slice 18)                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/components/assistant-ui/thread/assistant-message.tsx`   | The error card's Send diagnostics is not offered (S117, slice 18)                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/app/settings/index.tsx`                                 | `billing.state` / `subscription.state` are read only while Billing is allowed (S77, slice 18)                                                                                                                                                                                                                                                                                                                                                       |
| `src/lib/desktop-slash-commands.ts`                          | Slash suggestions ask `isSlashCommandOffered` (a list, not a use: nothing recorded) (slice 19)                                                                                                                                                                                                                                                                                                                                                      |
| `src/lib/model-status-label.ts`                              | `modelDisplayParts` returns the admin's label for a role model ("GPT-6 Sol") on every surface (slice 20)                                                                                                                                                                                                                                                                                                                                            |
| `src/app/shell/model-catalog-menu.tsx`                       | "Add custom model…" is offered only while `allowsCustomModelIds` (slice 20)                                                                                                                                                                                                                                                                                                                                                                         |
| `src/components/model-picker.tsx`                            | Rows show the admin's labels; the "Add custom model…" button only while `allowsCustomModelIds` (slice 20)                                                                                                                                                                                                                                                                                                                                           |
| `src/app/settings/model-select.tsx`                          | Rows show the admin's labels; "Custom model…" only while `allowsCustomModelIds` (slice 20)                                                                                                                                                                                                                                                                                                                                                          |
| `src/app/contrib/wiring.tsx`                                 | The main controller mounts `useManagedModelSwitch(selectModel)`: open sessions on a removed model switch to the role default (slice 21)                                                                                                                                                                                                                                                                                                             |
| `src/app/contrib/wiring.tsx`                                 | The main controller mounts `useManagedReasoningReset(requestGateway)`: a level the session's model does not offer resets to its default (slice 23)                                                                                                                                                                                                                                                                                                  |
| `src/app/shell/model-edit-submenu.tsx`                       | `ModelOptionsContent` (the reasoning pill's menu and each row's submenu) offers only the model's configured levels, or "Not available for this model yet" (slice 23)                                                                                                                                                                                                                                                                                |
| `src/app/chat/composer/reasoning-pill.tsx`                   | Hidden while `models.reasoning_control` is off; Off for a model that takes no reasoning (slice 23)                                                                                                                                                                                                                                                                                                                                                  |
| `src/app/settings/model-settings.tsx`                        | The main model's reasoning select offers only its configured levels; hidden while the control is off (slice 23)                                                                                                                                                                                                                                                                                                                                     |
| `src/app/session/hooks/use-prompt-actions/slash.ts`          | `/reasoning <level>` asks `reasoningSlashRefusal` (a level the model does not offer, or the control off) (slice 23)                                                                                                                                                                                                                                                                                                                                 |
| `src/contrib/runtime-loader.ts`                              | A disk `plugin.js` is evaluated only when `desktopPluginVerdict` allows it (allowlisted sha256, and the listed id); a `managed.tools` change re-scans (slice 29)                                                                                                                                                                                                                                                                                    |
| `src/components/assistant-ui/thread/message-parts.tsx`       | The `manage_catalog` and `manage_connections` cards go through `gateInstallCard` (a plain tool row under `managed.tools: enforce`) (slice 29)                                                                                                                                                                                                                                                                                                       |
| `src/components/assistant-ui/setup-beat/setup-beat-tool.tsx` | The plugins and connectors beats show no card and answer "nothing added" under `managed.tools: enforce` (slice 29)                                                                                                                                                                                                                                                                                                                                  |
| `src/store/plugin-install-request.ts`                        | `openPluginInstallRequest` asks `toolInstallAllowed('ui:plugin-install')` (slice 29)                                                                                                                                                                                                                                                                                                                                                                |
| `src/store/mcp-deeplink-install.ts`                          | `requestMcpInstallFromDeepLink` asks `toolInstallAllowed('ui:mcp-install')` (slice 29)                                                                                                                                                                                                                                                                                                                                                              |
| `src/store/skill-deeplink-install.ts`                        | `requestSkillInstallFromDeepLink` asks `toolInstallAllowed('ui:skill-install')` (slice 29)                                                                                                                                                                                                                                                                                                                                                          |
| `src/lib/plugin-catalog.ts`                                  | `lookupPluginCatalogEntry` asks `toolInstallAllowed('ui:plugin-catalog-lookup')` before the lookup RPC or the feed fetch (slice 29)                                                                                                                                                                                                                                                                                                                 |
| `electron/main.ts`                                           | Installs the HPC bridge (`installAthenaHpcBridge`) after the tool switches, whose `applyConfig` it uses (F05 slice 06)                                                                                                                                                                                                                                                                                                                              |
| `electron/main.ts`                                           | Builds the upstream-setup gate (`createUpstreamSetupGate`) and asks it in `prepareLocalBackend`, in `ensureRuntime` and in `hermes:bootstrap:repair` (R02 slice 04)                                                                                                                                                                                                                                                                                 |
| `src/app/session/hooks/use-model-controls.ts`                | `selectModel` asks `offerLocalModelConnect` first: a local model that is not connected is not picked, the connection is offered (F05 slice 07)                                                                                                                                                                                                                                                                                                      |
| `src/app/contrib/wiring.tsx`                                 | Mounts `AthenaLocalModelsDialog`, the sign-in for local models (F05 slice 07)                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/model-picker.tsx`                            | A local model's row shows `AthenaLocalModelStatus`: connected, connecting, or why not (F05 slice 08)                                                                                                                                                                                                                                                                                                                                                |
| `src/app/settings/model-settings.tsx`                        | The main page shows `AthenaLocalModelsSettings`: the HPC bridge's status, Connect / Disconnect and the remembered user name (F05 slice 08)                                                                                                                                                                                                                                                                                                          |
| `electron/main.ts`                                           | Makes the app's HPC sessions (`installAthenaHpcSessions`) and hands them to the HPC bridge and to the HPC cluster (`installAthenaHpcCluster`: the settings and the connection test), which share the sign-in (F19 slices 13 and 14)                                                                                                                                                                                                                 |
| `src/app/settings/index.tsx`                                 | The view `hpc` (`?tab=hpc`), Settings › HPC cluster: it is in `SETTINGS_VIEWS`, its page (`AthenaHpcSettingsPage`) is in `SUBPAGE_VIEWS`, its sidebar entry (`hpcSettingsNavGroup`) follows "Model" while `useHpcSettingsListed` says the HPC cluster is on, and `useHpcSettingsStockFallback` sends a stock build's `?tab=hpc` to the Settings home (F19 slice 45). Until slice 45 `model-settings.tsx` showed the settings under the local models |
| `src/app/settings/types.ts`                                  | `SettingsView` gains `'hpc'` (F19 slice 45)                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/app/command-palette/index.tsx`                          | The Settings rows of the root list and of the Settings search gain `hpcPaletteEntries()`, the row that opens Settings › HPC cluster (`set-hpc`, `sp-hpc`) (F19 slice 45)                                                                                                                                                                                                                                                                            |
| `electron/main.ts`                                           | Hands `installAthenaHpcSocket` the app's windows, `ipcMain` and `hpcSessionAttention`, for the session dialog (F19 slice 19)                                                                                                                                                                                                                                                                                                                        |
| `electron/main.ts`                                           | The three local gateway starts (`hermes gateway ensure` for a pooled profile and for the primary, `gateway restart` for a stale owner) get their parent environment from upstream's preflight runner (`createPreflightGatewayRunner`, v0.23.5), whose `buildParentEnv` is `athenaGatewayParentEnv` (P22 slices 02 and 05): one hook for the default-plugins preflight and the gateway alike. It is `athenaGatewayParentEnv` in `electron/athena/backend-approval-env.ts` (`profileBackendParentEnv` then `athenaBackendParentEnv`) with the current snapshot: while row `F19` is on, `HERMES_YOLO_MODE` is not handed on (F19 slice 24)                                                                  |
| `src/app/contrib/wiring.tsx`                                 | Mounts `AthenaHpcSessionDialog`, the dialog a session on the HPC cluster is accepted in (F19 slice 19)                                                                                                                                                                                                                                                                                                                                              |
| `src/app/contrib/wiring.tsx`                                 | Mounts `AthenaHpcModelDialog`, the dialog that offers a chat the models allowed for the HPC cluster (F26 slice 23)                                                                                                                                                                                                                                                                                                                                  |
| `src/app/chat/composer/composer-top-slot.tsx`                | `ComposerTopSlot` takes an optional `area` (default `composer.top`), so another composer slot is told its session the same way (F20 slice 10)                                                                                                                                                                                                                                                                                                       |
| `src/app/chat/composer/index.tsx`                            | The `composer.actions` slot is rendered through `ComposerTopSlot` with that area, so the HPC session chip reads its chat from `useComposerSession()`. With nothing contributed it renders nothing, as before (F20 slice 10)                                                                                                                                                                                                                         |
| `package.json`                                               | Dependency `ssh2` (MIT) and its types, for the HPC bridge (F05 slice 06). The root `pnpm-workspace.yaml` (two `overrides`, one `allowBuilds` denial) and `pnpm-lock.yaml` change with it                                                                                                                                                                                                                                                            |
| `electron/main.ts`                                           | Installs the update check (`installAthenaAppUpdate`, F27 slices 04, 07, 08) after the HPC socket; its wake listener waits for the app to be ready, `will-quit` ends a download that runs, and `quitForUpdate` sets `isQuittingForHandoff` and quits (slice 08) |
| `src/app/settings/about-settings.tsx`                        | Wraps the client `UpdateStatusCard` in `AthenaUpdateCardOr`: the Athena update card while row F27 is on (F27 slice 05) |
| `electron/app-entry-navigation.ts`, `electron/app-entry-navigation.test.ts` | Not an Athena change: upstream's window-navigation guard (windows navigate only to the renderer's own `index.html` or the dev server; anything else opens outside), cherry-picked ahead of the release the fork is on (`3558533daf`, `a98b0ec470`; P22 slice 08). `electron/main.ts` calls it from `wireCommonWindowHandlers`. Drop this row when the fork's upstream release includes them |
| `electron/session-permission-policy.ts`, `electron/session-permission-policy.test.ts`, `electron/preview-guest-permissions.ts`, `electron/preview-guest-permissions.test.ts`, `electron/preview-guest-throttle.ts`, `electron/preview-guest-throttle.test.ts`, `electron/embed-referer.ts`, `electron/embed-referer.test.ts`, `electron/link-metadata.ts`, `electron/link-metadata-wiring.test.ts`, `electron/preview-activity-native.test.mjs` | Not an Athena change: upstream's deny-by-default browser permissions for preview guests and for the link-title, embed and sign-in sessions (a page's Copy button still works), cherry-picked ahead of the release the fork is on (`4d2b51a839`, `b6f0460c40`, `05cbd073e6`, `cd3cb53ca3`, `5733150ea4`, `e78834ed9c`; P22 slice 09). `electron/main.ts` installs the policy on the default session and the sign-in sessions. Drop this row when the fork's upstream release includes them |

## Opened without the launcher (R01 slice 26)

An installed Athena is started by its launcher (athena: `client/installer`), which gives the app its Profile, its own
user data folder, managed scope and the pinned hermes. The binary opened directly (the Dock icon the running app
leaves behind, a taskbar pin, a double click on the bundle) has none of that, and Electron's default user data folder
for an app named Athena is the install root.

- `electron/athena/launcher-handoff.ts` (pure) decides: a binary inside an install root
  (`<root>/app.noindex/Athena.app`, `<root>/app/Athena.app` or `<root>\app\Athena\Athena.exe`, with
  `<root>/settings.json`) whose environment lacks the launcher's `HERMES_HOME` and `HERMES_DESKTOP_USER_DATA_DIR`
  hands the launch to `<root>/share/athena-desktop.sh` (macOS) or `athena-desktop.ps1` (Windows).
- `electron/athena/launcher-handoff-install.ts` does it: starts the launcher detached and exits. It is the first
  import of `ipc-guard-install.ts`, itself the first import of `main.ts`, so it runs before main sets user data,
  takes the single-instance lock or starts a backend. No upstream file changes.
- With the launcher missing it shows one dialog and exits. A launch by the launcher is never handed over again. A dev
  bundle or a stock build is in no install root and starts as before.
- Checked on macOS with the built bundle in a throwaway install root: exit 0, the launcher started with a clean
  environment, and nothing written to the default user data folder. Not run on Windows.

## The upstream setup is refused (R02 slice 04)

A stock Desktop that finds no hermes runs upstream's first-run setup: it downloads an install script from
`raw.githubusercontent.com` and clones `NousResearch/hermes-agent` (`electron/bootstrap-runner.ts`). Athena is
installed by Athena Setup, and the build's branch exists only on the fork, so in the Athena build that setup is off.

- Feature row `R02` (`disable`, area "Install", no entries) is the switch. `electron/athena/upstream-setup.ts` asks
  the row's own flag, not the `managed.features` master switch: `report` or `off` does not open the download.
- Off (the build default): a start that finds no hermes shows one dialog, "Athena is not installed on this computer.
  Run Athena Setup.", and exits with code 1. `main.ts` asks in `prepareLocalBackend`, before the first-run choice
  screen, and again in `ensureRuntime`, before the Windows recovery hand-off and `runBootstrap`.
- "Repair install" on the boot-failure screen (`hermes:bootstrap:repair`) answers `{ ok: false, error: <the same
message> }`, which the overlay shows; the app stays open and "Reload and retry" still works.
- On (`features: { "R02": "on" }` in a dev override or the client config), and in a stock build, the gate does
  nothing: upstream's setup and repair run as before.
- `upstream-setup.test.ts` runs upstream's start path with every way out of the process trapped, and fails when
  `main.ts` loses one of the three hooks (check them after an upstream merge).
- Not run against a built app.

## A package that did not connect (R01 slice 27)

A package switched on while its upstream is down is parked by hermes, which tries it again by itself every five
minutes (`tools/mcp_tool.py` `_PARKED_RETRY_INTERVAL`) and registers its tools when the upstream answers; new chats
then have them. Nothing in hermes needed fixing. What was missing was the page saying so: the card promised "Applies
to new chats within a minute".

- `src/athena/catalog/mcp-reload.ts`: `reloadPackageServers` returns which catalog packages `reload.mcp` named as not
  connected, from its `unavailable` list or from a `mcp_servers_unavailable` refusal (`data.detail`,
  `gateway/session_ancillary.py`). Package servers are left out of the stock "Did not connect" notice, which would
  show a server name (`eagle_asd_evidence`) the user never chose.
- `src/athena/catalog/catalog-page.tsx`: such a card shows "Not connected: … Athena tries again every few minutes,
  and new chats get its tools once it connects", with **Check again**, which sends `reload.mcp` once more.
- Limits, both from hermes as it is:
  - `reload.mcp` does not wake a parked server; Check again only reads the state.
  - A revived server counts as connected only once it has stayed healthy for a keepalive interval (a few minutes), so
    Check again can say "Still not connected" for that long after new chats already have the tools.
  - The page learns the state only from a `reload.mcp` it sent. A package that failed at app start shows nothing until
    it is switched or checked.

## Desktop text says Athena (F14)

F14 makes the text a user reads in the Athena build name Athena, not Hermes.
About names TCAG as the maker and keeps the Hermes Agent credit and the MIT
licence behind "Open-source licences" (slice 12). It is inert in a stock build.

- The rules: `electron/athena/hermes-names.ts`. `KEEP_PATTERNS` are the mentions
  left as written (the engine's version label "Hermes Agent v1.2", the credit to
  the upstream project, a Nous model name, the wake phrase, a header or an
  identifier). `PROTECT_PATTERNS` are stretches never rewritten (code, a URL, a
  path). `REPLACEMENTS` swaps the agent's identity sentence whole. `KEEP_KEYS`
  are translation keys kept with a reason. `PENDING_PHRASES` is empty: on
  2026-12-07 the owner decided that Hermes Cloud, Hermes profile, Hermes
  catalog, Hermes gateway, Hermes HUD, Classic Hermes and Hermes skin all
  become Athena, so no row of the inventory is `flag`. "Hermes Agent" outside a
  version label or the credit becomes "Athena" too ("Setting up Athena").
- One table for the Desktop and the engine: the engine's pass
  (`hermes_cli/athena_brand.py`) reads `hermes_cli/data/athena_brand_rules.json`.
  `electron/athena/hermes-names.test.ts` fails when the lists in
  `hermes-names.ts` differ from that file, and runs the file's examples (what
  must change, what must not) through `renameHermes`. Change both together.
- The pass: `src/athena/brand-text.ts` (renderer: `brandCatalog` for the
  translations of all nine languages and plugin bundles, `brandText` for one
  line of upstream code) and `electron/athena/brand-text.ts` (main).
- The inventory: `src/athena/hermes-inventory.md`, written by
  `src/athena/scripts/hermes-inventory.ts` (`--check` fails when it is stale).
  `hermes-residue.test.ts` fails on any text that still says Hermes.
- Bot Mode code (`src/plugins/hermes-bots`) may import only the plugin SDK, so
  it wraps its lines with `brandText` from `src/plugins/hermes-bots/brand.ts`,
  which takes the SDK's `brandText` and leaves the text as written when the
  host (or a test's stand-in for the SDK) has none. Bot Mode is off in Athena
  (row S123); its text is renamed so it reads correctly if switched on.
- The engine (2026-12-07): text the Python engine writes for a user or the
  model is renamed too, by `hermes_cli/athena_brand.py`, at the places it
  leaves (`HOOKS` in that file: the system prompt, the default `SOUL.md`, the
  voice prompt, tool descriptions, slash-command descriptions, catalog
  messages, skills, the TUI gateway's error and status events, argparse
  help). Off unless the managed config says `athena: {brand: true}`
  (athena's `client/profiles/managed-base.yaml`); a stock run is upstream's.
  The agent says "You are Athena, an AI assistant for researchers at
  SickKids." A Profile whose `SOUL.md` is still upstream's unedited default
  gets the Athena default; a `SOUL.md` a user edited is never touched.
  Inventory and guard: `scripts/athena_brand_inventory.py` (`--check`),
  `scripts/athena_brand_inventory.md`, `tests/hermes_cli/test_athena_brand*.py`.
- After an upstream merge: `UPSTREAM-MERGE-BRANDING.md` in this folder.

### Upstream files touched (F14)

Keep the F14 diff to these, plus `src/athena/**` and `electron/athena/**`.
`managed/diff-scope.test.ts` reads this table as well as the F02 one.

| File                                                                        | Change                                                                                                                                                                                 |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/i18n/registry.ts`                                                      | `resolveTranslations` passes the merged catalog through `brandCatalog` (`src/athena/brand-text.ts`) and caches whether it did; a stock build gets the catalog unchanged (F14 slice 03) |
| `src/i18n/plugin-i18n.ts`                                                   | `registerPluginLocales` passes each plugin bundle through `brandCatalog` before merging it; a stock build stores it unchanged (F14 slice 04)                                           |
| `src/app/settings/about-settings.tsx`                                       | Mounts `AthenaAboutCredit` (`src/athena/about-credit.tsx`) under the version hero: who makes Athena, and "Open-source licences" (the Hermes Agent credit, the upstream link, the MIT licence); Athena build only (F14 slices 09, 12) |
| `src/app/capabilities/scope-selector.tsx`                                   | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/chat/composer/hooks/use-voice-live-conversation.ts`                | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/messaging/index.tsx`                                               | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/pet-overlay/pet-overlay-app.tsx`                                   | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/quick-entry/quick-entry-app.tsx`                                   | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/session/hooks/use-message-stream/gateway-event/server-requests.ts` | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/settings/computer-use-panel.tsx`                                   | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/settings/constants.ts`                                             | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/app/settings/model-settings.tsx`                                       | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/components/assistant-ui/thread/message-reactions.tsx`                  | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/components/assistant-ui/thread/index.tsx`                              | Asks `athenaBrandActive` on a fresh draft: the splash in the Athena build, core's intro in a stock one (P23)                                                                           |
| `src/components/assistant-ui/thread/status.tsx`                             | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/components/chat/intro.tsx`                                             | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/components/chat/wing.tsx`                                              | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05; added with the v0.23.6 upgrade, P23)                                                                       |
| `src/contrib/runtime-loader.ts`                                             | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/lib/boot-failure.ts`                                                   | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05); draws `athenaBootMark` (`src/athena/boot-mark.ts`) in place of the wing (P23)                             |
| `src/lib/mcp-dashboard-oauth.ts`                                            | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05; added with the v0.23.6 upgrade, P23)                                                                       |
| `src/lib/commit-changelog.ts`                                               | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/lib/error-surface.ts`                                                  | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/plugins/kanban/transfer.ts`                                            | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/sdk/index.ts`                                                          | Exports `brandText` for plugins (the plugin fence allows only the SDK); its bot-chat notice is wrapped (F14 slice 05)                                                                  |
| `src/store/notifications.ts`                                                | `showNotification` brands a toast's title, message and detail, so error messages reach the user as Athena (F14 slice 05)                                                               |
| `src/store/onboarding.ts`                                                   | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `src/store/quick-entry.ts`                                                  | Lines that say Hermes to the user are wrapped in `brandText` (F14 slice 05)                                                                                                            |
| `electron/api-transport.ts`                                                 | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/backend-health.ts`                                                | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/bootstrap-failure-copy.ts`                                        | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/connection-config.ts`                                             | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/dashboard-token.ts`                                               | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/desktop-remote-route.ts`                                          | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/desktop-uninstall.ts`                                             | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/hardening.ts`                                                     | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/host-backend-singleton.ts`                                        | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/main.ts`                                                          | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/managed-ssh-update.ts`                                            | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/mcp-oauth-callback-ipc.ts`                                        | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/minimize-to-tray.ts`                                              | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/native-auth-decisions.ts`                                         | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/native-oauth-login.ts`                                            | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/notification-ipc.ts`                                              | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/notification-linux.ts`                                            | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/primary-remote-startup.ts`                                        | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/quick-entry.ts`                                                   | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/quit-guard.ts`                                                    | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/remote-lifecycle.ts`                                              | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/remote-liveness.ts`                                               | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/renderer-load-error-page.ts`                                      | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/source-backend.ts`                                                | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/ssh-connection.ts`                                                | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/update-handoff-report.ts`                                         | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/update-marker-gate.ts`                                            | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/update-stop-remedy.ts`                                            | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/updater-process.ts`                                               | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/updater/app-installer.ts`                                         | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/updater/checkout.ts`                                              | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/updater/mac.ts`                                                   | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/updater/store.ts`                                                 | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/window-below.ts`                                                  | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/windows-hermes-path.ts`                                           | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/windows-remote-lifecycle.ts`                                      | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06)                                                                 |
| `electron/appimage-payload.ts`                                              | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06; added with the v0.23.4 upgrade, P10)                            |
| `electron/updater/appimage.ts`                                              | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06; added with the v0.23.6 upgrade, P23)                            |
| `electron/profile-backend-confirm.ts`                                       | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06; added with the v0.23.4 upgrade, P10)                            |
| `electron/profile-runs-elsewhere.ts`                                        | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14 slice 06; added with the v0.23.4 upgrade, P10)                            |
| `electron/connection-registry.ts`                                           | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14, the names decided on 2026-12-07)                                         |
| `electron/oauth-login-window.ts`                                            | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14, the names decided on 2026-12-07)                                         |
| `electron/portal-session.ts`                                                | Lines that say Hermes to the user are wrapped in the main `brandText` (`electron/athena/brand-text.ts`) (F14, the names decided on 2026-12-07)                                         |
| `src/lib/desktop-slash-commands.ts`                                         | Lines that say Hermes to the user are wrapped in `brandText` (F14, the names decided on 2026-12-07)                                                                                    |
| `src/main.tsx`                                                              | Lines that say Hermes to the user are wrapped in `brandText` (F14, the names decided on 2026-12-07)                                                                                    |
| `src/store/profile-share.ts`                                                | Lines that say Hermes to the user are wrapped in `brandText` (F14, the names decided on 2026-12-07)                                                                                    |
| `src/themes/presets.ts`                                                     | Lines that say Hermes to the user are wrapped in `brandText` (F14, the names decided on 2026-12-07)                                                                                    |
| `src/themes/skin.ts`                                                        | Lines that say Hermes to the user are wrapped in `brandText` (F14, the names decided on 2026-12-07)                                                                                    |
| `src/plugins/hermes-bots/brand.ts`                                          | New file: Bot Mode's `brandText`, which takes the name from the plugin SDK (F14, Bot Mode lines)                                                                                       |
| `src/plugins/hermes-bots/canonical-chat.ts`                                 | Lines that say Hermes to the user are wrapped in Bot Mode's `brandText` (`brand.ts`) (F14, Bot Mode lines)                                                                             |
| `src/plugins/hermes-bots/canonical-groups.ts`                               | Lines that say Hermes to the user are wrapped in Bot Mode's `brandText` (`brand.ts`) (F14, Bot Mode lines)                                                                             |
| `src/plugins/hermes-bots/data.ts`                                           | Lines that say Hermes to the user are wrapped in Bot Mode's `brandText` (`brand.ts`) (F14, Bot Mode lines)                                                                             |
| `src/plugins/hermes-bots/group-chat.ts`                                     | Lines that say Hermes to the user are wrapped in Bot Mode's `brandText` (`brand.ts`) (F14, Bot Mode lines)                                                                             |
| `src/plugins/hermes-bots/labels.ts`                                         | Lines that say Hermes to the user are wrapped in Bot Mode's `brandText` (`brand.ts`) (F14, Bot Mode lines)                                                                             |
| `src/plugins/hermes-bots/roster-pane-dialogs.tsx`                           | Lines that say Hermes to the user are wrapped in Bot Mode's `brandText` (`brand.ts`) (F14, Bot Mode lines)                                                                             |

## HPC cluster (F19)

- The login host (slice 09): `electron/athena/hpc-cluster-config.ts`.
  `hpcClusterLogin(snapshot)` gives the host and port the cluster's command
  runner signs in to, from the client config's `hpc.login_host` and
  `hpc.login_port`. The bundled default names `slogin.ccm.sickkids.ca:22`; that
  is what a laptop with no verified config reads, and what a config without the
  section reads. The settings form never asks for the host. The local-models
  bridge keeps its own host, `local_models.login_host` (`hpc-bridge.ts`).
  Tests: `electron/athena/hpc-cluster-config.test.ts`. The same file reads
  `hpc.denied_commands` (slice 21, below) and `hpc.denied_paths` (slice 25,
  below).
- The settings page (slice 45): Settings › HPC cluster, the view `hpc`
  (`/settings?tab=hpc`), listed in the sidebar after "Model"
  (`src/athena/managed/hpc-settings-page.tsx`). Its entry is `settings:hpc` on
  row `F19`, so with the row off the sidebar, the route guard, the command
  palette, the settings search and the deep links
  (`electron/athena/app-locations.ts`) leave it out like any refused page. A
  stock build has no filter, so the sidebar entry and the palette row also ask
  `$hpcClusterOn`, and a `?tab=hpc` link lands on the Settings home there. The
  sidebar label is the form's own title (`HPC_SETTINGS.title`), not an i18n
  string. "Local models" on the Model page links to the page ("HPC cluster
  settings") while the HPC cluster is on. Until slice 45 the form was a
  section of the Model page, under "Local models". Tests:
  `src/athena/managed/hpc-settings-page.test.tsx`,
  `electron/athena/feature-registry-f19.test.ts`.
- The settings form (slice 13): Settings › HPC cluster
  (`src/athena/managed/hpc-settings.tsx`). Four fields:
  the HPC user name and the project folder (needed), a default Slurm account and
  partition (optional). The folder is proposed from the user name
  (`/hpf/largeprojects/tcagstor/users/<name>`) until the user edits it. The
  section also says what Athena enforces on the cluster and what it does not.
  - How it reads (slice 46): under the title, the note that what the agent
    reads goes to the model ("What the agent reads goes to the model. Ensure
    you are using a local model.", an `HpcCallout`, slice 48). Then a strip
    with the state of the connection (not set up, not signed in, signed in
    as a user, paused: only what main's state says), the login host, "Test
    connection" and the sign-out. Then two panels of fields, "Account" (user
    name; account and partition side by side) and "Folders" (project folder,
    more write folders), with "Save" and "Delete settings" under them, and
    "Access" (the pause, the trash), whose controls take effect at once. A
    field is `HpcField` (`src/athena/managed/hpc-field.tsx`, shared with the
    session dialog): the label above it, a problem directly under it, the hint
    below, an example as placeholder (`HPC_SETTINGS_EXAMPLES`, values the
    form's rules take; the partition has none since F23, and its hint says to
    leave it empty unless the HPC team gave the user one: the cluster chooses
    from what a job asks for), "Optional" as a tag, a mark on a field that is needed.
    Names are about 18rem wide; paths and lists of folders take the panel's
    width, in the monospace font. The box of a field uses the app's own stroke
    and surface tokens (`--ui-stroke-secondary`,
    `--ui-chat-surface-background`) over the shared input style, whose border
    could not be told from the page in the Athena dark skin; no colour token
    changed. Until slice 48 the note was under a field "More read folders",
    which is gone.
  - The rules (`electron/athena/hpc-cluster-types.ts` `checkHpcSettings`, pure,
    shared by main and the form; main is the authority): the folder is an
    absolute path with no `.` or `..` part, never `/`, never a folder at the
    top (`/hpf`, `/scratch`, `/home`) and never a folder above the users' own
    ones (`/hpf/largeprojects/tcagstor/users` and its parents).
  - Saved by main (`electron/athena/hpc-cluster.ts`, `hpc-settings.ts`) to
    `$HERMES_HOME/athena/hpc.json`, mode 0600, written whole and renamed:
    `{"v": 1, "projectFolder": …, "account": …, "partition": …}`. No secret.
    Keys this build does not know are kept on a rewrite.
  - The user name is not in that file. It is the one the HPC sign-in remembers
    (`hpc-bridge-user.json`): Save hands it to the sign-in
    (`HpcSessions.rememberUser`), so the local-models dialog offers it; a
    sign-in there under another name is what the form shows next. Saving
    another name ends a password sign-in made under the old one.
  - Delete removes `hpc.json` and forgets the user name (and so the sign-in).
  - IPC, all under row `F19` (`settings:hpc`, `settings-control:hpc-cluster`,
    `ipc:athena:hpc:*`): `athena:hpc:status|save|delete` (and slice 14's
    `test|sign-out`, slice 36's `pause`, slice 23's `trash`), pushed on
    `athena:hpc:changed`; preload
    `window.athenaDesktop.hpcCluster`. With the
    row off the channels are not registered and the section is hidden; in a
    stock build the section is hidden and every call is refused.
  - Tests: `electron/athena/hpc-cluster.test.ts`,
    `src/athena/managed/hpc-settings.test.tsx`.
- The shared sessions (slice 14): `electron/athena/hpc-sessions.ts`. One
  `HpcSessions`, made in main (`installAthenaHpcSessions`), owns the sign-in
  (`HpcSignIn`: the user name, the password in memory) and one `HpcSession`
  per login host and port. The bridge and the cluster each ask it for a hold
  (`hold(host, port, user)` → `open()`, `release()`, `client`).
  - The same host and port: one connection for both. Other hosts: two
    sessions on the one sign-in; when a login host accepts it, a session that
    waited for a sign-in is opened with it, so a wrong password reaches one
    login host, once.
  - A holder that comes while the connection is up is handed it (nothing is
    dialed); one that leaves does not cut the other; the last one leaving
    closes it. So the bridge restarting, or local models going off, leaves
    the cluster's channels alone, and the password is kept while a holder
    wants a session (`forgetPasswordUnlessHeld`). A bridge alone on its
    session behaves as before; its tests are unchanged.
  - Signing out is of the HPC as a whole (`signOut`, `forgetUser`,
    `rememberUser` with another name): the password is forgotten, the
    connections made with it close, and each holder is told (`onSignedOut`).
    Local models' Disconnect and Forget, and the cluster's Sign out and Delete,
    all go through it. A connection on a configured key is not touched.
  - Not kept: after a wake the bridge no longer redials at once when the
    cluster holds the same connection; the keepalives notice a dead link
    within 10 s.
- Test connection (slice 14): `HpcCluster.test` (`hpc-cluster.ts`), the
  "Test connection" button of the section. In order, stopping at the first
  failure (`HpcTestFailure`, said in words by `HPC_TEST_FAILURES`):
  1. the login host has a pinned key (`host_key_unknown`: it is never
     contacted) and answers with it (`host_key_mismatch`);
  2. the sign-in: a configured key, else the password. With nothing held the
     answer is `sign_in_needed`: the renderer opens the sign-in dialog
     (`local-models-dialog.tsx`, `purpose: 'cluster'`) and calls the test again
     with `{ password }`. `wrong_password` (sent once, forgotten),
     `second_factor` ("not supported yet"), `unreachable`;
  3. the project folder (`hpc-cluster-checks.ts`): `folder_missing`,
     `folder_not_writable`. A file with a random name is made with `noclobber`
     and removed before the script answers;
  4. Slurm: `sinfo` answers (`slurm_unavailable`), the account is one
     `sacctmgr` lists for the user (`accounts_unavailable`, `unknown_account`),
     the partition one `sinfo` lists (`unknown_partition`).
  - Commands run with `hpcExec` (`hpc-exec.ts`): one `exec` channel each, no
    terminal, input ended at once, a time limit, output kept up to a limit.
    Values go through `shellQuote`; a script is handed whole to `sh -c` (the
    folder) or `bash -lc` (Slurm: a cluster's profile puts it on the path).
  - After a test that signed in the cluster keeps its hold: `state.signedIn`,
    `HpcCluster.client` for the command runner to come, and a bridge on the
    same login host connects without a sign-in.
  - Tests: `electron/athena/hpc-sessions.test.ts`,
    `hpc-cluster-connection.test.ts` (with the leak sweep), on the stand-in
    login node of `hpc-cluster.test-helper.ts`, which runs each command with
    the machine's shell in a made-up home.
- Save on this computer (slice 15): `electron/athena/hpc-credential.ts`. The
  sign-in dialog (both purposes: it is one sign-in) has a "Save on this
  computer" checkbox, not ticked.
  - Not ticked: as before. The password is in main's memory only
    (`HpcSignIn`), and the next launch asks again. A password saved earlier
    is removed: the user has just chosen not to keep this one.
  - Ticked: the choice goes to main with the password (`save: true` on
    `athena:hpc-bridge:connect` and `athena:hpc:test`). Once a login host has
    accepted the password (`HpcSignIn.accepted`), and only then, main
    encrypts it with Electron `safeStorage` and writes
    `$HERMES_HOME/athena/hpc-credential.bin`, mode 0600, written whole and
    renamed: the 8 bytes `AHPCCRED`, one version byte (1), then what
    `safeStorage` made of `{"username": …, "password": …}`.
  - Read: when a connection attempt finds no password in memory
    (`HpcSignIn.take`), for the remembered user name. So the next launch
    signs in without asking, when the bridge or the cluster wants its
    connection; a saved file alone dials nothing. The bridge may ask before
    the app is ready, when `safeStorage` does not answer yet: the sessions
    that waited are opened once it is (`HpcSessions.openWithSaved`).
  - Removed: when a login host refuses a password (sent once, never again);
    on sign-out (Local models' Disconnect, the form's Sign out and Forget);
    when the user name is forgotten or another one is saved (Local models'
    Forget, the form's Delete and Save); and when the file cannot be used
    (another format, another computer or user, damaged, another user name:
    logged without anything it held).
  - Never saved where the secret store protects nothing: Linux with no
    secret service (`getSelectedStorageBackend()` is `basic_text` or
    `unknown`), and any system whose store cannot encrypt
    (`isEncryptionAvailable()`). The store is asked only to save or to read
    a saved password: on macOS asking is itself a Keychain access, so the
    second case is known from the first save that found it.
  - What main says: `passwordSaving: { canSave, reason?, saved }` on the
    cluster state and on the bridge status (`reason`: `no_secret_store`,
    `unavailable`). The checkbox is disabled with the reason when
    `canSave` is false. The form shows "Password saved on this computer"
    with "Forget" (the sign-out) while `saved` is true. No new channel.
  - Row `F19` gates it (`installAthenaHpcSessions`): with the row off, or in
    a stock build, `passwordSaving` is absent, the dialog is as before
    ("…is never saved."), `save` is not followed, and a saved file is
    neither read nor removed (a sign-out still removes it).
  - It is not upstream's "Encrypt saved secrets with the OS keychain"
    setting (row S87), which nothing here reads.
  - What it is worth: the file is safe from a copied disk or backup and from
    other users of the computer, not from a program running as the user on
    Windows or Linux. The dialog says so.
  - Tests: `electron/athena/hpc-credential.test.ts` (the store, with a
    stand-in secret store: `testCipher` of `hpc-cluster.test-helper.ts`),
    `hpc-cluster-connection.test.ts` ("a password saved on this computer",
    with the leak sweep over the saved file), `hpc-settings.test.tsx`.
- The local socket (slice 16): `electron/athena/hpc-socket.ts`, the one way
  from the agent to the cluster. The `athena_hpc` hermes plugin (athena
  `client/athena_hpc/`) holds no credential and no connection: each tool sends
  one request to main, and main does it over the cluster's session. The plugin
  is not a boundary (any program of the user can speak the protocol), so every
  limit on what the agent may do on the cluster is enforced in main.
  - Where (`hpc-socket-endpoint.ts`): a Unix socket,
    `$HERMES_HOME/athena/hpc.sock`, mode 0600 from the moment it is bound. A
    path over 100 bytes (Python refuses 104 on macOS) goes to
    `athena-<uid>/hpc-<12 hex>.sock` in a 0700 folder of the user's own under
    `XDG_RUNTIME_DIR` or the temp directory. A socket file a crash left is
    probed and replaced; one somebody answers on is another Athena's and is
    left alone. Windows: a named pipe `\\.\pipe\athena-hpc-<16 hex>`, a new
    name per launch. **The Windows half was never run** (the check for a
    person is athena `docs/f19/spike05/`).
  - The pointer file, `$HERMES_HOME/athena/hpc-socket.json`, 0600, written
    whole and renamed once main listens, removed when it stops:
    `{"v": 1, "transport": "unix"|"pipe", "path": …, "token": <64 hex, new per
launch>, "pid": …}`. The plugin reads only this file.
  - The protocol (`hpc-socket-types.ts`): one connection per request, one
    JSON object per line (8 MB at most). Both sides prove with an
    HMAC-SHA256 that they read the token (`hello` with a nonce each way, the
    proofs over `server:<nonce>` and `client:<nonce>`); then
    `{type: "request", id, op, args, proof}`; main sends `{type: "ping"}`
    every 15 s while it works and ends with `{type: "result", id, ok: true,
result}` or `{ok: false, error, message}` (a stable word and a fixed
    text: `unauthorized`, `bad_request`, `unavailable`, `unknown_op`,
    `timeout`, `too_large`, `failed`). No request that proves itself within
    5 s: dropped. The plugin closing the connection aborts the operation.
  - Operations are a table (`HpcSocketOps`: a name → `{ deadlineMs, run(args,
{ signal }) }`), given to the server by `installAthenaHpcSocket`. A
    deadline is capped at 360 s: hermes ends a plugin's tool call at 420 s.
    Every request passes `HpcSocketServer.admit` before its operation: the
    one place for what main checks of all of them (today: row `F19`, and that
    the operation exists).
  - `status` (`hpc-status.ts`), what the `hpc_status` tool reports:
    `not_configured`; `not_signed_in`; `host_key_unknown`;
    `host_key_mismatch`; `unreachable`; or `connected` with `username`,
    `host`, `login_node` (the node's own `hostname`, asked once per
    connection), `project_folder`, `account`, `partition`. While the cluster
    is configured the answer also carries the asking chat's `session` (null,
    or the accepted one) and `session_dialog_open` (slice 19, below); the
    request names the chat as `run` does (`chat`). Not signed in,
    main first tries by itself with what it holds
    (`HpcCluster.signInQuietly`: a configured key, the password in memory,
    one saved on this computer) and then stays signed in, as after a test. It
    never opens a dialog: with nothing held the answer is `not_signed_in`,
    and the plugin's text sends the user to Settings › HPC cluster, Test
    connection.
  - Row `F19` gates it: with the row off, or in a stock build, main does not
    listen and writes no pointer file; the row going off closes the socket.
    The pointer file and the socket go on `will-quit`.
  - The log names the listen path, a refused request and errors; never the
    token, a proof or a request's arguments.
  - Tests: `electron/athena/hpc-socket.test.ts` (the socket, against a second
    implementation of the plugin's half, `hpc-socket.test-helper.ts`),
    `hpc-status.test.ts` (each state on the stand-in login node, the row, a
    leak sweep over the socket's answers, and the real plugin from an athena
    checkout beside this one when there is one).
- The agent's shell (slices 17 and 18): `electron/athena/hpc-shell.ts`, behind the
  socket's `run` operation (`hpc-run.ts`), which is what the `hpc_run` tool
  does. To the agent a chat has one shell on the login node whose directory,
  variables, functions, aliases and loaded modules carry from one call to the
  next. Underneath there is no kept-open shell (slice 04 found why not): each
  command is its own `exec` channel, with no terminal, of a short bash driver
  (`hpc-shell-driver.ts`), and what carries is in a state file on the cluster.
  - The state: `$HOME/.athena-hpc/state/<key>/state` on the cluster, folder
    0700, file 0600, replaced whole when a command ends. `<key>` is a hash of
    the chat's id (`hpcShellKey`; the plugin sends hermes's `session_id` as
    `chat`); the id itself never reaches the cluster. A request with no chat
    id uses one shell for the Profile, and the answer says `shell: "profile"`.
    The home, not the project folder: the state holds what the user exported,
    and every login node sees it, so a reconnect or another node loses nothing.
    Folders no command touched for 30 days are removed, once per connection.
  - The driver: restores the state (each variable as bash lists it by name,
    the functions, which are exported, the aliases; the directory is the
    listed `PWD`), runs the command in a process group of its own with its
    input closed and its errors in its output, and writes the state down when
    the command ends, also after `exit`, `set -e` and a syntax error. Not
    carried: shell options and the job table (`jobs`, `fg`, `wait`). A chat's
    first command runs under a login bash, in the working directory of the
    chat's accepted session (slice 19, below: that first command is the
    session's own start). The driver and the command travel as base64, and
    `bash` is named, so the user's login shell does not matter.
  - The driver's lines, each with a random token made for the run:
    `__ATHENA_<token>__:begin` before the command (a profile's greeting comes
    before it and is dropped) and `__ATHENA_<token>__:<exit code>` after it, so
    a background child that holds the output open does not hold the call. In
    place of the exit code, `nodir` (the start folder cannot be entered) and
    `nostate` (the state folder cannot be made). On the channel's input the
    lines `INT`, `TERM` and `KILL` signal the command's group; the end of the
    input (the channel closed, the connection dropped, the app quit) hangs it
    up.
  - The output (`hpc-shell-output.ts`): standard output and standard error as
    one stream, read as UTF-8 in bounded memory. The first and the last
    32 KiB are passed on, with a line between them that says how many bytes
    were left out; output with a NUL byte is binary and not passed on. Before
    that, every copy of the HPC password is replaced by `[removed by Athena]`
    (`hpc-scrub.ts`, made only by `HpcSignIn.scrubber`): on the bytes as they
    arrive, holding back an end that could be the start of the password, so a
    copy in two pieces or one a size limit would cut is found whole.
  - `run` takes `{ action?, command?, chat?, wait_seconds? }` and answers
    `{ status, exit_code, output, truncated, dropped_bytes, binary, shell }`
    with `status` `done`, `running` (with `elapsed_seconds`), `interrupted`
    or `cut_off` (the connection dropped while it ran: it may or may not have
    finished); or only a `status`: the words of `status` for a cluster that
    is not set up, signed in or reachable (main signs in by itself as there),
    `busy` (one command per chat at a time), `no_command`, `too_many` (the
    login host refused one more channel; OpenSSH allows 10 a connection),
    `connection_lost`, `start_folder_missing` (with `working_directory`),
    `failed_to_start`, `refused` with a `code` and a `message`, and, since
    slice 19, `session_required` and `session_setup_failed` (with
    `exit_code` and `output`).
  - Long commands (slice 18): a request cannot wait for ever (hermes ends a
    tool call at 420 s, the socket a request at 360 s). `action: "run"` (the
    default; a command of at most 64 KiB) waits `wait_seconds` (default 120,
    at most 300) and then answers `running` with the output so far. The
    command goes on, on its open channel, and its output is still collected,
    to the same limit. `action: "wait"` waits again and answers with what came
    since the last answer, or with how the command ended; how it ended is told
    once, and kept 15 minutes for a `wait` that never comes (the chat's next
    `run` drops it). `action: "interrupt"` writes `INT` to the driver, `TERM`
    2 s later if the command is still there, `KILL` 3 s after that, closes the
    channel 5 s after that, and answers `interrupted` with the exit code (130
    after INT; null if not even KILL brought an end). Like Ctrl-C, it leaves
    alone what the command had put in the background. The state is as before
    the command, with what the command had changed when it was stopped.
  - What ends a command, and what does not: the plugin closing its connection
    (hermes cancelled the tool call) and the socket's deadline end the waiting
    only (`HpcSocketCall.signal` means "nobody waits for the answer"). A
    command is ended by `interrupt`, by the SSH connection dropping, and by
    `HpcShell.stop`: on `will-quit` and when row `F19` goes off, every channel
    is closed and the driver hangs its command up. A command that must
    outlive Athena belongs in a Slurm job, `nohup` or `tmux`; the tool's
    description says so.
  - Seams, none used yet: every command passes `HpcRunOptions.check` before
    it runs (today every command is allowed: the rules of later slices go
    there); `record` is told of each request and how it went, never its
    output (the activity list and the audit log); `cpuSeconds` and `nice`
    reach the driver (`ulimit -t` per process, lowest priority) and are
    passed as "no limit" and "no" until slice 26.
  - Tests: `electron/athena/hpc-shell-output.test.ts` (the reader, the
    collector, the scrubber), `hpc-shell.test.ts` and `hpc-run.test.ts`, on a
    login node that runs each command with a real bash in a throwaway home
    (`hpc-standin-node.ts`, started by `hpc-shell.test-helper.ts`; skipped
    on Windows), with the leak sweep
    over a command that prints the password and the real plugin's `hpc_run`.
    **Never run on the cluster:** bash 4 or 5, a login shell that is not
    bash, Lmod and conda state through the state file, sshd's `MaxSessions`
    and what sshd does to a command when the connection drops.
  - To try the tools by hand without the cluster, a developer runs the same
    node in a terminal: `node electron/athena/dev/hpc-standin.ts` (from
    `apps/desktop`; `--help`). It listens on `127.0.0.1` only (port 2222),
    takes one user's password, keeps everything in `/tmp/athena-f19-hpc`,
    and writes the two files a build that is not a managed release reads
    with `ATHENA_DEV_OVERRIDES=1`: `dev-overrides.json`
    (`hpc.login_host`, `hpc.login_port`, for `ATHENA_DEV_OVERRIDES_FILE`)
    and `host-keys.json` (for `ATHENA_HPC_BRIDGE_HOST_KEYS_FILE`). No Slurm
    and no modules. It is never part of the app. Test:
    `hpc-standin.test.ts`. The steps are in the athena repo,
    `docs/f19/try-it/README.md`.
- The session (slice 19): `electron/athena/hpc-agent-session.ts`. Before the
  agent acts on the cluster in a chat, the user accepts the chat's session:
  the working directory, the default Slurm account and partition, and an
  environment setup (`HpcSessionValues`, `hpc-agent-session-types.ts`). The
  agent proposes one with the `hpc_session` tool, the socket's `session`
  operation; main shows it in a dialog in the Athena window
  (`src/athena/managed/hpc-session-dialog.tsx`, mounted in
  `src/app/contrib/wiring.tsx`) with the four values in editable fields,
  Accept and Cancel. It is not a hermes approval card (slice 06 found why
  not: no fields, three settings skip it, and main gets no proof).
  - **Only the window accepts.** A session takes effect on
    `athena:hpc:session:answer` and nowhere else: an Electron IPC call that
    must come from the main frame of one of the app's own windows and name
    the id main made for the open request (`HpcAgentSessions.answer`). The
    socket has no operation and no argument that accepts one: `session`
    takes `{ chat?, working_directory?, account?, partition?,
environment_setup? }`, and any other argument is a `bad_request`. Main
    checks what comes back from the dialog again with the same rules
    (`checkHpcSessionValues`): the working directory passes the project
    folder's rules, the account and the partition are Slurm names, the setup
    is text of at most 4096 bytes with no control character but newline and
    tab. A value that holds the HPC password is refused, from the agent and
    from the dialog.
  - What the proposal leaves out is filled from the session last accepted
    in its working directory (slice 20, below), else from the saved settings
    (`hpc.json`): the project folder, the account, the partition; no setup.
    An empty string is a proposal ("none"). A proposal main refuses is
    answered `invalid` with `problems` by field, and no dialog opens.
  - IPC, under row `F19` (`ipc:athena:hpc:*`): `athena:hpc:session:pending`
    (the open requests, for a window that opened later),
    `athena:hpc:session:answer` (`{ id, action: "accept" | "cancel",
values }` → `{ ok: true }`, `{ ok: false, problems }` with the request
    still open, or `{ ok: false, reason: "gone" }`), and
    `athena:hpc:session:changed` (main → every window: the open requests).
    Preload: `window.athenaDesktop.hpcSession`. A request is `{ id, values,
sameAsLast }`.
    The dialog shows one at a time, the oldest first. Cancel, Escape and the
    X answer Cancel; a click outside answers nothing.
  - The wait is inside the tool call. `session` waits 300 s for the user
    (the operation's deadline is 345 s) and then answers `waiting`; the
    dialog stays open, as it does when the plugin leaves, and once the user
    accepts, `status` reports the session. A second proposal for a chat
    whose dialog is open joins that dialog (its own values are not shown).
    With no window open the answer is `no_window` and nothing is kept. A new
    request bounces the Dock icon or flashes the taskbar button when no
    Athena window is in front (`hpcSessionAttention`); no window is raised
    and the focus is not taken. At most 8 dialogs are open at once
    (`too_many_dialogs`).
  - The answers of `session`: `accepted` with `session` (the values in
    effect), `changed` (the names of the values the user changed), `shell`
    and `environment` (`applied`; `failed` with `exit_code` and `output`;
    `not_applied` with `reason`); `waiting`; `cancelled`; `closed` (the
    settings were deleted under the dialog); `no_window`;
    `too_many_dialogs`; `invalid`; and the words of `status` for a cluster
    that is not set up, signed in or reachable (no dialog opens then).
  - Accepted sessions are in main's memory, one per chat, under the key of
    the chat's shell (`hpcChatKey`); a request with no chat id has the one
    session of the Profile. They are gone when the app quits. Before one is
    accepted `run` answers `session_required` and nothing reaches the
    cluster (`HpcRunSessions` in `hpc-run.ts`; `status` needs none).
  - On Accept the chat's shell is started from the session
    (`HpcShell.reset`, then one command through the driver): the chat's
    state on the cluster is removed, and a login bash in the working
    directory exports `SBATCH_ACCOUNT`, `SALLOC_ACCOUNT`, `SLURM_ACCOUNT`
    and the same three for the partition (what sbatch, salloc and srun
    read), then runs the environment setup. The driver keeps what that
    leaves, so the setup runs once. A session accepted for a chat that had
    one resets the chat's shell the same way; while a command of the chat
    still runs, the reset waits for the chat's next `run`.
  - A setup that fails (its last command's exit code is not 0, or it runs
    longer than 120 s and is interrupted) is not passed over: the `session`
    answer says `environment: "failed"` with the output, so does `status`,
    and a chat that was told by neither is answered `session_setup_failed`
    by its next `run`, once, before anything runs. A working directory that
    cannot be entered is `not_applied` / `start_folder_missing` until it can.
  - Dropped: row `F19` going off and the HPC settings being deleted
    (`HpcCluster.onReset`) close the open dialogs and drop every accepted
    session; so does quitting. A session is also over once the HPC user
    name is not the one it was accepted under. Signing out keeps the
    sessions.
  - The log says that a session was proposed, accepted or cancelled, and no
    value of one.
  - Tests: `electron/athena/hpc-agent-session.test.ts` (the rules; the
    sessions on the login node that runs real commands; the socket and the
    IPC channels as main installs them, with a stand-in window,
    `hpc-agent-session.test-helper.ts`; a claim of acceptance on the socket;
    the real plugin's `hpc_session`), `hpc-run.test.ts`, and
    `src/athena/managed/hpc-session-dialog.test.tsx`. **Not seen in a
    running Desktop:** the dialog itself, the bounce and the flash.
  - How the dialog reads (slice 47): one sentence at the top says what
    Athena asks for. The fields are `HpcField`s (`hpc-field.tsx`, the layout
    of the settings form) in the groups "Where it works" (working directory),
    "Slurm defaults" (account and partition side by side), "Environment"
    (the setup) and "Folders" (write folders). Above the groups, the first
    thing in the dialog's body in both its forms, is the callout that what
    the agent reads goes to the model (slice 48; until then it was under the
    read folders). The dialog is 42rem wide at
    most; the fields scroll inside it and the buttons stay in view under
    them, the main one (Accept, Use) filled and the other (Cancel, Edit)
    outlined. An Accept that is refused puts the cursor in the first field
    with a problem. "Same as last time" shows the saved session as a short
    list, one value a line (`hpcSessionSummaryRows`); the one-sentence
    summary (`hpcSessionSummary`) stays for a screen reader. What the dialog
    sends and when is unchanged.
- The session of a working directory, remembered (slice 20):
  `electron/athena/hpc-saved-sessions.ts`. Every Accept saves the session
  for its working directory, in place of the one saved there before.
  - The file: `$HERMES_HOME/athena/hpc-saved-sessions.json`, beside
    `hpc.json`, mode 0600, written whole and renamed: `{"v": 1, "sessions":
[{"workingDirectory": …, "account": …, "partition": …,
"environmentSetup": …}, …]}`, the newest first, one per working
    directory, at most 32 (the oldest goes). No user name, no password, no
    chat. It is read with the rules an accepted session passes: an entry
    that does not pass is left out, and another version reads as empty.
  - "Same as last time": when a chat that has no session yet proposes for
    a working directory with a saved session, and nothing it proposes
    differs from it (what it leaves out is taken from the saved session),
    the request says `sameAsLast: true` and the dialog opens as one line,
    "Same as last time" with a summary, and the buttons Use and Edit. Use
    sends the values back as they are; Edit shows the fields, and the
    dialog is the full one from there. Main treats both as any other
    Accept: the values are checked again, and saved.
  - The full dialog opens for a proposal that differs in any value, for
    another working directory, and for a chat that changes the session it
    already has.
  - Deleting the HPC settings removes the file (`HpcCluster.delete`).
    Signing out keeps it.
  - Tests: `electron/athena/hpc-saved-sessions.test.ts` (the file),
    `hpc-agent-session.test.ts` ("the session of a working directory,
    remembered"), `src/athena/managed/hpc-session-dialog.test.tsx` ("same as
    last time").
- The commands main refuses (slice 21): `electron/athena/hpc-deny-list.ts`,
  pure. Every command of `hpc_run` passes `hpcCommandCheck` in main before
  anything else is done with it (`HpcRunOptions.check`), so a request written
  straight to the socket is refused the same. A command the rules do not
  recognise runs.
  - The built-in list, which only a build changes: `sudo` and `su`
    (`denied_program`); another user named in `scancel`, `scontrol` or
    `squeue` (`other_user`: `-u`, `--user`, and for `scontrol` `--uid` and
    `user=`, `users=`, `userid=`, `uid=`; the user's own name, `$USER`,
    `$LOGNAME`, `$(whoami)` and `$(id -un)` are the user); a write to a
    shell startup file, `HPC_SHELL_CONFIG_FILES` (`shell_config_write`: a
    redirection to one, and `tee`, `sed -i`, `perl -i`, `cp`, `mv`, `ln`,
    `install`, `rsync`, `scp`, `rm`, `unlink`, `truncate`, `shred`, `dd of=`
    and the editors given one). Reading one runs.
  - The admin's list: `hpc.denied_commands` of the signed client config
    (`hpcDeniedCommands(snapshot)` in `hpc-cluster-config.ts`), at most 64
    bare program names, refused wherever one starts a part of a command line
    (`denied_by_admin`). It is read from the snapshot for every command, so
    a config sync takes effect with no build and no restart. It only adds:
    no value of it is read as taking a built-in entry off. An entry that is
    not a program name is dropped. The console control is a later slice.
  - Where a program is looked for: at the start, after `;`, `&&`, `||`,
    `|`, `&` and a new line, inside `$( )`, backticks, `( )`, `{ }` and
    `<( )`, after an assignment and a shell keyword, behind `env`, `nohup`,
    `time`, `nice`, `xargs`, `exec`, `command`, `builtin`, `timeout`,
    `stdbuf`, `setsid` and `ionice`, after `find -exec`, with a folder
    before it, in quotes, in the string of `bash -c`, `sh -c` and `eval`,
    and in a here document or here string given to a shell.
  - **It reads text and can be got around** (a variable that holds the
    program, a script written a moment ago, a command piped into a shell or
    given to `ssh` or `srun`, a file a program opens by itself, `conda
init`). `hpc-deny-list.test.ts` lists what it is known to miss. It stops
    mistakes; it is not a sandbox.
  - The answer: `{ status: "refused", code, program, message }`, the
    message one sentence that names what was refused and says that asking
    again will not help. Nothing is sent to the login node. `HpcRunOptions
.record` is told `refused:<code>`.
  - Recorded as a policy decision (`hpc-refusal-record.ts`), where the
    Guard's refusals are: a line in `policy-decisions.jsonl` with `kind:
"tool"`, `id: "hpc_run"`, `action: "refused"`, `mode: "enforce"`,
    `surface: "hpc"` and `target: "<code>:<program or startup file>"`, never
    the command. As in the Guard's lines, the same decision is written once
    in ten minutes.
  - A session's environment setup passes the same check
    (`HpcAgentSessionsOptions.refuses`): a setup that holds a refused
    command is the problem `not_allowed`, from the agent (`invalid`, no
    dialog) and from the dialog (the request stays open). It is recorded
    with `id: "hpc_session"`.
  - Tests: `electron/athena/hpc-deny-list.test.ts` (the table of command
    lines), `hpc-deny.test.ts` (over the socket on the login node that runs
    real commands, the config's list, the session's setup, the record).
- Pause cluster access (slice 36): one switch on the "HPC cluster" page
  (`hpc-settings.tsx`) that stops the agent's cluster access at once.
  - The switch is main's: `HpcCluster.setPaused` (`hpc-cluster.ts`), over
    `athena:hpc:pause` (`{ paused }`, row `F19`), preload
    `hpcCluster.pause(paused)`. The state every window is pushed
    (`athena:hpc:changed`) carries `paused: true` while it is on.
  - The stopping is in the local socket (`hpc-socket.ts`).
    `HpcSocketServer.admit` answers every request with the error `paused`
    while the switch is on, before the operation is looked up: `status`
    too, and a request written straight to the socket. When the switch is
    turned on, the requests being worked on are answered `paused`
    (`HpcSocketServer.pause`), the agent's running commands are hung up
    (`HpcShell.stop`), and its open session dialogs are closed
    (`HpcAgentSessions.closeDialogs`). While it is on the shell starts
    nothing and no session dialog opens or is answered, for a request that
    was past `admit` when the switch was turned.
  - Not touched: jobs and other processes already on the cluster, the
    sign-in and the connection, "Test connection", and the local models
    (the bridge holds the same connection and is told nothing).
  - Kept, so that turning the switch back goes on where it was: the
    sessions the user accepted, and each chat's shell state on the cluster.
    A command that was cut off saved what it had changed, as after any
    hang-up. The next request works with no new sign-in.
  - The switch is kept in `hpc.json` as `"paused": true` (left out while
    off), so it is still on after a restart. Saving the form keeps it.
    Delete removes the settings and keeps the pause (the file is then
    `{"v": 1, "paused": true}`): only the switch turns it off.
  - The plugin answers `paused` with one fixed text of its own in every
    tool (athena `PAUSED_TEXT`).
  - Tests: `electron/athena/hpc-pause.test.ts` (on the login node that runs
    real commands, with the real plugin when an athena checkout is there),
    `src/athena/managed/hpc-settings.test.tsx`. **Not seen in a running
    Desktop:** the switch itself.
- The session's folders and the file tool (slice 22, and slice 48): `hpc_files`
  lists and reads files on the cluster anywhere the user's account may, and
  writes and deletes them only inside the folders of the chat's accepted
  session.
  - **Reads go anywhere the account may (slice 48, the owner's decision of
    2026-12-07).** The cluster already controls access, so it is not the
    agent's job to limit what it reads: the read folders of slice 22 are
    gone, from the settings form ("More read folders"), the session dialog,
    the session (`readFolders`, `hpcReadFolders`, `read_folders` on the
    socket and in `status`) and the file tool and the transfer
    (`outside_read_folders`). What stays: the write folders and every rule
    about them, the refusal of `..`, and the administrator's denied folders
    (`hpc.denied_paths`), which refuse every operation, a read, a listing
    and a download too, on the path the login node resolves. What the agent
    reads goes to the model, so the settings page and the session dialog say
    at their top: "What the agent reads goes to the model. Ensure you are
    using a local model."
  - Older files and plugins: an `hpc.json` or a remembered-sessions file
    saved with read folders still loads, the old value is ignored, and the
    next save leaves it out (the sessions file stays version 2). The
    `session` operation takes a `read_folders` argument from an older
    plugin and ignores it (`RETIRED_ARGUMENTS` in `hpc-agent-session.ts`)
    instead of answering `bad_request`.
  - The folders are one more value of a session
    (`hpc-agent-session-types.ts`): `writeFolders`, a list of at most 16
    folders under the rules of the working directory (`folderList`,
    `hpc-cluster-types.ts`). The agent may write in the working directory
    and the write folders (`hpcWriteFolders`). On the socket they are
    `write_folders`; `status` reports them.
  - A proposal that names none is shown with the form's "More write
    folders" to write to. Until F23 it also proposed `/scratch/<user>`; the
    cluster has no such folder (scratch is local to a job), so that default
    is gone. A remembered session that names a `/scratch` folder keeps it.
    The settings form saves the extra list in `hpc.json`; the state carries it
    as text, one folder per line. The session dialog has a field for it.
  - Folders take effect on Accept, like every value: a proposal that waits
    in the dialog changes nothing (`HpcAgentSessions.folders`). A change of
    folders is a changed session, so it gets the full dialog.
  - The remembered sessions file is version 2 and holds the folders. A
    version 1 file is still read; its sessions have no accepted folders, so
    each gets the full dialog once.
  - The `files` operation (`hpc-files.ts`) is enforced in main. The login
    node works out where the path, each write folder and each denied folder
    really are, every link followed, in one `exec` of a fixed `sh` script
    (`hpc-files-node.ts`, script and arguments as base64); main compares, and
    refuses a write outside the write folders (`refused`, with
    `outside_write_folders` and one sentence) and anything under a denied
    folder (`denied_path`). `..` in a path is refused, not worked out. Nothing is
    written inside a write folder's `.athena` folder (`athena_folder`).
  - A refusal is a line in `policy-decisions.jsonl` (`hpc-refusal-record.ts`):
    `id` `hpc_files`, `target` the rule and the action, never the path. The
    same decision is written once in ten minutes, as for a command.
  - Bounds: a read answers at most 256 KiB from `offset` (64 KiB when not
    said) and says the file's size; a file with a NUL byte or that is not
    UTF-8 is `binary` and not returned; a write takes at most 1 MiB and
    replaces a file only with `overwrite`; a listing is `ls -lA`, cut at
    64 KiB. The HPC password is taken out of the content and the listing.
  - **The race main cannot close.** Between main's check and the step that
    acts, something on the cluster can swap a folder of the path for a link.
    The step resolves the path again and does nothing when it changed
    (`changed`), and a new file is made with `noclobber`. What is left is
    the moment between the step's own check and its act.
  - **The folders do not fence the shell.** `hpc_run` can read and write
    whatever the user's account can. The one text check added here:
    `chmod`, `chown` and `setfacl` on a path outside the write folders are
    refused (`outside_write_folders`, `hpc-deny-list.ts`). It judges only a
    path the text says in full, starting with `/`. Known to run: a relative
    path after `cd`, `~/…`, `$HOME/…`, any variable, a link inside a write
    folder that points outside, `find -exec chmod {}`, `xargs chmod`,
    `chgrp`, and a program that changes permissions itself.
  - Seams: `HpcFilesOptions.record` (what was asked and how it went, never
    content: slices 37 and 44); `writeRefusal` and the two folder checks in
    `hpc-files.ts` are where slice 25's denied paths went, and
    `HpcDenyOptions` where its text check went; slice 38's transfer checks
    its cluster path with `hpcResolve` in `hpc-files.ts` the same way; slice
    24's ask-first cards are `before_call` in the plugin.
  - Tests: `electron/athena/hpc-files.test.ts` (on the login node that runs
    real commands, over the socket with a stand-in window, and with the real
    plugin when an athena checkout is there), `hpc-deny-list.test.ts` (the
    table for `chmod`, with what it misses),
    `src/athena/managed/hpc-session-dialog.test.tsx`,
    `hpc-settings.test.tsx`. **Not seen in a running Desktop:** the two
    fields. **Not run on the cluster:** `sh`, `base64`, `readlink`, `stat`
    and `tail -c` as the script uses them.
- The trash (slice 23): `hpc_files` `delete` moves a file or a folder to
  the trash, and `restore` puts it back.
  - Where: `<write folder>/.athena/trash/<UTC time>-<random>/<name>`, in the
    write folder the item is in (the deepest one), with `.athena-origin`
    beside it holding the path it came from. One folder per delete, so two
    deletes of one name never meet. The move never leaves the write folder.
    When the item is on another file system than its write folder (a mount
    inside it), nothing is deleted (`other_filesystem`): the trash never
    copies. With a link in place of `.athena` or of the trash, there is no
    trash: a delete does nothing (`failed`), and nothing is listed or
    emptied through the link.
  - A delete does not follow the last name: a link goes to the trash, not
    what it points at. A folder of the session itself is not deleted
    (`session_folder`), and nothing inside `.athena` (`athena_folder`).
  - `restore` takes the `trash_path` a delete answered. It puts the item
    back where `.athena-origin` says, when that is inside the same write
    folder, and never over something that is there (`exists`: the item
    stays in the trash). What `.athena-origin` says is checked like any
    path: it is a file on the cluster.
  - `trash` lists the items (at most 200) and the size; `empty_trash`
    removes the trash of every write folder of the session for good. The
    agent's `empty_trash` asks the user first on a hermes approval card:
    the plugin's `pre_tool_call` hook, with a rule key of its own per call.
    **Main cannot tell whether the card was shown**, so a request written
    straight to the socket empties the trash; the card guards against a
    mistake (slice 06 says what skips a card).
  - Nothing is removed from the trash by age. It counts against the quota
    until it is emptied.
  - The settings page: "Trash" on the "HPC cluster" page shows the size
    and has "Empty trash", which asks once more. `hpc-trash.ts`, over
    `athena:hpc:trash` (`{ action: 'size' | 'empty' }`, row `F19`), preload
    `hpcCluster.trash(action)`. (With row `F20` on the channel also lists the
    items and restores one: "The trash on the page (slice 11)", below.) It covers the trash of the project folder,
    the form's extra write folders and the working
    directory and write folders of each remembered session. It is the
    user's own act: it works while cluster access is paused.
  - Tests: `electron/athena/hpc-trash.test.ts`,
    `src/athena/managed/hpc-settings.test.tsx`. **Not tested:** a delete
    across two real file systems (the test computer has one), and the card
    in a running hermes.
- The folders the lab has denied (slice 25): `hpc.denied_paths` of the
  signed client config, at most 32 full paths of folders on the cluster
  (`hpcDeniedPaths(snapshot)` in `hpc-cluster-config.ts`; an entry that is
  not a full path as athena's schema takes one is dropped). It is read from
  the snapshot each time it is needed, so a config sync takes effect with no
  build and no restart. The bundled default names none: with no verified
  config, or an empty list, nothing changes. The console control is a later
  slice.
  - The rule is `deniedFolderOf` (`hpc-cluster-types.ts`): a folder is
    denied when it is one of the list or inside one. A folder above a denied
    one is not: it can be a session's folder, and what is under the denied
    one is still refused by the file tool.
  - The settings form: `HpcCluster.save` passes the list to
    `checkHpcSettings`, which refuses the project folder and each write
    folder that is denied, with the problem `denied_path`. The form
    shows the reason on the field. Only main holds the list; the form
    learns of it from main's answer.
  - The session dialog: `HpcAgentSessions.check` refuses a working
    directory and a write folder the same way. From the
    agent the proposal is answered `invalid` and nothing is shown; from the
    dialog the request stays open and the field says why. A session
    accepted, or remembered, before a folder was denied keeps its values:
    the file tool is what holds then. A remembered session, or saved
    settings, that name a folder denied since are refused when they are
    proposed again, so the agent has to name the folders itself.
  - `hpc_files`: the node resolves each denied folder in the same step as
    the path and the session's folders (`hpcResolve`), and main refuses a
    path that ends in one, or inside one, with `denied_path`: for `list`,
    `read`, `write`, `delete` and `restore`, whatever the session says, also
    through a link, and also when the config names the folder by a link.
    Recorded as `denied_path:<action>`, never the path.
  - `hpc_run`: a command whose text names a denied folder is refused
    (`denied_path` in `hpc-deny-list.ts`), and so is a session's
    environment setup that does (`not_allowed`). The folder, or a path under
    it, is looked for in every word of a command, in the target of a
    redirection either way, and in a here document or here string; `//` and
    `/./` are read as a shell reads them, and `..` is worked out in a word
    that is a full path. Recorded as `denied_path:<the folder as the config
names it>`, never the command.
  - **The check on `hpc_run` reads text.** Known to run: a relative path
    after `cd` to the folder above, a path put together from a variable or a
    command, a pattern that finds the folder (`/hpf/pat*`), a link that
    leads there, a name that is encoded or read from a file, an array
    assignment, a script, and a command on a folder above (`ls -R /hpf`).
    Known to be refused though harmless: a command that only mentions the
    path (`echo`, a commit message). It stops a mistake, not a determined
    model; `hpc-deny-list.test.ts` pins both lists.
  - The command line of the resolve step grows with the list, which is why
    the schema bounds it (32 folders of at most 512 characters): with the
    session's folders it stays under the 128 KiB one argument may have on
    Linux.
  - Tests: `electron/athena/hpc-denied-paths.test.ts` (the list, the form's
    rules and `HpcCluster.save`, and over the socket on the login node that
    runs real commands: the dialog, the file tool through a link, the
    command, the record, an empty list, a list that changes),
    `hpc-deny-list.test.ts` (the table), `hpc-settings.test.tsx`,
    `hpc-session-dialog.test.tsx`. **Not exercised:** a signed sync into a
    running Desktop (the tests change what the snapshot returns), and the
    real cluster.
- Ask before destructive commands (slice 24): `electron/athena/hpc-ask-first.ts`.
  A command of `hpc_run` that is destructive in a way the trash does not undo
  shows the user a hermes approval card before it runs. Everything else runs
  with no card.
  - The kinds, in the Desktop's code (`HPC_ASK_FIRST_KINDS`):
    `rm-recursive` (`rm` with `-r`, `-R` or `--recursive`); `find-delete`
    (`find … -delete`); `mv-bulk` (`mv` of two or more sources, or of a
    source that is a pattern); `overwrite` (a redirection that empties its
    target: `>`, `>|`, `&>`; not `>>`, and not to `/dev/…`);
    `write-outside` (the target of a redirection, or what `cp`, `mv`, `rm`,
    `tee`, `ln`, `install`, `rsync`, `scp`, `truncate`, `shred`, `unlink`,
    an editor, `sed -i`, `perl -i`, `dd of=`, `touch`, `mkdir` or `rmdir`
    changes, when it is a full path outside the write folders of the chat's
    session and not under `/dev/`).
  - The admin's list: `hpc.ask_first_commands` of the signed client config
    (`hpcAskFirstCommands(snapshot)`), at most 64 bare program names; a
    command that starts one is of the kind `admin:<program>`. Read from the
    snapshot for every request, so a config sync takes effect with no build
    and no restart. It only adds. The deny list is looked at first, so a
    program on both admin lists is refused, not asked.
  - Who decides and who asks. The list and the matching are in main. The
    `athena_hpc` plugin holds neither: its `pre_tool_call` hook asks main
    over the socket before hermes runs an `hpc_run` call, and for a command
    of the list answers hermes `approve` with the card's text (the whole
    command, and one sentence per kind) and a rule key.
  - The socket's `ask_first` operation: `{ command, chat? }` →
    `{ status: "ask", kinds: [...] }`, `{ status: "run" }` or
    `{ status: "refused", code }` (the deny list's word; `run` is what
    refuses and records). It needs no sign-in, sends nothing to the cluster
    and records nothing. A chat with no accepted session is answered `run`:
    its command will be answered `session_required`. Its deadline is 5 s;
    the plugin waits less than that, since hermes gives a hook 30 s.
  - The rule key is `hpc:<kinds>`: the kinds of the command, sorted and
    joined by `+` (`hpc:rm-recursive`, `hpc:overwrite+rm-recursive`,
    `hpc:admin:sbcast`). Hermes remembers "Allow this session" under that
    key, per chat and in memory, so it covers that kind of command, or that
    combination, in that chat only.
  - When main cannot be asked. No Desktop, cluster access paused, or the
    tools off: no card, since nothing can run and `hpc_run` says why. Main
    is there and gives no usable answer (an older Desktop without the
    operation, no answer in time): a card each time, with a rule key of its
    own, that says Athena could not check the command.
  - The reader is the deny list's (`walkHpcCommand` in `hpc-deny-list.ts`):
    the two lists find a program in the same places and miss the same
    things.
  - `HERMES_YOLO_MODE`: hermes reads it when the backend starts and then
    shows no approval card at all. `athenaBackendParentEnv`
    (`backend-approval-env.ts`) takes it out of the environment `main.ts`
    starts a local backend with, while row `F19` is on in an Athena build;
    with the row off, and in a stock build, the environment is handed on as
    it is. **Not covered:** a backend that was already running when the
    Desktop started, a `HERMES_YOLO_MODE` line in the Profile's own `.env`,
    `approvals.mode: off` (possible once row S44 is on) and cron's approve
    mode. The per-chat switch (`/yolo`) is row S118b, which is not in an
    Athena build.
  - **What it is worth.** The card is hermes's, and main never hears of it:
    main cannot tell a command the user accepted from one that never had a
    card, and a request written straight to the socket runs with no card.
    The check reads text (`hpc-ask-first.test.ts` lists what it is known to
    miss: a program in a variable, a script, `git clean`, `rsync --delete`,
    `find -exec rm`, `mv $FILES`, an overwrite by `cp`, a relative path
    after `cd`). So the ask-first list guards against the model's mistakes
    and is not a boundary. The deny list and the folder checks of the file
    tool are what main enforces whatever a card did.
  - **Noisy on purpose, for the owner to weigh:** every `>` to a file asks,
    because the text does not say whether the file exists. "Allow this
    session" on the first such card ends it for the chat.
  - "Always allow…" in the card's menu is hermes's and is not hidden: that
    needs a change in an upstream file. In Athena it is not saved while row
    S46 is off.
  - Tests: `electron/athena/hpc-ask-first.test.ts` (the table; the admin's
    list; the operation over the socket on the login node that runs real
    commands; the real plugin's hook when an athena checkout is there),
    `backend-approval-env.test.ts` (the environment, and that `main.ts`
    uses it for each backend start). **Not run:** the card in a running
    hermes or Desktop (Run, Reject, "Allow this session" across two chats),
    and a Desktop really started with `HERMES_YOLO_MODE=1`.
- Copy a file between this computer and the cluster (slice 38):
  `electron/athena/hpc-transfer.ts`, the socket's `transfer` operation, which
  is what the `hpc_transfer` tool does. One file per request, at most
  `HPC_TRANSFER_MAX_BYTES` (100 MB, the plan's open question 9). Folders
  are not copied.
  - The request: `{ direction: "upload" | "download", local_folder,
local_path, cluster_path, overwrite?, chat? }`; any other argument is a
    `bad_request`. The answer: `{ status: "uploaded" | "downloaded", bytes,
cluster_path, local_path, replaced }` (the two paths as they really
    are); `{ status: "refused", code, message }`; `{ status: "too_large",
size, limit_bytes }`; or only a status (`session_required`, the words
    of `status` for a cluster that is not reachable, and the problems
    listed in `HpcTransferProblem`).
  - The cluster side is checked as the file tool checks, with `hpcResolve`
    on the path the login node resolves: an upload must end inside a write
    folder and outside its `.athena` folder (`outside_write_folders`,
    `athena_folder`), a download may come from anywhere the user's account
    may read (slice 48; until then from a read folder), and neither may be
    under a folder of `hpc.denied_paths` (`denied_path`). It needs an accepted session.
  - **The side on this computer** (`hpcLocalFile`). The file must be inside
    `local_folder`, the chat's working folder, where both really are
    (`realpath`, every link followed): `outside_local_folder`. Whatever the
    folder, main refuses a path with a part that starts with a dot below
    the folder (`.ssh`, `.env`, `.git`), and anything inside the Profile
    (`$HERMES_HOME`), `~/Library`, `~/Applications`, `~/AppData` or
    `~/.ssh`: `protected_local_path`. And main does not take as the folder
    the file system's root, the home folder or a folder above it, or a
    folder inside a protected one: `local_folder_too_wide`. A download goes
    into a folder that is there; none is made.
  - **Who says which folder is the chat's:** the plugin, which reads it
    from hermes at call time (the folder the Desktop opened the chat in:
    `host_workspace` or `cwd` of hermes's record for the chat, else the
    Profile's configured working folder), never from the tool's arguments
    and never from the shell's current directory. Main cannot check that
    the folder is the chat's: any program of the user's can send another
    one over the socket. So the folder keeps the model to the chat's own
    files, and the rules of the paragraph above are what main holds
    whatever folder it is told. **Decided here, for the owner to confirm:**
    a chat whose working folder is the home folder can transfer nothing.
  - Size: an upload over the limit is refused when the file is measured on
    this computer, before anything is sent to the login node; a download
    when the node says the file's size, before it sends a byte of it.
  - Nothing is replaced unless the request says `overwrite`: an upload
    answers `exists`, a download `local_exists`. With it, only a plain file
    is replaced, never a folder or a link.
  - The cards are the plugin's (`pre_tool_call`, athena `transfer_card`):
    before every download, because it takes data off the cluster, and
    before a call with `overwrite`; each with a rule key of its own, so
    each time is asked. **Main cannot tell whether a card was shown**: a
    request written straight to the socket transfers with no card (slice
    06). The size limit and the folder rules on both sides are main's,
    whatever a card did.
  - How the bytes travel: on an `exec` channel of the connection main
    holds, through two steps of the file script (`hpc-files-node.ts`): `put`
    reads the file on its input, writes it beside the target
    (`<name>.athena-part.<pid>`) and moves it into place when every byte
    arrived (`mv -n` unless it replaces); `get` answers the size and then
    the file's bytes as they are. A download is written to
    `<name>.athena-part-<random>` beside its place (mode 0600) and linked
    or renamed into place when whole. What is cut off (a time limit of
    300 s, a dropped connection, whoever asked leaving) is removed. **Not
    SFTP**, though the plan names it: the login node's SFTP server would
    resolve paths apart from the one script that checks every other file
    request, and the tests' login node has none.
  - A file's bytes are not text: they are not scrubbed and not returned.
    The answer holds paths and sizes. Slice 39 owns the leak sweep of this
    path.
  - A refusal is a line in `policy-decisions.jsonl` with `id`
    `hpc_transfer` and `target` the rule and the direction, never a path.
    `HpcTransferOptions.record` is told of each request (the two paths as
    asked, the size, how it went) for slices 37 and 44; nothing reads it
    yet.
  - Tests: `electron/athena/hpc-transfer.test.ts` (on the login node that
    runs real commands, between two throwaway folders: 3 MB of binary there
    and back, the limit, the folders on both sides, links, the protected
    places, overwrite, nothing left half; over the socket with the policy
    decisions; the real plugin's tool and its cards when an athena checkout
    is there). **Not run:** a 100 MB file over a real link (the time limit
    may be short for a slow one), Windows paths, hermes's record of a
    chat's folder in a running Desktop, and the cards in a running hermes.

## HPC see and steer (F20)

Plan: okf `backlog/2026-12-07-hpc-see-and-steer`. Feature row `F20`, "HPC
see and steer", keep (on by default), after `F19` in
`electron/athena/feature-registry.ts` and in athena's copy of
`features.json`. With the row off, or in a stock build, the Desktop is as
F19 left it. `electron/athena/hpc-view-types.ts` names the row
(`HPC_VIEW_FEATURE`), the status item's id and entry, and the HPC page's
path and entry. New channels will
be named `athena:hpc:view:*`: row F19's wildcard lets them register, and
each handler also asks row F20's flag.

- **The HPC item in the status bar (slice 01).**
  - A contribution to `statusBar.right` with id `athena-hpc`, registered at
    boot (`managed/boot.ts` › `installHpcStatusItem`,
    `managed/hpc-status-item.tsx`). No upstream file is edited: the status
    bar already filters contributed items by `statusbar:<id>`, and
    `statusbar:athena-hpc` is row F20's entry. The item also asks the row's
    own flag (`$hpcViewOn`), so a stock build shows nothing.
  - What it says is `$hpcConnection` (`managed/hpc-connection.ts`), worked
    out from what main already sends: `$hpcBridge` (local models) and
    `$hpcCluster` (row F19). Nothing new is asked of the cluster. States:
    not connected, connecting, connected (the user name), agent paused
    (connected, and the cluster's pause is on), connection lost (the
    bridge is down for a reason that is not the sign-in; the reason is in
    the popover). A refused password is "not connected", not "lost".
  - Shown when row F20 is on and local models (the switch, row F05, at
    least one model for the role) or the HPC cluster (row F19, settings
    saved) are set up. While row F20 is on, main's cluster state is
    followed on every page (`followHpcConnection`); with it off only the
    open Settings page follows it, as before.
  - Not connected, a click calls `connectToHpc`: with local models the
    sign-in dialog when main holds nothing, else a connect with what main
    holds (`offerConnect`); with the cluster alone main's connection test,
    which opens the same dialog when main holds nothing
    (`testHpcCluster`). The dialog's title is "Connect to the HPC" for
    every purpose (`HPC_CONNECT_TITLE`).
  - Otherwise a click opens a popover: the state in words and the user
    name, the role's local models with their state, "Pause agent" /
    "Resume agent" (only with the cluster set up; `pauseHpcCluster`, the
    switch of Settings › HPC cluster), and "Disconnect"
    (`disconnectFromHpc`: the bridge's `disconnect` and the cluster's
    `signOut`, each a sign-out of the HPC as a whole).
  - Later slices add to the item with contributions, not edits
    (`HPC_STATUS_AREAS`): `athena.hpcStatus.detail` (after the label: the
    job count), `athena.hpcStatus.sections` (in the popover: the jobs),
    `athena.hpcStatus.actions` (the popover's links: "Open HPC").
    `useCloseHpcStatusPopover` closes the popover from one of them.
  - Tests: `electron/athena/feature-registry-f20.test.ts`,
    `managed/hpc-status-item.test.tsx` (main stood in). **Not run:** the
    item in a running Desktop against a real login node.
- **Connect on the home page and in the composer (slice 02).**
  - `managed/hpc-connect-offers.tsx`, registered at boot
    (`installHpcConnectOffers`) while row F20 is on in the Athena build.
    Two contributions with source `athena`; **no upstream file is edited**
    (the plan's open question 13: the empty chat already has a slot).
  - **Home page.** A `chat.empty` contribution (`athena-hpc-home-connect`,
    order -999: right after the splash of `brand-plugin.tsx`, which ends
    with the tagline). While `$hpcConnection.shown` and the state is not
    connected: "Not connected to the HPC · Connect"; lost: "Connection to
    the HPC lost: <reason> · Connect"; connecting: "Connecting to the HPC…"
    with no link; connected or agent paused: nothing. Connect is
    `connectToHpc()`.
  - **Composer.** A `composer.top` contribution
    (`athena-hpc-composer-connect`). It reads its own chat from
    `useComposerSession()` and that chat's model as `model-switch.tsx`
    does (the primary composer: `$currentModel`; a tile:
    `$sessionStates[id].model`). When the model is one of the role's local
    models (`localModels.configured`, by id) and the bridge is not up
    (`bridgeStatus($hpcBridge)`), it says "Connect to the HPC to use
    <label>" with Connect; while the bridge is connecting, "Connecting to
    the HPC…" with no button. A hosted model, the bridge connected (even
    with the model's own server down), or no local models: nothing.
  - **What was there before, and how the two live together.** A chat on a
    local model that is not connected is moved to the role's default
    between turns, with the toast "<model> is not connected. Switched to
    <default>." and its Connect button (F05 slice 08,
    `reconcileModelSessions`). That is unchanged, so the composer line
    shows only while the chat is still on the local model: the up-to-30 s
    wait while main is on its way, during a turn, when the switch failed,
    and when the role has no other model. In the last two the composer's
    "No model available. Contact your administrator." notice and its
    send-time toast used to show: with row F20 on the notice gives way to
    the line in that composer, and the cancelled send says "Connect to the
    HPC to use <label>." with Connect (`hpcOfferForChat`, asked by
    `model-switch.tsx`). With row F20 off both are as before.
  - Both follow main with no reload (`$hpcConnection`, `$hpcBridge`).
  - Tests: `managed/hpc-connect-offers.test.tsx` (the app's
    `ChatEmptySlot` with the splash, and the app's `ChatBar`; main stood
    in). **Not run:** in a running Desktop.
- **Connected at launch (slice 03).**
  - Main only. Once the app is ready (the moment the saved password can be
    read: `HpcSessions.openWithSaved`), in the Athena build with rows F19
    and F20 on, the HPC cluster settings saved and a password saved on this
    computer, the cluster asks for its connection as a holder
    (`HpcCluster.connectAtLaunch`, told by `HpcSessions.onSavedReadable`;
    `HpcSessionHold.openLater`). The status item then says connected with
    no click: the cluster's `athena:hpc:changed` carries it, as after any
    sign-in. The renderer is not changed.
  - Nobody is asked anything at launch. With no saved password nothing is
    dialed. The saved password is tried on one login host: when the local
    models name another login host, the second session is opened only once
    the first host accepted it, so a refused one is sent to one host, once;
    it is then removed (as before) and the cluster lets go of its session.
  - The agent's pause does not stop it: the connection opens, the tools
    still answer `paused`.
  - A login host that cannot be reached is tried again with the session's
    backoff (at most every 15 s, each attempt giving up after 10 s) while
    the app runs, as for a connection that was lost and as the local
    models' bridge does; a sign-out, Disconnect, "Delete settings" or a
    failed "Test connection" ends it. With two login hosts the cluster's
    waits until the local models' host has accepted the sign-in.
  - It asks once, at launch. After a sign-out, Disconnect or "Delete
    settings" nothing connects by itself; saving the settings during a run
    does not connect.
  - With row F20 (or F19) off, or in a stock build, launch is as before:
    only a session a holder asked for (the local models') is opened with
    the saved password.
  - Once connected at launch the watch of Athena's jobs
    (`hpc-job-watch.ts`) reads at its next pace; it still never signs in.
  - Tests: `electron/athena/hpc-launch.test.ts` (main installed as in the
    app, loopback login hosts, a stand-in secret store). **Not run:** a
    launch of the real Desktop against a real login node.
- **The connection once in Settings (slice 04).**
  - With rows F19 and F20 on, the connection is shown in one place,
    Settings › HPC cluster. Settings › Model › "Local models"
    (`managed/local-models-settings.tsx`) then shows each local model's
    state and one link, "HPC connection", which opens that page; its own
    "Connection to the HPC" row (Connect / Disconnect), "Remembered HPC
    username" (Forget) and the link "HPC cluster settings" are not
    rendered. Nothing was deleted: the section picks one of two renders.
  - The switch (`elsewhere`) asks: row F20 (`$hpcViewOn`), row F19
    (`$hpcClusterOn`), the entries `settings:hpc` and
    `settings-control:hpc-cluster`, and that main has answered for the
    cluster (`$hpcCluster` is not null: the page renders nothing before
    that). With any of them missing, Local models is as F05 slice 08 and
    F19 slice 45 built it, so Connect is never out of reach.
  - The strip of Settings › HPC cluster (`HpcStatusStrip`,
    `managed/hpc-settings.tsx`) gains, with row F20 on: "Connect" beside
    "Test connection" while `$hpcConnection` says not connected or lost
    (`connectToHpc`); one line with the state of the whole connection
    while the role has local models and the cluster's own line does not
    say it; the sign-out as "Disconnect" (still "Forget" while a password
    is saved on this computer), shown also while only the local models
    are connected, and asking `disconnectFromHpc` (the HPC as a whole);
    and, until the cluster settings are saved, "Remembered HPC username"
    with "Forget user name" (`forgetHpcUser`, hpc-connection.ts: the
    bridge's `forgetUser`). Once the settings are saved the user name is
    the form's field and "Delete settings" forgets it, so the row goes.
  - **Local models and no cluster settings saved.** The strip works
    before the form is filled: Connect, Disconnect, the saved password and
    the remembered user name are all there while the pill says "Not set
    up". Chosen over keeping the Local models block until the cluster is
    set up, so that with the two rows on there is always exactly one place.
  - With row F20 off the strip is as F19 built it ("Sign out", no Connect).
  - Tests: `managed/hpc-settings-connection.test.tsx` (main stood in with
    `hpc-view-fixture.ts`, which gained `fakeHpcBridge` and a cluster that
    is not set up). **Not run:** in a running Desktop.
- **The HPC page (slice 05).**
  - A page at `/hpc` (`HPC_PAGE_ROUTE`, `electron/athena/hpc-view-types.ts`)
    and a row "HPC" in the left navigation, from `managed/hpc-page.tsx`
    (`installHpcPage`, called in `managed/boot.ts`). They are contributions
    to `routes` and `sidebar.nav`, with id `athena-hpc-page`; no upstream
    file is edited. A third contribution, to `sidebarNav.prefs` (`order`,
    ordered last so a plugin's order wins), puts the row right below
    Artifacts: contributed rows otherwise go after Scheduled jobs. The
    sidebar lights the row up at its route, as for every contributed row.
  - All of it is registered only while `$hpcPageOn` holds: rows F19 and F20
    on, in the Athena build. The config main verified is in the preload's
    snapshot, so the route is there before the app renders, and the
    shell's own restore of the remembered route goes back to `/hpc` after
    a reload.
  - The path's entry is `route:/hpc`, on row F20, so the app route guard,
    in-app open targets and OS deep links (`hermes://open/hpc`) judge it as
    every other page (`electron/athena/app-locations.ts`). Row F19 has no
    entry for it: `useAppRouteGuard` (`managed/entry-point-guards.ts`)
    also asks `useHpcPageRefused`, and goes to the new chat with the usual
    notice. A stock build is left as it is: no page, no guard.
  - The header shows `$hpcConnection` as the status item does (the same
    sentence and dot, `hpcStatusSentence`, `HPC_STATUS_DOT`), the user
    name, the login host (`$hpcCluster.host`), "Pause agent" / "Resume
    agent" (`pauseHpcAgent`, only with the cluster set up) and "HPC
    settings" (`openHpcSettings`).
  - Not set up (the settings are not saved): a line and "Open HPC
    settings", and no section. Not connected or connection lost: a line and
    "Connect" (`connectToHpc`). The page itself asks the cluster nothing.
  - **Sections.** Later slices add Jobs, Agent sessions and Trash with
    `registerHpcPageSection({ id, order, title, Section })` (area
    `athena.hpcPage.sections`), with no edit to the page. The page renders
    the title and `<Section connected={…} />`, lowest `order` first (Jobs
    10, Agent sessions 20, Trash 30), while the cluster is set up.
    `connected` is true while connected, the agent paused or not; a
    section asks the cluster nothing while it is false.
  - "Open HPC" in the status item's popover is contributed from the same
    file to `athena.hpcStatus.actions`: it closes the popover and opens the
    page. It is there only while the page is.
  - Tests: `managed/hpc-page.test.tsx` (the app's sidebar, restore, route
    guard and status bar; main stood in),
    `electron/athena/feature-registry-f20.test.ts`. **Not run:** the page
    in a running Desktop.
- **The user's jobs (slice 06).**
  - **Main.** `athena:hpc:view:jobs` (`HPC_VIEW_CHANNELS`,
    `electron/athena/hpc-view-types.ts`; `window.athenaDesktop.hpcView.jobs`
    in `preload-bridge.ts`) answers the signed-in user's queue and the jobs
    that ended in the last 7 days. `electron/athena/hpc-view.ts` holds it
    (`HpcViewJobs`, `installAthenaHpcView`, called from
    `installAthenaHpcSocket`, so `main.ts` is not edited). It reads with
    `readHpcJobs` on main's own channel, as `hpc_jobs` does, with
    `detail: true`: an opt-in of `hpc-queue.ts` that also asks the account
    and the number of nodes (`%a`, `%D`; `Account`, `NNodes`), before the
    name. Without it the read is as F19 left it.
  - The request is `{ refresh? }` and nothing else: one that names a user
    or a path answers `bad_request` and reads nothing. One row per job or
    array (`HpcViewJob`): id, name, phase (`running`, `waiting`, `ended`),
    state (an array's tasks counted by state), the reason while it waits,
    partition, account, elapsed and limit, nodes, when it ended, whether
    Athena submitted it (`athenaQueued` of `hpc-job-list.ts`: an id in
    `hpc-jobs.json`, or the tag while queued) and the chat's id
    (`HpcKeptJob.session`; null for a job tagged on another computer).
  - The guard is `hpcViewChannel`: F19's `hpcWindowChannel` (the Athena
    build, row F19, the main frame of an app window) and row F20. Later
    `athena:hpc:view:*` channels use it too.
  - Main signs in with `signInQuietly` and never asks; not set up or not
    signed in it answers `not_configured` or `not_signed_in`. It works
    while the agent's access is paused. The read is kept for 30 s per
    connection (`HPC_VIEW_JOBS_KEPT_MS`); `refresh: true` reads again, and
    requests that arrive together share one read. The Athena marks are
    worked out for each answer. Text passes the password scrubber. The
    watch is not involved: no end is marked as told
    (`HpcJobWatch.takeUntold` stays `hpc_jobs`'s).
  - **Renderer.** `managed/hpc-jobs-view.ts` is the store: `$hpcJobsView`
    (jobs, loading, failure), `$hpcJobsReadable` (rows F19 and F20, the
    cluster set up, connected or paused), `$hpcActiveJobs`,
    `readHpcJobsView({ refresh? })`, and for the chat's chip (slice 10)
    `hpcJobsOfChat(jobs, chat)` and `useHpcChatJobs(chat)`.
    `followHpcJobsView` holds the one timer: a read when the HPC becomes
    connected, then every 2 minutes for the status item, once a minute
    while the HPC page is open (`watchHpcJobsPage`), and none while the
    window is hidden (`document.visibilityState`) or the list is not
    readable. Not readable, the list is emptied.
  - `managed/hpc-jobs-section.tsx` (`installHpcJobsView`, from
    `managed/boot.ts`, registered only while `$hpcPageOn` holds) adds the
    section "Jobs" with `registerHpcPageSection` (order 10): the table,
    Refresh, "Only from Athena", the mark "Athena", and "Open chat"
    (`requestRoute(sessionRoute(chat))`). Not connected it says so in
    one line (the page's notice has the one Connect button). It also
    contributes "· 2 jobs" to
    `athena.hpcStatus.detail` and up to five running or waiting jobs, with
    "and N more", to `athena.hpcStatus.sections`. No upstream file is
    edited. `HpcJobRowActions` is the cell of a row's actions;
    `HpcViewJobs.forget()` drops main's kept read.
  - Tests: `electron/athena/hpc-view.test.ts` (the loopback login node with
    stand-in `squeue` and `sacct`), `managed/hpc-jobs-section.test.tsx`
    (main stood in). **Not run:** against real Slurm (`%a`, `%D` and
    `NNodes` are read from the stand-ins only), or in a running Desktop.
- **One job's output, its cancel, and "Cancel all Athena jobs" on the page
  (slice 07).**
  - **Main.** `electron/athena/hpc-view-job.ts`, registered by
    `installAthenaHpcView` behind `hpcViewChannel`:
    `athena:hpc:view:job-output` (`hpcViewJobOutput`) and
    `athena:hpc:view:job-cancel` (`hpcViewJobCancel`); in the preload
    `hpcView.jobOutput(id)` and `hpcView.jobCancel(id)`. A request is
    `{ id }` with a Slurm job id and nothing else; anything more (a path, a
    user) answers `bad_request` and asks the cluster nothing. Both are the
    user's own acts: they work while the agent is paused, sign in with
    `signInQuietly`, open no dialog, and record no policy refusal.
  - **Output.** Main asks the cluster whose the job is (`hpcJobOwner`,
    `hpc-queue.ts`: the queue's lines for the id, else the accounting, as
    `cancelHpcJob` checks; the same step reads `scontrol show job`'s
    `StdOut` for a job of the user's that Slurm still knows). The path is
    `HpcKeptJob.output` of `hpc-jobs.json`, else Slurm's; never the
    request's. It is resolved with `hpcResolve` (links followed) together
    with `hpc.denied_paths`, read from the config for every request, and a
    file under a denied folder answers `denied_path`. The file tool's
    `read` step reads it (`changed` when the path leads elsewhere by then):
    the last 16 KiB (`HPC_VIEW_OUTPUT_BYTES`), cut on a whole character.
    Bytes that are not text answer `not_text`. The text passes the password
    scrubber. Other answers: `other_user`, `not_found`, `no_output_file`,
    `file_missing`, `unreadable`. Nothing of the path or the text is
    logged, and the answer goes to the window only: not to the socket, the
    daemon or a file.
  - **Cancel.** `cancelHpcJob`, which runs `scancel` only when the queue
    says the job is the user's; another user's job answers `other_user`.
    A job no longer queued answers `already_ended` with its state. After
    the cluster was asked, `HpcViewJobs.forget()` drops the kept list. A
    cancel is logged by job id only.
  - **Renderer.** `managed/hpc-jobs-view.ts`: `readHpcJobOutput(id)` and
    `cancelHpcViewJob(id)` (which then reads the list with
    `refresh: true`). `HpcJobRowActions` has "Output" for a job that runs
    or ended (`HpcJobOutputDialog`: id, name, the text in a monospace area
    scrolled to its end, Refresh, the failure in words,
    `HPC_JOB_OUTPUT_FAILURES`) and "Cancel" for a job that runs or waits
    (the app's `ConfirmDialog`: "Cancel job 123?", "Cancel job" / "Keep
    it"; a refusal in words, `hpcJobCancelFailure`). The output is kept in
    no store.
  - **"Cancel all Athena jobs"** (F19 slice 30) is now
    `managed/hpc-athena-jobs.tsx` (`HpcAthenaJobsRow`, strings
    `HPC_ATHENA_JOBS`, still spread into `HPC_SETTINGS`), over the same
    `athena:hpc:jobs`. With the HPC page there it is under the Jobs table
    (it counts again when Athena's queued jobs in the list change, and the
    list is read again after it cancels), and Settings › HPC cluster shows
    one line with "Open HPC" in its place. With row F20 off the row is in
    Settings as slice 30 built it.
  - No upstream file is edited (`ConfirmDialog`, `Dialog` and `ListRow`
    are used as they are).
  - Tests: `electron/athena/hpc-view-job.test.ts` (the loopback login node
    with stand-in `squeue`, `sacct`, `scancel`, `scontrol`),
    `managed/hpc-jobs-section.test.tsx`, `managed/hpc-settings.test.tsx`.
    **Not run:** against real Slurm (whether `scontrol` still names
    `StdOut` for a job that just ended, and `%` patterns in a kept path),
    or in a running Desktop.
- **The agent's sessions, for the windows (slice 08).** Main and the
  preload only, with the store later slices build on; no screen yet.
  - **What main keeps.** `Accepted` and `Open` in `hpc-agent-session.ts`
    carry `chat`, hermes's id of the chat as the plugin sent it (the same
    id as `HpcKeptJob.session` and `HpcViewJob.chat`; null for the
    Profile's shell). In memory only: it is in no file and is never sent
    to the cluster. `ShellCommand` in `hpc-shell.ts` keeps the command's
    text, through the password scrubber, and `HpcShell` has
    `running(key)`, `runningCommands()` and `onChange(listener)`.
  - **The list.** `electron/athena/hpc-view-sessions.ts`
    (`HpcViewSessions`), registered by `installAthenaHpcView` behind
    `hpcViewChannel` when it is given `sessions` and `shell`
    (`installAthenaHpcSocket` does). `athena:hpc:view:sessions` answers
    `HpcViewSession[]`: `chat`, `values`, `environment` (`applied`,
    `failed`, `not_applied`), `dialogOpen`, `command`
    (`{ text, startedAt }`, the text cut at `HPC_VIEW_COMMAND_CHARS`) and
    `node`. A chat with only a proposal that waits, or only a running
    command, is listed with `values: null`. `athena:hpc:view:changed`
    sends the list to every window after each change (a session accepted,
    ended, replaced or applied, a dialog opened or closed, a command
    started or ended), one at a time and only while `hpcViewOn` holds
    (rows F19 and F20, the Athena build). Reading it tells the agent
    nothing (a failed setup is still told to the chat's next command), and
    it never signs in.
  - **Three acts**, each for `{ chat }` and nothing else
    (`hpcViewChatOf`; anything else answers `bad_request`). Main makes
    the key with `hpcChatKey`; a key sent as a chat names no chat main
    knows. None shows a card, and none is stopped by the pause.
    - `athena:hpc:view:interrupt`: `HpcShell.interruptByUser`. It takes
      nothing of the output: the `hpc_run` that waits, or the next `wait`,
      answers `interrupted` with `by: 'user'`.
    - `athena:hpc:view:end`: `HpcAgentSessions.end`, then the command is
      stopped (`interruptByUser`, `idle`) and the shell's state removed
      (`reset` with `own`, which the pause does not stop; main signs in
      quietly). The answer says `shellReset`. The chat's next `run`,
      `files`, `transfer` or `submit` answers `session_required` with
      `ended_by: 'user'`, once (`toldEnded`, `hpcToldEnded`); an accepted
      session clears it.
    - `athena:hpc:view:edit`: `HpcAgentSessions.edit` opens a request with
      the session's values, marked `edit` with the session's `jobNotices`
      (`HpcSessionRequest`), which the session dialog shows as any
      request. No tool call waits on it; a proposal of the agent's made
      meanwhile joins it. Accept replaces the session as an accepted
      proposal does. The pause neither closes it nor refuses its answer.
  - **Preload.** `hpcView.sessions()`, `.onChanged(cb)`,
    `.interrupt(chat)`, `.end(chat)`, `.edit(chat)`.
  - **Renderer.** `managed/hpc-view.ts`: `$hpcSessionsView`,
    `connectHpcView()` (from `boot.ts`: reads once when rows F19 and F20
    come on, then follows `changed`), `interruptHpcChat`, `endHpcChat`,
    `editHpcChat`, `hpcSessionOfChat` and `useHpcChatSession(chat)`.
    `hpc-session-dialog.tsx` starts the box "Let the agent go on when a
    job ends" from `request.jobNotices`. No upstream file is edited.
  - **The plugin** (athena `athena_hpc`) says "The user stopped this
    command in the Athena window; do not run it again unless they ask" and
    "The user ended this chat's session in the Athena window ... do not
    propose a session again unless they ask". A plugin from before passes
    neither field on and gives its usual texts.
  - **Compression.** Hermes compacts a conversation in place by default
    (`compression.in_place: true`, which Athena pins with row S59): the
    chat keeps its id, so its session stays. Only with
    `compression.in_place: false` does the id rotate; nothing moves a
    session to the new id then.
  - Tests: `electron/athena/hpc-view-sessions.test.ts` (the socket, an
    Athena window and the loopback login node), `managed/hpc-view.test.ts`.
    **Not run:** in a running Desktop, or on a long chat that hermes
    compressed.
- **The "Agent sessions" section of the page (slice 09).**
  `managed/hpc-sessions-section.tsx`, registered with
  `registerHpcPageSection` (id `sessions`, order 20) by
  `installHpcSessionsSection` (from `boot.ts`) while `$hpcPageOn` holds.
  It reads `$hpcSessionsView` and asks the cluster nothing.
  - One row per entry: the chat's title, the working directory, the
    account and partition, the environment state in words (applied, setup
    failed, not applied yet), "Waiting for your answer" while a proposal
    waits, and the running command on one line (all of it in the tooltip)
    with its elapsed time, counted each second while the window is
    visible (`useHpcCommandElapsed`).
  - The title is the renderer's own: `$sessions` (`src/store/session.ts`,
    the list the sidebar shows), found with `sessionMatchesStoredId`, so a
    chat whose id hermes rotated is still found. A chat this window does
    not know (another profile's, one not listed yet) shows its working
    directory only. `chat: null` is named "Commands with no chat (the
    shell every such command shares)".
  - "Stop" only while a command runs (`interruptHpcChat`); "End" only
    where a session was accepted, after one `ConfirmDialog`
    (`endHpcChat`); "Open chat" for an entry with a chat's id
    (`openHpcJobChat`). The row follows what main sends after. A refusal
    is said in words (`HPC_SESSION_FAILURES`, `hpcSessionFailure`).
  - No session: "The agent has no session on the cluster." Not connected:
    one line, and no Connect button (the page has one).
  - No upstream file is edited. Tests:
    `managed/hpc-sessions-section.test.tsx`, with main's stand-in in
    `managed/hpc-view-fixture.ts`. **Not run:** in a running Desktop.
- **The session chip in the chat (slice 10).**
  `managed/hpc-session-chip.tsx`: a contribution to `composer.actions`
  (id `athena-hpc-session-chip`, source `athena`), registered by
  `installHpcSessionChip` (from `boot.ts`) while `$hpcPageOn` holds. The
  slot is before the composer's controls, so the chip is before the model
  pill.
  - **Which chat.** `useComposerSession().storedSessionId`, which is the
    id main lists by (`HpcViewSession.chat`, `HpcViewJob.chat`): hermes
    hands every tool call the session's durable key as `session_id`
    (`tui_gateway`: `_make_agent(sid, session["session_key"], …)`), the
    plugin sends it as `chat`, and the Desktop files the chat under the
    same id (`stored_session_id`; F19's job notice already resumes a chat
    by it and compares `storedSessionId`). **Upstream touch point:**
    `useComposerSession()` was given only to `composer.top`
    (`ComposerTopSlot`). That component now takes an `area`, and
    `composer/index.tsx` renders `composer.actions` through it. Two
    lines; no markup changes while nothing is contributed.
  - **When.** Only when main lists the chat (`useHpcChatSession`): a
    session, a proposal that waits, or a running command. A chat with
    none, a chat not sent yet, the rows off and a stock build render
    nothing: the composer's markup is the same as without the
    contribution (tested against the app's own `ChatBar`).
  - **What it says** (`hpcChipState`, in this order): "HPC not connected"
    (`$hpcConnection` is not connected or paused; "HPC connecting…" while
    it connects), "Waiting for your answer", a spinner and the elapsed
    time while a command runs, "Agent paused", "Setup failed", else the
    working directory's last folder and the account. It has the model
    pill's look, may shrink, truncates and is at most 11rem wide.
  - **The popover** (`Popover`, above the chip): the working directory,
    account, partition and environment state; the running command with
    "Stop" (`interruptHpcChat`); this chat's jobs that run or wait
    (`useHpcChatJobs`: id, name, state, elapsed or reason; the list is
    read again when the popover opens, and main keeps a read for 30 s);
    "Edit session" (`editHpcChat`: main opens the session dialog with the
    current values, and the popover closes), "End session" (one
    `ConfirmDialog`, then `endHpcChat`), "Pause agent" / "Resume agent"
    (`pauseHpcAgent`) and "Open HPC" (the page; the popover closes). A
    refusal is said in words in the popover.
  - A chat with no session gets no chip: the agent proposes the first
    session (open question 10 of the plan).
  - Tests: `managed/hpc-session-chip.test.tsx` (the app's `ChatBar`; main
    is the stand-in of `hpc-view-fixture.ts`). What Accept does after
    "Edit session" is main's, tested in
    `electron/athena/hpc-view-sessions.test.ts`. **Not run:** in a running
    Desktop (the chip's width beside the model pill in a narrow window
    and in the floating composer; the popover while the composer takes
    the caret back).
- **The trash on the page (slice 11).** What the agent deleted on the
  cluster, listed, with Restore.
  - **Main.** `athena:hpc:trash` (`hpc-trash.ts`, row `F19`'s guard as
    before) gains `{ action: 'list' }` and `{ action: 'restore', item }`,
    answered only while row `F20` is on: with it off they are unknown
    actions (`failed`), as before. Preload `hpcCluster.trashList()` and
    `.trashRestore(item)`; types `HpcTrashListItem`, `HpcTrashListResult`,
    `HpcTrashRestoreResult` (`hpc-cluster-types.ts`). Both sign in quietly
    with what main holds, never ask, and work while the agent is paused.
    - `list` is the file tool's `trash` step over the folders
      `hpcTrashFolders` covers (resolved first, so one folder named twice
      is listed once). The step now also says what each item is and its
      size (`du -sk`), and looks into no link that stands in place of a
      delete's folder. Each item: `item` (what names it to main: its path
      in the trash, which the page shows nowhere), `originalPath`,
      `deletedAt` (the time in the name of its delete's folder),
      `kilobytes`, `kind`. Newest first, at most 200 (`more`), and the
      size of the trash together.
    - `restore` is the file tool's restore, now
      `hpcRestoreFromTrash` (`hpc-files.ts`), with those folders as the
      write folders: the window names an item and never a place. The item
      must be `<a covered folder>/.athena/trash/<a delete's folder>/<name>`
      once the node followed every link (`..` is refused), and it goes to
      the place the trash recorded: inside that same folder, under no
      denied folder (links followed), not into `.athena`, never over
      something (`exists`). A refusal here is not recorded as a policy
      decision (it is the user's own act), and nothing of an item is
      logged.
    - **Limit.** With more than 200 items the list is the first 200 the
      node names (folder by folder, oldest delete first), sorted newest
      first: the newest of a very full trash may not be among them. The
      page says there are more.
  - **Window.** `managed/hpc-trash-section.tsx`, registered with
    `registerHpcPageSection` (id `trash`, order 30) by
    `installHpcTrashSection` (from `boot.ts`) while `$hpcPageOn` holds. One
    row per item: where it was (monospace, one line, all of it in the
    tooltip), when it was deleted in words (the exact time in the
    tooltip), its size, and "Restore". Restored, the row goes and the list
    is read again; a refusal is said on the row
    (`HPC_TRASH_RESTORE_FAILURES`). The size together, Refresh, and "Empty
    trash". The list is read when the page opens connected, on Refresh
    and after an act: never on a timer. Not connected: one line.
  - **"Empty trash" is one button** (`HpcEmptyTrash`,
    `managed/hpc-trash.tsx`, with the words and `hpcTrashSize`), used by
    the section and by the Trash row of Settings › HPC cluster. With row
    `F20` on the Settings row keeps the size and the button and gains
    "Open HPC"; with the row off it is as slice 23 built it.
  - No upstream file is edited. Tests:
    `electron/athena/hpc-trash.test.ts` (the loopback login node; the
    deletes are the file tool's own), `managed/hpc-trash-section.test.tsx`
    and `managed/hpc-settings.test.tsx` (main is the stand-in of
    `hpc-view-fixture.ts`: `fakeHpcCluster({ trash })`,
    `hpcFixtureTrashItem`). **Not run:** in a running Desktop, or against
    the real cluster (`du` on a very large deleted folder takes as long
    as it takes there; the step has 60 s).
- **The sweep, the guard and the rows (slice 12).**
  - **Leak sweep.** `electron/athena/hpc-view-sweep.test.ts` installs main
    as the app does (`installAthenaHpcCluster`, then
    `installAthenaHpcSocket`) on the loopback login node, signs in from the
    window with a marker password, and looks for it, in the five forms of
    the bridge's sweep, in every answer of the `athena:hpc:view:*`
    channels, the answers of `athena:hpc:trash`, everything main sent the
    window, what the agent's `hpc_run`, `hpc_session` and `hpc_status` were
    answered, the log, and every file of the Profile's folder. The marker
    is in a running command's text, a job's name, a job's output file,
    `scancel`'s message, a deleted file's name and content, and a value
    typed into the session dialog. The connection at launch is swept in
    `hpc-launch.test.ts` (a saved marker password; what main sends, logs
    and writes before the app is ready, once connected, and after a drop).
  - **What the sweep found.** The trash list named a deleted file by its
    path as it is: a file named after the HPC password was listed with
    it. `hpc-trash.ts` now passes `item`, `originalPath` and the restored
    `path` through the scrubber. `restore` takes a scrubbed `item` back:
    it stands for the one item of the trash whose path reads so (two such
    items: `not_in_trash`).
    - **Not changed (F19):** the answers of the agent's `hpc_files` for
      `delete`, `trash` and `restore` repeat paths unscrubbed. The agent
      names the path of a delete itself; the `trash` listing does not go
      through the scrubber as `list` does.
  - **One guard for the user's channels.** The channels of
    `installAthenaHpcCluster` (`athena:hpc:status|save|delete|test|
    sign-out|pause|trash|jobs`) checked the Athena build and row `F19`,
    and not who asked. They now use `hpcWindowChannel`, as the dialogs'
    channels and `hpcViewChannel` do: the sender must be the main frame of
    one of the app's own windows. A frame in the page, another sender and
    a call with no sender are refused (`hpc-cluster.test.ts`).
    - **Not changed (F05):** the bridge's channels
      (`athena:hpc-bridge:status|connect|disconnect|forget-user`,
      `hpc-bridge.ts`) still check the build and row `F05` only.
  - **Rows off, and the pause.** `hpc-view-sweep.test.ts` also holds, on
    the same whole main: with row `F20` off no view channel answers, the
    trash knows no `list` or `restore`, nothing of the view is sent, and
    F19's channels and tools work; with the pause on, the jobs list, a
    job's output and cancel, Edit, End and the trash's list and restore
    work while every operation of the socket answers `paused`. Stop then
    answers `no_command`: the pause already hung up the command.

## Project folders (F18)

Plan: okf `backlog/2026-12-03-project-folders`. Two feature rows, both keep
(on by default), just before `P10` in `electron/athena/feature-registry.ts`
(so `P10`, `F28`, `F27`, `F23`, `F19` and `F20` stay the last rows) and in
athena's copy of `features.json`. Their names and entries are in
`electron/athena/project-folders-types.ts`. Renderer code is in
`src/athena/folders/`. A user reads "project" everywhere (F24 slice 02): the
code's "Athena folder" is a project whose disk folder Athena made, and in the
interface "folder" is only the folder on disk.

- **Row `F18p`, Projects (slice 01).** Upstream's Projects as the fork ships
  it, so an admin can switch it off per role. Entries: `rpc:projects.*`
  (every project JSON-RPC, refused at the renderer's seam at the top of
  `HermesGateway.request`), `rest:/api/profiles/projects/tree` (the
  all-profiles tree), `pane:project-tree` (the sidebar's "Project"
  grouping), `dialog:project` (the project dialog), `palette:project-*`
  (the palette's Projects group) and `keybind:workspace.openFolder` (⌘O).
  With the row off: the left panel lists chats by date (`$sidebarGrouping`
  never answers `project`, the grouping menu and its cycle leave it out, and
  a stored Project grouping falls back to the flat one); "New project" in
  the blank panel is gone and `openProjectCreate` does nothing; File › Open
  Folder… opens the folder in a chat and makes no project; an entered
  project is left (`installProjectsGate`, from `managed/boot.ts`). Not this
  row: `S102` (Settings › Sessions, the folder a new chat starts in), `S39`
  and `S40` (Workspace), "Move to project" (`session.workspace.move`), and
  the agent's `desktop_project` tool (athena's catalog entry
  `desktop-projects`). The Electron menu item stays; it no longer makes a
  project.
- **Row `F18`, Project folders.** Athena's folders, built on `F18p`. Each
  later slice lists its new entries under it. With it off, or in a stock
  build, the left panel and the new-chat actions are upstream's.
- **Grouped by folder by default (slice 06).** `folders/default-view.ts`.
  The one-profile scope's Project flag
  (`hermes.desktop.agentsGroupedByWorkspace`) is stored as a choice: `true`
  or `false` once the user picks a grouping, absent until then. With no
  choice the left panel groups by folder while `$foldersFirst`
  (`$athenaFoldersOn`) holds, by date otherwise, so a config change flips
  it live. A stored choice wins (a user who once picked date keeps date),
  switching to date and back is remembered, and "Reset view" removes the
  choice, so it goes back to folders and is not offered on a fresh
  Profile. The all-profiles view keeps upstream's date default. Chats
  outside any folder stay in upstream's "Home" group (the backend's
  `__no_project__` bucket). Tests: `folders/default-view.test.ts` (a
  restart is a fresh load of the store over the same localStorage).
- **The switches** (`folders/gate.ts`): `$projectTreeOn`,
  `projectDialogAllowed()` / `useProjectDialogAllowed()` (row `F18p`, from
  the live feature filter: always true in a stock build and under the
  `report` and `off` master switches), and `$athenaFoldersOn`,
  `athenaFoldersActive()` / `useAthenaFolders()` (the Athena build, row
  `F18`'s own flag, and Projects on).
- **Create a folder by typing a name (slice 05).** Row `F18` lists
  `rpc:folders.*`. In the Athena build with the row on, "New project" opens
  `folders/folder-create-dialog.tsx` ("New project": a name, Create, and "Use
  an existing folder"). While row `F37` is on, `folders/folder-new-dialog.tsx`
  takes its place (F37 slice 32). `ProjectDialog` (upstream) renders it while
  `useAthenaFolderCreate()`; "Use an existing folder"
  (`chooseExistingFolder`) hands that open dialog to upstream's project
  dialog with the typed name, which picks folders on disk as today. Create
  is `createFolder(name)` (`folders/store.ts`): upstream's `createProject`
  with `rpcMethod: 'folders.create'`, then `enterProject`, so the folder
  shows in the left panel and a new chat starts in its disk folder. The
  backend (fork, `hermes_cli/athena_folders.py` behind
  `tui_gateway/methods_folders.py`) makes `<location>/<safe name>/` with
  `files/` inside, never reusing a directory, registers the project with
  it as primary path and records it in its own table
  `athena_managed_folders`; `folders.list` answers the managed ones
  (`$managedFolders`, `refreshManagedFolders()`, `isManagedFolder(id)`).
  Names: `hermes_cli/athena_folder_names.py`. Tests:
  `folders/folder-create.test.tsx`, and the fork's
  `tests/hermes_cli/test_athena_folders.py`,
  `test_athena_folder_names.py` and `tests/tui_gateway/test_folders_rpc.py`.
- **Where folders are kept (slice 07).** Row `F18` lists
  `settings-control:folders-location`. Settings › Sessions (its main view
  and the "Default directory" subpage) shows
  `folders/location-setting.tsx`: the location new folders are made in,
  Change (a folder picker) and "Use the default". The backend holds the
  setting (`athena.folders.location` in the Profile's `config.yaml`, no
  environment variable) and answers it: `folders.location` and
  `folders.set_location` (fork, `hermes_cli/athena_folders_location.py`;
  default `~/Documents/Athena`, `~` is the user's home on each system).
  `folders/location.ts` caches the answer (`$foldersLocation`,
  `loadFoldersLocation()`, `setFoldersLocation()`). Folders already made
  keep their directory. An unwritable location fails the create with a
  message that names the setting. Tests: `folders/location-setting.test.tsx`
  and the fork's `tests/hermes_cli/test_athena_folders_location.py`,
  `tests/tui_gateway/test_folders_location_rpc.py`.
- **Where folders are kept, set by an administrator (slice 29).** The
  role's client config has `folders.location` (unset) and
  `folders.location_locked` (false). athena's applier writes them into
  hermes managed scope: `athena.folders.default_location` (replaces
  `~/Documents/Athena`; a user's own choice still wins) or, locked,
  `athena.folders.location` (pins the key the user's setting writes). The
  backend reads them from managed scope only and stays the authority:
  locked, `folders.set_location` is refused and so is a `folders.create`
  that names another place (`error.data.reason: location_locked`), and an
  unwritable admin location says it is set by the administrator. Main
  forwards the whole verified document, so nothing in main changes;
  `electron/athena/folders-config.ts` (`foldersConfig`) reads the section
  tolerantly and `$adminFoldersLocation` (`folders/location.ts`) shows the
  lock ("Set by your administrator", no Change) before the applier's
  write reaches the backend. A laptop with no signed config, or an older
  Desktop, behaves as in slice 07. Tests: `folders/admin-location.test.tsx`,
  `electron/athena/folders-config.test.ts`, the fork's
  `tests/hermes_cli/test_athena_folders_admin_location.py` and
  `tests/tui_gateway/test_folders_admin_location_rpc.py`, and athena's
  `tests/platform/test_folders_config.py` and `test_console_folders.py`.
- **Add files to a folder and list them (slice 08).** Row `F18` lists
  `route:/folder`. The folder page (`folders/folder-page.tsx`, a `routes`
  contribution at `/folder?id=<project id>`, there only while
  `$athenaFoldersOn`; `installFolderPages()` from `managed/boot.ts`, which
  also keeps `$managedFolders` in step with `$projects`) shows a managed
  folder's name, its disk folder's path, "New chat" (upstream's
  `requestStartWorkSession` on the folder's path), "Add files" (the system
  picker) and the file list: every file under `files/` with its path from
  there, size and date, and Remove (after a confirm). No chats: they stay in
  the left panel. Opening a folder in the left panel enters it as upstream
  does and calls `openFolderPage(id)` (one hook in the sidebar's
  `onEnterProject`); a project made from an existing disk folder has no page
  and no "Add files". The folder's menu gets "Add files…" (`useFolderMenu`,
  `folders/folder-menu.tsx`). The sidebar's two hooks are one call
  (`folders/sidebar.ts`: `useFolderSidebar`, `enterFolder`), so `index.tsx`
  does not grow (its code-health caps are its size on main). `folders/files.ts` asks and caches
  (`$folderFiles`, `loadFolderFiles`, `addFilesToFolder`,
  `pickFilesForFolder`, `removeFolderFile`). The backend copies, lists and
  removes (fork, `hermes_cli/athena_folder_files.py` behind
  `folders.files.list|add|remove`): picked files are sent as absolute paths,
  because the backend is the Desktop's local gateway on the same machine
  (a remote gateway gets no "Add files"); each copy goes to a hidden temporary
  name in `files/` and is then given the first free name ("name 2.ext"), so
  nothing is replaced and a failed copy (missing source, full disk) leaves
  nothing and is told by name; the destination is always a direct child of
  `files/`; hidden files and links leading outside are not listed or
  removed. Tests: `folders/folder-page.test.tsx`,
  `folders/folder-menu.test.tsx` (shared: `folders/folder-tree-fixture.tsx`),
  and the fork's `tests/hermes_cli/test_athena_folder_files.py`,
  `tests/tui_gateway/test_folders_files_rpc.py`.
- **Drop files on a folder (slice 09).** `useFolderFileDrop(project)`
  (`folders/folder-drop.ts`) on upstream's project row: files and
  directories dropped from the system (paths through the preload's
  `getPathForFile`, as the composer reads a drop, plus the in-app
  `application/x-hermes-paths` drag) go through `addFilesToFolder`; the row
  shows `data-athena-file-drop` (the same outline as a chat drop) while files
  are over it. A directory is copied with its sub-folders, never merged into
  one with the same name ("Survey 2"); hidden entries and links inside it are
  not copied. A project made from an existing disk folder takes the drop and
  says why nothing was added. Dragging a chat onto a folder is upstream's
  pointer drag and is untouched. Tests: `folders/folder-drop.test.tsx`, and
  the fork's `tests/hermes_cli/test_athena_folder_files_dirs.py`,
  `tests/tui_gateway/test_folders_files_drop_rpc.py`.
- **A folder's disk folder that is gone (slice 30).** `folders.files.list`
  answers `status: missing` when the disk folder was moved or deleted
  outside Athena, and the backend never makes it again (only `files/` is made
  again when only it is missing); `folders.files.add` is refused
  (`error.data.reason: folder_missing`). The folder page says so with the
  path, offers no "New chat" and no "Add files", and offers "Check again"
  and "Remove folder" (upstream's `projects.delete`: the project only). It
  asks again when it opens and when the window gets focus, so a folder put
  back works without a restart. A new chat in such a folder from the left
  panel ("+" or its drag) does not start and says why
  (`folders/folder-gone.ts`: `useFolderNewChatGuard`, on the sidebar's
  new-chat handlers). The
  folder's chats stay listed (upstream's tree keeps an explicit project's
  chats), and a message in one is refused by upstream
  (`workspace_unavailable`). Tests: `folders/folder-gone.test.tsx`, and the
  fork's `tests/hermes_cli/test_athena_folder_files_gone.py`,
  `tests/tui_gateway/test_folders_files_gone_rpc.py`.
- **Delete a folder with its files and chats (slice 13).** For a managed
  folder the menu's Delete opens `FolderDeleteDialog`
  (`folders/folder-delete-dialog.tsx`) with "Also delete its files and chats".
  Unticked: upstream's `projects.delete` (the disk folder and the chats stay;
  the chats are then listed under Home). Ticked: `deleteFolder`
  (`folders/folder-delete.ts`) calls `folders.delete` with `delete_files`
  first, through upstream's `deleteProject` (new `DeleteProjectOptions`).
  The backend checks the disk folder before it touches any chat: only the
  directory Athena made, a real directory (not a link) whose parent is the
  location recorded when it was made, whatever the setting says now
  (`hermes_cli/athena_folders.py::remove_disk_folder`); anything else is
  refused and no chat is closed or deleted. Then it closes the folder's open
  chats, deletes each with `session.delete` itself and removes the
  directory. Only after that answer does the renderer drop those chats from
  its caches (tombstones, the listed sessions, their tabs and cached
  transcripts), as the sidebar's own delete does. A project made from
  an existing disk folder keeps upstream's delete. Tests:
  `folders/folder-delete.test.tsx`, and the fork's
  `tests/hermes_cli/test_athena_folders_delete.py`,
  `tests/tui_gateway/test_folders_delete_rpc.py`.
- **Tell the agent what a folder holds (slice 10).** Backend only; nothing in
  the Desktop changes. A managed folder's disk folder holds `.hermes.md`,
  which hermes loads into a new chat's system prompt: the folder's name and
  every file under `files/` with its path from there, size and type, never
  text from inside a file (fork, `hermes_cli/athena_folder_context.py`:
  `build_context`, `write_context_file`). The file is an output: written from
  the store after `folders.create`, `folders.files.add|remove`, and by hooks
  before a new chat's first turn (`on_session_open`) and before and after each
  turn (`pre_llm_call`, `post_llm_call`) of a chat in the folder
  (`hermes_cli/athena_folder_hooks.py`, added to each profile's hook table by
  hermes's plugin discovery). A write that changes nothing leaves the file.
  Names hermes's context scan would refuse ("check-in with", "Havoc") are
  shown with a `·` inside a word, and the list is cut at 19,000 characters
  with the count left out and "list `files/`". Only in an Athena install with
  row `F18` on: managed scope `athena.brand: true` and no
  `athena.folders.enabled: false` (athena's applier writes that while row
  `F18` or `F18p` is off); a stock hermes writes nothing and registers no
  hook. Tests: the fork's `tests/hermes_cli/test_athena_folder_context.py`,
  `test_athena_folder_sync.py`, `test_athena_folder_hooks.py` (hermes's real
  agent loop against a recording stand-in model) and
  `tests/tui_gateway/test_folders_context_rpc.py`.
- **Rename a folder without moving it (slice 28).** Upstream's rename
  (`renameProject` → `updateProject`) sends `projectUpdateRpc()`
  (`folders/gate.ts`): `folders.update` while Athena's folders are on, which
  is `projects.update` (name and look, any project) and then, for a managed
  folder, its context file written again with the new name. Upstream's
  `projects.update` already leaves the disk alone, and so does this: the disk
  folder keeps the name it was made with, so the folder's chats (which belong
  to it by their working folder) stay listed under it, a new chat starts in
  the same disk folder, and the files stay. The folder page already shows the
  disk folder's path ("On disk"). Two folders may share a name and share no
  file. Tests: `folders/folder-rename.test.tsx`, and the fork's
  `tests/tui_gateway/test_folders_rename_rpc.py`.
- **Give a folder instructions (slice 11).** The folder page has an
  "Instructions" field under the file list (`folders/folder-instructions.tsx`,
  `folders/instructions.ts`: `$folderInstructions`, `loadFolderInstructions`,
  `saveFolderInstructions`). The text is kept in the project store (fork,
  `hermes_cli/athena_folder_instructions.py`: table
  `athena_folder_instructions`, removed with the project) behind
  `folders.instructions.get|set`, and written into the folder's context file
  under its own heading; empty text leaves no section. The file is never read
  back: the field always shows the stored text, and an edit in the file is
  replaced at the next write. New chats read it; an open chat keeps its system
  prompt. Text hermes's context scan would refuse (it then drops the whole
  file) is not saved: the backend answers `instructions_blocked` with the
  first line that matches, and the page asks the user to change that line.
  The create dialog still asks only for a name. Tests:
  `folders/folder-instructions.test.tsx`, and the fork's
  `tests/tui_gateway/test_folders_instructions_rpc.py`,
  `tests/hermes_cli/test_athena_folder_instructions.py`.
- **Convert uploaded documents to markdown (slice 15).** A document added to
  a folder (PDF, Word, Excel, PowerPoint, OpenDocument, RTF, EPUB) gets a
  markdown copy at `.athena/text/<its path under files/>.md` in the disk
  folder, made on this computer in the background (fork,
  `hermes_cli/athena_folder_convert.py`, `athena_folder_texts.py`,
  `athena_folder_text_jobs.py`): `folders.files.add` answers at once and
  one gateway thread converts in turn, then writes the context file again,
  which lists each copy beside its file and says to search `.athena/text/`
  (hermes's `search_files` skips hidden directories). PDFs go to
  `firecrawl-anydoc` (never `ocr="hosted"`); when it refuses a PDF (a page
  it takes for a scan, often wrongly), each page's text is taken with
  `pypdf` (decision 12; `pypdf==7.2.0` is now a core dependency of the
  fork, so every Payload has it). Other formats go through hermes's
  `extract_document_bytes`. `.csv`, `.txt` and other text files get no
  copy. Removing a file removes its copy. What is known about each copy
  (the file's size and time, made or not and why) is in `projects.db`
  (`athena_folder_texts`); a copy is listed only while it is of the file
  as it is. Links on the way under `.athena/` are never followed. The
  folder page marks a file while it converts ("Making a text copy…",
  asking again every 2 s) and one that has no copy ("No text copy";
  `folders/file-text.tsx`). `folders.files.*` sends `file.text` only in
  an Athena install with row `F18` on. Tests: `folders/file-text.test.tsx`,
  and the fork's `tests/hermes_cli/test_athena_folder_convert.py`
  (including the network blocked), `test_athena_folder_texts.py`,
  `test_athena_folder_text_jobs.py`, `tests/tui_gateway/test_folders_text_rpc.py`.
- **Report scanned pages of a PDF (slice 16).** Every PDF is also read page
  by page with `pypdf`; the pages where it finds no text (scans, pictures)
  are listed at the top of the file's markdown ("Pages with no text: 2-3 of
  4", and to tell the user rather than guess), in the context file's line
  for the file ("pages with no text (scanned, not readable): 2-3") and on
  the folder page ("Scanned: no text on pages 2-3", `FileTextMark`). These
  are pypdf's empty pages, not the pages anydoc flags (it flags some text
  pages). Reading them is left out (decision 8). Tests:
  `folders/scanned-mark.test.tsx`, and the fork's
  `tests/hermes_cli/test_athena_folder_scanned_pages.py`,
  `tests/tui_gateway/test_folders_scanned_rpc.py`.
- **Use files the user arranged on disk (slice 31).** Backend only; the
  folder page already lists what is on disk and asks again when it opens
  and on focus. `folders.files.list` and the `on_session_open` hook (before
  a new chat in the folder) look at `files/` (fork,
  `athena_folder_sync.scan`, `athena_folder_texts.reconcile`; the
  directory is not watched): a document put there by hand is queued for
  conversion (never waited for: until its copy is made the context file
  lists it with no markdown path), one moved or renamed by hand (same
  size, time and extension) keeps its copy, moved to the matching path,
  one deleted by hand loses its copy, and one changed by hand is converted
  again. Links that lead outside `files/` are not listed or read, and a
  link under `.athena/` stops any write, move or delete there. Tests: the
  fork's `tests/tui_gateway/test_folders_by_hand_rpc.py`,
  `tests/hermes_cli/test_athena_folder_by_hand_session.py`.
- **Tell an open chat about a file added to its folder (slice 12).**
  Backend only. `folders.files.add` records each upload (fork,
  `hermes_cli/athena_folder_notes.py`, table `athena_folder_uploads`), and
  each chat in a managed folder has a row (`athena_folder_chats`: its
  folder, the last upload it was told about). Before each turn the
  `pre_llm_call` hook (`around_turn`) puts the uploads to the chat's folder
  since its last message that are still on disk in one note ("[System note:
  File added to this folder: `files/…` (size, type; its text: …)]") on
  hermes's own one-shot per-turn note of the agent running the turn
  (`agent._gateway_turn_context_notes`, found with
  `get_active_subagent_parent()`), which hermes appends to the user message
  and stores in its `api_content`, so later turns replay it byte for byte.
  The system prompt is not rebuilt. Each file is announced once per chat;
  chats in another folder or in none get nothing (nothing is kept about a
  chat outside every folder), and files the agent writes or a person puts in
  `files/` by hand are not uploads. No hermes core file changes. Tests: the
  fork's `tests/hermes_cli/test_athena_folder_notes.py` (hermes's real agent
  loop: the Desktop's path with a fresh agent per turn, and a kept agent).
- **Move a chat into a folder (slice 32).** Upstream's moves stay: "Move
  to project" in the chat's menu and a drag onto a project
  (`moveSessionToProject`, `session.workspace.move`), the composer's folder
  picker on an open chat (`session.cwd.set`), and the agent's
  `desktop_project` tool; the chat is listed under the folder that holds its
  working folder. While Athena's folders are on (`folders/move-words.ts`),
  before the menu, a drag or the picker moves a chat into a managed folder, `checkFolderMove`
  calls `folders.prepare` (`folders/folder-move.ts`; it scans `files/` as
  `folders.files.list` does and always writes the folder's context file
  again) before the move, and a folder
  whose disk folder is gone is refused with slice 30's message, the chat
  staying where it was (the backend also refuses a working folder that does
  not exist). What the moved chat knows: on the Desktop's path (the gateway
  daemon) a move drops the cached agent and the next turn rebuilds the
  system prompt from the new working folder, so it has the new folder's
  context file and not the old one (upstream's one cache break). A route
  that keeps the prompt (the TUI gateway's `session.workspace.move` /
  `session.cwd.set`, and `desktop_project` there) gets one note at the next
  turn instead (fork, `hermes_cli/athena_folder_notes.py`, through slice
  12's mechanism): that the chat left its old folder, and the new folder's
  name, instructions and files as its context file has them. On the
  gateway daemon `desktop_project` moves the chat as the user's move does,
  when the turn ends (upstream, since v0.23.5). Tests: `folders/folder-move.test.tsx`, and
  the fork's `tests/hermes_cli/test_athena_folder_move_notes.py`.
- **Let the agent make a managed folder (slice 33).** Backend only. In an
  Athena install with row `F18` on, the agent's `desktop_project` `create`
  with no path makes a managed folder (fork,
  `hermes_cli/athena_folder_agent.py`, `make_agent_folder`): the same
  `make_managed_folder(conn, name)` as the create dialog's `folders.create`,
  with no location, so the folders location (the user's setting, an
  administrator's location and lock), the rules for names ("Lab 2") and the
  managed record are the same; its context file is written, and the tool
  then moves the chat into it as `switch` does (one hook in upstream
  `tools/project_tools.py`). Since v0.23.5 upstream's `create` never moves
  the chat; this one does, because the owner decided that the chat that
  asked for a folder is listed in it (decision 11). A location that cannot be written is the tool's
  error, with nothing left behind. With no live chat (the CLI) the folder
  is made; nothing moves and the active project stays. `create` with a
  path (which moves nothing), `switch` and `list` are upstream's, and so is the whole tool with
  row `F18` off or in a stock hermes. Athena's description of the tool
  ("Leave path out to make a new folder") comes from
  `dynamic_schema_overrides`, only while the folders are on; hermes pins a
  chat's tool definitions, so a chat keeps the ones it started with. On the
  gateway daemon (the Desktop's local backend) the move lands when the turn
  ends: the tool answers `moved: "pending"`. Tests: the fork's
  `tests/hermes_cli/test_athena_folder_agent.py`.
- **Tests (slice 01).** `electron/athena/feature-registry-f18.test.ts` (the rows and
  their entries), `folders/projects-gate.test.tsx` (row `F18p` on, off and
  in a stock build), and `folders/upstream-when-off.test.tsx`, which runs
  every check in `folders/upstream-when-off.tsx` with row `F18` off, in a
  stock build and with no snapshot. A later slice that changes the left
  panel or a new-chat action adds a check there. `folders/folders-fixture.ts`
  (`applyFoldersConfig`, `foldersSnapshot`) puts the renderer in a build and
  a config.

`folders.*` is also in upstream's generated list of what `hermes serve` exposes
(`tests/hermes_cli/serve_handler_ledger.json` and the methods list in
`website/docs/developer-guide/programmatic-integration.md`): after a change to
these RPCs run `scripts/gen_serve_handler_ledger.py` and
`scripts/gen_gateway_contracts.py`. Row `F18p` names upstream's project
entries, so `electron/athena/open-entries.json` no longer lists them.

### Upstream files touched (F18)

Keep the F18 diff to these, plus `src/athena/**` and `electron/athena/**`.
`managed/diff-scope.test.ts` reads this table as well as the F02 and F14
ones.

| File                                     | Change                                                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/store/layout.ts`                    | `$sidebarGrouping` answers `project` only while `$projectTreeOn`; `cycleSidebarGrouping` skips Project while it is off (F18 slice 01). The one-profile Project flag is a stored choice (`STORED_CHOICE`, null until picked); with none `$sidebarAgentsGrouped` reads `$foldersFirst`; `$sidebarViewCustomized` compares with the scope's shipped grouping; "Reset view" clears the choice (F18 slice 06) |
| `src/store/projects.ts`                  | `openProjectCreate` does nothing while `projectDialogAllowed()` is false; `openFolderAsProject` then opens the folder in a chat without making a project (F18 slice 01). `CreateProjectInput.rpcMethod` picks the create RPC (`folders.create`), and a missing one of those does not mark the projects RPCs stale (F18 slice 05). `deleteProject(id, { rpcMethod, params })` picks the delete RPC (`folders.delete` with `delete_files`) (F18 slice 13). `updateProject` sends `projectUpdateRpc()`: `folders.update` while Athena's folders are on, else `projects.update` (F18 slice 28). `moveSessionToProject`, while `athenaFoldersActive()`, awaits `checkFolderMove(cwd)` before `session.workspace.move` (F18 slice 32) |
| `src/app/settings/sessions-settings.tsx` | Renders Athena's `FoldersLocationSetting` ("Where folders are kept", null unless row F18 is on in the Athena build) after the default project directory, in the main view and the "Default directory" subpage (F18 slice 07) |
| `src/app/chat/sidebar/project-dialog.tsx` | `ProjectDialog` renders Athena's `FolderCreateDialog` while `useAthenaFolderCreate()`, else upstream's dialog, now `UpstreamProjectDialog` (F18 slice 05) |
| `src/app/chat/sidebar/filter-menu.tsx`   | The Grouping submenu leaves out Project while `$projectTreeOn` is false (F18 slice 01)                                                                                      |
| `src/app/chat/sidebar/index.tsx`         | `onEnterProject` calls `enterFolder(id)` (upstream's `enterProject`, then `openFolderPage`) in place of `enterProject`, whose import goes (F18 slice 08). The project tree's new-chat handlers are that hook's `newChat` (`useFolderNewChatGuard`) (F18 slice 30). Net zero lines |
| `src/app/chat/sidebar/projects/project-menu.tsx` | `useProjectActions` puts `useFolderMenu`'s items ("Add files…") first and uses its delete and dialog for a managed folder (F18 slices 08, 13) |
| `src/app/chat/sidebar/projects/overview-row.tsx` | The row's wrapper spreads `useFolderFileDrop(project)` and adds `FOLDER_DROP_CLASS` (F18 slice 09) |
| `src/app/session/hooks/use-cwd-actions.ts` | `changeSessionCwd` on an open chat sends `session.cwd.set` through Athena's `afterFolderMoveCheck(cwd, …)` (after `checkFolderMove` while `athenaFoldersActive()`, at once otherwise) (F18 slice 32) |
| `src/app/chat/sidebar/section-states.tsx` | `SidebarBlankState` shows "New project" only while `useProjectDialogAllowed()` (F18 slice 01)                                                                              |

## Cluster facts (F23)

Plan: okf `backlog/2026-12-09-hpc-faq-cluster-facts`. Feature row `F23`,
"Cluster facts", keep (on by default), just before `F19` in
`electron/athena/feature-registry.ts` (so `F19` and `F20` stay the last two
rows) and in athena's copy of `features.json`. It has no entries.
`electron/athena/hpc-facts.ts` names the row (`HPC_FACTS_FEATURE`) and
answers whether it is on (`hpcFactsOn(snapshot)`): the Athena build with
rows `F19` and `F23` on, so the row cannot be on while `F19` is off. Main
asks it for each answer. The row gates the sentences on waiting jobs, and
later the `scratch` field of `hpc_submit` and the wall-time tiers;
corrected texts and the companion skill are not behind it. With the row
off, what it gates is as before (`electron/athena/hpc-facts.test.ts`).

- **Sentences on waiting jobs (slice 08).** `electron/athena/hpc-wait-reasons.ts`
  holds the one list of Slurm reasons with a sentence, matched by name (a
  limit per user or per account such as `QOSMaxJobsPerUserLimit` or
  `AssocMaxJobsLimit`; `DependencyNeverSatisfied`; `Resources` and
  `Priority`), and the three sentences, with no number in them. With row
  `F23` on, main adds the sentence to a job that waits on a listed reason:
  `reasonSentence` and `reasonKind` beside `reason` in the HPC page's list
  (`hpc-view.ts`), and `reason_sentence` beside `reason` in the `jobs`
  answer that `hpc_jobs` passes on (`hpc-job-list.ts`; athena's plugin
  passes the field on from `athena_hpc` 0.14.2). Slurm's word stays. The
  Jobs section shows the sentence on a line under the job's row, with the
  row's Cancel (`HpcJobCancel`, which asks first) beside it for a
  dependency that failed. With the row off, neither field is sent, and
  both are as before.
- **Wall-time tiers (slice 06).** On the cluster a job that names no
  partition gets a QoS from its wall time. `electron/athena/hpc-tier-types.ts`
  names the tiers once (`HPC_WALL_TIME_TIERS`: `short`, `medium`, `long`,
  `extralong`, the QoSes the cluster check of 2026-12-10 saw it choose) and
  reads them from `sacctmgr -nP show qos format=name,maxwall,maxjobspu,maxsubmitpu`:
  every other QoS is left out, and so is a tier with no longest time. Every
  number is the cluster's; `electron/athena/hpc-faq-figures.test.ts` searches
  the HPC sources for the FAQ's limits. `electron/athena/hpc-tiers.ts`
  (`HpcTierReader`) reads them, with `sinfo -h -o %P` for the default
  partition, in one plain `sh -c` exec (no login shell: one costs seconds on
  the cluster), with a 5 s limit, once per connection (per ssh2 `Client`):
  the first tool that asks on a connection starts it, and a read that failed
  is not sent again on that connection. It is started by a tool, not by the
  sign-in, so connecting and Test connection are as before. `hpc_status`
  (`hpc-status.ts`) runs it beside `hostname`, waits for it at most 1 s, and
  adds `tiers` (`name`, `max_time`, `max_running_per_user`,
  `max_submitted_per_user`) while connected and known; athena's plugin
  passes them on from `athena_hpc` 0.14.8 with a sentence on what they mean.
  With row `F23` off nothing is read and the answer is as before. The
  stand-in node takes folders for the `PATH` of every command
  (`pathInHome`), so the facts helper's `sacctmgr` and `sinfo` are found
  without a login shell, as on the cluster.
- **The tier in the job dialog (slice 07).** For a job script, `hpc-jobs.ts`
  asks the same reader for the connection's tiers as soon as the chat's
  shell is ready, so the read runs beside the path check and the dry run,
  and waits at most 1 s for it from there; the request carries them as
  `tiers` (`{ defaultPartition, tiers }`) only while row `F23` is on and
  they are known. A workflow run gets none. Under the wall time the dialog
  (`hpc-job-dialog.tsx`, through `HpcField`'s `callout`, so it is part of
  the field's `aria-describedby`) says "Tier <name> (up to <time>): up to
  <n> of your jobs run at once.", following the time as it is typed
  (`hpcTierFor`: the shortest tier whose longest time covers it); a time
  longer than every tier says so, and an array with more tasks than the
  tier's submitted-jobs limit says the cluster will refuse it. Only for a
  job in the default partition: the partition field empty, or naming the
  one `sinfo` marked (`hpcTiersHold`). Without tiers there is no line.

## Update while running (F27)

A running Athena looks for a newer build every hour, says so in the status bar and in Settings › About, downloads it
when the user asks, and restarts to install it when the user says so. Before F27 only the launchers looked, at start.

- **The check (slice 04).** `electron/athena/app-update.ts` runs `athena update check --json` (the CLI the launcher
  names in `ATHENA_CLI`, from the install root in `ATHENA_INSTALL_ROOT`) a minute after start, then every hour, and
  after a wake that follows an hour without a check. It keeps one state (`AppUpdateState`, `app-update-types.ts`)
  and sends it to every window on `athena:update:changed`; `athena:update:status` and `athena:update:check` answer
  the windows (preload `window.athenaDesktop.update`). The installed version is read from `<root>/VERSION`.
  - A check that does not reach the server (unreachable, invalid, no releases URL) keeps the last answer and writes
    one log line. Only a check the user asked for says why (`checkError`).
  - In a dev checkout (no install root) the state says `not_installed`, and no check runs.
- **Feature row `F27`** (`keep`, area "About", before F23): entries `statusbar:athena-update`,
  `settings-control:athena-update-card` and `ipc:athena:update:*`. Each handler asks the row again and takes calls
  from the main frame of an app window only. A scheduled check asks the row too. Off, the Desktop is as before F27,
  and the launcher still offers an update at start.
- **The About card (slice 05).** `src/athena/update/update-card.tsx`. While row F27 is on in the Athena build
  (`$appUpdateOn`, and the entry `settings-control:athena-update-card`), `AthenaUpdateCardOr` in
  `about-settings.tsx` shows it in place of upstream's client Updates card; otherwise upstream's card, as before. It
  shows the Athena build (`Athena 0.2.0-alpha.12`, from `VERSION`; the hero above still shows the hermes engine's
  version), "Check for updates" with "Last checked …", and the offered build's number and notes as plain text. A
  check the user asked for that failed says why. On Linux it adds "run `athena --update` in a terminal". The
  renderer's copy of main's state is `$appUpdate` (`src/athena/update/update-store.ts`, followed from
  `managed/boot.ts`), and the words are `UPDATE_TEXT` there.
- **The status bar item (slice 06).** `src/athena/update/update-status-item.tsx`, a contribution to
  `statusBar.right` (id `athena-update`, order 95, installed from `managed/boot.ts`), so the bar's filter asks
  `statusbar:athena-update` of row F27; the item also asks the row. It shows only while a newer build is offered:
  "Update available", or "Update required" in the warning colour. It takes no focus and opens nothing by itself; a
  click opens a popover with the version, the notes and, for a required build, that this version will not open
  again without it. On Linux the popover points to `athena --update`.
- **The download (slice 07).** "Download update" (popover and card, `src/athena/update/update-actions.tsx`) asks
  main (`athena:update:download`), which runs `athena update fetch --payload --to <dir> --json --progress`
  (`electron/athena/app-update-download.ts`) into `<root>/desktop/update-cache/<version>/` and forwards its JSON
  progress lines as `download: { phase: 'downloading', bytes, total }`. The item reads "Downloading 42%" and the
  popover and card show a bar and Cancel (`athena:update:cancel`: the CLI is ended and the partial `.…` file
  removed). Done, the phase is `ready` with the payload's path, the item reads "Update ready", and one toast
  (bottom right, no button, `success`) says so. A release with no payload for the system is `ready` with
  `payload: null`. A failure is `failed` with the CLI's message, and "Try again".
  - After each check that reaches the server, a download for another build than the one offered is dropped (a
    newer build, or none) and only the offered build's folder stays; a payload already there is `ready` at once.
    At start, partial files are removed. When the app quits a running download ends with it.
  - No download on Linux.
- **Restart to update (slice 08).** With the download `ready`, the popover and the card show "Restart to update"
  (`athena:update:apply`). With chats running a turn (`$workingSessionIds`, as the quit dialog counts them) the
  button reads "Stop N chats and update", in the destructive colour, and lists up to four of them: the only
  confirmation. Main (`AthenaAppUpdate.restart`) checks once more: a newer build puts the state back to "available"
  for it, and a server that does not answer stops the restart and says so (`restartError`). Then it starts the
  launcher's update mode detached (`app-update-restart.ts`; `updateLauncherCommand` in `launcher-handoff.ts`:
  `/bin/bash <root>/share/athena-desktop.sh --update [--payload FILE]`, the hand-off's environment, output to
  `logs/desktop.log`) and quits through `quitForUpdate` (`isQuittingForHandoff`, so the "still working" dialog is
  skipped and the process ends on macOS). A launcher that does not start leaves the app as it was, with the reason.
  The launcher fetches and runs the installer with the payload and opens the new build.
- **On Windows (slice 09).** The same button starts `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle
  Hidden -File <root>\share\athena-desktop.ps1 -Update [-Payload FILE]`, the Start Menu shortcut's command, with
  the app's environment (`updateLauncherCommand`, win32). It is detached and hidden, so it outlives the app, and the
  launcher logs by itself. Not run on a Windows PC yet (F27 slice 11).

## Expedition (F28)

The agent on the hospital's Cloudera AI Workbench ("Expedition"), with the user's own workbench key, modelled on the
HPC cluster tools (F19, F20). Plan: okf `backlog/2026-12-12-expedition/overview.md`.

- **Feature row `F28`** (`disable`, area "Expedition", before F27): entries `settings:expedition`,
  `settings-control:expedition`, `ipc:athena:expedition:*`, `route:/expedition` and `statusbar:athena-expedition`.
  Off by default until the walk-through on the real workbench. `features.json` does not carry a row's entries, so
  adding `settings:expedition` (slice 10) did not change it.
- **The workbench's address** (slice 08): `electron/athena/expedition-config.ts`, `expeditionConfig(snapshot)`, from
  the signed client config's `expedition` section, read each time it is asked for. The user cannot change it.
- **The stand-in for development (slice 38).** `electron/athena/expedition-dev.ts`. A build that is not a managed
  release, started with `ATHENA_DEV_OVERRIDES=1` (`devOverridesFromEnv`), reaches the stand-in workbench
  (`node electron/athena/dev/expedition-standin.ts`): while the snapshot's dev overrides are active,
  `expeditionConfig` takes a loopback `expedition.base_url` with a port (`isExpeditionDevAddress`), which the
  stand-in writes into its `dev-overrides.json`; and for that address only, `Expedition.target` trusts the PEM file
  `ATHENA_EXPEDITION_CA_FILE` names (the stand-in's `ca.pem`, `expeditionDevAuthority`) in place of the system's
  authorities. A managed release, or a start without the variable, refuses the port and trusts the system only.
  `expeditionConfigOf`, athena's twin, is unchanged. Tests: `electron/athena/expedition-dev.test.ts`. The guide is
  athena's `docs/f28/try-it`. With `--runs-end <seconds>` its runs end by themselves, and fail when their arguments hold
  `fail` (F39 slice 19, `docs/f39/try-it`); without it a run goes on.
- **Settings › Expedition (slice 10).** The view `expedition` (`/settings?tab=expedition`), listed in the sidebar
  after "HPC cluster" (after "Model" while the HPC cluster is off), `src/athena/managed/expedition-settings-page.tsx`.
  Its entry is `settings:expedition` on row `F28`, so with the row off the sidebar, the route guard, the command
  palette (`set-expedition`, `sp-expedition`), the settings search and the deep links leave it out. A stock build
  has no filter, so the sidebar entry and the palette row also ask `$expeditionOn`, and a `?tab=expedition` link
  lands on the Settings home there. The page (`src/athena/managed/expedition-settings.tsx`, words in
  `EXPEDITION_SETTINGS`) shows the workbench's address, read-only, and whether a key is saved; "Not set up" when the
  config's section is one Athena refuses.
  - Main: `electron/athena/expedition.ts` (`Expedition`, `installAthenaExpedition`), over
    `athena:expedition:status`, pushed on `athena:expedition:changed` (`EXPEDITION_CHANNELS`,
    `electron/athena/expedition-types.ts`); preload `window.athenaDesktop.expedition`. Each channel is behind
    `expeditionWindowChannel`, the twin of the HPC's `hpcWindowChannel`: an Athena build, row F28 on, and a sender
    that is the main frame of one of the app's windows.
  - The renderer's copy is `$expedition` (`src/athena/managed/expedition.ts`), asked again after each config change
    while the row is on, null while it is off.
  - Tests: `electron/athena/expedition.test.ts`, `src/athena/managed/expedition-settings-page.test.tsx`,
    `electron/athena/feature-registry-f28.test.ts`. `electron/athena/expedition.test-helper.ts` installs main for
    the tests (a stand-in `ipcMain` behind the real IPC guard, one app window, a test cipher).
- **The key (slice 11).** A password field and "Save key" on Settings › Expedition. The key is saved when it is
  entered, with no tick box (decision 14): `athena:expedition:save` (`{ key }`, preload `expedition.save(key)`) hands
  it to main once; main checks it (`checkExpeditionKey`, `expedition-types.ts`: one line of visible ASCII, at most
  4096 characters, trimmed) and encrypts it with `safeStorage` (`electronCredentialCipher`) into
  `$HERMES_HOME/athena/expedition-credential.bin` (`AEXPCRED`, version 1, `{"key"}`; mode 0600, through a temporary
  file), with the HPC's store (`HpcSecretStore` and `EXPEDITION_KEY_FORMAT` in
  `electron/athena/expedition-credential.ts`, class `ExpeditionCredential`). The field is cleared after a save.
  - The window is told `key: {saved, canSave, reason, refused}` (`ExpeditionKeyState`) and never the key nor any part
    of it; the page says "Saved" (decision 13). No log line names it.
  - With no secret store (`no_secret_store`, or `unavailable` once a save found it so) nothing is written: the key is
    held in memory until Athena quits, and the page says so. A key that could not be written removes the one saved
    before.
  - Another key overwrites the file. "Remove key" (`athena:expedition:remove`) deletes the file, forgets the key in
    memory and tells `Expedition.onRemoved` listeners (the agent's sessions, a later slice).
  - A refused key is kept and marked refused (decision 11): `ExpeditionCredential.markRefused`, kept as
    `keyRefused` in `$HERMES_HOME/athena/expedition.json` (`expedition-settings.ts`, no secret) so it holds after a
    restart. `usableKey()` is null while it is refused: what Athena sends by itself; `key()` is what the user's own
    test sends. Saving or removing a key forgets the mark.
  - Saving and reading are row F28's, in the Athena build: with the row off nothing is saved or read, and a file
    that is there is left alone.
  - The page says in three steps how to make a key on the workbench (for Athena alone, the audience "API", an expiry
    date) and opens the workbench's address (`openExternalLink`). Athena never makes, lists or deletes a key.
  - Tests: `electron/athena/expedition-credential.test.ts`, `src/athena/managed/expedition-settings.test.tsx`.
- **Test connection (slice 12).** "Test connection" in the page's strip (`athena:expedition:test`, preload
  `expedition.test(key?)`; `Expedition.test` in `electron/athena/expedition.ts`). One call,
  `POST /api/v2/auth/validate_key` with `{"audience": "API"}` (`validateExpeditionKey`,
  `electron/athena/expedition-connection.ts`), which answers `{valid, username, message}`: a valid key shows the user
  the workbench named. It tests the saved key, or the key in the field, which main saves only when the workbench
  takes it (the field is then cleared); a failed test saves nothing.
  - **`electron/athena/expedition-http.ts`** is the one place that adds `authorization: Bearer <key>`
    (`expeditionRequest(target, call, key, { body, limits, params, query })`). A caller names a call of the closed
    list, `EXPEDITION_CALLS` (slice 45, below); the address is the workbench's
    origin over https (`expeditionUrl`). No redirect is followed (`redirected`), a request has 30 s in all and an
    answer a 1 MiB cap (`EXPEDITION_HTTP_LIMITS`), no proxy, a new connection each time. Failures are words only:
    `unreachable`, `certificate`, `no_answer`, `redirected`, `not_json`, `too_large`.
  - **Trust and address.** Main trusts the workbench as the system does: Node's default authorities plus the
    system's store (`installSystemCaTrust`), and the address is `expeditionConfig(snapshot).baseUrl`, asked at each
    test. Tests reach the stand-in through `installAthenaExpedition({ workbench: { baseUrl: standin.url, ca:
    standin.ca }, httpLimits })`: its address has a port, which the config refuses, and its authority is a throwaway
    one; the config must still name a workbench. Main never passes `workbench`, so a running Desktop cannot yet be
    pointed at the stand-in (`dev/expedition-standin.ts`); that is left to the try-it guide (slice 38).
  - The failure kinds (`ExpeditionTestFailure`), each with a fixed text (`EXPEDITION_TEST_FAILURES`,
    `electron/athena/expedition-types.ts`): `not_configured`, `no_key`, `unreachable` and `not_a_workbench` (both
    say the workbench is reached only from the hospital network or its VPN), `certificate`, `key_refused` (401, or
    `valid: false`), `no_audience` (the workbench's message names the audience: make a key with the audience "API"),
    `not_permitted` (403), `no_answer` (the limit passed) and `workbench_error` (another status, 5xx say).
  - A test of the saved key that ends `key_refused` or `no_audience` keeps the key and marks it refused (decision
    11); one that passes clears the mark. A timeout, an unreachable workbench, a certificate or a redirect never
    marks it. No answer, push or log line carries the key; the log says `connection test: <word>`.
  - The renderer's copy of the last test is `$expeditionTest` (`testExpedition`, `src/athena/managed/expedition.ts`).
  - Tests: `electron/athena/expedition-connection.test.ts` (against the stand-in: every kind, the redirect to
    another stand-in, a typed key, a 401 and a restart), `src/athena/managed/expedition-settings.test.tsx`.
- **The status bar item (slice 13).** `src/athena/managed/expedition-status-item.tsx`, a `statusBar.right`
  contribution with id `athena-expedition` (`EXPEDITION_STATUS_ITEM_ID`; entry `statusbar:athena-expedition` of row
  F28; the item also asks `$expeditionOn`), installed from `managed/boot.ts` (`installExpeditionStatusItem`, which
  also follows main's state with `connectExpedition`). It says "Expedition ·" and: `not set up` (no workbench, or no
  key: a click opens Settings › Expedition, `openExpeditionSettings`), `key saved` (not read yet), `checking…`, the
  user the workbench named, `key refused`, or `unreachable`; otherwise a click opens a popover with the state in words
  (`expeditionStatusSentence`, words in `EXPEDITION_STATUS`) and "Open settings". No native `title`.
  - Main (`electron/athena/expedition-status.ts`, `ExpeditionStatus`, held by `Expedition`): once the app is ready
    (`installAthenaExpedition({ app })`, `Expedition.readAtLaunch`), one status read with `usableKey()`,
    `validateExpeditionKey` (`POST /api/v2/auth/validate_key`). With no saved key, a key marked refused, row F28 off
    or no workbench, nothing is sent. A refusal (`key_refused`, `no_audience`) marks the key refused (decision 11)
    and nothing is read again; any other failure keeps the key and reads again on a backoff
    (`EXPEDITION_STATUS_TIMINGS.backoffMs`: 30 s, 1, 2, 5, 10 and 15 min, the last repeated). A Test connection of
    the saved key stands for a read (`ExpeditionStatus.record`); saving or removing a key forgets what was known and
    drops a waiting read (`forget`). The log says `status read: <word>`.
  - The window is told `ExpeditionState.connection` (`ExpeditionConnection`, `expedition-types.ts`): `{state:
    'checking'}`, `{state: 'connected', username}` or `{state: 'unreachable', failure}` (the test's word). It is left
    out while nothing is known: no key, a key saved and not read yet, a refused key (said by `key.refused`).
  - Tests: `electron/athena/expedition-status.test.ts` (against the stand-in: no key sends nothing, one read and the
    user, off the VPN and back at the same address, the backoff, a refusal and a restart, remove and replace, row F28
    off), `src/athena/managed/expedition-status-item.test.tsx`.
- **Before a key expires (slice 47).** Once a day while connected, main reads the user's key list,
  `GET /api/v2/users/{username}/v2_keys` (the closed list's `listKeys`, a read; the user name is the one
  `validate_key` answered), in `electron/athena/expedition-key-expiry.ts` (`readExpeditionKeyList`,
  `ExpeditionKeyExpiry`, held by `Expedition`). Of each key only its comment (one line, at most 200 characters) and
  its expiry date are kept; the keys that expire within 14 days (`EXPEDITION_EXPIRY_WARNING_DAYS`), the soonest first,
  are told to the window as `ExpeditionState.expiring` (`ExpeditionExpiringKey {comment, expiresAt}`), left out when
  none does. The workbench does not say which listed key is the saved one, so every key of the user's is named.
  - The first read is made when a status read or a passing Test connection finds the connection, the next a day after
    (`EXPEDITION_KEY_EXPIRY_TIMINGS.everyMs`), and only while connected (`ExpeditionStatus`'s `onConnection` drives
    `whileConnected` and `pause`). A failed read keeps the last warnings and is tried a day later. Saving or removing
    a key forgets them. The log says only `key list read: <word>`; nothing of the list is written to a file.
  - The warnings are for the window only: never for the agent. A later slice that reports Expedition to the agent
    (the socket's status) must not carry `expiring`.
  - Settings › Expedition shows a warning under the strip (`athena-expedition-expiry`): each key's comment and date,
    how to make a new one, and why every key is named. The status item adds "· key expires <date>" for the soonest,
    and its popover names each key (`src/athena/managed/expedition-expiry.ts`, words in `EXPEDITION_EXPIRY`).
  - Tests: `electron/athena/expedition-key-expiry.test.ts` (against the stand-in's `keys`),
    `src/athena/managed/expedition-settings.test.tsx`, `src/athena/managed/expedition-status-item.test.tsx`.
- **The closed list (slice 45).** `EXPEDITION_CALLS` in `electron/athena/expedition-http.ts` is every call Athena
  makes to the workbench: a method, a path with a `{name}` for each value, and the query names the call takes. A
  caller names a call and gives the values (`params`, `query`); `expeditionRequest` refuses anything else before a
  connection is opened, with `ExpeditionCallRefused` (`unknown_call`, `bad_parameter`, `bad_query`; the message names
  no value). Each value passes its parameter's pattern (`EXPEDITION_PARAMETERS`: `project_id`, `job_id`, `run_id`,
  `username`, `path`, `trash_path`) before it is put into the path, each segment percent-encoded: no `/..`, `?`, `#`,
  `%` or `:` (a colon is only the call's own verb, `:download` or `:stop`, in the fixed path). `trash_path` is a path
  under `.athena/trash/`, the only place a delete may name.
  - A later slice adds its call to `EXPEDITION_CALLS` and to the pinned list in `electron/athena/expedition-http.test.ts`
    in the same commit, e.g. `listJobs: Object.freeze({ method: 'GET', path:
    '/api/v2/projects/{project_id}/jobs', query: ['page_size', 'page_token'] })`, and calls
    `expeditionRequest(target, 'listJobs', key, { params: { project_id }, query: { page_size: 50 } })`. The params
    are typed from the path.
  - The test also refuses, for any later list, a call that makes, rotates or deletes a key, a delete other than
    `DELETE /api/v2/projects/{project_id}/files/{trash_path}`, a write outside a project's files and jobs, and every
    path of collaborators, teams, quotas (but the user's own, `GET /api/v2/usersquota`), site settings, runtimes (but
    reading them), credentials, applications, models and experiments.
  - Tests: `electron/athena/expedition-http.test.ts` (the pinned list, the rules, refusals with nothing sent to the
    stand-in, every pattern).
- **The Expedition socket and `expedition_status` (slice 14).** `electron/athena/expedition-socket.ts`
  (`installAthenaExpeditionSocket`, from `electron/main.ts`) is a second `HpcSocketServer` (slice 05), with its own
  files (`EXPEDITION_SOCKET_FILES`: `$HERMES_HOME/athena/expedition-socket.json`, `expedition.sock`, stem
  `expedition`, so the short path is `expedition-<12 hex>.sock` and the Windows pipe
  `\\.\pipe\athena-expedition-<16 hex>`, the plugin's `PIPE_PREFIX`), its own texts (`EXPEDITION_SOCKET_ERRORS`)
  and label `expedition socket`. The protocol is the HPC's; athena's `client/athena_expedition` speaks the other
  half. Main listens and writes the pointer file only while row F28 is on in an Athena build, and stops when it goes
  off and when the app quits; `admit` asks the row for every request (`unavailable`). The model rule is slice 17's.
  - Its operation `status` (`electron/athena/expedition-status-op.ts`, `expeditionStatusOp`) answers `{status,
    username?}` with one of five words (`EXPEDITION_STATUS_WORDS`), from `Expedition.state()` in this order:
    `not_configured` (`baseUrl` null), `no_key` (no key held), `key_refused` (`key.refused`: a 401 or a key without
    the audience "API"), `connected` (`connection.state` `connected`, with its user name when the workbench gave
    one), and `unreachable` for every other end of a read (off the VPN, a certificate, no answer, not the workbench,
    a 403, a 5xx). Connected answers from what main knows; with nothing known yet, a read under way or a failed last
    read, it makes one status read now (`Expedition.readConnection`, `ExpeditionStatus.readNow`: a running read is
    waited for, a backoff skipped), the status bar's own read, then answers. The answer is built field by field:
    never the key, never `expiring` or anything else of the key list. It opens no dialog.
  - While row F19 or F28 is on, `HERMES_YOLO_MODE` is not handed to the backend (`backend-approval-env.ts`).
  - Tests: `electron/athena/expedition-socket.test.ts` (row off, each word against the stand-in through the real
    `Expedition`, no answer holds the key or the key list, and the real `athena_expedition` plugin's
    `expedition_status` when an athena checkout is present), `electron/athena/backend-approval-env.test.ts`.
- **Pause Expedition access (slice 16).** A switch in Settings › Expedition's "Access" group
  (`athena-expedition-pause`, words in `EXPEDITION_SETTINGS`), over `athena:expedition:pause` (`{ paused }`, preload
  `expedition.pause(paused)`, renderer `pauseExpedition`). Main: `Expedition.setPaused`, `Expedition.paused` and
  `Expedition.onPause(listener)` (`electron/athena/expedition.ts`), kept as `paused` in `$HERMES_HOME/athena/
  expedition.json` (`readExpeditionPaused` / `writeExpeditionPaused`, `expedition-settings.ts`), so it holds after a
  restart; removing the key or a refused mark keeps it, only the switch ends it. The window is told
  `ExpeditionState.paused: true`, and the strip says "Paused".
  - The Expedition socket's `admit` answers every request `paused` (`EXPEDITION_SOCKET_ERRORS.paused`), whatever its
    operation, before it is looked up; turning the switch on answers the requests under way at once
    (`HpcSocketServer.pause`, from the socket's own `onPause`). The agent's dialogs close on the same news: a later
    slice's session or job dialog subscribes with `Expedition.onPause(now => now && closeDialogs())`.
  - Runs on the workbench go on. Test connection, the status bar's read and every window channel are the user's,
    so they still work while paused.
  - Tests: `electron/athena/expedition-pause.test.ts` (every request refused with nothing sent, a request under way,
    the listeners, the file and a restart, Test connection while paused, the channel off with the row and in a stock
    build, the real plugin's words), `src/athena/managed/expedition-settings.test.tsx`;
    `electron/athena/expedition-socket.test-helper.ts` installs main with the socket for the tests.
- **The level (slice 15).** `electron/athena/expedition-level.ts`. The role's level is
  `expeditionConfig(snapshot).level` (`expeditionLevelOf`; `read` for a section Athena refuses), read from the
  verified snapshot at every request and call, so a config sync takes effect with no restart. `full` allows all,
  `read` only what needs `read` (`expeditionLevelAllows`); what declares nothing needs `full`.
  - Socket: each operation is an `ExpeditionSocketOp` (`HpcSocketOp` plus `level` and `tool`, the plugin's tool
    name) in `expeditionSocketOps` (`electron/athena/expedition-socket.ts`); `status` is `read`. `HpcSocketServer`
    gained `levelAllowed` / `onLevelRefused` and the word `level_not_allowed`, asked in `admit` after the row, the
    pause, the model rule and the operation's name; the HPC's server passes none, so its answers are unchanged. A
    later slice adds its operation with its level, e.g. `projects: { ...expeditionProjectsOp(expedition), level:
    'read', tool: 'expedition_projects' }`.
  - Window: each channel declares its level in `EXPEDITION_CHANNEL_LEVELS`; `expeditionWindowChannel` checks it
    after its own checks and throws `ExpeditionLevelRefused`. Every channel so far is `read` (the key, Test
    connection, the pause); a later slice's Stop, Restore or "Empty trash" channel is declared `full` there.
  - A refusal answers `EXPEDITION_LEVEL_REFUSED_TEXT` ("An administrator sets what each role may do there") and is
    written to `policy-decisions.jsonl` by `expeditionRefusalRecorder` (the HPC's `hpcRefusalRecorder` with
    `surface: 'expedition'`), once per ten minutes for the same decision: `{"source": "desktop", "kind": "tool",
    "id": "<expedition_* tool or athena:expedition:* channel>", "action": "refused", "mode": "enforce", "surface":
    "expedition", "target": "level_not_allowed:<operation or ipc>"}`. Never the key, an argument or a path.
  - athena's `athena_expedition` also leaves out of the model's tools those a `read` role cannot use (cosmetic).
  - Tests: `electron/athena/expedition-level.test.ts` (a stand-in operation and a stand-in channel declared `full`,
    under `read` and `full`, a config sync, the order of the checks, the record and its coalescing).
- **Only an allowed model (slice 17).** F26's rule with its own list (`expedition.allowed_models`; left out, the
  role's local models; empty, none). athena's plugin records each model request's route and refuses in its
  `pre_tool_call` hook an Expedition tool whose request did not go to a listed model (athena
  `athena_expedition/routes.py`, a byte-equal copy of `athena_hpc`'s, reading `$HERMES_HOME/athena/
  expedition-models.json`), and every socket request carries the route the hook admitted (`route`, `{base_url,
  model}`, as for the HPC). Main checks it again in `admit`, after the row and the pause and before the operation is
  looked up: `expeditionRouteModel(route, {gatewayUrl, snapshot})` (`electron/athena/expedition-socket.ts`) is the
  HPC's check, `routeModelOf` in `electron/athena/hpc-model-route.ts` (which `hpcRouteModel` now calls with the HPC's
  list), over `expeditionConfig(snapshot).allowedModels`, the bridge forwards main holds and the Profile's gateway
  address (`profileGatewayUrl`). A request with no route or a wrong one is answered `model_not_allowed`
  (`EXPEDITION_SOCKET_ERRORS.model_not_allowed`, which names no model; the plugin says the same words), and so is the
  hook's notice of a call it refused (`EXPEDITION_MODEL_REFUSED_OP`, `model_refused`). Each refusal is written by
  `expeditionRefusalRecorder` under the agent's tool as `model_not_allowed:<operation>` (`model_not_allowed:call` for
  the notice). Main has no window line or dialog for it yet.
  - Tests: `electron/athena/expedition-model.test.ts` (the check, the socket's refusals, the order, the record);
    `electron/athena/expedition-socket.test.ts` (the real plugin through its middleware and hook, with an allowed
    gateway model, and a model that is not on the list). `installExpeditionSocketForTest` stands the rule aside
    (`everyModel`) unless a test passes `checkModels`.

- **The projects (slice 20).** The socket's `projects` operation (`electron/athena/expedition-projects.ts`, level
  `read`, tool `expedition_projects`, no session): `GET /api/v2/projects` (`listProjects` on the closed list, with
  `page_size`, `page_token` and `search_filter` `{"name": …}`), a page at a time, cut at
  `EXPEDITION_PROJECTS_CAP` (50) projects and at most 5 pages; `truncated: true` when there was more. Each project is
  `{id, name, owner, updated_at, permission}` and nothing else, `permission` being `write` (write or admin),
  `operator` (only start and stop the jobs it has), `read` or `none` (`expeditionPermissionOf`).
  - **`Expedition.call(call, {params, query, body})`** is how every tool of the agent reaches the workbench: the
    configured workbench, the key Athena may send by itself (`usableKey`), main's limits, the closed list. Nothing is
    sent with no workbench, no key or a refused key. Its end (`electron/athena/expedition-call.ts`) is the 2xx body or
    one word: `not_configured`, `no_key`, `key_refused` (a 401 also marks the key refused, `markKeyRefused`),
    `unreachable`, `not_permitted`, `not_found`, `workbench_error`. `expeditionOpCall` turns a request off the closed
    list into the socket's `bad_request`.
  - Tests: `electron/athena/expedition-projects.test.ts` (against the stand-in, and the real plugin's tool).
- **The session (slice 21).** Before the agent works in a project, the user accepts its session in a dialog:
  `electron/athena/expedition-agent-session.ts` (`ExpeditionAgentSessions`, `installAthenaExpeditionSessions`), the
  twin of the HPC's without a shell. The values (`ExpeditionSessionValues`, `electron/athena/expedition-session-types.ts`)
  are the project, the largest job (`cpu` in vCPU, `memory` in GiB, `gpu`) and the runtime its jobs use (or none).
  - The agent proposes with `expedition_session` (the socket's `session`, level `read`); main reads what the dialog
    offers (`electron/athena/expedition-session-options.ts`: the projects with the user's permission, the CPU and
    memory profiles, the GPU profiles, the runtimes and the user's quota, from `getProject`, `listCpuProfiles`,
    `listGpuProfiles`, `listRuntimes` and `listUsersQuota` on the closed list) and pushes the request on
    `athena:expedition:session:changed`. **Only the window's answer accepts it** (`athena:expedition:session:answer`,
    preload `window.athenaDesktop.expeditionSession`); no socket operation or argument can. The answer is checked
    again against the options the dialog offered.
  - One accepted session per chat, in memory (`sessions.session(chat)`), and the last values of each project, in
    memory too, for the short "Same as last time" dialog (`sameAsLast`). The wait is 300 s, then `waiting`; a second
    proposal joins the open dialog; `expedition_status` reports the chat's `session` and `session_dialog_open`.
  - **The gates.** An operation that works in a project declares `session: 'read' | 'operate' | 'write'` on its
    `ExpeditionSocketOp`; the socket puts it behind `expeditionSessionGate`: `{status: 'session_required'}` with no
    accepted session for the chat, `{status: 'session_read_only', permission}` where the user's permission does not
    allow it (`expeditionPermissionAllows`: a `read` project allows only `read`, an `operator` one not `write`), both
    before it runs. It then gets the session as `call.session`. The level is asked first, in `admit`.
  - The pause closes the open dialogs (`closeDialogs`, through `Expedition.onPause`); removing the key and row F28
    going off end every session (`drop`).
  - The dialog: `src/athena/managed/expedition-session-dialog.tsx` (`AthenaExpeditionSessionDialog`, words in
    `EXPEDITION_SESSION_DIALOG`), mounted in `src/app/contrib/wiring.tsx`, store `src/athena/managed/expedition-session.ts`.
    It names the models what the agent reads may go to (`expeditionReadSentence`,
    `src/athena/managed/expedition-model-note.tsx`), shows the user's permission in the project, and offers the
    workbench's profiles and runtimes in selects with the quota beside them. Its channels are declared `read` in
    `EXPEDITION_CHANNEL_LEVELS`.
  - Tests: `electron/athena/expedition-session.test.ts` (against the stand-in, with stand-in operations that declare
    `session`), `src/athena/managed/expedition-session-dialog.test.tsx`.

- **The files: list and read (slice 23).** The agent's `expedition_files` (athena `athena_expedition`, one tool with
  actions, as `hpc_files`), in `electron/athena/expedition-files.ts` (`expeditionFilesOps`). Each action is its own
  socket operation with its own level and session need: `files_list` and `files_read` are level `read`, session
  `read`, tool `expedition_files`.
  - **Only the session's project.** Main builds every request from the accepted session's project
    (`call.session.values.projectId`) and a path relative to the project's folder (`/home/cdsw`):
    `expeditionFilePath(given)` answers `{path}`, `{refused: 'outside_project'}` (absolute, `..` anywhere, `~`, a
    drive; never worked out) or `{problem: 'bad_path'}` (a control character, `\ ? # % :`, too long). A request
    that names another project than the session's (`project_id`) is refused `other_project`. `<project>/.athena`
    is closed (`insideAthenaFolder`, `athena_folder`) and is listed with `closed: true`. A refusal answers
    `{status: 'refused', code, message}` (`EXPEDITION_FILES_REFUSALS`) and is recorded as a policy decision under
    `expedition_files` (`<code>:<action>`, never the path; `expeditionSocketOps(…, {onRefused})`). Nothing is sent
    for any of these.
  - **List** is one folder: `listFiles` (`GET /api/v2/projects/{project_id}/files/{path}`) or, for the project's
    folder, `listRootFiles` (`…/files/`, the one way the specification leaves to name the root; the spike tries it).
    Each item is `{name, path, kind, size, closed?}` (`expeditionFileItems`, which takes a path from the project's
    folder or a bare name), sorted by path, at most `EXPEDITION_FILES_MAX_LIST_ITEMS` (500), `truncated` past it.
  - **Read** is `downloadFile` (`POST …/files/{path}:download`, `answer: 'bytes'` on the closed list), made with
    `expeditionDownload` (expedition-http.ts) through `Expedition.download` / `expeditionOpDownload`: the answer's
    bytes are cut at `max_bytes` (default 64 KiB, at most 256 KiB, the HPC's numbers) while they arrive, never
    refused for their size; the answer says `truncated` and the size the workbench announced (`content-length`).
    The workbench gives no range, so a read starts at the file's start. A file that is not text is `binary` and not
    returned (the HPC's `wholeText`).
  - **The key is taken out** of what is read and of a listing's names by `Expedition.scrubber()`, the HPC's
    `HpcScrubber` over `credential.key()` (a refused key too). At a cut, an end that could be the start of the key is
    dropped. The stand-in now announces a download's size.
  - Tests: `electron/athena/expedition-files.test.ts` (the path rules, each refusal with nothing sent, the cut, a
    file holding the key, a binary file, level `read` in a read-only project, and the real plugin's tool),
    `electron/athena/expedition-http.test.ts` (the download, the root's call).
- **The files: write (slice 24).** `files_write` (level `full`, session `write`, tool `expedition_files`): at most
  `EXPEDITION_FILES_MAX_WRITE_BYTES` (1 MiB, the HPC's) of text, sent with `uploadFile` (`POST
  /api/v2/projects/{project_id}/files`), now on the closed list with `upload: 'path'` (one file as
  `multipart/form-data`, the part's name its `path` in the project, checked against the `path` pattern and holding
  no `"`; `expeditionRequest(…, { file: { content, path } })`; a file given to another call, or an upload without
  one, is refused `bad_body` before anything is sent) and `answer: 'empty'` (its answer may have no body). The
  specification does not say what an upload over a file does, so main lists the folder first: a folder at the path is
  `is_folder`, and the answer says `created`. `.athena`, a path outside the project and another project are refused
  as for a read; under level `read` the socket's `admit` refuses it, and in a project the user may only read the gate
  answers `session_read_only`.
  - **The card before an overwrite** is athena's plugin's `pre_tool_call` hook, as the HPC's ask-first cards
    (`hpc-ask-first.ts`): before a write it asks main `files_ask` (`{action: 'write', path, chat}`; level `full`,
    session `write`, declared `ask: true`, so a level refusal of it is not recorded: the write's is). Main lists the
    folder (4 s at most) and answers `{status: 'ask', project_name}` for a file that exists, `go` for a new file or a
    write that will be refused, and `unchecked` when the workbench did not say, for which the hook asks to be safe.
    Its rule key is new for each call. **The card is not a boundary**: it is hermes's, main never hears of it, and
    a request written to the socket, or hermes set to skip cards, writes with no card. The level, the session's
    project and permission and `.athena` are what main enforces. A card cannot be closed from main: none is opened
    while Expedition access is paused (the question is answered `paused`), and one left open when the pause is
    turned on ends in a write the socket refuses.
  - Tests: `electron/athena/expedition-files.test.ts` (a new file read back, the question and the overwrite, the
    refusals with nothing sent, level `read` and a read-only project, and the real plugin: no card for a new file, a
    refused card writes nothing, an accepted one replaces), `electron/athena/expedition-http.test.ts` (the upload).
- **The files: delete to the trash and restore (slice 25, decision 8).** `files_delete` and `files_restore` (level
  `full`, session `write`, tool `expedition_files`), as `hpc_files` has them.
  - **Delete** moves the item to `<project>/.athena/trash/<time>-<random>/<name>` (`EXPEDITION_TRASH_FOLDER`; the
    delete's folder is named by the HPC's `hpcTrashStamp`, now exported from `hpc-files.ts` with `HPC_TRASH_STAMP` and
    `hpcTrashStampTime`). The trash record is the HPC's: `.athena-origin` (`EXPEDITION_TRASH_ORIGIN_FILE`) in the
    delete's folder, the path the item was at in the project and a line's end (`expeditionTrashRecord`). Main looks
    at the folder (`not_found` for nothing there), uploads the record (which makes the folder), then moves the item
    with `renameFile` (`PATCH /api/v2/projects/{project_id}/files/{path}`, `{path: <new place>}`), now on the closed
    list with `body: {path: 'path'}`: its body is exactly that field, checked against the `path` pattern, or the
    request is refused `bad_body`. **The agent's delete never sends `DELETE`.** The user is asked first on a hermes
    approval card each time: athena's hook asks `files_ask` with `action: 'delete'`, which answers `{status: 'ask',
    kind, project_name}` for what is there, `go` for nothing; as for a write, the card is not a boundary. A move that
    fails after the record was written leaves a folder with only its record.
  - **Restore** takes `trash_path`, which must be an item of the trash (`expeditionTrashItemOf`: `.athena/trash/<a
    delete's folder>/<name>`, not the record), and puts it back where its record says (`expeditionTrashOrigin`: read
    with `downloadFile`, checked as any path the agent gives: in the project, not in `.athena`), never where the
    request says. Main looks first and answers `exists` when something is at the place again: nothing is moved, the
    item stays in the trash. `not_in_trash` for anything else. The record stays (Athena sends no delete), so the
    folder then holds only its record.
  - **Nothing empties the trash from the agent's side**: no socket operation does, the plugin has no such action,
    and the closed list has no `DELETE` yet. Slice 26 adds the one `DELETE` (`…/files/{trash_path}`) for the user's
    "Empty trash" in the window.
  - Tests: `electron/athena/expedition-files.test.ts` (a file and a folder to the trash and back, the record, the
    requests: a look, the record, a rename and never a delete; restore onto a path taken again; a record that leaves
    the project; no operation empties the trash; level `read`; the real plugin: a refused card deletes nothing),
    `electron/athena/expedition-http.test.ts` (the rename and its body).
- **The Trash row of Settings › Expedition (slice 26, decision 8).** `src/athena/managed/expedition-trash.tsx`
  (`ExpeditionTrashRow`, in "Access" once a key is saved; `ExpeditionTrashList` is the list itself, for the page's
  Trash section in slice 36; `ExpeditionEmptyTrash` the button) over main's `electron/athena/expedition-trash.ts`
  (`installAthenaExpeditionTrash`, `ExpeditionTrash`), names in `expedition-trash-types.ts`
  (`EXPEDITION_TRASH_CHANNELS`: `athena:expedition:trash:list` (level `read`), `…:restore` and `…:empty` (level
  `full`), declared in `EXPEDITION_CHANNEL_LEVELS`; the bridge is `window.athenaDesktop.expeditionTrash`).
  - It covers the projects of the remembered sessions (`ExpeditionAgentSessions.projects()`: every project a session
    was accepted in since the app started, newest first, at most 20). The plan's "default project" setting has no
    slice that builds it, so it is not covered.
  - `list`: newest first across the projects, at most 200 items (`more` past that); a delete's folder holding only
    its record is skipped; paths pass the scrubber. Each item has an id main made (an HMAC of its project and place
    with a secret of the run); main keeps what each id names (forgotten with the key and with row F28).
  - `restore` takes such an id, never a place, and is the agent's own restore (`expeditionRestoreTrashItem`, now
    shared from `expedition-files.ts` with `expeditionWhatIsAt`): back where the record says, never over something.
  - `empty`: after one confirm in the window, one `DELETE` per entry right below a covered project's `.athena/trash/`
    (`expeditionTrashEntry`), the closed list's `deleteTrashItem` (`DELETE /api/v2/projects/{project_id}/files/
    {trash_path}`), the one delete Athena sends. No socket operation reaches it.
  - Under level `read` the answer's `canChange` is false: no Restore and no "Empty trash" in the window, and main
    refuses both, recorded as for every channel. It works while the agent is paused: it is the user's own act.
  - Tests: `electron/athena/expedition-trash.test.ts`, `src/athena/managed/expedition-trash.test.tsx`,
    `electron/athena/expedition-http.test.ts` (the delete), `electron/athena/expedition-level.test.ts`.
- **The transfer (slice 27).** `electron/athena/expedition-transfer.ts` (`expeditionTransferOps`): socket operations
  `transfer` and `transfer_ask` (level `full`, session `write`, tool `expedition_transfer`), the twin of
  `hpc-transfer.ts`. One file, at most `EXPEDITION_TRANSFER_MAX_BYTES` (the HPC's 100 MB), between the chat's working
  folder (`local_folder`, which the plugin reads from hermes) and the session's project.
  - This computer: the HPC's `hpcLocalFile` and `hpcProtectedLocalFolders` (`outside_local_folder`,
    `protected_local_path`, `local_folder_too_wide`). The project: `expeditionFilePath` (`outside_project`,
    `other_project`) and `.athena` closed both ways (`athena_folder`).
  - Over a file that exists the plugin's hook asks `transfer_ask` (in the project for an upload, on this computer for
    a download) and shows a card; no `overwrite` argument. Only a plain file is replaced on this computer.
  - Streamed: an upload's file is `ExpeditionStreamedFile` (`file.open`, exactly `file.size` bytes) in
    `expedition-http.ts`; a download goes through `Expedition.downloadTo` / `expeditionDownloadTo` into
    `<name>.athena-part-<random>`, cut at the limit, then linked or renamed into place. The limit is checked before any
    byte: the measured file for an upload, the listing's size for a download.
  - `expeditionSocketOps` takes `athenaDir` (the Profile is protected); without it there is no transfer operation.
  - Tests: `electron/athena/expedition-transfer.test.ts` (round trip of 3 MB, the card's question, the refusals with
    nothing sent, the limit both ways, level `read`, and the real plugin).
- **The jobs (slice 28).** `electron/athena/expedition-jobs.ts` (`expeditionJobsOp`): socket operation `jobs` (level
  `read`, no session, tool `expedition_jobs`), the twin of the HPC's `jobs`. Arguments `project_id` (needed now; slice
  29's overview with no project fits beside it), `job_id`, and `run_id` with `job_id`; anything else is `bad_request`.
  - Answers `listed` (the project's jobs, newest change first, at most `EXPEDITION_JOBS_MAX_JOBS`, the latest
    `EXPEDITION_JOBS_LIST_RUNS` runs of the first `EXPEDITION_JOBS_WITH_RUNS`), `job` (one job and up to
    `EXPEDITION_JOBS_JOB_RUNS` runs) or `run` (one run, with `output`), or a call's word.
  - Only these fields (`ExpeditionWireJob`, `ExpeditionWireRun`): a job's id, name, script, `schedule` (`cron`,
    `timezone`), `runs_after` (the parent job), `environment` (the names of the `environment` JSON text's keys, never a
    value: `expeditionEnvironmentNames`) and `athena`; a run's id, `state`, `started_at` (`running_at`, else
    `starting_at`), `ended_at`, and `failure` for a failed or timed-out run. Texts pass the scrubber.
  - States: `EXPEDITION_RUN_STATES` maps the specification's `EngineStatus` (`ENGINE_TIMEDOUT` is `timed_out`;
    anything else `unknown`); `EXPEDITION_FINISHED_STATES`, `expeditionRunState`.
  - Failure reasons: from `GET /api/v2/workloads/executions` (newest end first, at most two pages of 100), the run
    found by its id in `workload_execution_crn` (the spike checks that, slice 41). `expeditionFailureOf` answers
    `{kind, sentence}` for `out_of_memory`, `quota`, `runtime_not_found` (`EXPEDITION_FAILURE_SENTENCES`), `timed_out`
    with no call, `{kind: 'other', reason}` with the workbench's words (one line, 500 characters, scrubbed), or
    `{kind: 'none'}`.
  - Athena's jobs: their ids kept in `$HERMES_HOME/athena/expedition-jobs.json` (`electron/athena/expedition-kept-jobs.ts`:
    `readExpeditionKeptJobs`, `keepExpeditionJob`, `expeditionJobIsAthenas`; mode 0600, newest first, 500 at most), as
    the plan says (a job has no tag). Slice 30 keeps them on Submit; until then none is marked.
  - Output: a run of a job Athena did not create answers `output: {status: 'none', why: 'not_athena'}`. For Athena's,
    the hook `ExpeditionJobsOptions.output` (`ExpeditionRunOutputRequest`: the job, the kept record, the project, the
    run) is asked; with no reader (until slice 46) `why: 'no_output'`. `expeditionOutputTail` (the key out first, then
    the last `EXPEDITION_RUN_OUTPUT_BYTES`, 16 KiB, on a whole character) is ready for slice 46's reader; the socket
    takes the reader as `ExpeditionSocketOpsOptions.runOutput`.
  - Closed list: `listJobs`, `getJob`, `listJobRuns`, `getJobRun`, `listWorkloadExecutions`.
  - Tests: `electron/athena/expedition-jobs.test.ts` (the fields, no value of an environment variable, the mark, each
    failure, the output hook, the real plugin), `electron/athena/expedition-http.test.ts` (the pinned list).
- **The overview (slice 29).** `jobs` with no `project_id` (and so no `job_id` or `run_id`) answers the overview
  across the user's projects: `electron/athena/expedition-overview.ts`, class `ExpeditionOverview` (`read()`,
  `forget()`), which main holds (`installAthenaExpeditionOverview`, in `main.ts`) and passes to the socket
  (`InstallExpeditionSocketOptions.overview`); the Expedition page (slice 35) reads the same instance, so the agent and
  the window share one read.
  - One call for the jobs: `GET /api/v2/jobs` (closed list `listAllJobs`), one page of `EXPEDITION_OVERVIEW_PAGE` (200);
    no walk of the projects. Of those, at most `EXPEDITION_OVERVIEW_MAX_JOBS` (50) are shown, taken in turn from each
    project (the project changed last first), and the latest `EXPEDITION_OVERVIEW_RUNS` (3) runs of the first
    `EXPEDITION_OVERVIEW_WITH_RUNS` (20) are read, then the failure reasons as `jobs` reads them (shared reader
    `expeditionJobReader` in `expedition-jobs.ts`). At most 1 + 20 + 2 calls.
  - Answer `overview` (`ExpeditionOverviewResult`): `jobs` (`ExpeditionWireJob` with `project_id`, `project_name`),
    `projects`, `left_out` (projects of the page none of whose jobs is shown), `runs_not_read`, `more_jobs` (the
    workbench has more jobs than the page), `truncated`, `summary` (`running`, `failed`, `succeeded`, `scheduled`),
    `read_at`, `age_seconds`.
  - Kept `EXPEDITION_OVERVIEW_KEEP_MS` (60 s): a read within it sends nothing; reads at the same time share one. A
    failure is not kept; removing the key forgets it. Athena's jobs are marked from the kept ids at each read.
  - Tests: `electron/athena/expedition-overview.test.ts` (one call, runs from two projects, the kept answer and its age,
    the cap and what was left out, more than a page, the real plugin).
- **Submit a job (slice 30).** `electron/athena/expedition-submit.ts`, class `ExpeditionSubmits`
  (`installAthenaExpeditionSubmits`, in `main.ts`, passed to the socket as `submits`): socket operation `submit` (level
  `full`, session `write`, tool `expedition_submit`), the twin of the HPC's `hpc_submit` (`hpc-jobs.ts`). Shared names
  in `electron/athena/expedition-submit-types.ts`.
  - Arguments: `script`, `reason` and the job's values `EXPEDITION_JOB_FIELDS` (`name`, `runtime`, `cpu`, `memory`,
    `gpu`, `arguments`, `timeout` in minutes). Any other name answers `fields_refused` with the names (never dropped),
    before any call (slices 31 to 33 added `schedule`, `timezone`, `runs_after`, `job_id` and `changes`).
  - The script: `expeditionFilePath`, then a listing (`expeditionWhatIsAt`): `script_refused` with `outside_project`,
    `athena_folder` or `not_a_file`, before any dialog. A proposal larger than the session's largest job is `invalid`
    (`over_session`).
  - The dialog (`src/athena/managed/expedition-submit-dialog.tsx`, `AthenaExpeditionSubmitDialog`, mounted in
    `wiring.tsx` beside the session dialog; store `src/athena/managed/expedition-submit.ts`): the script, the project,
    the reason, and each value editable from the workbench's own profiles and runtimes (read with
    `readExpeditionSessionOptions`, as slice 21's dialog does), the session's largest job and the quota beside them,
    and "Do not ask again in this chat for jobs of this size or smaller". Channels `EXPEDITION_SUBMIT_CHANNELS`
    (`athena:expedition:submit:pending|answer`, push `…:changed`); levels `answer` `full`, `pending` `read`.
  - Only the window's Submit creates the job (`ExpeditionSubmits.answer`), checked again with the options the dialog
    offered; the job is created with the values the user approved. The request is built by `expeditionJobRequestBody`
    from `EXPEDITION_JOB_REQUEST_FIELDS` (`name`, `script`, `cpu`, `memory`, `nvidia_gpu`, `runtime_identifier`,
    `arguments`, `timeout` in seconds), which the closed list's `createJob` also holds (`fields`, a new
    `ExpeditionCallSpec` property: the body may hold only those names, each a plain value); `createJobRun` takes an
    empty body. Never `run_as`, `recipients`, `attachments` or `environment`.
  - After Submit main keeps the job's id (`keepExpeditionJob`, `expedition-jobs.json`, 0600) and starts its run.
    Answers `submitted` (`job_id`, `run_id`, `values`, `changed`, `asked`) or `run_not_started` (the job kept).
  - "Do not ask again": in memory, by chat, for the same project and runtime and no larger (`expeditionJobWithin`);
    forgotten when the key is removed or row F28 goes off. The pause closes the dialogs (the socket answers `paused`).
  - Closed list: `createJob`, `createJobRun`.
  - Tests: `electron/athena/expedition-submit.test.ts` (nothing before Submit, the user's values, the kept id, the
    script and field refusals with no dialog, decline, time out, the pause, "Do not ask again", level `read`, no socket
    approval, the real plugin), `src/athena/managed/expedition-submit-dialog.test.tsx`,
    `electron/athena/expedition-http.test.ts`, `electron/athena/expedition-level.test.ts`.
- **A run's output (slice 46).** `electron/athena/expedition-runs.ts`. The workbench has no call for a run's log, so on
  Submit, for a runtime the wrapper serves (`expeditionWrapperKind` in `expedition-submit-types.ts`: a kernel that is
  Python, a `.py` script started with the runtime's Python or a `.sh` script with `bash`), main uploads a Python
  wrapper to `<project>/.athena/runs/<stamp>/athena-run.py` (`EXPEDITION_RUNS_FOLDER`, `expeditionRunsFolder`,
  `expeditionWrapperPath`, `expeditionRunWrapper`; the stamp is the trash's) and creates the job with it as the script.
  Main's own upload: the file tool refuses `.athena`, so the agent cannot write or delete there. A wrapper the
  workbench will not take creates no job.
  - The wrapper runs the user's script in the project's folder with the job's arguments, keeps standard output and
    error in `<run id>.log` beside itself (`expeditionRunOutputPath`; the run id is `CDSW_ENGINE_ID`, which the spike
    checks), passes them on to the run's console, and ends with the script's exit code, so a failing script leaves its
    output and the run is reported failed. The stand-in's `finishRun` already writes `<script dir>/<run id>.log`: it is
    unchanged.
  - Old output files: the wrapper removes the oldest `.log` files of its folder before a run, keeping
    `EXPEDITION_RUN_OUTPUTS_KEPT` (20). Main sends no delete for them (the closed list's only delete is the trash's).
  - Reading: `expeditionRunOutputReader(expedition)` is the socket's `runOutput` (default in
    `installAthenaExpeditionSocket`): it downloads `<run id>.log` (at most `EXPEDITION_RUN_OUTPUT_READ_BYTES`, 32 MiB)
    into a sink that scrubs each chunk and keeps only the end, then answers the last 16 KiB on a whole character. A job
    Athena created without the wrapper answers `why: 'no_wrapper'`; a run with no file yet `no_output`.
  - `ExpeditionRuntime.kernel` (read by `runtimeOf`) decides it; the kept record gains `output: 'wrapper' | 'none'`;
    `submit` answers `output: 'kept'` with `wrapper`, or `output: 'not_kept'`. The dialog names the user's script and
    says Athena starts it through a wrapper, or that the output cannot be read (`athena-expedition-submit-output`),
    following the runtime chosen.
  - Tests: `electron/athena/expedition-runs.test.ts` (the wrapper run with the machine's Python: arguments, output,
    exit code, bash, pruning; the upload before the job; a failed run's output with the key out, also across the cut;
    no wrapper on R; `.athena/runs` closed to the file tool; the real plugin end to end).
- **A schedule or a job to run after (slice 31).** `ExpeditionJobValues` gains `schedule` (a cron line, null for none),
  `timezone` (always sent; `EXPEDITION_DEFAULT_TIMEZONE`, `America/Toronto`, unless the user changes it in the dialog:
  the workbench's own default is Los Angeles) and `runs_after` (a job of the same project; the workbench's
  `parent_id`). Checks in `expedition-submit-types.ts`: `checkExpeditionCron` (five fields of digits, `*`, ranges,
  steps and lists), `checkExpeditionTimezone` (an IANA name `Intl` knows), and `checkExpeditionJobValues` refuses both
  together (`both`) and a job to run after that is not one of `ExpeditionSubmitOptions.jobs` (`not_listed`).
  - In words: `expeditionScheduleWords(cron)` (`every day at 02:00`, `every weekday (Monday to Friday) at 06:30`, `on
    day 1 of every month at 04:00`, `every 15 minutes`; any other shape `on the cron schedule "…"`) and
    `expeditionRepeatText(values, parentName)` (`every day at 02:00, America/Toronto time`, `after the job Load ends`,
    null for a job that runs once). `submit` answers it as `repeats`.
  - Before the dialog: a schedule and a job to run after together are `invalid` (`runs_after: 'both'`) with no call; a
    job to run after that `getJob` does not find under the session's project (another project's, or none) is
    `parent_refused` (`not_in_project`). The dialog offers the project's latest 50 jobs to run after
    (`EXPEDITION_SUBMIT_MAX_JOB_CHOICES`, `listJobs`), with the one the agent named.
  - The dialog's "When it runs" group: the schedule, the time zone, "Runs after" (the project's jobs by name), and a
    line that says the job runs again by itself, without being asked, in words (`athena-expedition-submit-repeats`).
  - "Do not ask again" never covers such a job (`expeditionJobRepeats`; `expeditionJobWithin` says no for one): the box
    is not shown, and main ignores it for one.
  - Closed list: `createJob.fields` gains `schedule`, `timezone`, `parent_id` (never `parent_job_id`), the same as
    `EXPEDITION_JOB_REQUEST_FIELDS`.
  - The overview (slice 29) is forgotten when a key is saved or replaced too (`Expedition.onSaved`), not only when it
    is removed.
  - Tests: `electron/athena/expedition-submit.test.ts` (the rules and the words; the schedule and time zone the user
    approved; a parent named in the dialog; both, another project's parent; "Do not ask again"),
    `src/athena/managed/expedition-submit-dialog.test.tsx`, `electron/athena/expedition-overview.test.ts`.
- **Run a job again (slice 32).** `submit` with `job_id` (and no script) proposes a new run of that job of the
  session's project; it takes the reason and the new run's sizes (`EXPEDITION_RUN_FIELDS`: `cpu`, `memory`, `gpu`)
  and nothing else (`wrong_fields`, with the names). `ExpeditionSubmitRequest` gains `kind: 'run'` and `job`
  (`ExpeditionSubmitJob`: `athena`, `current` values, `lastRun` `{id, state, endedAt}`, `name`, `script`).
  - Whose a job is (`electron/athena/expedition-owner.ts`): `expeditionKeyUser` (the connection's user, else one
    `validate_key`), `expeditionJobUser` (the job's `creator.username`, else its `owner.username`),
    `expeditionRunUser` (the run's `creator.username`, else its job's). Another user's job answers `other_user`,
    recorded as `other_user:job` under `expedition_submit` (surface `expedition`); a job that names nobody answers
    `owner_unknown`. Both before any dialog.
  - The job's values now: `expeditionJobCurrentValues(job, scrub)` (the timeout from seconds to whole minutes, never
    the environment). Its last run: `expeditionJobReader(...).runsOf(project, job, 1)`.
  - The dialog (`RunForm` in `expedition-submit-dialog.tsx`, `EXPEDITION_RUN_DIALOG`): the job, its script, its last
    run's state, the project, the reason, and the sizes only; it says a run takes its job's sizes, so changed sizes
    are saved to the job. For a job Athena did not create it says so (`athena-expedition-submit-not-athena`) and
    always opens; "Do not ask again" covers new runs of Athena's own jobs that do not repeat, as for new jobs.
  - On Submit (`ExpeditionSubmits.answer` takes only the sizes, `checkExpeditionRunSizes`): sizes that differ from
    the job's are saved first with `updateJob` (those fields only), since the specification's `CreateJobRunRequest`
    takes only `environment` and `arguments`; then `createJobRun` with an empty body. Answers `run_started` (`kind:
    'run'`, `athena`, `resized`, `changed`, `run_id`, `values`, `repeats`, `output`) or `run_not_started`.
  - Closed list: `updateJob` (`PATCH /api/v2/projects/{project_id}/jobs/{job_id}`, the specification's `UpdateJob`
    whose path names `{job.id}`), with `fields` `cpu`, `memory`, `nvidia_gpu` for now.
  - The stand-in: `addJob(project, fields, by)` and `startRun(job, fields, by)` name another user as the creator.
  - Tests: `electron/athena/expedition-submit.test.ts` (whose; nothing before Submit, the sizes saved to the job, the
    run; another user's job refused and recorded; a job Athena did not create always asks; wrong fields, another
    project's job, over the session), `src/athena/managed/expedition-submit-dialog.test.tsx`.
- **Change a job (slice 33).** `submit` with `job_id` and `changes` (any of `EXPEDITION_CHANGE_FIELDS`: `script` and
  the job's values, the same short list a new job has) proposes a change to one of the user's own jobs of the
  session's project (`ownJob`, as slice 32 confirms it). A name in `changes` off that list (`environment`, `run_as`,
  `recipients`, `attachments`, …) is `fields_refused`; other arguments beside `changes` are `wrong_fields`. A value
  taken away is `null` (a schedule, a job to run after, the timeout, the arguments). Before the dialog: both a
  schedule and a job to run after (after the change) are `invalid` (`both`); a job to run after another project's
  is `parent_refused`; a job after itself is `invalid`; a change that changes nothing is `no_changes`.
  - The dialog (`SubmitForm` with `kind: 'change'`, `EXPEDITION_CHANGE_DIALOG`): the form with the new values, a
    "Changes" table of each changed field's old and new value as the user edits (`expeditionJobChanges`,
    `athena-expedition-submit-change-<field>`), the job's environment variables by name only, and, for a job Athena
    did not create, that it may be a pipeline others rely on. A change always opens it: no card and no "Do not ask
    again" (main ignores the box for a change). `ExpeditionSubmitJob.environment` holds names only.
  - On Submit: `updateJob` with the fields that differ from the job's and no other (`expeditionJobChangeBody`: a
    taken-away value empty, the timeout 0; a changed schedule carries its time zone). A job Athena runs through its
    wrapper gets a new wrapper for a new script; on a runtime the wrapper does not serve it runs the script directly
    (its kept output becomes `none`). Answers `changed` (`fields`, `changed` in the dialog, `values`, `repeats`).
  - `checkExpeditionChangeValues`: a job with no runtime (an older engine) may keep none. The job's own runtime is
    offered even when the workbench no longer lists it.
  - The kept record gains `script` (the user's script path, slice 33), so a wrapped job's change shows and compares
    the user's script, not the wrapper.
  - Closed list: `updateJob.fields` is now the same list as `createJob`'s (`EXPEDITION_JOB_REQUEST_FIELDS`);
    `EXPEDITION_SUBMIT_LATER` is gone.
  - Spike (slice 41): the specification's `Job.timezone` is "Output only", so whether a PATCH can change a schedule's
    time zone, and whether an empty `schedule` or `parent_id` takes one away, is for the spike to try.
  - Tests: `electron/athena/expedition-submit.test.ts` (the body; nothing before Submit, old and new, the PATCH body;
    always asks for a job Athena did not create; a new wrapper for Athena's job; refusals; a parent taken away),
    `src/athena/managed/expedition-submit-dialog.test.tsx`.
- **Stop a run (slice 34).** `electron/athena/expedition-cancel.ts`, `expeditionCancelOps(expedition, {athenaDir,
  onRefused, log})`: socket operations `cancel` and `cancel_ask` (level `full`, tool `expedition_cancel`), the twins
  of the HPC's `cancel` and `cancel_ask` (`hpc-job-list.ts`). **No session**, as `hpc_cancel` needs none: the run is
  named by `project_id`, `job_id` and `run_id`, which `expedition_jobs` lists across the user's projects; the
  workbench's own permission still applies (`not_permitted`).
  - `cancel`: main confirms on the workbench whose the run is (`getJobRun` and `getJob`, `expeditionRunUser`: the
    run's creator, else its job's) and refuses another user's run (`refused`, `code: 'other_user'`), recorded as
    `other_user:run` under `expedition_cancel`; a run that names no user is `owner_unknown`; a run that ended is
    `already_ended` with its state. Otherwise it sends the closed list's new `stopJobRun` (`POST
    .../runs/{run_id}:stop`, an empty body) and answers `stopped` with `athena` (the job's id is kept) and the state.
    Athena never deletes a job or a run.
  - `cancel_ask`: `{project_id, job_id}` → `{athena}` from the kept ids, without the workbench: the plugin's hook
    shows no card for a run of a job Athena created, and a card for any other run of the user's. The card is not a
    boundary; main's rule is the user's runs only.
  - Tests: `electron/athena/expedition-cancel.test.ts` (Athena's run with no card, another of the user's, another
    user's refused and recorded, an ended run, bad arguments, level `read`, the real plugin's tool and hook),
    `electron/athena/expedition-level.test.ts`, `electron/athena/expedition-http.test.ts`.
- **The label by the chat input (slice 22, decision 12).** `src/athena/managed/expedition-session-label.tsx`
  (`installExpeditionSessionLabel`, from `boot.ts`; contribution `athena-expedition-session-label` to
  `composer.actions`, while row F28 is on), as the HPC chip is. In a chat that has an accepted Expedition session it
  names "Expedition" and the project, and nothing else: no popover, no button, no action; a `Tip` gives the whole
  name, never a native `title=`. A chat with an HPC session and an Expedition session shows both. Main lists the chats
  that have a session, with their project's name (`ExpeditionAgentSessions.chats()`, `ExpeditionChatSession`), on
  `athena:expedition:session:sessions` (level `read`) and pushes it on `athena:expedition:session:sessions-changed`
  after each change (an Accept, the key removed, row F28 off); the renderer's copy is `$expeditionChatSessions`
  (`connectExpeditionChatSessions`, `src/athena/managed/expedition-session.ts`).
  - Tests: `src/athena/managed/expedition-session-label.test.tsx` (the app's `ChatBar`),
    `electron/athena/expedition-session.test.ts`.
- **The Expedition page (slice 35, design F).** `/expedition` (`EXPEDITION_PAGE_ROUTE`, entry `route:/expedition` on
  row F28), a row "Expedition" right below HPC in the navigation (below Artifacts while the HPC page is not there),
  registered as the HPC page is: `src/athena/managed/expedition-page.tsx` (`installExpeditionPage`, from `boot.ts`;
  `ExpeditionPage`, `registerExpeditionPageSection`, area `athena.expeditionPage.sections`, each section given
  `{ready, level}`). With row F28 off there is no row and the feature filter's route guard refuses the path. The header
  follows `$expedition` (the state in words, the workbench's user and address, "Pause agent", "Expedition settings");
  with no key it says so and the sections ask nothing. The status item's popover gains "Open Expedition".
  - Sections (`src/athena/managed/expedition-jobs-section.tsx`, `installExpeditionJobsSections`): "What ran" (10), the
    overview across projects; "Jobs and runs" (20), one project's jobs with their latest runs, each run with Output
    (`ExpeditionRunOutputDialog`: the state, why it failed, the end of the wrapper's output file for a run of a job
    Athena created, the key taken out by main, or why there is none) and Stop on a run that has not ended (asks once;
    none under level `read`, `$expeditionLevel`).
  - Main: `electron/athena/expedition-view.ts` (`installAthenaExpeditionView`): `athena:expedition:view:overview`
    (`{refresh}`), `:jobs` (`{project_id}`), `:output` (`{project_id, job_id, run_id}`), all level `read`, and `:stop`
    (level `full`): the socket's own `jobs` operation, `ExpeditionOverview` and `expeditionCancelOps`' stop, so the
    fields, scrubbing and the "only the user's own runs" rule are the agent's; another user's run is refused and
    recorded under the channel. No card; they work while the agent is paused; the output goes to the window only.
    Preload `window.athenaDesktop.expeditionView.overview|jobs|output|stop`; renderer calls in
    `src/athena/managed/expedition-view.ts`, with `useExpeditionPageReads` (once a minute while the page is open and
    the window visible, and at once after a Stop, `$expeditionPageChanged`).
  - The overview main keeps a minute is forgotten after a Stop from the page, and after the agent's `cancel` and
    `submit` (`expeditionSocketOps` wraps them), so neither shows a stale state.
  - Tests: `electron/athena/expedition-view.test.ts`, `src/athena/managed/expedition-page.test.tsx`,
    `electron/athena/expedition-level.test.ts`.
- **Agent sessions and Trash on the page (slice 36).** `src/athena/managed/expedition-sessions-section.tsx`
  (`installExpeditionSessionsSections`, from `boot.ts`): "Agent sessions" (30) lists `$expeditionChatSessions` (slice
  22's list) by the chat's title, with its project, "End" (asks once; `athena:expedition:view:end` `{chat}`, level
  `read`, `ExpeditionAgentSessions.end`) and "Open chat"; "Trash" (40) is the settings row's own `ExpeditionTrashList`,
  so both show the same items, with no Restore or "Empty trash" under level `read` (main's `canChange`, and main
  refuses both). After End the chat's next request that needs a session is answered `session_required` with
  `ended_by: 'user'`, once (`toldEnded` in `expeditionSessionGate`), which the plugin words as "the user ended this
  chat's Expedition session … do not propose a session again unless they ask" (athena `SESSION_ENDED_BY_USER_TEXT`).
  - Tests: `electron/athena/expedition-view-sessions.test.ts` (with the real plugin),
    `src/athena/managed/expedition-sessions-section.test.tsx`.
- **A chat that used Expedition stays on allowed models (slice 44, decision 17).** F26's second stage for the
  workbench, by F26's own code, with the HPC's behaviour unchanged.
  - Main: `electron/athena/expedition-chats.ts`. `ExpeditionChats` is F26's marks file (`AthenaMarkedChats` in
    `hpc-cluster-chats.ts`, which `HpcClusterChats` now extends with its unchanged values) on
    `$HERMES_HOME/athena/expedition-chats.json`, keyed by `expeditionChatKey` (sha256 of `athena-expedition-chat:` and
    the chat's id, 32 hex; never the id). `installAthenaExpeditionChats` gives the socket its `chats`: an admitted
    request that reaches the workbench marks its chat (`reachesWorkbench`: not a hook's question, not `forget_chat` or
    `model_refused`, not `status` while not connected); the plugin's `forget_chat` (no route, level `read`) removes a
    deleted chat's mark; a request refused for its model is pushed as `athena:expedition:view:model-refused`
    `{chat}`. The window asks `athena:expedition:view:chats` (level `read`) and is pushed
    `athena:expedition:view:chats-changed` (`EXPEDITION_VIEW_CHANNELS`, `expedition-view-types.ts`; preload
    `window.athenaDesktop.expeditionView`).
  - Renderer: `src/athena/managed/hpc-cluster-chat.ts` keeps `$expeditionChats` beside `$clusterChats`
    (`connectExpeditionChats`, from `boot.ts`); `$activeClusterKey` is the allowed ids of the active chat's
    environments (`markedEnvironmentOf`, `environmentAllowedIds`, `markedChatKeyOf`): Expedition's list, or the ids on
    both lists for a chat that used both (none: the chat can be read, not continued). The pickers, the composer's
    gate and the model switch of F26 slice 20 read it unchanged. F26's dialog (`hpc-model-dialog.tsx`) is reused with
    Expedition's words (`EXPEDITION_MODEL_DIALOG`, `BOTH_MODEL_DIALOG`; `HpcModelDialogState.environment`), for a send
    in such a chat and for main's refusal notice (`$expeditionRefusedChats`), while row F28 is on.
  - The plugin's half is athena `athena_expedition/cluster_chats.py`, a byte-equal copy of `athena_hpc`'s.
  - Tests: `electron/athena/expedition-chats.test.ts` (the file, the socket, the window's question, the real plugin's
    hooks), `src/athena/managed/expedition-chat.test.tsx`; F26's own tests pass unedited.

### Upstream files touched (F28)

Keep the F28 diff to these, plus `src/athena/**` and `electron/athena/**`. `managed/diff-scope.test.ts` reads this
table as well as the F02 and F14 ones.

| File                                | Change                                                                                                                                                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/settings/index.tsx`        | The view `expedition` (`?tab=expedition`), Settings › Expedition: it is in `SETTINGS_VIEWS`, its page (`AthenaExpeditionSettingsPage`) is in `SUBPAGE_VIEWS`, its sidebar entry (`expeditionSettingsNavGroup`) follows "HPC cluster" (or "Model") while `useExpeditionSettingsListed` says Expedition is on, and `useExpeditionSettingsStockFallback` sends a stock build's `?tab=expedition` to the Settings home (F28 slice 10) |
| `src/app/settings/types.ts`         | `SettingsView` gains `'expedition'` (F28 slice 10)                                                                                                                                                                                                         |
| `src/app/command-palette/index.tsx` | The Settings rows of the root list and of the Settings search gain `expeditionPaletteEntries()`, the row that opens Settings › Expedition (`set-expedition`, `sp-expedition`) (F28 slice 10)                                                               |
| `electron/main.ts`                  | Installs `installAthenaExpedition` (`electron/athena/expedition.ts`): Settings › Expedition's channels, `athena:expedition:*`, row F28's (F28 slice 10), with `electronCredentialCipher(app, safeStorage)` for the user's key (F28 slice 11), and `app` for the status read once the app is ready (F28 slice 13); installs `installAthenaExpeditionSocket` (`electron/athena/expedition-socket.ts`), the second local socket, row F28's, over the same `Expedition` (F28 slice 14); installs `installAthenaExpeditionSessions` (`electron/athena/expedition-agent-session.ts`), the session the agent proposes and only the window accepts, `athena:expedition:session:*`, row F28's, and passes it to the socket (F28 slice 21); installs `installAthenaExpeditionTrash` (`electron/athena/expedition-trash.ts`), the Trash row's channels, `athena:expedition:trash:*`, row F28's, over the same sessions (F28 slice 26); installs `installAthenaExpeditionOverview` (`electron/athena/expedition-overview.ts`), the overview across projects kept a minute, and passes it to the socket (F28 slice 29); installs `installAthenaExpeditionSubmits` (`electron/athena/expedition-submit.ts`), the job the agent proposes and only the window's Submit creates, `athena:expedition:submit:*`, row F28's, and passes it to the socket (F28 slice 30); passes the socket `installAthenaExpeditionChats` (`electron/athena/expedition-chats.ts`), the chats that used Expedition and `athena:expedition:view:chats`, row F28's (F28 slice 44); installs `installAthenaExpeditionView` (`electron/athena/expedition-view.ts`), the Expedition page's channels `athena:expedition:view:overview|jobs|output|stop`, row F28's, over the same overview (F28 slice 35), and gives it the sessions for `athena:expedition:view:end` (F28 slice 36); passes `installAthenaExpedition` the install stamp, so a build that is not a managed release started with dev overrides reaches the stand-in workbench (`electron/athena/expedition-dev.ts`, F28 slice 38) |
| `src/app/contrib/wiring.tsx`        | Mounts `AthenaExpeditionSessionDialog` (`src/athena/managed/expedition-session-dialog.tsx`) beside the HPC dialogs: the session the agent proposes on the workbench, which only this dialog accepts (F28 slice 21); mounts `AthenaExpeditionSubmitDialog` (`src/athena/managed/expedition-submit-dialog.tsx`) beside it: the job the agent proposes, which only this dialog's Submit creates (F28 slice 30) |

## Interface review (F36)

Thirteen fixes from a design review of the Desktop (okf plan `2026-12-23-desktop-ui-review`).

**Approving a command (slices 01, 02).** Enter allows a waiting command only on its second press (`src/athena/approval-enter.ts`). The first Enter, from the empty message box or the page, puts the focus on the card's Run button, which reads "Press Enter again to run". A second plain Enter runs the command if at least 500 ms passed since the last one and Run kept the focus. A held key, a fast burst, a modifier, a lost focus or a card that shows another command starts over. Tab to Run counts as the first press. Text typed on the selected Run goes to the message box. Escape, a click, and the folder and site cards work as before. The card shows the backend's reason as one line above the command.

**Checkbox outline (slice 03).** An unchecked checkbox is only its outline, drawn with `--dt-checkbox-border`. Other skins leave it at `input`. `theme.ts` sets `checkboxBorder` for at least 3:1 on the page, card and sidebar in both modes. `input` stays the page colour, because the composer's ring, the switch and the scheduled-jobs page are mixed from it.

**Text contrast (slice 04).** `theme.ts` sets how much of the foreground secondary text keeps (`quietText`: 65% light, 54% dark), for both `--ui-text-tertiary` and `--ui-text-quaternary`, since most uses of the fainter one carry words. Other skins keep 54% and 36% from `styles.css`. `text-contrast.test.tsx` works the ratios out through `painted-theme-fixture.ts`, which reads the theme and the stylesheet and mixes colours as the browser does.

**The Athena plugin's notice (slices 05, 06).** The data notice is mounted in `titleBar.center`: anything in `titleBar.left` or `titleBar.right` counts as a page's own title bar and hides the fixed buttons on `/hpc` and `/expedition`. It has no X, only "I understand" closes it, and it opens once the start screen has gone, so an Enter pressed during the start cannot accept it unseen. Every sentence must be true of the build it ships in. `NOTICE_VERSION` stays 1. `managed/athena-plugin.test.tsx` builds the plugin from `ATHENA_REPO` and loads it with the real loader; it is skipped without an athena checkout.

**Account status and data requests (slices 07, 09).** `electron/athena/account.ts` serves the plugin through the `athena` CLI: `athena:account:status`, `athena:account:data-requests` and `athena:account:request-data` (`window.athenaDesktop.account`). Known fields only are passed on, each checked; no token or CLI output reaches the window or the log. Main checks the kind against `export`, `delete` and `pause`. A second call for a kind being sent shares the first, and a send whose answer is lost says `unknown`. The palette entries and the notice's button only open the page.

**Project tag (slice 19).** Row F36b (off) names `slot:composer.actions/athena:project-tag`. `managed/slot-contributions.ts` leaves out of a slot what the feature filter refuses. The contribution stays registered and its tags stay stored, so turning the row on brings the field back.

**Controls of switched-off features (slices 10 to 12).**

- New profile and Import profile ask `dialog:create-profile` (S122) wherever they are offered. The rail's Manage gateways needs a connection mode (S83 to S86). Manage profiles stays.
- `managed/voice-controls.ts` says which voice controls the message box shows: voice chat and wake word (S60), dictation (S61), spoken replies (S63). Read aloud needs S62 or S63. A release ships no speech engine, so a row brings back the control, not the engine. With voice chat off, an empty box shows a disabled Send, and typing enables that same button.
- `settings:gateway` belongs only to the rows with something to set there, so the page leaves the navigation while they are off. Open logs (S88, `setting:about.logs`) is on About. While S55 or S57 is off, Memory & Context uses the `…FixedDesc` texts, which name no control.

**Simple mode (slices 13, 14).** It keeps a short status bar (`managed/simple-statusbar.tsx`) with only the items that opted in. Athena's own carry `data: SIMPLE_MODE_ITEM`; the capture badge is known by its source and id (`managed/simple-mode-items.ts`), so renaming it in the plugin needs a change there. The bar takes no space while no item draws. Row F36 (off) makes a role's new installs start in Simple mode: `managed/first-start.ts` runs from `entry.ts` before anything is stored and writes `athena.desktop.startMode.v1` (`waiting` for a new install, `done` for one used before), and `managed/start-mode.ts` decides once, at the first verified config with a role, in the primary window.

**Chat width (slice 15).** The transcript and the message box take their width from `--composer-width`: Wide, 78% of the pane and at least 40rem, is the default. Comfortable is 60% and Full is 100%. The slider under the choice changes the size of the one in use, and the switch beside it sets the unit of all three: with % a width follows the pane, with px it is fixed. A change of unit keeps each width as wide as it is in the current window. `chat-width.ts` keeps the choice in `hermes.desktop.chat-width.v1` and the unit with the user's own sizes in `hermes.desktop.chat-width-sizes.v2`; anything but the default sets `--chat-column-width` on `<html>`. The row is in Settings › Appearance › Chat display.

**Pane tabs (slice 16).** Names are shown as written. A long one ends in an ellipsis and `OverflowTip` shows it in full.

**Job states (slice 17).** `managed/job-state-mark.tsx` draws a state as an icon, its word and a colour, for the HPC table, the HPC item's popover and the Expedition page. An array counts as failed when one task failed, and an unknown word is plain text. The HPC table's buttons stay at its right edge, and under 700 px of table width the Partition and Chat columns are hidden.

**Settings… in the macOS app menu (slice 18).** `electron/athena/settings-menu.ts` builds the item and picks the window, creating the primary one if none is left. Main keeps the request until the window takes it (`managed/settings-menu.ts`). It shows no shortcut, because ⌘, belongs to the app and can be rebound.

**Screen readers (slice 20).** `managed/landmarks.ts` gives each page one `main`: the layout zone with the workspace, or the full-screen overlay that covers it. A page inside the workspace must not draw its own `<main>`. The left panel is a named `nav`. A status bar item with no text is named by its `title`, else its `toggleLabel`.

### Upstream files touched (F36)

Keep the F36 diff to these, plus `src/athena/**` and `electron/athena/**`. `managed/diff-scope.test.ts` reads this table.

| File | Change |
| --- | --- |
| `DESIGN.md` | Two-press approval, checkbox token, text variables and the 4.5:1 rule, `FanMenu` with no items, chat width, tab names, one `main` per page (slices 01, 03, 04, 11, 15, 16, 20) |
| `e2e/core/interactive-prompts.spec.ts` | "Run once" approves with two Enter presses (slice 01) |
| `electron/main.ts` | Installs `installAthenaAccount` beside the user keys (slices 07, 09) and `installSettingsMenu` in the macOS app menu (slice 18) |
| `src/entry.ts` | Notes whether the install is new, before the app loads (slice 14) |
| `src/styles.css` | `--dt-checkbox-border`; `--theme-text-tertiary-mix` and `--theme-text-quaternary-mix`; `--composer-width` reads `--chat-column-width`, default 78% of the pane (slices 03, 04, 15) |
| `src/themes/context.tsx`, `src/themes/types.ts` | Optional `checkboxBorder`, `textTertiaryMix` and `textQuaternaryMix` (slices 03, 04) |
| `src/app/chat/composer/floating-target.ts`, `src/app/chat/composer/floating-target-approval-run.test.ts` | `keepsOwnFocus` holds for a card's Run button, so the focus stays there after the first Enter (slice 01) |
| `src/lib/keybinds/approval-keys.ts` | `handleApprovalKey` gives Enter to `pressApprovalRun` and typed text to `typeFromApprovalRun`; a message box holding only files is not empty for Enter (slice 01) |
| `src/lib/ui-preferences/keys.ts` | The chat width key is shared across this computer (slice 15) |
| `src/store/interface-mode.ts` | `athenaStatusItems` in the mode context; Simple keeps the bar while such an item is registered; `$statusbarAthenaOnly` (slice 13) |
| `src/contrib/react/slot.tsx` | `Slot` draws `useAllowedContributions(area)` (slice 19) |
| `src/components/assistant-ui/tool/approval.tsx`, `src/components/assistant-ui/tool/approval.test.tsx` | Run uses `useApprovalRun`, the reason form's Deny is `data-approval-run="deny"`, the reason line; the held-Enter tests follow the new rule (slices 01, 02) |
| `src/components/assistant-ui/thread/assistant-message.tsx` | Read aloud asks S62 or S63 (slice 11) |
| `src/components/pane-shell/tree/renderer/tree-group.tsx` | The workspace's zone is `main` (slice 20) |
| `src/components/ui/badge.tsx`, `src/components/ui/kbd.tsx`, `src/components/ui/search-field.tsx` | Darker green for `success` in light mode; key caps follow the text mixes; an empty search field is not dimmed (slice 04) |
| `src/components/ui/checkbox.tsx` | Outline from `--dt-checkbox-border` (slice 03) |
| `src/components/ui/fan-menu.tsx` | With no items, a plain button (slice 11) |
| `src/components/ui/pane-tab.tsx`, `src/components/ui/pane-tab.test.tsx`, `src/components/ui/tooltip.tsx` | Tab names as written, with an ellipsis and `OverflowTip`, which measures vertical text along its own direction (slice 16) |
| `src/app/capabilities/mcp/mcp-editor.tsx`, `src/app/master-detail.tsx` | A `div` in place of `main` (slice 20) |
| `src/app/overlays/overlay-view.tsx`, `src/app/overlays/panel.tsx` | `contentRole`: an overlay panel's content is `main` (slice 20) |
| `src/app/chat/composer/controls.tsx`, `src/app/chat/composer/voice-fan.tsx`, `src/app/chat/composer/voice-menu.tsx`, `src/app/chat/composer/index.tsx`, `src/app/chat/composer/hooks/use-auto-speak-replies.ts`, `src/app/chat/composer/hooks/use-composer-voice.ts`, `src/app/chat/composer/hooks/use-composer-voice-shortcuts.test.tsx` | Voice controls drawn from `useVoiceControls()`; the gated `$autoSpeakReplies` (slice 11) |
| `src/app/chat/composer/status-stack/session-control-goal.tsx`, `src/app/chat/right-rail/preview-annotate-card.tsx`, `src/app/command-palette/index.tsx`, `src/app/right-sidebar/terminal/instance.tsx`, `src/app/settings/memory/field-control.tsx`, `src/app/starmap/share-controls.tsx`, `src/plugins/hermes-bots/roster-pane-toolbar.tsx` | Placeholders and shortcut hints without extra dimming (slice 04) |
| `src/app/chat/sidebar/index.tsx`, `src/app/chat/sidebar/chat-sidebar.integration.test.tsx` | ⌘N hint at full strength (slice 04); Artifacts in both modes (slice 13); the panel is a named `nav` (slice 20) |
| `src/app/chat/sidebar/profile-switcher.tsx`, `src/app/chat/sidebar/profile-dropdown-switcher.tsx`, `src/app/chat/sidebar/filter-menu.tsx`, `src/app/profiles/index.tsx` | New and Import ask S122; Manage gateways asks for a connection mode (slice 10) |
| `src/app/contrib/controller.tsx`, `src/app/contrib/panes.tsx` | `SimpleStatusbar` in Simple mode; `useStatusbarContributions` takes a filter (slice 13) |
| `src/app/shell/statusbar-controls.tsx` | Item detail without `/80` (slice 04); items with no text get a name (slice 20) |
| `src/app/settings/about-settings.tsx`, `src/app/settings/gateway-settings.tsx`, `src/app/settings/config-settings.tsx`, `src/app/settings/memory/memory-layers.tsx` | Open logs on About; Test and Save need a connection mode; no empty state under the memory layers, and texts that name no hidden control (slice 12) |
| `src/app/settings/appearance-settings.tsx` | Mounts the Chat width row (slice 15) |
| `src/app/settings/settings-manifest.ts` | `about.logs` and `gateway.diagnostics` (slice 12); `chatWidth` (slice 15) |
| `src/i18n/types_approval.ts`, `src/i18n/en_approval.ts`, `src/i18n/de_approval.ts`, `src/i18n/es_approval.ts`, `src/i18n/fr_approval.ts`, `src/i18n/ja_approval.ts`, `src/i18n/ru_approval.ts`, `src/i18n/zh_approval.ts`, `src/i18n/ar_assistant.ts`, `src/i18n/zh-hant_assistant.ts` | `runAgain` (slice 01) |
| `src/i18n/types_memory_layers.ts`, `src/i18n/en_memory_layers.ts`, `src/i18n/ar_memory_layers.ts`, `src/i18n/de_memory_layers.ts`, `src/i18n/es_memory_layers.ts`, `src/i18n/fr_memory_layers.ts`, `src/i18n/ja_memory_layers.ts`, `src/i18n/ru_memory_layers.ts`, `src/i18n/zh_memory_layers.ts`, `src/i18n/zh-hant_memory_layers.ts` | `noProviderFixedDesc`, `builtinFixedDesc` (slice 12) |
| `src/i18n/types.ts`, `src/i18n/en.ts`, `src/i18n/de.ts`, `src/i18n/es.ts`, `src/i18n/fr.ts`, `src/i18n/ja.ts`, `src/i18n/ru.ts`, `src/i18n/zh.ts`, `src/i18n/ar_settings.ts`, `src/i18n/zh-hant_settings.ts` | Chat width text (slice 15) |

## The left panel in three sections (F24)

Pinned, Projects and Chats in place of one list with a grouping (okf plan `2026-12-10-sidebar-projects`; slices 01, 02, 04, 06, 07, 11 and 19 are built). Row F24 (on) has no entries. Code is in `src/athena/panel/`.

**When it shows (01).** `$panelSectionsOn` in `panel/layout.ts`: the row is on, Athena's project folders are (F18 and F18p), and the view is one profile's chats that are not archived. Search results, the all-profiles view and Archived are always Hermes' own. Hermes' chat list hands its two sections to `panel/panel-section.tsx`, which draws them as before while the switch is off.

**The sections (04).** The project tree files each chat as before; a chat is under Chats when no project that is drawn has it (`panel/chats.ts`), so none is left out. With nothing pinned there is only a place to drop a chat while one is dragged. No stored pin, order or grouping is changed. `panel/reorder.ts` keeps a section's order when one of its chats is dropped somewhere else.

**A project's row (06).** Hermes draws it (`projects/overview-row.tsx`) and `panel/project-row.tsx` says what it holds: the number of chats it lists, "No chats yet", and "Failed" on a closed row when a job in it failed and was not seen.

**Opening a project (07).** A click on the name opens the project's page and leaves the panel as it is; its row is then the filled one, with `aria-current="page"`. A project with no page opens in place. Hermes keeps one value for the project shown alone and the project a new chat starts in, and `panel/scope.ts` reads it only for the second.

**Out of a project (11).** "Remove from project" in a chat's menu, or a drop on Chats, moves the chat to the default folder of Settings, else to the home folder (`panel/chat-place.ts`). It is never the gateway's own folder: Hermes makes a project of any other folder a chat works in, and an installed app runs in its engine's packages. Hermes refuses a move while the chat works.

**Words (02).** Athena does not replace Hermes' project words, so they come in the user's language. In Athena's own text a project is a "project" and "folder" is only the folder on disk; `folders/project-words.test.ts` and `tests/hermes_cli/test_athena_folder_words.py` fail on any other use. Text the agent reads is not changed.

**A conversation is a chat (19).** Hermes says "session"; in the Athena build its English text says "chat". `electron/athena/chat-word.ts` has the rule, `sayChat`, and what keeps its word: a sign-in, a voice call, a browser, a command, code and a path. `brandCatalog` applies it to the English catalogs. A string written in the code needs `chatText` around it, in the page and in main. `brandText` does not change the word, because Athena's own HPC and Expedition messages pass through it, and their sessions are not chats. The command palette finds a row by both words (`foundByBothWords`). Other languages, code names, stored keys, slash commands and what the agent reads keep "session".

`chat-word.test.ts` fails when a merge from Hermes brings a new text: a string in the code that says "session" with no `chatText`, a message the rule does not reach, or one that changes and speaks of signing in. For the last, read it: add its key to `SIGN_IN` in the test when it is about a chat, else to `OTHER_SESSION_KEYS`. Not covered are text the engine writes (the answer of a slash command), errors thrown for programmers, and Bot Mode's code, which is off.

### Upstream files touched (F24)

| File | Change |
|---|---|
| `src/app/chat/sidebar/index.tsx` | Asks `usePanelSections` and hands the pinned chats, the project tree and the chats to `PanelSection` (slices 01, 04) |
| `src/app/chat/sidebar/sessions-section.tsx` | Its props are exported (slice 01); no date labels under a project in the panel (slice 06) |
| `src/app/chat/sidebar/session-row.tsx` | A pin where a pinned row's idle dot would be (slice 04) |
| `src/app/chat/sidebar/filter-menu.tsx` | No Grouping while the panel has the sections; it folds projects and date groups (slice 04) |
| `src/app/chat/sidebar/chrome.tsx` | `count` and `mark` on a group row, `overflowTip` on a row's link (slice 06) |
| `src/app/chat/sidebar/projects/overview-row.tsx` | The count, an arrow from the start and an empty line (slice 06); the open project's row is filled (slice 07) |
| `src/app/chat/sidebar/session-actions-menu.tsx` | The shortcut beside Pin (slice 04); "Remove from project" (slice 11) |
| `src/app/chat/session-drag.ts` | The Chats section takes a chat dragged out of a project (slice 11) |
| `src/store/projects.ts` | `moveSessionToCwd`, the move itself, also to a folder in no project (slice 11) |
| `src/app/command-palette/index.tsx` | `foundByBothWords` on the rows (slice 19) |
| `electron/main.ts`, `electron/update-stop-remedy.ts` | Lines that call a conversation a session are wrapped in the main `chatText` (slice 19) |
| `src/api/sessions.ts`, `src/app/artifacts/artifact-utils.ts`, `src/app/artifacts/index.tsx`, `src/app/chat/composer/hooks/use-slash-completions.ts`, `src/app/chat/session-tile.tsx`, `src/app/contrib/hooks/use-quick-entry-bridge.ts`, `src/app/quick-entry/quick-entry-app.tsx`, `src/app/session/hooks/use-prompt-actions/index.ts`, `src/app/session/hooks/use-prompt-actions/slash.ts`, `src/app/session/hooks/use-prompt-actions/submission-destination.ts`, `src/app/settings/constants.ts`, `src/components/assistant-ui/reference-kinds.ts`, `src/lib/chat-runtime.ts`, `src/lib/desktop-slash-commands.ts`, `src/store/activity.ts`, `src/store/reactions.ts`, `src/store/session-control.ts` | Lines that call a conversation a session are wrapped in `chatText` (slice 19) |

## The Athena look (F37)

A calmer look and projects as the way work is organised (okf plan `2026-12-23-desktop-visual-refresh`).

**The switch (slice 01).** Row F37 (on) has no entries: `look/look.ts` asks its flag. While it is on, `<html>` has `data-athena-look`, set from the preload's snapshot before the first render, and the stylesheets in `look/`, which `managed/boot.ts` imports, apply. With it off, and in the stock variant, the app looks as Hermes draws it. The HUD, the pet and the other see-through windows never get it. A change goes in this order of preference: colours in `theme.ts`, shapes and spacing in `look/*.css`, and an upstream component only when CSS cannot reach it, usually with a `data-slot`. `look/look-css.test.ts` fails when a rule is not behind the attribute, or asks for a `data-slot` the app no longer has.

**Status colours (05).** `status-colors.css` defines `--status-success`, `-warning`, `-danger`, `-info` and `-neutral`, each with a `-soft` fill, for light and dark, with the look on or off. Athena's pages use these names and never Tailwind's amber or emerald. `status-colors.test.tsx` checks the names and 4.5:1 contrast.

**Text sizes (06).** `text-sizes.css` has `text-small-print` (11), `text-label` (12.5), `text-body` (13), `text-section` (15) and `text-page-title` (22), in rem. Files in `src/athena` use only these; `text-sizes.test.ts` fails on any other. With F37 off, `text-label` is 12px and titles keep their old sizes, and `was-14px` beside `text-body` keeps old 14px text. The classes take no Tailwind variant. `cn()` in `src/lib/utils.ts` knows the names. The file names the order of the cascade layers first: the build may load it before the page's styles, and its sizes would then lose to Tailwind's resets.

**Corners and controls (02).** `look/shape.css` sets the corners of buttons, fields, cards and menus, softens their outlines, and gives fields a soft fill with a line, ordinary buttons 32px and Tabler's icons a thinner line. It matches each shared component, so a new button or field gets the shape by itself. Joined controls stay square where they meet, and pills stay round.

**Frame and sheet (03).** `look/sheet.ts` finds the split where the left panel and the chat part, and marks each column `frame` or `sheet`. The sheet lies 8px inside the window with a 1px line around it. `data-sheet-start` and `data-sheet-end` are on its first and last pane, where the corners are round, and say what it stands beside there: "panel" or "window". `look/sheet.css` paints it from `--athena-frame` and `--athena-sheet`, which come from `lookSurfaces` in `theme.ts`. With glass on, `<body>` paints the frame across the whole window and the sheet lies on it.

**Dialogs (02).** `look/dialog.css` draws every dialog as the wireframes' "New project" box. The veil covers the sheet only and does not blur, and the box is in the middle of the sheet. The layer that takes the clicks still covers the window, so the left panel is clear and cannot be used. The first and last box of the sheet are CSS anchors (`--sheet-first`, `--sheet-last` in `sheet.css`), which the panel's button in the title bar uses too; a window without a sheet has the veil and the box over all of it, from the fallbacks.

**Settings.** With the look on, Settings is a page in the sheet, with the left panel and its button beside it. It is still the overlay route it was, over the chat that stays mounted, so Escape, the close button and links behave as before: `OverlayView` takes `page`, and `look/settings.css` lays it on the sheet with the anchors of `sheet.css`. The entries are plain rows without icons, the search is in the bar, and a page is 560px wide at most, with its name (`look/settings-page.tsx`) in place of the breadcrumb. When the sheet is narrow the entries are a menu: this asks the sheet's width and not the window's. The other overlays keep their card.

**The window's top edge (03, 13).** The bar is 46px (`LOOK_TITLEBAR_HEIGHT` in `electron/athena/window-chrome-types.ts`), through `useTitlebarHeight` in the page and `--athena-bar` in `sheet.css`. `look/window-frame.ts` puts where the left panel is on `<html>` as `data-athena-panel`, and tells main what is under the macOS buttons. `electron/athena/window-chrome.ts` then moves them to the middle of the bar there, and keeps the place for the next start, when the window is up before the page. Where the system draws its buttons over the sheet's corner (Windows, WSLg), `data-athena-caption` keeps the sheet at the window's edge on that side. `look/titlebar-icons.ts` has the icons of the bar.

**Headings (04).** `look/panel.css` restyles `SidebarPanelLabel`, `SidebarDateDivider` and the layout picker's labels as small grey words, for every pane that uses them. The arrow of a heading that opens and closes comes with the pointer and with the keyboard's focus, and stays while the list is closed. A component inside a tooltip loses its own `data-slot` to the tooltip's, so the menu rows are found by `data-sidebar`.

**The left panel's rows (04).** `look/nav.tsx` has the icons, the order and the shortcuts of the rows at the top, and `look/nav.css` their sizes; a row that is not in its tables (Messaging, a plugin's) keeps Hermes' icon and comes after them. The panel opens 248px wide (`--athena-panel-width`); a width the user dragged wins. `look/panel-rows.css` draws a chat and a project as 32px rows. At rest the right side is empty: a dot only when the chat works, waits or is unread, and a job's mark in its place. The buttons come with the pointer and with the keyboard's focus. `panel/project-row.tsx` gives a project a folder, open when its chats show, in the project's own colour if it has one. These rules hang on Hermes' own class names where it has no `data-slot`, and `look-css.test.ts` fails when one of them is gone.

**Search in the left panel (04).** The second row (`look/panel-search.tsx`) opens the command palette, as ⌘K does. Hermes' own search of the panel, which filters the chats while you type and also reads what was said in them, is the same row turned into a field: with ⌘⇧F, or from the palette's last row, "Search inside chats for …", which brings the words along. Escape, or leaving the field empty, gives the row back.

**Start screen (07) and message box in the middle (16).** On an empty chat `AthenaSplash` draws `start/start-screen.tsx`: Athena's name (a logo of its own is to come), a question, and the tasks of `start/starters.ts`. Each starter has `available` and either `text`, which goes in the message box and is not sent, or `run`; the first four available are shown. `look/start-composer.tsx` measures the pane and shifts the docked message box between the question and the tasks. It is the same box, not a second one. Nothing is shifted when the box is popped out or the pane is too short. The start screen must keep the slots `athena-start-question` and `athena-start-tasks`. While it is there the chat has `data-athena-start`, and `start.css` gives all three one column of 47.5rem, in the middle or at the bottom. The chat width from Settings begins with the first message.

**Setup card (08).** Until HPC or Expedition is set up, its page shows its title and one card (`managed/setup-card.tsx`) with ticked steps and one button to the first step not done. It does not depend on F37. `$hpcSetUp` (`managed/hpc-connection.ts`) remembers a first connection on this computer (`athena.hpc.connected-before`) and forgets it when the settings are deleted. A lost connection or a refused key keeps its own message.

**HPC and Expedition headers (09).** With the look on, both pages draw `managed/page-header.tsx`: the name, a coloured dot with who is connected, and Pause agent and Settings. The address is the line's tooltip, and is there for screen readers.

**Jobs table (09).** With the look on, both pages draw jobs with `JobTable` and `JobTableRow` (`managed/job-table.tsx`); with it off they keep their own tables. `managed/job-time.ts` turns Slurm's times, and the start and end of a run, into words. `JobStateTag` in `managed/job-state-mark.tsx` is the coloured state; an unknown state shows the cluster's word. `look/pages.css` puts Agent sessions and Trash side by side when neither lists more than three rows.

**Capabilities rows (10).** With the look on, `CatalogCardView` in `catalog/catalog-page.tsx` draws `CatalogRow`; with it off, the card of before. Both share the same badges, notices and control, so a new notice shows in both. "Sends:" is on the row only when `sentData(entry)` is not null, cut at two lines, and all of it is in the details.

**Message box (11).** `look/composer.css` styles the docked box; `use-composer-metrics.ts` keeps it on two rows while the look is on. `--composer-fallback-height` is the height of an empty box, so the start-up placeholder does not jump. The popped-out box and the HUD keep their own layout. The empty box says "Reply to Athena" once the chat has messages: `LOOK_TEXT` in `brand-text.ts` has the few texts the look words its own way, in English only.

**Conversation (12).** `look/conversation.css` gives `--ui-chat-bubble-background` the theme's bubble colour in both modes, and the Message Bubble setting still thins it. The message row keeps the full column width, which the pinned message needs; only the bubble inside it shrinks. `--athena-bubble-text` keeps 4.5:1 in every built-in theme. The line for a run of steps has a mark from `look/step-mark.tsx` (at work, done, or a step failed) and words from `look/step-words.ts` ("Read 2 files and ran 1 script", in English only). `look/number-columns.ts` marks a table's columns of numbers, which the stylesheet puts at the right; it leaves alone the first column and any the answer aligned itself. The card that asks before a command runs has a question for a title (`look/approval-parts.tsx`), "Don't run" for "Reject" and its buttons from the left, Run first; `look/chat-cards.css` changes their order, and `reading-flow` makes the Tab key follow it.

**Title bar (13).** `look/titlebar-tools.tsx` says which buttons stand where (`$titlebarArrangement`). The title bar draws from it and the space beside the tabs is counted from it, so the two cannot differ. Layout, swap sides, HUD and Reset layout are in the "Layout" menu, in Advanced only. Its icon is not three dots: those are the menu of the chat or project beside it.

**The chat's name instead of tabs (14).** Row F37b (on), independent of F37. `managed/chat-name.ts` answers `$chatNameInsteadOfTabs`, in Simple and in Advanced; with the row off both have tabs. A zone with a chat or a preview then draws `managed/chat-header.tsx` in place of its strip. With the look on, a button at the row's end opens the chat's menu and the name is plain text, or opens the list of what is open when that is more than one thing; a new chat has no name until something is sent. With F37 off the name opens the menu. `look/chat-header.css` has the row's edges, also beside the window's own buttons (`data-beside-controls`). Side panes keep their strips, but the left panel has none while its chats are in front, also with a terminal stacked behind them (`quietPanelStrip`, asked by `strip-visibility.ts`; "Always show" in Settings brings it back). A closed terminal leaves no tab or rail (`$closedToolRail`) and hands a zone it shares with the left panel back to the chats (`panelHandoff`); ⌃` and ⌘K open it. A new chat, and one opened from a search or a notification, takes the place of the chat in front, which keeps running. `managed/new-chat.ts` keeps text typed in a new chat and not sent. `chat-name.ts` reads the interface mode, so `entry-points.ts` must not import it: the notifications load that file first. The layout store reads it too, so it imports nothing of the layout.

**The left panel's foot (15).** `$panelFootShown` (`look/panel-foot-shown.ts`) is the one answer to whether the left panel is open with its foot. The foot (`look/panel-foot.tsx`), the title bar's gear, the update item and Simple mode's short status bar all ask it, so each thing shows in one place. In a narrow window and in the first run the panel counts as closed. Until Athena stops recording chats, the foot also draws the recording badge while Simple mode has no bar. Hermes' strip of profiles under it is hidden while there is one profile on one gateway (`$oneProfile` in `look/profile-rail.ts`), as there is nothing to choose; it stays mounted, for the dialog that "New profile" opens.

**Job card (20).** With row F37c on, a job the agent started is a card where its call is, with F37 on or off. `managed/job-calls.ts` reads the job from the call's result, `job-records.ts` keeps what was last read of it and when, `job-card-words.ts` has the words and `job-card.tsx` draws it. The card asks the cluster for nothing by itself: it follows the HPC list and the Expedition overview, and Output, Cancel, Stop and "Read again" are the user's acts. The time in the card's second line reads "12 min so far, limit 2 h" with the look on (`soFar` in `job-time.ts`); the pages' tables, where a column says it, keep "12 min, limit 2 h". Main has no error text of an HPC job, so a failed card gives the state and exit code, and the last line of an output once the user has opened it. That line is kept in memory only (`job-output-seen.ts`) and reaches a model only in a message the user sends.

**Line above the message box (21).** `managed/chat-line.tsx` draws one line: a proposal, the HPC not connected, a running command, a paused agent, a failed environment setup, or else jobs whose cards are out of sight (`chat-jobs.ts`). With the look on these read "Running from this chat: fit-model on Expedition, 3 h", with "Also" first while the card of another job of the chat is in view. It is a `composer.top` contribution, so it never moves the text being typed. The HPC chip and the Expedition label are not drawn while F37c is on. Their content is in the chat's menu (`chat-session-items.tsx`) and its dialogs (`chat-session-dialog.tsx`), which reuse the chip's popover.

**Jobs in the left panel (22).** `managed/job-attention.ts` holds the rules: which jobs count, seen and unseen failures, and the one mark of a chat row. `job-attention-store.ts` feeds it from `$hpcJobsView` and `$expeditionOverview`, and keeps failures in `athena.desktop.jobs.failures`. It reads Expedition's overview every two minutes while the look is on and the window is visible. A failure is seen when its page or its chat is in front of the user. The pages' rows get their text through `trailing` on the navigation contribution; the chat mark is a `sessionRow.trailing` contribution, and `look/nav.css` hides the row's dot while it shows.

**The project page (23).** With the look on, `folders/folder-page.tsx` draws `folders/project-layout.tsx`: a message box with the overview under it, and beside them (under them in a narrow pane) what runs now, the files and the instructions. A part with nothing in it says so and what comes there, so the page has one shape from the first day. The chats are in the left panel, which opens the project's row when its page opens (`panel/scope.ts`). The box is the app's own `ChatBar` (`folders/project-chat-box.tsx`) with `inPage` in its scope: it never pops out, and it keeps its draft under `project:<id>`. It names the model new chats start with; with none stored (a new install, after its first chat) it reads the profile's default. `folders/project-chat-start.ts` opens a chat in the project's folder and then sends; if that fails, the words go to that chat's box. "Running now" reads the lists of the HPC and Expedition pages and shows nothing that is out of date: it says "No jobs running" only when it can see every place that is set up. A role with neither place has no such part. A file is "new" when it is newer than the last use of the project's chats. With the look off, the page of F18 stays.

**The overview the user writes (28, first part).** Row F37d (on). Under the message box of a project's page, `folders/project-overview.tsx` has four parts: Question, Now, Decided and Open. An empty part says what goes there, and a click writes in it; Edit opens all four, a point on each line. `folders/overview.ts` asks `overview.get` and `overview.set` (fork, `hermes_cli/athena_overview.py`), which keep the lines in the project store with an owner. A chat gets the overview as a note on its first message in the project, and again with the next message after it changed: never in the system prompt, so the prompt cache holds. The backend tells chats only in a managed install (`athena.brand`), as for the project's files.

**Athena keeps it up to date (28, second part).** Off until an administrator chooses models for it (client config `overview.models`; athena's applier writes them to managed scope, `athena.overview.models`). In the backend, four modules:

- `hermes_cli/athena_overview_reader.py`: which chats, when, which model. A chat is read once it was quiet for 3 minutes, or after 12 turns without a pause. The model is the first one the administrator chose that may read that chat; a chat that used the HPC or Expedition needs one that is allowed there too, else it is left out. Hidden and archived chats, subagents and scheduled runs are never read; chats from before, only when the user asks.
- `hermes_cli/athena_overview_writer.py`: one request, answered with a few changes and never with a text. Code drops a change unless its quote is in the message it names, the user's own words support a question, decision or open point, and every number was in what the model was given. Hermes's auxiliary client falls back to the chat's model on an error; the `pre_auxiliary_call` hook of `athena_folder_hooks.py` refuses any model but the chosen one.
- `hermes_cli/athena_overview_lines.py`: the rules. A line of the user is never changed: Athena suggests, the user answers. What the user deleted, dismissed or undid comes back only when they say it again. The last update can be undone exactly. A line from an HPC or Expedition chat keeps that mark, and only chats of the same place are told it.
- `hermes_cli/athena_overview.py`: the store and the note. A chat gets the whole overview once, with the source of each line, then only what changed, and nothing of what it said itself.

A deleted chat's words leave the overview with it (`on_session_delete`); its lines stay and say so.

On the page, in `src/athena/folders/`: `project-overview.tsx` shows each line with its source, what the last update changed, Undo, and a suggestion under a line of the user. `overview-sources.tsx` opens the chat, shows the file in its folder (never runs it) or opens the address. `overview-menu.tsx` puts Pause and "Build the overview from earlier chats…" in the page's menu, only when an administrator chose a model. `overview-fresh.ts` says when the page asks again, as Athena tells nobody that it wrote. `overview-forget.tsx` is the checkbox in the question before a chat is deleted.

**A project for a new chat (24).** `folders/new-chat-scope.ts` says when the message box has the project button and which project a new chat starts in: the one whose page is open, else none. `folders/new-chat-project.ts` holds the choice, and both the button (`new-chat-project-button.tsx`) and the send read it, so they cannot differ. `folders/chat-project.tsx` puts the project before the chat's name in the header and in the tab's tip, and `chat-project-item.tsx` in the chat's menu.

**The folder of a new project (32).** `folders/folder-new-dialog.tsx` asks for a name and shows the folder, which follows the name until the user picks another. `folders.check` and `folders.create` take the same `path` and run the same checks (fork, `hermes_cli/athena_folder_place.py`); a refused create leaves nothing on disk. A folder that already had files stays the user's: Athena copies files in, never removes or deletes any, and writes no `.hermes.md` there. The instructions of such a project reach the agent through the system prompt instead (`project_prompt` in `hermes_cli/athena_folder_sync.py`). The slow `folders.*` calls run on the gateway's pool, so a large copy does not hold up other calls; `folders.instructions.set` stays in order.

**What a move changed (25).** With the look on, `panel/moved.ts` follows every move into, out of or between projects with one message and Undo, which moves the chat back to the folder it worked in. ⌘Z does the same while the message is up, outside a text box. The message goes when the user sends something in that chat.

### Upstream files touched (F37)

Keep the F37 diff to these, plus `src/athena/**` and `electron/athena/**`. `managed/diff-scope.test.ts` reads this table.

| File | Change |
|---|---|
| `DESIGN.md` | The tokens, sizes and shapes of the look, and the rules of its parts |
| `src/lib/utils.ts` | `cn()` knows Athena's five text sizes, so it keeps them beside a text colour (slice 06) |
| `src/components/ui/search-field.tsx` | `data-slot` and `data-variant` on the container (slice 02) |
| `src/components/pane-shell/tree/renderer/tree-split.tsx` | `sheetAttributes` marks each column as frame or sheet (slice 03) |
| `electron/main.ts` | Installs `athenaWindowChrome`: the height of the title bar's overlay and the place of the macOS buttons (slice 03) |
| `src/app/shell/use-touch-titlebar.ts`, `src/components/pane-shell/tree/renderer/zone-header-layout.ts` | The bar is `LOOK_TITLEBAR_HEIGHT` with the look on (slice 03) |
| `src/components/pane-shell/tree/renderer/narrow-overlays.test.tsx`, `src/app/chat/composer/reasoning-pill.test.tsx`, `src/components/pane-shell/tree/renderer/panel-titlebar-lifecycle.test.tsx` | Run in the stock variant (slices 03, 11, and Settings as a page) |
| `src/app/shell/titlebar-icon.tsx` | The icons of `look/titlebar-icons.ts` with the look on (slice 13) |
| `src/app/chat/composer/reasoning-pill.tsx` | The effort in words with the look on (slice 11) |
| `src/themes/context.tsx` | Paints `--look-frame` and `--look-sheet`; the window's background is the sheet with the row on, and repaints with it (slice 03) |
| `src/app/shell/sidebar-label.tsx` | `data-slot="sidebar-panel-label"` (slice 04) |
| `src/app/chat/sidebar/chrome.tsx` | `data-slot` on the date heading and the group row (slice 04); `icon` on the add button of a heading (slice 04) |
| `src/app/chat/sidebar/projects/overview-row.tsx` | `PanelProjectIcon` in place of the project's icon (slice 04) |
| `src/app/command-palette/index.tsx` | `withChatTextSearch` adds the last row (slice 04) |
| `src/app/contrib/controller.tsx` | The left panel's width is `--athena-panel-width`, else Hermes' 237px (slice 04); the terminal's rail is `$closedToolRail` (slice 14) |
| `src/app/chat/sidebar/chat-sidebar.integration.test.tsx` | Runs in the stock variant (slice 04) |
| `src/components/pane-shell/tree/renderer/layout-picker.tsx` | `data-slot="layout-picker-label"` (slice 04) |
| `src/app/chat/composer/hooks/use-composer-metrics.ts` | With the look on, the docked box is always on two rows and its pills keep their words until it is tight (slice 11) |
| `src/app/chat/composer/index.tsx` | `data-slot` on the menu, the controls and the placeholder surface (slice 11) |
| `src/app/chat/composer/controls.tsx` | A `display: contents` wrapper around the pills, and `data-slot="composer-send"` (slice 11); the project button before the pills (slice 24) |
| `src/app/chat/composer/start-voice-button.tsx` | `data-slot="composer-send"` (slice 11) |
| `src/components/assistant-ui/thread/user-message.tsx` | `data-slot` on the bubble, its actions and its attachments (slice 12) |
| `src/app/shell/titlebar-controls.tsx` | Places the fixed tools from `$titlebarArrangement`; `TitlebarTool.render` for the "Layout" menu (slice 13); `data-titlebar-cluster="pane"` on a page's own tools (slice 23); beside Settings, the left panel's button |
| `src/app/shell/titlebar-controls.test.tsx` | The app-action tests run in the stock variant (slice 13); the overlay test opens Command Center |
| `src/app/overlays/overlay-view.tsx` | `page`: the overlay is drawn as a page in the sheet; `data-slot="overlay-bar"` |
| `src/app/overlays/overlay-split-layout.tsx` | `OverlayNav` takes a `title`; `data-slot` on the grid and on the narrow bar |
| `src/app/settings/index.tsx`, `src/app/settings/subpage-navigation.tsx` | With the look on, Settings is a page: its title, the search in the bar, and `SettingsPageHeading` in place of the breadcrumb |
| `src/app/settings/primitives.tsx` | `data-slot` on `ListRow` and on the scroller of `SettingsContent` |
| `src/app/chat/sidebar/projects/project-menu.tsx` | `trigger`: the project's menu from the title bar (slice 23) |
| `src/store/titlebar-app-actions.ts` | The `more` tool, and the arrangement as a parameter of the width count (slice 13) |
| `src/app/contrib/wiring.tsx` | Passes `$titlebarArrangement` to the width count (slice 13); a new chat opens in the same place (slice 14); mounts `AthenaChatSessionDialog` (slice 21); calls `useProjectChatStart` (slice 23) |
| `src/components/pane-shell/tree/renderer/tree-group.tsx` | Draws `ChatHeader` in place of the strip while `$chatNameInsteadOfTabs`; the zone menu then has no Hide tabs row (slice 14); the project in the tab's tip (slice 24) |
| `src/components/pane-shell/tree/renderer/compact-tab-picker.tsx` | `compact`: pointer size, its own count text, a close on each row (slice 14) |
| `src/components/pane-shell/tree/store.ts` | The tab strip toggle skips zones that show a name; a tool panel that closes in the left panel's zone gives it back to the chats (slice 14) |
| `src/components/pane-shell/tree/renderer/strip-visibility.ts` | No strip over the left panel's chats for a terminal behind them (slice 14) |
| `src/components/pane-shell/tree/renderer/collapse-restore-affordance.test.tsx`, `src/components/pane-shell/tree/renderer/compact-tab-picker.test.tsx`, `src/components/pane-shell/tree/renderer/tab-close-affordance.test.tsx`, `src/components/pane-shell/tree/renderer/tab-strip-hide.test.tsx`, `src/components/pane-shell/tree/renderer/tree-group.test.tsx` | Run in the stock variant, which has tabs (slice 14) |
| `src/app/chat/sidebar/filter-menu.tsx`, `src/app/chat/sidebar/filter-menu.test.tsx` | No "Profile rail" switch while there is one profile (slice 15); the test runs in the stock variant |
| `src/app/chat/new-session-tab.ts`, `src/app/session/hooks/use-session-actions/index.ts` | ⌘T, ⌘N, New chat and a project's "+" open in the same place, and keep unsent text (slice 14); a new chat is made in the button's folder (slice 24) |
| `src/app/open-session.ts`, `src/app/open-session.test.ts` | A `stack` open takes the main chat's place; the test's window mock keeps the real exports, and it runs in the stock variant (slice 14) |
| `src/store/session-states.test.ts` | One test runs in the stock variant, which has tabs (slice 14) |
| `src/app/chat/session-tile.tsx`, `src/app/context-menu/shell-menu-items.tsx`, `src/app/command-palette/contrib.ts` | No Hide or Toggle tabs where there are none (slice 14) |
| `src/app/chat/sidebar/session-actions-menu.test.tsx` | `isHudWindow` in the window mock (slice 14); mocks the project item (slice 24) |
| `src/app/chat/sidebar/session-actions-menu.tsx` | "HPC session…" and "Expedition session…" after Move to project (slice 21); the chat's project (slice 24); Move to project goes through `sayMove` (slice 25); `useForgetChat` in the question before a delete (slice 28) |
| `src/app/settings/appearance-settings.tsx` | Tab Strip says that a chat shows its name instead (slice 14) |
| `src/i18n/types.ts`, `src/i18n/en.ts`, `src/i18n/de.ts`, `src/i18n/es.ts`, `src/i18n/fr.ts`, `src/i18n/ja.ts`, `src/i18n/ru.ts`, `src/i18n/zh.ts`, `src/i18n/ar_chrome.ts`, `src/i18n/ar_settings.ts`, `src/i18n/zh-hant_chrome.ts`, `src/i18n/zh-hant_settings.ts` | `tabStripNotChats`, `openCount`, `closeItem` (slice 14) |
| `src/components/assistant-ui/thread/message-parts.tsx` | A call that started a job is drawn as `JobCard` while row F37c is on (slice 20) |
| `src/components/assistant-ui/tool/fallback.tsx` | Such a call is a card of its own, not folded into the tool run (slice 20); `StepMark` before the line for a run of steps, and `data-slot` on a step's icon (slice 12) |
| `src/components/assistant-ui/markdown-table.tsx` | Calls `useNumberColumns`, which marks the columns of numbers (slice 12) |
| `src/components/assistant-ui/tool/approval.tsx` | The title and the icon of `look/approval-parts.tsx`, and `data-slot` on the title row (slice 12) |
| `src/components/assistant-ui/tool/run-summary.ts` | The words for a run of steps go through `joinSteps` (slice 12) |
| `src/app/routes.ts`, `src/app/types.ts` | `trailing`: a page can put something at the right of its row (slice 22) |
| `src/app/chat/sidebar/index.tsx` | Draws `item.trailing` inside the row's button (slice 22); mounts `<PanelFoot />` above the profile rail, which is hidden while there is one profile (slice 15); the rows' icons and shortcuts from `look/nav.tsx`, `PanelSearch` as the second row, and `aria-current` on the open row, which is New chat while an empty one is in front (slice 04) |
| `src/app/chat/session-status-dot.tsx` | `data-slot="session-status-dot"` (slice 22) |
| `src/app/chat/session-drag.ts` | A drop on a project goes through `sayMove` (slice 25) |
| `src/components/ui/pane-tab.tsx` | `PaneTabLabel` takes a `tip` (slice 24) |
| `src/store/projects.ts` | A new chat's project is `newChatScope`; which profile's projects are loaded (slice 24); `CreateProjectInput.params` for Athena's create call (slice 32) |
| `src/app/chat/composer/scope.tsx`, `src/app/chat/composer/hooks/use-composer-popout.ts`, `src/app/chat/composer/hooks/use-composer-placeholder.ts` | `inPage`: a box in a page never pops out and has its own placeholder (slice 23); one hint in a new chat and one in a chat with messages, from `look/chat-hint.ts` (slice 11) |
| `src/app/command-center/index.tsx`, `src/app/settings/sessions-settings.tsx` | `useForgetChat` and `forgetChat` in the question before a chat is deleted (slice 28) |
| `src/components/confirm-host.tsx`, `src/store/confirm.ts` | `children`: a choice inside a question that a function asks (slice 28) |
| `src/app/session/hooks/use-background-queue-drain.ts`, `src/store/dead-session-prune.ts` | A project page's draft key is not a chat (slice 23) |
| `agent/system_prompt.py` (repo root) | `_context_files_part` adds `project_prompt(cwd)` (slice 32) |
| `apps/shared/src/gateway-contract.generated.ts`, `apps/shared/src/gateway-contract.openrpc.json`, `tests/hermes_cli/serve_handler_ledger.json`, `website/docs/developer-guide/programmatic-integration.md` (repo root) | Generated again for `folders.check` and the new parameters (slice 32), and for `overview.*` (slice 28) |

## Cluster chats and other chats (F38)

A chat that used the HPC or Expedition is marked by the Desktop (F26 slice 16, F28 slice 44).
`hermes_cli/athena_chat_access.py` says what such a mark holds for and is the one place that decides which chats a
chat may read (`chat_access`). A later rule about who reads which chat goes there.

- **Search (slice 10).** `session_search` asks it before it looks: a marked chat is found, listed, read and scrolled
  only from a chat with the same mark. The search itself gets the list of chats it may look in. The answer says that
  chats were left out, without a name or a number. Another profile's chats are refused. With no mark, nothing changes.
- **Reviews and side tasks (slice 26).** The models a marked chat may use are the rule of Athena's plugins
  (`cluster_chats.py` in athena). Hermes gives them what they need to apply it to every start: `subagent_start` names
  the child's profile, model and address and may answer `{"action": "block", "message": ...}`, which closes the child
  before anything is sent. An auxiliary call outside a turn names its chat (`side_task_of`). An agent that is not
  stored names the chat it works for (`starts_from`). A hook that answers nothing changes nothing.
  `tests/hermes_cli/test_athena_cluster_chat_ways.py` walks every way with the plugins of `ATHENA_REPO`.

### Upstream files touched (F38)

| File | Change |
|---|---|
| `tools/session_search_tool.py` (repo root) | Every shape takes `access` and asks `_may_read`; `_with_note` adds `left_out`; another profile is refused (slice 10) |
| `persistence/sqlite/conversation/_store/search.py` (repo root) | A scope of more than 1,000 chats is bound as one JSON value, so that a big store stays under SQLite's limit (slice 10) |
| `agent/subagents/spawn.py` (repo root) | `subagent_start` fires before `subagent.spawn_requested`, carries `child_profile_home`, `child_model`, `child_provider` and `child_base_url`, and may refuse the child (`_refuse_blocked_child`) (slice 26) |
| `agent/auxiliary_hooks.py` (repo root) | `side_task_of`; an auxiliary call outside a turn has the `session_id` of its chat; `block_message` is public (slice 26) |
| `agent/aux_accounting.py` (repo root) | `accounted_session_id` (slice 26) |
| `agent/context_compressor.py`, `agent/micro_compaction.py` (repo root) | The summary call names its chat (slice 26) |
| `hermes_cli/goals.py`, `hermes_cli/loops.py`, `hermes_cli/cli_single_query.py` (repo root) | The judge of `/goal`, `/loop --until` and a Kanban card names the chat it reads (`session_id_fn` for the card) (slice 26) |
| `gateway/session_llm_oneshot.py` (repo root) | `llm.oneshot` names its chat (slice 26) |
| `gateway/session_tui_side.py`, `tui_gateway/methods_prompt.py` (repo root) | The hidden agent that restarts a preview names the chat whose text it gets (slice 26) |

## The Project section (F39)

A project's own work on its page, its stopped jobs first (okf plan `2026-12-30-project-section`; the number at each paragraph is its slice). Row F39 is off by default. Off, or with a gateway that has no `athena_projects`, the page is the one F18 and F37 have and nothing is asked. The window's code is in `src/athena/projects/`.

**Who decides.** The plugin `athena_projects` of the athena repo keeps the tickets, their questions and the fixes. Main keeps the record of the runs, and submits, cancels and reads logs (`electron/athena/project-run-types.ts`). The window shows both and asks. The user's Submit is the approval, so it sends the values the page showed.

**Staying up to date (01).** `useProjectWork` in `store.ts` asks `work.get` when a page opens, when the window gets the focus, on `projects.changed` and when main's record changed. `work.get` takes over main's record by itself, so `work.sync` is not called. One call is under way at a time.

**Needs you (01).** `needs-you.tsx`, first on a project's page that has no tabs (06 has the Overview's list), and not there when nothing waits. Its buttons open a ticket; none of them submits.

**A ticket (01).** `ticket.tsx`, at `/folder?id=<project>&item=<ticket>`. `next-run.tsx` has the fixes and the values, with the fields and the rules of the job dialog (`managed/hpc-field.tsx`, `checkHpcJobValues`). What the job reads and writes is "Not known": nothing says which files a job uses. After a Submit that main took, Submit does not come back even while the plugin does not know the job yet. When main gave no answer, the page says that it does not know whether the job was taken, and never that nothing was submitted. Every refusal has its sentence in `words.ts`. While a Submit is under way the ticket cannot be closed. A script that is not the one that ran is not submitted by the first press: the page says that it changed, and a second press sends the hash of the script the user was told of. Main compares it, so a third version is told again.

**Never twice (02).** Main writes each submission down as `intended` before anything reaches the HPC, and the one command that runs `sbatch` there leaves a receipt in `~/.athena/runs/<token>` (`electron/athena/hpc-receipt.ts`). When the answer is lost, main looks for the job by its receipt, by the token in its comment and in the accounting (`project-run-lost.ts`): at start, at each connection, and again later. A queue that was cut or gave no answer says nothing; an accounting that does not answer does not hide a job the queue has. Until it knows, the ticket says "Checking whether this was submitted" and has no Submit. When the HPC cannot say, the run is `unknown` and the user answers in `unsettled.tsx`: it is one of their jobs, or it was not submitted. The run that a page sends itself is not shown as one to check: `withoutChecks` in `ticket.tsx`.

- **What counts as refused.** Only an answer of `sbatch` that is on the list `HPC_SBATCH_REFUSALS` means that nothing was submitted. Any other failure, such as a timeout of the controller, is looked for as a lost answer is. Add a refusal there when Slurm gets a new one.
- **The user's word against a late job.** "It was not submitted" closes the receipt on the HPC first. A `sbatch` that still gets a job after that sees it in the same command, cancels the job and writes it down; when it cannot, main cancels it. The run then has `late`, and the ticket says what happened to the job (`LateJob`). When the command was cut before that, main finds the job by its token, for a day: it is then the run's, the only case in which a run that is over comes back, or main cancels it when the work was submitted again.
- **The script.** Its hash is compared on the HPC in the command that runs `sbatch`, for a chat's job with the row off too. When it changed since main read it, main reads it again, three times at most.
- **A chat's `hpc_submit`** uses the same record. When an earlier try of the script is not known, the job dialog opens even with "Do not ask again" and says that the earlier one may be running; Submit there is the user's word. A ticket that such a try is in the way of shows its question under the refusal.
- **The record** (`project-runs.json`) is never written over when it is damaged or was written by a newer Athena: nothing is submitted, and the page names the file.
- **Times.** What came first is judged by the end that Slurm gives, corrected for the difference between the two clocks, not by when Athena saw it.

To see it by hand, start a development build with its overrides file, `ATHENA_DEV_OVERRIDES=1` and `ATHENA_RUN_STOP=before_write`, `after_write`, `before_id` or `after_sbatch`: a submission waits 20 s at that step, which is the time to kill the app (`project-run-dev.ts`). A managed release ignores it. `project-run-drill.test.ts` cuts 200 submits at random moments.

**Folders and repositories (04).** `project-settings.tsx`, at `/folder?id=<project>&settings=1`, from the project's menu; the New project dialog has the same list and adds its folders once the project is made. The plugin keeps the places (`location.*`), hermes looks at one on this computer, and main at one on the HPC (`electron/athena/project-locations.ts`, one read-only step of the file script) and lists the user's projects on Expedition. Only a place that was found can be added, and adding one permits nothing. The session dialog names the project whose folder it starts in. With the row on, hermes also puts a chat in a project by the left panel's rule, for the overview and the context file (`hermes_cli/athena_chat_project.py`); `scripts/athena_chat_project_changes.py` lists, on a copy of a Profile, which chats that moves.

Tests use the tickets in `projects/work-fixture.tsx`, which have the shape of the plugin's own answers.

**Tabs (03).** With row F39 and the look on (`$projectTabsOn`), the page is tabs (`page.tsx`). The tabs are one list, `PROJECT_TABS` in `tabs.tsx`: a new tab is one entry there and a file of its own. The address is `/folder?id=<project>&tab=<tab>`, made by `projectPagePath` (`address.ts`), which also keeps the open page for a restart. `ProjectHeader` is the name and the tabs, on the page and above an open chat of the project (`useChatTabs` in `folders/chat-project.tsx`, drawn by `managed/chat-header.tsx`). A chat in no project, or beside another chat, has the header it had.

**One row for a project (03).** `useProjectRow` in `panel/project-row.tsx` turns the row in the left panel from a tree into one row with one line. The words and their order are in `row-line.ts`. The line joins `work.summary` of the plugin (`summary.ts`, one call for all projects) with the chats and jobs the window knows. A project without a page keeps its tree, because its chats have no other place. The chats of a project are on the Chats tab (`chats.tsx`, `chat-list.ts`). The tree stays in the code, for the row off.

**The backlog and a ticket's text (07).** `backlog.tsx` is the Backlog tab: the tickets in the groups the plugin puts them in, and the files of the project's `backlog` folder that can become tickets. `backlog-review.tsx` shows each file with its group and the words that decided before anything is imported. The plugin reads the files and never writes them; their text stays there, and a ticket's page reads the goal with `item.get` (`useTicketText` in `backlog-store.ts`). When a file changed later, `file-news.tsx` says what differs and the user takes it over or not. Blocked is never stored: it follows from what a ticket waits for, so a ticket moves up by itself. The parts of a ticket's page have files of their own: `story.tsx` (goal, checks, what was decided), `connected.tsx`, `decide.tsx` (a question with answers), `ticket-actions.tsx` (the menu beside the title). `&tab=` in a ticket's address is the tab it was opened from, where the way back leads.

**How far Athena may go (05).** A project has a level, and `PROJECT_RULES` in `electron/athena/project-rule-types.ts` is the one table of what each level lets Athena do. Main decides and enforces (`project-rules.ts`): it finds the chat's project itself (`project-chats.ts`), and asks for the level before each job and each write to Expedition. The user sets it on the Compute tab (`compute.tsx`, `autonomy.tsx`), over IPC from one of the app's own windows; no tool and no socket can. Main keeps a note of its own of each level and of each chat's project (`project-note.ts`), signed with a key in the system's secret store. Where the note and the files differ the lower level counts; a file that is there and cannot be read makes every project "Only suggests" until the user chooses. The tab says both. A note with no signature, or none beside levels that were set, is not main's own where the system has a secret store; a key that does not open once is kept for the next start. Main writes down each project in use, and the project of a chat when the user opens it (`tell-rules.ts`), so a list of projects that is emptied later does not end the rule; a project the user removes in the app is forgotten (`forget`). An archived project counts only when main saw it in use, because an agent can archive one too. A chat main cannot place has the lowest level of any project, and one that moved to a project with a higher level needs the user's yes in its session dialog. The programs of Slurm that main calls are the system's own (`hpc-slurm-programs.ts`), with only those folders on their PATH that nobody else may write to; where a cluster keeps them elsewhere an administrator names the folder or the owner (`hpc.slurm_folder`, `hpc.slurm_owners`). `sbatch` gets the script's bytes that main compared, not its path (`hpc-receipt.ts`), and the chat's variables reach the job and not `sbatch` (`hpc-job-environment.ts`). In a chat of a project the agent's own commands on the HPC cannot start a job (`hpc-slurm-off.ts`), so `hpc_submit` is the way, and that asks. Before a write to Expedition, and before the agent cancels a job or stops a run at any level, main asks the user itself (`project-asks.ts`, `expedition-project-gate.ts`, `project-stops.ts`; `ask-dialog.tsx`), so it asks also when Hermes's approvals are off. While there is a project it asks before a write to Expedition in a chat of no project too, for the reason below. Its dialog takes no answer in its first 0.6 seconds, so a click meant for the question before answers nothing. At "Only suggests" a job is refused and becomes a ticket (`project-proposals.ts`); the user's own Submit there still works. A session belongs to the project its dialog named. What this does not stop is said on the tab and pinned in `hpc-slurm-off.test.ts` and in the athena repo's `test_guard_projects.py`. While there is a project, no dialog offers "Do not ask again", in any chat, because a request can name another chat than its own; the dialog says which chat it named (`dialog-chat.tsx`), and its project, each in a row of its own and cleaned by main (`shown-text.ts`). With no project, and with row F39 off, everything is as before.

**A job that was not started from here (22).** Main's look at the queue also reads each job's folder, in the same `squeue` call (`electron/athena/project-foreign-jobs.ts`). A job of the user in a project's folder that is not in main's record, has no tag of Athena and is not of an approved workflow command is written down once in `project-foreign-jobs.json`; a queue that cannot be read says nothing. The plugin asks about it on a ticket of its own (`foreign_job`), and the window shows it with `foreign-job.tsx`. "I started it" is an answer of the ticket. "Cancel it" goes to main (`projects.cancelForeign`), which cancels the job and takes the level back to "Prepares, then asks"; the ticket is done when Slurm says that the job ended, and no word before that says it was cancelled. The Compute tab says why the level went back, and the agent's next HPC tool answers tell each chat once. An admin turns only the question off with `hpc.ask_unknown_jobs: false`.

**What the Guard reads (05).** The plugin `athena_guard` checks the text of a command in a chat of a project: what reaches the HPC cluster is refused, and where the project only suggests, writing a job script asks first. The name of the cluster can be the user's own, from `~/.ssh/config`: `hermes_cli/athena_ssh_names.py` asks `ssh -G` what a name stands for, which does not connect, and keeps the answer five minutes. These are checks of text, which can miss something; the tab says so in `COMPUTE_TEXT.kept` and `COMPUTE_TEXT.stop` (`compute-words.ts`).

**What changed, and what only you can do (06).** `overview.tsx` is the Overview tab. The plugin decides what is said and in which order (`news.py`, `order.py`), and the window shows it: `day-head.tsx` (what changed since the user was there, and how long they have), `you.tsx` (their own work, one row component for each kind in `ROWS`), `meanwhile.tsx` with `doing.ts` (what runs and what waits, one function for each kind in `KINDS`). Both answers come with `work.get`, which gets the times of the visit from `visit.ts`: one sitting is one visit, so a ticket that is opened and left again does not clear the news. An answer shows at once and is taken back when the plugin refuses it; a job is said to be submitted only after main said so. `undo-answer.tsx` is the one Undo button, for every place that has one. When the answer started a job, main cancels it first, and the question opens again when Slurm says that the job has ended. How long a job has run comes from the list of the HPC page (`job-clock.ts`); how much of its work is done is not known, so it is not shown. With row F37 off the page still has the list of slice 01 (`needs-you.tsx`).

**Tasks picked up from a chat (08).** Row F39b (`$suggestionsOn`), off by default. The plugin finds them and keeps them as suggestions with the user's own words; `hermes_cli/athena_chat_reading.py` gives it the chats and asks only a model an admin chose. The window asks nothing of a model. `suggestion-store.ts` has the answers (keep, drop, merge) and the way to the message where the words were said, `suggestions.tsx` the list beside the backlog and the count after the tab's name, and `chat-side.tsx` the panel beside an open chat of a project. Undo is `UndoAnswer` (06). A ticket with data of the HPC or Expedition is given only to a chat with the Desktop's mark for that place (`access.py` of the plugin): `Chat.places` also has the places whose tools a chat only called, so it chooses a model and permits nothing. The panel hides where the chat would get too narrow; the Backlog tab's "5 new" says then that something waits. Tests use `suggestion-fixture.ts`.

**The files of all places (12).** Row F39e (`$projectFilesOn`), off by default: the Files tab (`files.tsx`) lists what is in every place of the project, in `file-table.tsx`, with the words in `file-words.ts`. Off, the tab is the list F37 has. A place is listed 4 folders deep and 5,000 names at most, when the tab opens, on Refresh, and never twice within 5 minutes unless the user asks. Hermes lists a folder of this computer (`hermes_cli/athena_folder_listing.py`). Main lists one on the HPC with one read-only command of 20 s at most, and one on Expedition (`electron/athena/project-files.ts`); the window hands main's answer to the plugin (`file-store.ts`). The plugin keeps the last list with its time, so a place that is not connected still shows its files and says of when they are. File names can identify a person: they stay in the plugin's tables on this computer, and no log has one. Where two copies of the code stand is asked of their own commits, without a fetch, and the row says when that cannot be known. A name such as `.env` has no Open and no size. Tests use `files-fixture.ts`.

**The board (14).** Row F39f (`$projectBoardOn`), off by default: the tab `board.tsx`, and with it "Add to board" and "Ask Athena to rank these" on the Backlog tab (`backlog-board.tsx`), where the group "In work" goes. The mouse, the keyboard and the menu end in one call, `moveOnBoard` (`item.move` with the ticket it goes behind); it shows at once and goes back when it is refused. `board-columns.ts` says what a move means: to Working is a start, so a ticket with an answer to give is opened and nothing is submitted here, and out of Working with a job that is not over asks what happens to the job (`board-moves.tsx`). `board-drag.ts` has both ways to pick a ticket up: dnd-kit for the mouse, a button of its own for the keyboard, which says each place aloud. The last moves and their Undo (`board-foot.tsx`) and what Athena proposes (`proposal.tsx`) come with `work.get`. The rank button opens a chat of the project with a request that names no ticket; Athena reads and proposes with its tools, by the chat's rules.

**A ticket becomes a plan (09).** Row F39c (`$planningOn`), off by default. A plan is on the ticket's own address with `&plan=now`, a version's number, or `write` for the form (`planParams`); `ticket.tsx` hands it to `plan.tsx`. The plugin asks the model, reads the files, checks the plan, writes its file and decides every state; `plan-store.ts` asks it and keeps nothing. Approve sends the hash of the version on the page, so what the user read is what they approve, and nothing runs by it. The numbers of a worst case are never the model's: they come from an earlier run, the script's `#SBATCH` lines or the user (`plan-worst.tsx`, with the rules of the job dialog), and each says from where. `plan-slices.tsx` is the table, `plan-checked.tsx` the files with what of each was sent, and to which model, `plan-form.tsx` the user's own version, `plan-part.tsx` what a ticket, the Backlog tab and the Overview show of a plan. Everything a model or a file said is drawn as text. What is sent is said in plain words before and after (`plan-sent.tsx`): beside each button that starts a plan, and beside Keep where a kept suggestion is planned by itself, with the model's name and where it runs (`$planningUses`, `model-words.ts`); and on the page and the ticket each file that was sent, also of a plan that failed or was stopped. The plugin decides what of a file may go (athena: `shown.py`): of a table never a value, and of a file that may hold data of the HPC or Expedition nothing to a model that is not allowed there. With no model chosen (`$planningModel`) only the form is offered; with the row off a plan can be read and nothing more. The request itself goes through `hermes_cli/athena_planning.py`. A model's server may repeat a request in its error, so for these requests hermes's client logs only the kind and the status of an error (`hermes_cli/athena_private_errors.py`, a filter on its loggers, so no upstream file changes). Tests use `plan-fixture.ts`.

**A plan and the files elsewhere (10).** Row F39c. When a project has a folder on the HPC or a project on Expedition, the plan is asked of a model that may be given data of that place, and the plugin asks main for the files over the two local sockets: `project_names`, `project_read`, `project_prints` and `project_runs` (`electron/athena/project-reads.ts`). Main decides what comes back, whatever the plugin asks (`project-read-rules.ts`): only a path below a folder of a project; for a model only when that model is allowed for the place; the text of a script or a document; of a table the names of its columns, their kinds and how many lines were looked at, never a value; of the rest its size and time. 5,000 names, 256 KB of a file, 20 s, one request at a time for each place (`project-turns.ts`), with the system's own programs on the HPC. A file is known again by its SHA-256 up to 10 MB, else by its size and time (HPC) or its size and first part (Expedition), and the page says so. A script is read in a request of its own, by the same model. A plan that used such data, and its ticket, keep the place's label: their text goes only where that place's data may go. `plan-checked.tsx` shows where each file is, what was read of it, and a place that was not looked at, with Connect beside it; such a plan is never called ready. "Check again" asks no model. Without a model that may read a place, or when it does not answer, the next one plans without the place, and the page names both models with what each got. Tests use `plan-fixture.ts` and `plan-places.test.tsx`; the plugin's own are `test_projects_far.py`.

**An approved plan runs slice by slice (11).** Row F39c, and F19 for a job. Start names the version on the page by its hash, so it also approves it. The plugin checks what a start needs (nothing of the ticket runs, the slices before passed, the files of the plan did not change, no pause) and sets the slice to `starting`; main sends a slice's job only in that state, and only with the script the user approved or was shown (`electron/athena/project-slices.ts`, `project-submit.ts`). What they approved is in main's own signed record as well (`project-approvals.ts`), because a terminal command can write to the plugin's database: where the two do not agree, or there is no record, the script is shown open, the page says that Athena could not confirm the approval, and the smaller worst case counts. A job of more than the slice's worst case is told first and sent by a second press; a script that is only on this computer is copied by the Submit (slice 13). A slice that has no script, or runs on this computer, is done in a chat (`slice-chats.ts`). What the window writes into a chat's message box about a ticket or a slice is made in `chat-texts.ts` only: a new chat is on the user's usual model, so a ticket or a plan with a label (`places`) is not named there, and the plugin tells the chat once main marked it. When it ends, `slice-result.tsx` shows the files the slice named beside its test. "Looks right, continue" makes the next slice ready, and "It does not work" leaves three choices. With "Stop for my check after each slice" off, Athena goes on only after a test that code can judge, never past the last slice and never after a job whose end nobody knows, and each job still asks. For a job that failed, Athena can write a changed script in a chat: it is offered as one more way to fix it, and `script-shown.tsx` shows the lines that changed before the Submit. "Pause all" (`pause.tsx`) is kept by main with the project's level: nothing new starts, the user's own Submit included, and jobs that run go on. `plan-run.tsx` has the parts of the page, `slice-store.ts` every call, and tests use `slice-fixture.ts`.

**Small jobs without a question (17).** Row F39d, off by default; it needs F39c and F19. In a project at "Runs small jobs", main sends the job of a slice without its dialog when it is within a fixed limit. `electron/athena/project-small-jobs.ts` decides it, and its header is the whole list of conditions; whatever is missing or unknown asks. **The only way to it is the user's Start on a plan's page**, with the script on the screen: `small-store.ts` starts the slice and asks main once, by the script's hash (`runSmallJob`, then `runSmall` in `project-runs.ts`). That Start is in main's memory only and is used up by its answer. A chat always asks, and a job on Expedition has no way to it. The job runs in no chat's shell: main makes its environment and its folder (`cleanEnvironment` in `hpc-job-environment.ts`), so a session or a script that needs a setup asks. A cluster whose Slurm has a plugin that can add options to `sbatch` asks too (`addsNoOptions` in `hpc-slurm-programs.ts`), and so does a script main cannot confirm as the one that was approved. The session must have been accepted in a dialog that said that small jobs start without asking (`smallJobs` in `hpc-agent-session.ts`). A script's lines for Slurm are read by a list of the options that are allowed (`project-small-script.ts`), never of those that are not. For every other job, `hpc-job-types.ts` says which lines of its script count: in a project all that Slurm reads as its own, while `sbatch` is told not to read `#PBS` and `#BSUB` lines; with row F39 off, or in a chat of no project, those that counted before. The dialog says in one sentence when a script has lines that Athena does not check (`otherLines`). Main counts its own signed record (`project-small-record.ts`), which also has each job's end as main saw it in Slurm, and the record of the runs, whichever has more, over all projects of the Profile. In the window, `small-jobs.tsx` shows the script before Start and lists under the level in Compute what ran, with Cancel. The Start button says that it submits, and takes no press in the first half second after the script appeared. `NotAsked` marks a run nobody was asked about. When a job turns up that nobody allowed, the level goes back to "asks" (22). Tests use `small-fixture.ts`; the attempts to get around the limit are numbered in `project-small-jobs-main.test.ts`.

**The same work on Expedition (18).** Rows F39 and F28. A slice, a rerun and a proposed job can run on the workbench, and stand in Compute beside those of the HPC. `electron/athena/expedition-project-runs.ts` does it, in the one record of runs (`place: 'expedition'`). A job there is two calls, create and run, so the run is on disk before the first, and that its start was asked for before the second. The job's name ends in the run's token (`expedition-run-name.ts`): a call whose answer never came is looked for by it and never sent again, also after the app was closed between the two. An error of a proxy (5xx) is no answer either. Right before a job runs, at once or late, main compares its script with the one the user submitted and asks for the level, the pauses and the slice again. When the workbench answers but does not let main look for a job, the user goes on without it on the ticket (`settle`): main never asked for a run of it. **Every job there is asked in main's own dialog, at every level of the project**, whoever wants it; "Only suggests" makes the agent's job a ticket. At the role's level `read` Submit is off (`next-run.tsx`) and main refuses it. How a run ended is in Slurm's words where they fit (`expedition-run-states.ts`); what the workbench itself says of a failure is shown to the user and never told to a model. A plan's script that is on Expedition starts from the ticket. Any other is written or put there in a chat first, and "Run the slice again" sends that one. The words are in `projects/expedition-job.ts`.

**The Inbox of all projects (20).** `inbox.tsx`, with row F39g (`$projectInboxOn`, off by default): a page at `/projects-inbox` and its row under Search in the left panel, both contributions, with the number of the questions of all projects. It has the rows of the Overview (`useDayRows`, `DayRowsHead` and `DayRows` in `you.tsx`), about the same tickets, so an answer or an Undo here is one there. Only questions are in it, which is what the number counts; a user's own tasks, and suggestions to sort (08), which can be left unanswered, stay on their project's page. While the page is open, `work.summary` gets `opened` and brings the questions too: one call for all projects. Something that answers a ticket calls `refreshAnswered` (`summary.ts`), not `refreshWork`. An archived project is left out of the number and of the page. Hermes's own Inbox (`/inbox`, row S113) lists the results of scheduled jobs and is another page.

**A decision made in a chat (16).** Row F39b. "Talk it through" beside a question opens the ticket's chat (`talk.ts`). A new chat has no id before its first message, so the window keeps which draft is about which ticket and tells the plugin (`item.talk`) the moment the draft gets its chat, before the message is sent; the plugin then gives the chat its ticket with that message. `ticket-line.tsx` is the line under the chat's name. Athena hands a decision over with the tool `project_decide`, and **nothing is saved until the user presses "Save as decided" on the card** (the managed key `decisions_ask_first`, on); `decision-calls.ts` reads the call and `decision-card.tsx` shows the ticket as it is now, never as it was then, so the card, the Overview and a second window agree. Undo is `UndoAnswer` (06), and "Save as decided" is `ask.answer` with the chat and the message. The plugin's rules (`deciding.py`) keep plain nonsense off the card, and cannot know a decision. "Save to project" (`save-to-project.tsx`) puts a message in the project's brief with `overview.add` and needs row F37d too; `managed/open-message.ts` opens a chat at the message that a line, a quote or a decision comes from. Tests use `chat-fixture.tsx`, which has the real thread.

**The page a project opens on once (15).** `start.tsx`, in place of the name and the tabs, for a project that has chats or files and never had a brief. The plugin decides that (`start.get`) and keeps that the user is done with it (`start.finish`); it can be left before that. The brief on it is the overview (F37d), so its editor, its sources and its rules are the same, and what is typed there is the user's. The first draft is hermes's: `hermes_cli/athena_overview_start.py` has the newest chats read when the page opens, by the models an admin chose for overviews; with none, nothing is read or sent. **No text of a file leaves before a click.** The button under the brief (`StartFiles`) says which model gets it, where that runs when this app knows (`model-words.ts`), how many files, and which; the click sends exactly that offer (`start.files`, `start.read_files`), and hermes sends nothing when the model or the files are no longer the same. Only README and markdown files are read (`athena_overview_files.py`: which, how much, and the check that each line's quote is in its file; the plugin lends it the rules of a plan, `FileRules`, so a table written in one is cut here too), and only by a model with an administrator's own tick for files (`overview.file_models`, off at first). A line from a file says so, and no chat is told it before the user is done with the page. Whether a file holds data of the HPC or Expedition is asked of `hermes_cli/athena_file_origins.py`: it writes down each file that a chat with such data downloaded or wrote, and each that changed in the project while its command ran, by path and content, and keeps that when the chat is deleted; Electron main adds the copies it makes (`file-origins.jsonl`). What it cannot see is listed at its top. The tickets are the review of 07 (`useBacklogPicks`, `BacklogPickList`), the places are 04's, the level is 05's. Tests use `fakeStart` in `start-fixture.ts`.

**Bringing code and results (13).** Row F39e. The buttons are in the row of a file (`bring-row.tsx`), their words in `bring-words.ts`, and main does all of it over IPC of the user's own window (`electron/athena/project-bring.ts`); no tool of the agent reaches it. **Pull** (`project-git.ts`) only steps forward: a repository that changed, went its own way or has settings that make git run a program is refused with the names, and Athena opens a chat for the rest. Git is asked first whether it could write all of it. When the writing stops all the same, only what git wrote is taken back (`project-git-put-back.ts`): no link is followed, a file the user saved meanwhile stays, and the page names what is not as it was. Where git-lfs is set up, a helper, an ssh command or another address in the repository's settings stops the Pull too, because git-lfs uses them. Git runs without hooks, never asks for a password and has a time limit; on the HPC it is the system's own git with a clean environment (`project-git-hpc.ts`). **Clone** takes https and SSH addresses only. **Copies** (`project-copies.ts`) go to `hpc-results/` in the project's main folder, 100 MB for a click, and for a run that ended well what its approved plan names, 50 MB each and 200 MB in all. That is off where OneDrive or iCloud syncs the folder, until the user turns it on in the rules (`bring-rules.tsx`). A copy is written under another name, checked and then named; a file that is there is never replaced. Before it gets its name main records that it came from the HPC (`project-origins.ts`), and without that record it does not come. A clone or a pull is recorded so when its address may be the HPC: one of `hpcHosts` (`hpc-cluster-config.ts`, the Guard's own list), another host of their domains, an address in numbers, or a name of the user's ssh settings. **Move** (`project-move.ts`) copies inside the HPC, compares, and puts the old folder in the trash of its place. The drop area (`bring-drop.ts`) measures what was dropped, suggests a place and copies after a yes; over 100 MB it says where the file belongs and copies nothing. Tests use `bring-fixture.ts`, a real git and a login node of this computer's shell.

### Upstream files touched (F39)

| File | Change |
|---|---|
| `src/app/chat/sidebar/projects/overview-row.tsx` | 03: a project with a page is one row with a line, without the caret, the count and the chats under it |
| `electron/main.ts` | 05: `credentialCipher` for `installAthenaHpcSocket`, which seals the key of main's note of the levels |
| `src/app/contrib/wiring.tsx` | 08: `ChatSide` around the main chat, for the panel beside it. With row F39b off it gives the chat back as it is; 05: mounts `AthenaProjectAskDialog`, which shows what main asks |
| `src/components/assistant-ui/thread/assistant-message.tsx` | 16: `DecisionCards` at the end of a message, and `SaveToProject` beside its actions. With row F39b off both draw nothing |
| `src/components/assistant-ui/thread/user-message.tsx` | 16: `SaveToProject` among the actions of the bubble. With row F39b off it draws nothing |
| `src/store/projects.ts` | 05: `deleteProject` tells main that the project is gone, once hermes removed it. With row F39 off it tells nothing |
| `tui_gateway/contracts/folders.py`, `tui_gateway/methods_folders.py` (repo root) | 16: `overview.add` saves a message of a chat as a line of the overview, and `overview.source` says which chat and message a line comes from; `message` in a line's source |
| `apps/shared/src/gateway-contract.generated.ts`, `apps/shared/src/gateway-contract.openrpc.json`, `website/docs/developer-guide/programmatic-integration.md` (repo root) | 16: the same two methods, written by hermes's own generators |
| `tests/hermes_cli/serve_handler_ledger.json` (repo root) | 16: the same two methods in the list that hermes's own test compares |

## Upstream fixes ahead of their release (P23)

The upgrade to `v0.23.6` carries security fixes that upstream made later, some on its main branch only. They are not
Athena's changes, but they differ from the base plus the release, so they are listed here. The second column is the
subject of the commit, whose body names the upstream commits. Drop a row when the fork's release has the fix; if it
does not have it, the merge must keep the fork's side.

### Upstream files touched (P23)

| File | Change |
|---|---|
| `src/app/chat/sidebar/nav-items.tsx` | Artifacts shows in both modes (F36). The rows were in `sidebar/index.tsx` before `v0.23.6` |
| `src/app/contrib/hooks/use-first-run-onboarding.ts` | The `dialog:onboarding` gate (S109, F02). The hook was in `wiring.tsx` before `v0.23.6` |
| `src/app/session/hooks/use-model-controls.test.tsx` | The fork's three tests for the pill of an open chat go: `v0.23.6` has the fix and its own tests |
| `src/lib/execution-authority.test.ts` | A comment no longer names the fork's `publish_idle_info`, which is gone |
| `ENGINEERING.md` | "keep web security on in every web view" |
| `electron/external-terminal.test.ts`, `electron/external-terminal.ts` | "keep Open in Terminal values out of the launcher's commands" |
| `electron/git-repo-programs.ts`, `electron/git-review-ops.test.ts`, `electron/git-review-ops.ts`, `electron/no-console-git.test.ts`, `electron/no-console-git.ts` | "run no program that a project folder names" |
| `electron/hardening.test.ts` | "refuse a protected file under another Windows spelling" |
| `electron/local-filesystem-path.test.ts`, `electron/local-filesystem-path.ts` | "show a launchable file from a chat link instead of running it" |
| `electron/network-share.test.ts`, `electron/network-share.ts`, `src/app/chat/right-rail/preview-file.tsx`, `src/app/right-sidebar/files/ipc.ts`, `src/app/session/hooks/use-preview-routing.ts`, `src/app/session/hooks/use-prompt-actions/upload-server-image.ts`, `src/app/session/hooks/use-prompt-actions/utils.ts`, `src/components/chat/preview-attachment.tsx`, `src/global.d.ts`, `src/lib/desktop-fs.ts`, `src/lib/local-preview.ts`, `src/lib/media.ts`, `src/lib/network-share.test.tsx`, `src/lib/network-share.ts` | "contact no network share when a reply is drawn" |
| `electron/preview-file-scope.test.ts`, `electron/preview-file-scope.ts`, `src/lib/path-compare.ts` | "keep local HTML previews inside their folder" |
| `src/app/chat/right-rail/preview-pane.tsx` | "contact no network share when a reply is drawn"; "blank a typed password wherever a preview repeats it" |
| `src/app/chat/right-rail/preview-reader.ts`, `src/app/chat/right-rail/preview-tour.ts`, `src/lib/preview-page-read.test.ts`, `src/lib/preview-page-read.ts` | "blank a typed password wherever a preview repeats it" |
| `src/components/assistant-ui/inline-preview-directive.frame.test.tsx`, `src/components/assistant-ui/inline-preview-directive.tsx` | "keep local HTML previews inside their folder"; "take preview messages only from their own frame" |
| `src/components/assistant-ui/markdown-text.overflow.test.tsx` | "update parse5 to 8.1.1 for the Desktop's Markdown" |
| `src/components/chat/compact-markdown.test.tsx`, `src/components/chat/compact-markdown.tsx`, `src/components/ui/preview-document-frame.tsx` | "take preview messages only from their own frame" |
| `src/lib/async-report.test.ts`, `src/lib/chat-messages/hydration.ts` | "frame a subagent's text as a report" |
| `src/lib/preview-act/act-in-page.test.ts`, `src/lib/preview-act/naming.test.ts`, `src/lib/preview-annotate/in-page.test.ts`, `src/lib/preview-annotate/in-page.ts` | "keep passwords out of what drive_preview reports" |
| `src/lib/preview-act/act-in-page.ts`, `src/lib/preview-act/naming.ts`, `src/lib/preview-secret.ts` | "blank a typed password wherever a preview repeats it"; "keep passwords out of what drive_preview reports" |

### Hermes tests changed (P23)

ADR 0009 allows no edit of an existing hermes test, except the tests that come with such a fix and Athena's own tests
that follow a moved module. Paths from the repository's root; `managed/diff-scope.test.ts` reads this table too.

| Test | Change |
|---|---|
| `skills/productivity/pdf/tests/test_pdf_skill.py`, `tests/hermes_cli/test_athena_folder_convert.py` | "update pypdf to 7.2.0" |
| `tests/agent/test_context_references.py` | "refuse protected files in @diff, @staged and @git references" |
| `tests/agent/test_read_dedup_rewrite_boundaries.py`, `tests/agent/test_stall_guards.py` | "let a long turn read a file again after compaction" |
| `tests/agent/test_skill_utils.py` | "do not offer the model a skill that Athena turned off" |
| `tests/agent/test_summarize_api_error.py` | "mask a key quoted in a provider error on every path" |
| `tests/approval/test_approval_deny_rules.py`, `tests/approval/test_hardline_floor_false_positives.py`, `tests/approval/test_self_repo_guard.py`, `tests/tools/test_approval_sensitive_home_writes.py` | "ask before commands that hide what they do" |
| `tests/approval/test_approval_detection_backtracking.py` | "ask before writes to keys and startup files" |
| `tests/gateway/test_session_mutation_model.py`, `tests/gateway/test_session_service_tier_options.py` | Upstream's version: it names the generation itself, so the fork's edit goes |
| `tests/hermes_cli/test_athena_brand.py`, `tests/hermes_cli/test_athena_brand_hooks.py`, `tests/hermes_cli/test_athena_brand_inventory.py` | "keep Athena's name in tool and voice texts after v0.23.6" |
| `tests/hermes_cli/test_athena_folder_context.py` | Athena's own: the scan moved to `approval/threat_patterns.py` |
| `tests/hermes_cli/test_athena_overview_reader.py`, `tests/tools/test_async_delegation.py` | "frame a subagent's text as a report" |
| `tests/hermes_cli/test_daemon_interpreter.py` | "keep the client's Python when nothing is committed" |
| `tests/hermes_cli/test_profile_export_credentials.py`, `tests/hermes_cli/test_profile_export_special_files.py` | "keep keys out of an exported profile" |
| `tests/hermes_cli/test_web_read_confinement.py`, `tests/hermes_cli/test_web_server_git.py`, `tests/hermes_cli/test_worktree_cleanup_repo_config.py`, `tests/security/test_gitspawn_config_injection.py` | "run no program that a project folder names" |
| `tests/terminal_backends/test_terminal_macos_open.py` | "pass an app name to AppleScript as an argument, not as source" |
| `tests/test_hermes_bootstrap.py` | "do not run a git.exe or node.exe from the project folder" |
| `tests/tools/test_browser_vault_preview.py` | "blank a typed password wherever a preview repeats it" |
| `tests/tools/test_mcp_auth_command.py` | "send a refused catalog call to Athena's sign-in" |
| `tests/tools/test_mcp_tool_confirm.py` | Athena's own: the MCP modules moved to `tools/mcp/` |
