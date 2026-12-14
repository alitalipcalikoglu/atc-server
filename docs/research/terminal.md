# Web terminal: xterm.js + node-pty (relayed through the agent)

Versions from the npm registry on 2026-12-14.

## node-pty

- Latest stable **`node-pty` 1.1.0** (2025-12-22); betas continue (`1.2.0-beta.19`, 2026-12-01). Repo: https://github.com/microsoft/node-pty
- Uses `node-addon-api` (N-API), so one compiled binary works across Node versions; README: "Node.JS 16 or Electron 19 is required ... mostly bound to whatever version VS Code is using" (https://github.com/microsoft/node-pty#dependencies). VS Code's publish pipeline uses Node 24 (beta.17 notes), so Node 24/26 are exercised upstream.
- **No Linux prebuilds** in the 1.1.0 tarball (only darwin/win32). Install script: `node scripts/prebuild.js || node-gyp rebuild` -> on Ubuntu amd64 **and** arm64 it compiles. Build deps per README: `sudo apt install -y make python build-essential` (on 22.04/24.04 the package is `python3`; `python` does not exist).
- Prebuilt alternatives (linux-arm64 included):
  - `@lydell/node-pty` 1.2.0-beta.18: per-platform optional deps (`@lydell/node-pty-linux-arm64`, `-linux-x64`, ...); a repackaging of upstream betas (https://github.com/lydell/node-pty). Beta version line only.
  - `@homebridge/node-pty-prebuilt-multiarch` 0.15.0: downloads `prebuilds-linux-arm64.tar.gz` etc. from GitHub releases at install time (falls back to node-gyp). https://github.com/homebridge/node-pty-prebuilt-multiarch
- Recommendation: build upstream `node-pty` 1.1.0 in CI for linux-x64 and linux-arm64 and ship `build/Release/pty.node` inside the ATC release tarball (agent only). That avoids both a compiler on target servers and a third-party repackage. Fallback: `install.sh` installs `build-essential python3` and compiles once.

API (from `typings/node-pty.d.ts` in 1.1.0):
```ts
import { spawn } from 'node-pty';
const p = spawn('/bin/bash', ['-l'], {
  name: 'xterm-256color', cols: 80, rows: 24, cwd: '/root',
  env: cleanEnv,            // do NOT pass the agent's process.env through
  encoding: null,           // raw Buffers instead of utf8-decoded strings (safer for binary/UTF-8 split chunks)
  // uid/gid exist: "use this option with great caution, as opened file descriptors with higher privileges might leak"
});
p.onData(chunk => ...); p.onExit(({ exitCode, signal }) => ...);
p.write(data); p.resize(cols, rows); p.pause(); p.resume(); p.kill(/* default SIGHUP */);
```
- Not thread safe: do not use from worker threads (README "Thread Safety").
- Experimental `handleFlowControl` (XON/XOFF interception) exists; prefer explicit `pause()`/`resume()` driven by acknowledgements (below).
- README security note: processes run at the parent's privilege level; "take care particularly when using node-pty inside a server that's accessible on the internet". Here that is intentional (root terminal), so the controls below matter.

## xterm.js

- Package is **`@xterm/xterm` 6.0.0** (2025-12-22). The old `xterm` package (5.3.0) is **deprecated**: "Move to @xterm/xterm instead". Beta line 6.1.0-beta.x.
- Addons (all `@xterm/` scope, 2025-12-22 releases): `addon-fit` 0.11.0, `addon-web-links` 0.12.0, `addon-search` 0.16.0, `addon-webgl` 0.19.0, `addon-unicode11` 0.9.0, `addon-serialize` 0.14.0, `addon-attach` 0.12.0, `addon-clipboard` 0.2.0, `addon-image` 0.9.0, `addon-progress` 0.2.0; `@xterm/headless` 6.0.0. `@xterm/addon-canvas` stopped at 0.7.0 (2024) and is not part of the 6.0 release set: use DOM renderer (default) or `addon-webgl`.
- 6.0.0 breaking changes (https://github.com/xtermjs/xterm.js/releases/tag/6.0.0): `overviewRulerWidth` moved under `overviewRuler`; new VS Code-based viewport/scrollbar ("works very differently now"); alt->ctrl+arrow hack removed (add keybindings yourself if needed). New: ESM build, synchronized output (DEC 2026), OSC 52 clipboard.
- Import CSS: `@xterm/xterm/css/xterm.css`. xterm needs a real DOM: load it client-only (`onMount` + dynamic `import()`), never during SSR.

### CSP gotcha (plan says "CSP, no inline")

- Issue https://github.com/xtermjs/xterm.js/issues/4445 ("requires unsafe-inline due to inline styles") is **still open**. PR #5805 (drop inline `<style>` for theme colours) was **closed unmerged**; #6177 (scrollbar under strict CSP) is open. With `style-src 'self'` the scrollbar/theme styles injected by xterm are blocked.
- Options: allow `style-src 'self' 'unsafe-inline'` only on the terminal route (Kit CSP is global, so this likely means a route-level header override in `handle`), or test the WebGL renderer + a static theme and accept minor breakage. Decide in phase 4; `script-src` can stay strict.

## Resize protocol

Browser: `fitAddon.fit()` on container resize (`ResizeObserver`), then `term.onResize(({ cols, rows }) => send({ t: 'resize', cols, rows }))`. Agent: validate `1 <= cols <= 500`, `1 <= rows <= 200` and call `pty.resize(cols, rows)`. Send the initial size in the "open" message so the shell starts with the right size.

Suggested framing (browser <-> panel WS, panel <-> agent socket):
- Binary WS frames = raw terminal data (both directions).
- Text frames = JSON control: `{t:'open', cols, rows}`, `{t:'resize', cols, rows}`, `{t:'ack', bytes}`, `{t:'exit', code, signal}`, `{t:'ping'}`.
- Panel only relays; the agent owns the pty and validates every control message with zod.

## Flow control

xterm.js parses only ~5-35 MB/s and silently **discards** input beyond a 50 MB write buffer (https://xtermjs.org/docs/guides/flowcontrol/). Use the watermark scheme from that guide end to end:
- Client counts bytes written; uses `term.write(chunk, callback)` and sends `{t:'ack', bytes}` every ~100 KB processed.
- Agent tracks unacked bytes per session; `pty.pause()` above HIGH (~100-500 KB; guide: HIGH <= 500K keeps keystrokes responsive), `pty.resume()` below LOW. Test with `yes` then Ctrl-C.
- Also watch `ws.bufferedAmount` in the panel relay.

## Security notes

- Upgrade request: verify session cookie, Origin header == panel origin, and "sudo mode" (2FA within last 10 min) before `handleUpgrade`; re-check on reattach.
- Agent side: limit concurrent sessions (e.g. 3), idle timeout (e.g. 15 min no input), absolute max lifetime, `ws` `maxPayload` small (e.g. 64 KB). Kill the whole process group on close (`pty.kill('SIGHUP')`, then SIGKILL after a grace period).
- Clean environment for the shell (`HOME=/root`, `PATH`, `TERM`, `LANG`; no panel/agent secrets, no `APP_KEY`). Spawn `/bin/bash -l` (or the user's login shell from `/etc/passwd`).
- Audit log: session open/close with admin, IP, duration. Keystroke recording is optional and would capture secrets; if added, mark clearly.
- Reattach grace period (e.g. 60 s) so Caddy config reloads (which close proxied WebSockets by default, see websockets-sveltekit.md) do not kill running commands; store a bounded scrollback (`@xterm/headless` + `addon-serialize` in the agent can restore screen state on reattach).
- `addon-web-links`: open links with `rel=noopener` (6.0 added a note about reverse tabnapping, #5355).
