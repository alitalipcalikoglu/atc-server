# Caddy (research, 2026-12-14)

## Version and install

- Current release: **v2.11.9** (2026-11-05); 2.11.x is the maintenance branch, fixes backported from master. Source: https://api.github.com/repos/caddyserver/caddy/releases
- Official apt repo (Cloudsmith) already ships 2.11.9 for arm64 and amd64 (checked `.../dists/any-version/main/binary-arm64/Packages`). One suite `any-version` for all Debian/Ubuntu releases.
- Ubuntu's own archive: **no caddy in 22.04 (jammy)**; 24.04 (noble) has **2.6.2** (universe, far too old). Use the official repo on both. Source: Launchpad API `getPublishedSources?source_name=caddy`.

Install commands (verbatim, https://caddyserver.com/docs/install#debian-ubuntu-raspbian):

```sh
sudo apt install --yes debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg
sudo chmod o+r /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install caddy
```

The `.list` it writes is:
`deb [signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main`
(install.sh can write this line directly and skip the `curl | tee`.)

## systemd units shipped by the package

From https://github.com/caddyserver/dist/tree/master/init and https://caddyserver.com/docs/running:

| Unit | ExecStart | Use |
|---|---|---|
| `caddy.service` (enabled by default) | `/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile`; `ExecReload=/usr/bin/caddy reload --config /etc/caddy/Caddyfile --force` | Caddyfile-driven |
| `caddy-api.service` (not enabled) | `/usr/bin/caddy run --environ --resume` | API-driven, resumes `autosave.json` |

Both: `User=caddy Group=caddy`, `Type=notify`, `ProtectSystem=full`, `PrivateTmp=true`, `AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE`.
- caddy user home: `/var/lib/caddy`. Data (certs, keys, OCSP, ACME accounts): `/var/lib/caddy/.local/share/caddy`. Autosaved config: `/var/lib/caddy/.config/caddy/autosave.json` (https://caddyserver.com/docs/running, https://caddyserver.com/docs/conventions#data-directory).
- Switch units: `systemctl disable --now caddy && systemctl enable --now caddy-api`.
- **Gotcha:** with `caddy.service`, any API change is lost on `systemctl reload caddy` or restart (it reloads the Caddyfile). Pick one source of truth.

**Recommendation for ATC:** the agent owns the config. Either (a) `caddy-api.service` + `--resume` and push JSON via the API, or (b) keep `caddy.service` but point it at an agent-generated JSON file (`systemctl edit caddy` -> `ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/atc.json`, plus matching ExecReload) and always push via `/load` *and* write the file. (b) survives a lost autosave and keeps a file to diff/back up; the panel DB stays the real source of truth and can regenerate the whole JSON at any time. Prefer generating the **full JSON config** and `POST /load` over many small path edits: one request is atomic and rolls back on error; multiple requests are not transactional.

## Admin API

Default listen `localhost:2019`; overridable by `CADDY_ADMIN` env or `admin.listen` in config (config wins). Reference: https://caddyserver.com/docs/api

| Method + path | Behaviour |
|---|---|
| `POST /load` | Replace whole config. Blocks until reload succeeds or fails. `Content-Type: application/json` (or `text/caddyfile` to adapt). Identical config = no-op unless `Cache-Control: must-revalidate`. Error -> `400` + `{"error":...}`, **old config kept, no downtime**. Warnings returned in body. |
| `POST /stop` | Graceful shutdown, process exits. |
| `GET /config/[path]` | Export config (or sub-tree) as JSON. |
| `POST /config/[path]` | Object: create or replace. Array: append. Path ending `/...` + array payload: append each element. |
| `PUT /config/[path]` | Array index: insert at position. Object: create; **fails if exists**. |
| `PATCH /config/[path]` | Replace existing value only; fails if missing. |
| `DELETE /config/[path]` | Remove value. `DELETE /config/` unloads everything but keeps process. |
| `/id/<id>/...` | Shortcut to any object carrying `"@id": "<id>"` (e.g. tag each site route `"@id": "site-<slug>"`). |
| `POST /adapt` | Convert Caddyfile -> JSON without loading. |
| `GET /pki/ca/<id>` | Local CA info (`local` auto-provisioned). |
| `GET /pki/ca/<id>/certificates` | Local CA chain (used by `caddy trust`). |
| `GET /reverse_proxy/upstreams` | `[{address, num_requests, fails}]` for all proxy upstreams (use for app health display). |

- Concurrency (experimental): `GET` returns `Etag`; send `If-Match` on mutation; `412` = retry.
- Each request is atomic; **no multi-request transactions**.
- `caddy validate --config X` and `caddy adapt --validate` provision modules without serving; validating against a running instance can fail on exclusive resources (https://caddyserver.com/docs/command-line).

### Binding the admin API to a Unix socket

- Address syntax: `unix//run/caddy/admin.sock` (the slash after `unix` is the separator). File mode via `|`: `unix//run/caddy/admin.sock|0660`. **Default socket mode is `0200`** (https://caddyserver.com/docs/conventions#network-addresses).
- Caddyfile global: `admin unix//run/caddy-admin.sock`; JSON: `{"admin":{"listen":"unix//run/caddy/admin.sock|0660"}}`.
- Source (`admin.go`, v2.11.9): for unix/fd listeners **Host and Origin enforcement is disabled** on purpose ("Browsers do not allow access to unix sockets"; OS permissions are the control). `enforce_origin` / `origins` only matter for TCP listeners. Clients still must send some `Host` header (Go/curl require it): `curl --unix-socket /run/caddy/admin.sock http://localhost/config/`.
- The socket directory must exist and be writable by user `caddy` (`ProtectSystem=full` leaves `/run` writable). Use a drop-in with `RuntimeDirectory=caddy` so `/run/caddy` exists. The root agent can connect regardless of the mode; keep the mode `0600`/`0660` with group root, **never** the panel's group.
- When changing `admin.listen` via a reload, `caddy reload` needs `--address` of the current endpoint.

### Security of the admin API

- Anyone who can reach it can rewrite the config, read config secrets, proxy to arbitrary hosts, serve any file the caddy user can read, and stop Caddy. Treat it as caddy-user-level code execution.
- TCP `localhost:2019` is reachable by **every local user** (hosted app users included) and by any process that can do SSRF to localhost. Origin/Host checks only stop browsers (DNS rebinding). **Use the Unix socket**, readable only by root; only the agent talks to it.
- Alternatively `"admin": {"disabled": true}` makes runtime changes impossible (you would restart instead); not suitable here.
- Remote admin (`admin.remote`, mTLS, port 2021) is experimental; not needed.
- 2.11.3 fixed two remote-admin auth bypasses; stay on current 2.11.x.

## Persistence

- `admin.config.persist` (default **true**): every config *pushed* to Caddy is written to `autosave.json` (mode 0600) in the config dir. Pulled configs (`admin.config.load`) are not persisted. Source: `caddy.go` / `admin.go` v2.11.9.
- Caddyfile global `persist_config off` turns it off.
- `caddy run --resume` loads the autosave and overrides `--config`.

## Automatic HTTPS

https://caddyserver.com/docs/automatic-https
- Needs: public DNS A/AAAA to the server, ports 80 and 443 reachable (open in ufw), writable persistent data dir, the domain present in config.
- Issuers: Let's Encrypt; ZeroSSL is a fallback **only when an `email` is configured** (since Caddy 2.8 the default issuers leave ZeroSSL out without one). The panel writes both issuers itself once the owner sets the certificate e-mail (**Siteler › Ön vekil › Caddy ayarları**). Challenges HTTP-01 and TLS-ALPN-01 on by default; DNS-01 needs a provider plugin (not in the apt build).
- HTTP -> HTTPS redirect is automatic.
- Failure handling: retry, next challenge, next issuer, then exponential backoff up to 1 day between tries for up to 30 days; uses LE staging while retrying. Sites serve while certs are pending. Internal limit 10 attempts per ACME account per 10 s.
- Set `email` (global option / `tls` automation policy) so CA notices reach the admin.
- **Let's Encrypt lifetimes are shrinking** (https://letsencrypt.org/2025/12/02/from-90-to-45/): default `classic` profile goes to 64 days on **2027-02-10** and to 45 days on 2028-02-16 (opt-in `tlsserver` is already 45 days since 2026-05-13). Caddy renews when about 1/3 of lifetime remains. **Plan impact:** fixed "SSL 14/7/1 days" alerts will be near-normal at 45-day lifetimes; alert on "renewal overdue" (remaining < ~1/4 lifetime or < 7 days) rather than fixed thresholds.

### On-demand TLS

https://caddyserver.com/docs/caddyfile/options#on-demand-tls
```
{
  on_demand_tls {
    ask http://127.0.0.1:9123/caddy/ask
  }
}
https:// {
  tls { on_demand }
  reverse_proxy ...
}
```
- Caddy sends `GET <ask>?domain=<name>`; **any 2xx = allowed**, anything else cancels issuance and fails the handshake.
- `interval`/`burst` rate limits are "NOT recommended"; remove them. `permission` is the generic module; `ask` is the shortcut for the `http` permission module.
- ATC needs on-demand only if users point unknown domains at the server. For panel-managed domains, listing them explicitly is simpler and safer. If used, the ask endpoint is a small localhost HTTP listener (panel or agent) that answers from the panel DB; keep it fast, it is called during TLS handshakes for unknown names.

## Certificate storage and expiry inspection

- Layout (CertMagic `storage.go`): `<data>/certificates/<issuer-key>/<domain>/<domain>.crt|.key|.json`, e.g. `/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/example.com/example.com.crt`. Wildcards are stored with `*` replaced by `wildcard_`.
- There is **no admin endpoint that lists managed certificates/expiry**. Options:
  1. Agent (root) reads the `.crt` files and parses with Node `new crypto.X509Certificate(pem)` -> `validTo`, `subjectAltName`, `issuer`. Simple and offline.
  2. Live check: TLS connect to `127.0.0.1:443` with `servername` and read `getPeerCertificate()` (shows what is actually served).
- `caddy storage export --config ... --output -` exports storage as tar (experimental); useful for backups (run as `caddy` user). Backups (restic) should include `/var/lib/caddy/.local/share/caddy` to avoid re-issuance rate limits after a restore.

## JSON snippets ATC will generate

Static site:
```json
{"@id":"site-blog","match":[{"host":["blog.example.com"]}],
 "handle":[{"handler":"subroute","routes":[
   {"handle":[{"handler":"encode","encodings":{"gzip":{},"zstd":{}}},
              {"handler":"file_server","root":"/srv/sites/blog/current","hide":[".git"]}]}]}],
 "terminal":true}
```
Reverse proxy (Node app on localhost port):
```json
{"@id":"site-api","match":[{"host":["api.example.com"]}],
 "handle":[{"handler":"reverse_proxy","upstreams":[{"dial":"127.0.0.1:4001"}]}],"terminal":true}
```
These live under `apps.http.servers.<name>.routes`. Use `caddy adapt` on a Caddyfile sample to cross-check shapes during development (https://caddyserver.com/docs/json/). WebSocket upgrade is proxied by `reverse_proxy` automatically.

## Caddyfile vs JSON

- Caddyfile is an adapter on top of JSON; JSON is the native, complete format and the only one `GET /config/` returns. Programmatic generation: **JSON**. Caddyfile is fine for humans and for `/adapt`.
- `caddy fmt`, `caddy validate`, `caddy list-modules --json` exist for tooling.

## Recent breaking changes that affect ATC

From the 2.11.6 and 2.11.8 release notes (https://github.com/caddyserver/caddy/releases):
- **Request headers capped at 16 KiB** (`431` beyond); raise with `max_header_size` if needed.
- **New 1-minute idle read/write timeouts by default** (2.11.6): a stalled body read or response write is aborted. Pauses *between* writes (SSE) do not count, but **long uploads to a slow backend or quiet long-lived streams can be affected**. Tune per route with the `timeouts` directive / `read_body_idle`, `write_idle`. Test the terminal WebSocket, live-log SSE and large uploads through Caddy.
- Header fields containing `_` (2.11.4) or `.` (2.11.6) are dropped unless listed in `expected_underscore_headers` / `expected_dot_headers`.
- Stricter config validation in 2.11.6/2.11.8 (configs that used to be ignored now error). Always validate generated JSON in CI with `caddy validate`.
