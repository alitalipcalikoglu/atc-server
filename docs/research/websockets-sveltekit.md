# WebSockets and streaming with SvelteKit + adapter-node

Versions: `@sveltejs/kit` 3.5.2, `@sveltejs/adapter-node` 6.0.7, `ws` 8.23.2 (npm registry, 2026-12-14).

## Is there native WebSocket support in SvelteKit?

**No (as of Kit 3.5.2).**
- Tracking issue https://github.com/sveltejs/kit/issues/1491 "Native support for web sockets" is still **open**.
- The `crossws`-based PR https://github.com/sveltejs/kit/pull/12973 was **closed unmerged** (2026-02-05); maintainer: "we have a much more streamlined design in mind". On 2026-07-06 a maintainer said they would revisit WebSockets after SvelteKit 3. Issue #12358 (an `UPGRADE` export) was closed as a duplicate on 2026-11-24.
- The Kit changelog contains no WebSocket feature up to 3.5.2 (https://github.com/sveltejs/kit/blob/main/packages/kit/CHANGELOG.md).

What Kit *does* have:
- `+server.ts` endpoints returning a `Response` with a `ReadableStream` body (works for SSE / chunked streaming with adapter-node).
- Experimental remote function **`query.live`** (async generator, transported as **SSE**, keep-alive comments, auto-reconnect with backoff, `connected` / `reconnect()`): https://github.com/sveltejs/kit/blob/main/documentation/docs/20-core-concepts/60-remote-functions.md#query.live . Important limitation from the docs: *"If values arrive faster than the consumer drains the iterator, only the latest pending value is kept — live streams are not event logs."* So `query.live` fits metrics/status tiles (latest value wins), **not** log tails or terminals, where every line matters. It is still experimental (needs `experimental.remoteFunctions` and `compilerOptions.experimental.async`).

## Custom server pattern (adapter-node `handler.js` + `ws`)

Docs: https://github.com/sveltejs/kit/blob/main/documentation/docs/25-build-and-deploy/40-adapter-node.md#custom-server

The build output has `build/index.js` (ready server) and `build/handler.js` (a Connect/Express/Polka/`http.createServer` compatible handler).

```js
// server.js (shipped next to build/)
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { handler } from './build/handler.js';

const server = http.createServer(handler);
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws/terminal' && url.pathname !== '/ws/logs') return socket.destroy();
  // 1. Origin check (CSWSH): browsers send Origin on WS; reject if != panel origin
  // 2. Auth: parse the session cookie from req.headers.cookie, validate it
  //    (+ "sudo mode" freshness for the terminal) BEFORE handleUpgrade
  // on failure: socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
server.listen({ host: '127.0.0.1', port: Number(process.env.PORT ?? 3000) });
```

Gotchas (from the adapter-node docs above):
- With `handler.js` only `PROTOCOL_HEADER`, `HOST_HEADER`, `PORT_HEADER`, `ADDRESS_HEADER`, `XFF_DEPTH`, `BODY_SIZE_LIMIT` are honoured. **`PORT`, `HOST`, `SOCKET_PATH`, `SHUTDOWN_TIMEOUT`, `IDLE_TIMEOUT`, `KEEP_ALIVE_TIMEOUT`, `HEADERS_TIMEOUT`, `LISTEN_PID/LISTEN_FDS` are not**: implement listen address, graceful shutdown (close WS clients, `server.closeAllConnections()` after a timeout) yourself.
- `ORIGIN`: honoured by the handler when `kit.paths.origin` is not set (restored in adapter-node 6.0.2 after 6.0.0 removed it). Behind Caddy, set `ORIGIN=https://panel.example` or `PROTOCOL_HEADER=x-forwarded-proto` + `HOST_HEADER=x-forwarded-host`.
- `hooks.server.ts` `handle` does **not** run for upgrade requests; WS auth must reuse the session logic from a plain module. Since `server.js` is not bundled by Vite, keep session validation in a small module that both the Kit app and `server.js` import (e.g. compile `src/lib/server/session-core.ts` separately, or have the Kit app expose a function via `globalThis` at startup). Decide this in the skeleton.
- Dev mode: `vite dev` does not use `server.js`. Attach the same upgrade handler in a Vite plugin: `configureServer(server) { server.httpServer?.on('upgrade', ...) }` and `configurePreviewServer` for `vite preview`, filtering by path so Vite's own HMR socket is untouched (https://vite.dev/guide/api-plugin.html#configureserver).
- The plan's `npm run start` wraps systemctl; the systemd unit runs `node server.js` instead of `node build`.

Alternative without a custom server: run a **separate small WS process/port** (or let the panel's WS endpoint live in the same process but on a different unix socket that Caddy routes `/ws/*` to). Same-process is simpler for sharing session state; recommended.

## Caddy in front

- Caddy `reverse_proxy` proxies WebSocket upgrades with no extra config, and flushes `text/event-stream` responses immediately (https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming). adapter-node also sets `X-Accel-Buffering: no` on `text/event-stream` (6.0.3 changelog).
- "By default, WebSocket connections are forcibly closed ... when the config is reloaded" (same page). Every site the panel adds/edits is a Caddy config load, so the root terminal would drop each time. Mitigations: set `stream_close_delay` (e.g. `5m`, the docs' suggested starting point) on the panel's own `reverse_proxy` route, and keep pty sessions alive in the agent for a short grace period so the browser can reattach. Log/SSE clients must auto-reconnect anyway.

## SSE vs WebSocket for this panel

| | SSE (`text/event-stream`) | WebSocket |
|---|---|---|
| Direction | server -> client only | bidirectional |
| Kit support | native (`+server.ts` stream, `query.live`) | custom server needed |
| Auth | normal request: `handle` hook, cookies, CSRF-free GET | manual in `upgrade` handler, manual Origin check |
| Reconnect | built into `EventSource` (`Last-Event-ID`) | do it yourself |
| Binary | no (text/UTF-8) | yes |
| Connection limit | 6 per origin on HTTP/1.1; Caddy serves HTTP/2/3 so not an issue | n/a |
| Proxies/CSP | plain HTTP | needs `connect-src 'self'` (and `wss:` for some older browsers) |

Decision proposal:
- **Live logs (journal, pm2, docker, job output), metrics, job progress: SSE** via `+server.ts` returning a `ReadableStream`; the stream reads from the agent socket and closes when `request.signal` aborts (Kit 3 aborts `request.signal` when the response closes prematurely). Use event ids = journal cursor / byte offset so reconnect resumes.
- **Terminal: WebSocket** (keystrokes upstream, binary output downstream, resize messages). Only this needs the custom server.
- Optionally `query.live` for dashboard tiles once remote functions leave experimental; do not depend on it for logs.

## Backpressure

- `ws`: check `ws.bufferedAmount`; pause the source (pty / agent stream) above a threshold and resume on drain.
- SSE `ReadableStream`: use `pull`-based streams or `controller.desiredSize` to stop reading from the agent when the client is slow.
- Always cap per-connection buffers and kill streams for clients that stay behind (the agent must not accumulate unbounded output for a dead browser tab).
