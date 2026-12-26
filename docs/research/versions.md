# Versions (checked 2026-12-14)

> The survey the project started from; it is kept as it was. What is used today stands in the code,
> and only there: Node in `install.sh` (`NODE_VERSION`), restic in `agent/src/ops/restic-install.ts`, rclone
> in `agent/src/ops/rclone.ts`, the packages in `package-lock.json`. `scripts/pins-check.mjs`
> compares the pinned programs with their latest releases.

All versions read from the npm registry (`https://registry.npmjs.org/<pkg>`) and the Node release index on 2026-12-14. Re-check before pinning.

## Node.js

Source: https://nodejs.org/dist/index.json, https://github.com/nodejs/Release/blob/main/schedule.json

| Line | Latest | Status on 2026-12-14 | End of life |
|---|---|---|---|
| 26 "Lithium" | v26.15.0 (2026-12-07) | **Active LTS** since 2026-10-28 | 2029-04-30 |
| 24 "Krypton" | v24.24.0 (2026-12-07) | Maintenance LTS since 2026-10-20 | 2028-04-30 |
| 22 "Jod" | v22.24.0 | Maintenance LTS | 2027-04-30 |
| 20 "Iron" | v20.20.2 | **EOL** (2026-04-30) | - |
| 27 | alpha only | becomes Current 2027-04-22 | - |

Recommendation: bundle **Node 26 LTS** in `/opt/atc-server/runtime` (official `node-v26.x-linux-{x64,arm64}.tar.xz` + `SHASUMS256.txt` from https://nodejs.org/dist/). Node 26 official binaries need kernel >= 4.18 and glibc >= 2.28 on x64 and arm64 (both Tier 1), so Ubuntu 22.04 (glibc 2.35) and 24.04 (2.39) are fine (https://github.com/nodejs/node/blob/v26.x/BUILDING.md#platform-list). Note Vitest 5 declares `^22.12 || ^24 || >=26` (skips 25); Playwright supports "latest 22.x, 24.x or 26.x".

## Frontend / framework

| Package | Latest | Notes |
|---|---|---|
| `@sveltejs/kit` | **3.5.2** (2026-12-08) | engines `node >=22.17`; peers `vite ^8.0.12`, `svelte ^5.57.1`, `@sveltejs/vite-plugin-svelte ^7`, `typescript ^6 \|\| ^7.1` (optional). 2.x still published as dist-tag `version-2` = 2.70.4 |
| `@sveltejs/adapter-node` | 6.0.7 | requires Kit 3; now built on `@sveltejs/adapter-server` 0.2.0 |
| `svelte` | 5.61.0 (2026-12-13) | Svelte 5 runes; no Svelte 6 tag yet |
| `@sveltejs/vite-plugin-svelte` | 7.3.3 | peers `vite ^8`, `svelte ^5.46.4` |
| `vite` | 8.4.3 (2026-12-14) | engines `^20.19 \|\| >=22.12`; Vite 8 uses rolldown |
| `tailwindcss` / `@tailwindcss/vite` | 4.3.5 (2026-11-06) | v3 kept as `v3-lts` 3.4.19 |
| `@inlang/paraglide-js` | 3.5.1 (2026-12-09) | repo moved to https://github.com/generaltranslation/paraglide-js, docs https://paraglidejs.com |
| `typescript` | 7.0.2 latest; 6.0.3 last 6.x | **pin TS 6.0.x for now**: `svelte-check` 4.8.0 peers `^5 \|\| ^6 \|\| ^7.1.0` and Kit peers `^6 \|\| ^7.1`, so 7.0.x is outside both ranges (7.1 is at rc) |
| `svelte-check` | 4.8.0 | |
| `sv` (CLI) | 1.10.0 | `npx sv create` scaffolds Kit apps |

### SvelteKit 3 breaking changes that affect the plan

Source: https://github.com/sveltejs/kit/blob/main/packages/kit/CHANGELOG.md (3.0.0 section), https://github.com/sveltejs/kit/blob/main/packages/adapter-node/CHANGELOG.md

- `$lib` alias replaced with **`#lib`** (Node subpath import), `files.lib` removed; `#lib` imports need explicit file extensions (#16360, #16736). Every tutorial/shadcn snippet using `$lib/...` must be adapted.
- Requires Node 22+, TypeScript 6+, Svelte >= 5.56.4, vite-plugin-svelte 7.
- `$service-worker` module deleted; service worker registered as `type: 'module'`; `$app/manifest` added. Affects the PWA/web-push phase.
- `$app/paths`: `base`, `assets`, `resolveRoute` removed.
- CSRF `checkOrigin` removed in favour of `trustedOrigins`; new `kit.paths.origin`.
- Cookies: `cookie` v2, ASCII-only names, default `path: '/'`.
- `pushState`/`replaceState` deprecated in favour of `goto` shallow routing.
- adapter-node 6.0.0 removed the `ORIGIN` env var in favour of `kit.paths.origin`, but **6.0.2 restored `ORIGIN`** when `paths.origin` is not set (the changelog contradicts itself across versions; the current docs say `ORIGIN` works when `paths.origin` is unset).
- adapter-node 6: static assets list is recorded at build time (files added to `build/` later are not served), static files served only for GET/HEAD, ETag by content hash.
- Remote functions (`query`, `query.live`, `form`, `command`) are still **experimental** (opt-in `experimental.remoteFunctions` + `compilerOptions.experimental.async`).

## Data / validation / tests

| Package | Latest | Notes |
|---|---|---|
| `drizzle-orm` | 0.45.4 (2026-10-08) | 1.0 is at `rc` = 1.0.0-rc.6; there are `node-sqlite` beta tags (driver work for `node:sqlite` exists only on 1.0 pre-releases) |
| `drizzle-kit` | 0.31.11 | 1.0.0-rc.6 on `rc` |
| `better-sqlite3` | 13.2.0 (2026-11-14) | engines `node >=22`; see native modules below |
| `node:sqlite` | Stability **1.2 Release candidate** since v24.15.0 / v25.7.0; unflagged since v22.13 | https://nodejs.org/api/sqlite.html. Not yet stable; Drizzle 0.45 has no driver for it |
| `zod` | 4.6.7 | |
| `vitest` | 5.1.2 (2026-11-25) | engines `^22.12 \|\| ^24 \|\| >=26` |
| `@playwright/test` | 1.66.0 (2026-12-10) | supports Ubuntu 22.04/24.04/26.04 x86-64 **and arm64**, Node 22/24/26 (https://github.com/microsoft/playwright/blob/main/docs/src/intro-js.md#system-requirements) |
| `ws` | 8.23.2 | |
| `pm2` | 7.1.4 | see pm2.md |
| `dockerode` | 5.0.1 | |
| `dbus-next` | 0.10.2 (2021-10-10) | unmaintained, see systemd-journald.md |

Recommendation: stay on `drizzle-orm` 0.45.x + `better-sqlite3` 13 for now; revisit Drizzle 1.0 + `node:sqlite` once both are stable (would drop the last native module from the panel).

## Native modules and arm64 prebuilds

Checked by listing the published tarballs (`npm pack`-equivalent download from the registry, not installed).

| Module | Version | linux-arm64 glibc prebuild? | Mechanism |
|---|---|---|---|
| `better-sqlite3` | 13.2.0 | **Yes**, inside the npm tarball (`prebuilds/linux-arm64.node`, also linux-x64, linuxmusl-*) | Since **13.0.0 it uses N-API (node-addon-api)**, `prebuild-install` dropped, binaries ship in the package; ABI-independent across Node versions. Falls back to compiling if no prebuild. https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.0.0 . 13.1.0 is marked "NOT A VIABLE RELEASE" (Windows arm64), use >=13.1.1. |
| `node-pty` | 1.1.0 (2025-12-22); 1.2.0-beta.19 | **No.** Tarball has prebuilds only for darwin and win32. On Linux the install script runs `node scripts/prebuild.js \|\| node-gyp rebuild`, i.e. **compiles** (needs `make`, `python3`, `g++`/`build-essential`). Uses node-addon-api, so a binary built once per arch works across Node versions. | Alternatives with linux-arm64 binaries: `@lydell/node-pty` 1.2.0-beta.18 (optionalDependencies per platform, incl. `@lydell/node-pty-linux-arm64`), `@homebridge/node-pty-prebuilt-multiarch` 0.15.0 (GitHub release assets incl. `prebuilds-linux-arm64.tar.gz`). |
| `argon2` | 0.45.3 (2026-12-12) | **Yes**, in tarball: `prebuilds/linux-arm64/argon2.armv8.glibc.node` (+ musl, x64, armv7) | `node-gyp-build` + prebuildify N-API |
| `@node-rs/argon2` | 2.2.2 | **Yes**, `@node-rs/argon2-linux-arm64-gnu` optional dependency | napi-rs, no compiler needed (see security-misc.md for an unreleased salt fix) |
| `node:crypto` `argon2()` | built in since **v24.7.0** | n/a (no native module) | https://nodejs.org/api/crypto.html#cryptoargon2algorithm-parameters-callback ; with the bundled Node 26 runtime the panel can hash passwords without any native addon (you must encode the PHC string yourself) |

Plan impact: `install.sh` either installs `build-essential python3` (for node-pty only, in the agent) or the release pipeline builds node-pty for both arches and ships the `.node` file in the release tarball. Self-update must never run `npm ci` in place (already in the plan); building the release on CI per arch avoids a compiler on the target.
