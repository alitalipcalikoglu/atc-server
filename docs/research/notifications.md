# Notification channels research

Checked 2026-12-14. Every fact carries the official URL it was read from. Items marked **[unverified]** could not be confirmed on an official page and must be tested before relying on them. Node is not installed on the research machine, so nothing here was executed.

## 0. Versions (npm registry, read 2026-12-14)

| Package | Latest | Engines | Source |
|---|---|---|---|
| nodemailer | 10.6.7 (modified 2026-12-13) | node >=20 | https://registry.npmjs.org/nodemailer/latest |
| web-push | 4.0.0 (modified 2026-11-06) | node >= 16 | https://registry.npmjs.org/web-push/latest |
| undici | 8.14.1 | - | https://registry.npmjs.org/undici/latest |
| @sveltejs/kit | 3.5.3 | Node >= 22.17 | https://registry.npmjs.org/@sveltejs/kit/latest, https://svelte.dev/docs/kit/migrating-to-sveltekit-3 |

Nodemailer 10+ requires Node 20 or newer, so Node 26 is inside the supported range (https://raw.githubusercontent.com/nodemailer/nodemailer/master/README.md). No Node 26 specific statement exists in the docs; run the contract test on Node 26 in CI. License: MIT No Attribution.

## 1. SMTP via nodemailer

Docs: https://nodemailer.com/smtp , https://nodemailer.com/usage , https://nodemailer.com/errors , https://nodemailer.com/dkim

- ESM: `import nodemailer from 'nodemailer'`; types: `SentMessageInfo` is exported from the package root (README above).
- `nodemailer.createTransport({ host, port, secure, auth: { user, pass }, requireTLS })`.

| Option | Default | Meaning |
|---|---|---|
| host | `localhost` | SMTP host |
| port | 587 (465 if `secure: true`) | |
| secure | false (auto true for port 465) | `true` = TLS from the first byte (implicit TLS) |
| auth | none | omit to send unauthenticated |
| requireTLS | false | fail if server does not offer STARTTLS |
| ignoreTLS | false | never upgrade even if offered |
| connectionTimeout | 120000 ms | whole connection setup |
| greetingTimeout | 30000 ms | wait for greeting and STARTTLS handshake |
| socketTimeout | 600000 ms | idle socket |

- Port 465: `secure: true`. Ports 587/25: `secure: false` and Nodemailer upgrades via STARTTLS when offered; `secure:false` does not mean plaintext by default. For 587 set `requireTLS: true` to forbid a downgrade. (https://nodemailer.com/smtp)
- `await transporter.verify()` tests DNS, TCP, TLS upgrade and authentication, not whether the server accepts a given sender. (https://nodemailer.com/smtp)
- `sendMail()` result `info`: `messageId` (Message-ID header assigned), `accepted` (recipients server accepted), `rejected` (recipients rejected). A multi-recipient message counts as sent if at least one address is accepted, so always inspect `rejected`. (https://nodemailer.com/ home page)
- Cancel with `signal: AbortSignal.timeout(30_000)` in the message options; failure has `code: 'EABORT'`, `name: 'AbortError'`, reason in `cause`. (README above; https://nodemailer.com/message)
- Error properties: `code`, `command` (e.g. `AUTH PLAIN`), `response` (raw server line), `responseCode` (e.g. 535), `permanent` (true for 5xx except 503, false for 4xx/503), `originalCode` (e.g. ECONNREFUSED), `timeoutType` (CONNECT_TIMEOUT, GREETING_TIMEOUT, UPGRADE_TIMEOUT, SOCKET_TIMEOUT). (https://nodemailer.com/errors)

| Error code | Category | Retry? (our policy) |
|---|---|---|
| ECONNECTION, ETIMEDOUT, EDNS, ESOCKET, EPROTOCOL | connection | retry |
| ETLS | TLS/STARTTLS failed | no retry unless transient; show to user |
| EAUTH, ENOAUTH, EOAUTH2 | credentials | no retry; mark channel broken |
| EENVELOPE, EMESSAGE | invalid sender/recipient/content | no retry |
| EABORT | our own signal | retry |
| any with `permanent === true` | 5xx | no retry; `false` (4xx) retry |

- DKIM (optional): transport option `dkim: { domainName, keySelector, privateKey }` (PEM string/Buffer); public key at `<selector>._domainkey.<domain>`. The `keys` array replaces the single-key fields. (https://nodemailer.com/dkim) Alerts normally go through the user's own relay, so DKIM stays off by default.
- Pooling (`pool: true`) exists but is not needed at alert volumes; create a transport per send or cache one per config hash and `close()` it.

## 2. Telegram Bot API

Source: https://core.telegram.org/bots/api (sections Making requests, sendMessage, Formatting options, ResponseParameters, getUpdates) and https://core.telegram.org/bots/faq.

- Endpoint: `https://api.telegram.org/bot<token>/METHOD`; GET or POST; params as query, form, `application/json` or multipart; UTF-8; method names are case-insensitive.
- Response always has Boolean `ok`. Success: payload in `result`. Failure: `ok:false`, `description` (human text), `error_code` (int, "may change"), optional `parameters` (ResponseParameters). `parameters.retry_after` (int seconds) is set on flood control (429). Handle by `error_code`, not by description text.
- `getMe` validates the token (returns the bot user). `getUpdates` params: `offset`, `limit` 1-100 (default 100), `timeout`, `allowed_updates`; returns `Update[]`; confirmed when called with offset > update_id; unavailable while a webhook is set; updates are kept at most 24 h. Chat-id discovery flow: user sends `/start` (or adds bot to group and writes a message), the panel calls `getUpdates` and reads `message.chat.id` (negative for groups/supergroups).
- `sendMessage`: `chat_id` (Integer or String `@channelusername`), `text` (1-4096 characters after entities parsing), `parse_mode`, `entities`, `link_preview_options`, `disable_notification` (silent, no sound), `protect_content`, `message_thread_id` (forum topics), `reply_markup`.
- `link_preview_options` fields: `is_disabled`, `url`, `prefer_small_media`, `prefer_large_media`, `show_above_text`. Use `{ is_disabled: true }` for alerts.

**HTML mode (our choice)** - `parse_mode: 'HTML'`. Supported tags: b/strong, i/em, u/ins, s/strike/del, `tg-spoiler`, `a href`, `code`, `pre`, `blockquote`. Rules: every `<`, `>`, `&` not part of a tag/entity must be `&lt; &gt; &amp;`; only named entities `&lt; &gt; &amp; &quot;` plus numeric ones are supported. So `escapeHtml(s) = s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')` on every dynamic value (host names, process names, log lines).

**MarkdownV2 (avoid)** - outside code/links these must be escaped with `\`: `_ * [ ] ( ) ~ ` > # + - = | { } . !`. Inside `pre`/`code`, escape `` ` `` and `\`; inside the `(...)` of a link, escape `)` and `\`. Any char 1-126 can be escaped with `\`; `\` itself must be escaped. Legacy `Markdown` mode cannot nest and should not be used.

Limits (https://core.telegram.org/bots/faq): about 1 message/s in one chat (bursts tolerated), 20 messages/min in one group, about 30 messages/s bulk overall; excess gives 429. Paid broadcasts (`allow_paid_broadcast`) are irrelevant for us. FAQ page itself does not mention `retry_after`; the API page does.

Message splitting: if the rendered text may exceed 4096, truncate at ~3900 characters on a line boundary and append "...". Do not split inside an HTML tag.

## 3. Web Push

### 3.1 Protocol (server)
- RFC 8030 Generic Event Delivery Using HTTP Push: https://datatracker.ietf.org/doc/html/rfc8030 . Request headers: `TTL` (required, non-negative seconds; 0 = deliver now or drop; service may shorten and reports actual), `Urgency` (very-low, low, normal default, high), `Topic` (max 32 chars of base64url alphabet; replaces a pending message with the same topic). Responses: 201 accepted (not a delivery receipt), 413 payload too large (services MUST NOT return 413 for bodies <= 4096 bytes), 429 rate limit with `Retry-After` (SHOULD), 404 subscription expired (MUST be returned for expired subscriptions), 410 gone.
- Status handling table (RFC 8030 + https://web.dev/articles/push-notifications-web-push-protocol): 201 ok; 400 malformed headers (our bug, no retry); **404 and 410 = delete the subscription**; 413 shrink payload; 429 honor `Retry-After`; 5xx retry. Mozilla autopush documents 404 as invalid URL and 410 as permanently unavailable, both "should be discarded" (https://autopush.readthedocs.io/en/latest/http.html, page marked obsolete).
- RFC 8291 Message Encryption for Web Push: https://datatracker.ietf.org/doc/html/rfc8291 . `Content-Encoding: aes128gcm`; a push service need not support more than 4096 octets of body; 4096 - 86 header - 1 padding - 16 tag leaves **3993 octets plaintext max**. Our rule: keep JSON payload <= 3000 bytes, in practice < 1 KB (title, body, url, tag).
- RFC 8292 VAPID: https://datatracker.ietf.org/doc/html/rfc8292 . `Authorization: vapid t=<JWT>,k=<base64url P-256 public key>`; JWT (ES256) claims `aud` (push service origin), `exp` (MUST NOT be more than 24 h ahead), `sub` (`mailto:` or `https:`, recommended).

### 3.2 web-push library
Source: https://github.com/web-push-libs/web-push (README fetched via the page summary).
- `webpush.generateVAPIDKeys()` -> `{ publicKey, privateKey }` URL-safe base64; generate once and reuse (store private key encrypted with `APP_KEY`).
- `webpush.setVapidDetails(subject, publicKey, privateKey)` - global; subject must be `https:` or `mailto:`; a localhost subject may be rejected by Apple with `403 BadJwtToken`. Prefer passing `vapidDetails` per request (supported per-call option) to avoid global state.
- `webpush.sendNotification(subscription, payload, options)` -> Promise; payload string or Buffer; subscription needs `endpoint`, `keys.p256dh`, `keys.auth`. Options: `TTL` (seconds, default 4 weeks), `urgency`, `topic` (<=32 URL-safe chars), `timeout` (socket timeout ms, not a total deadline), `headers`, `proxy`, `agent`, `contentEncoding` (`aes128gcm` default or `aesgcm`), `vapidDetails`.
- Resolved and rejected results expose `statusCode`, `headers`, `body`. Rejection class is `WebPushError`. Use `generateRequestDetails()` (returns `endpoint`, `method`, `headers`, `body` Buffer) if we want to send the request ourselves through our SSRF-safe client (see section 6) - recommended, because `sendNotification` makes its own `https` request.
- README examples are CommonJS; ESM default import works from `import webpush from 'web-push'` **[unverified]** - check in the first build.

### 3.3 Browser side
- `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`; key is base64 string or ArrayBuffer of the P-256 public key; Chrome/Edge reject if `userVisibleOnly` is not true; call from a user gesture; secure context (HTTPS) only; Baseline widely available since March 2023. (https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe)
- `Notification.requestPermission()` must also come from a direct user interaction (WebKit blog below). Send `subscription.toJSON()` (`endpoint`, `keys.p256dh`, `keys.auth`) to the server.
- Service worker events: `push` (call `event.waitUntil(self.registration.showNotification(title, {body, data:{url}, tag}))` - every push must show a notification because of `userVisibleOnly`), `notificationclick` (`event.notification.close()`, then `clients.openWindow(url)` or focus), `pushsubscriptionchange` (fires when the browser refreshes/revokes the subscription; re-subscribe with `event.oldSubscription.options` and POST old and new to the server; "Limited availability", not Baseline, so also re-check `getSubscription()` on every page load and compare `endpoint` with the server record). (https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/pushsubscriptionchange_event)
- iOS/iPadOS: Web Push only from 16.4 and only for Home Screen web apps; manifest `display` must be `standalone` or `fullscreen` (else saved as bookmark); permission prompt only on direct user interaction; no Apple Developer membership needed; allow `*.push.apple.com`. (https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) UI must detect `'PushManager' in window` and, on iOS in a normal tab, show "Add to Home Screen first".

### 3.4 SvelteKit 3.x service worker (installed latest: 3.5.3)
- `$service-worker` was **removed**; replacements: `version` from `$app/env`; `assets`, `immutable`, `prerendered` from `$app/manifest`; `resolved` from `$app/paths` (service workers may import `$app/paths` for `asset()`/`resolve()`); new `$app/service-worker` exports `self` typed as `ServiceWorkerGlobalScope`. (https://svelte.dev/docs/kit/migrating-to-sveltekit-3 , https://svelte.dev/docs/kit/service-workers)
- File: `src/service-worker/index.ts` (bundled, auto-registered); `src/service-worker.ts|js` also works. Type setup: exclude `src/service-worker` in root `tsconfig.json` and add `src/service-worker/tsconfig.json` with `{ "extends": "$app/tsconfig/service-worker" }`.
- Auto-registration: the injected script registers `./service-worker.js` on window `load` with `{ type: 'module' }` (module worker); built for production only, not in dev; can be disabled with the Vite `serviceWorker` option. Manual registration (when we want to control timing/scope): disable auto-register, then in root `+layout.svelte` inside `onMount`: `navigator.serviceWorker.register('/service-worker.js', { type: 'module' })` after checking `'serviceWorker' in navigator`; use `const reg = await navigator.serviceWorker.ready` before `pushManager.subscribe`. The docs show `await registration?.update()` in the root layout for update checks. Worker `type: 'module'` means no `importScripts`; use ES imports.
- Our decision hook: the same worker file hosts `push`, `notificationclick`, `pushsubscriptionchange` handlers (no caching needed for a panel).

### 3.5 Push service hosts (for the SSRF allowlist)
| Browser | Endpoint host pattern | Source / confidence |
|---|---|---|
| Chrome/Chromium (FCM) | `fcm.googleapis.com` | **[unverified]** no official page read states it; widely observed; confirm with real subscription |
| Firefox | `updates.push.services.mozilla.com`; also `push.services.mozilla.com`, `updates-push.services.mozaws.net` appear in docs | https://autopush.readthedocs.io/en/latest/http.html says the endpoint is opaque and the provider may change any portion; do not hardcode beyond suffix |
| Safari / iOS | `web.push.apple.com` (Apple says allow `*.push.apple.com`) | https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ |
| Edge | `*.notify.windows.com` (observed `https://*.notify.windows.com/w/?token=*`) | WNS firewall doc lists `*.notify.windows.com` https://learn.microsoft.com/windows/uwp/design/shell/tiles-and-notifications/firewall-allowlist-config ; exact Edge format from Microsoft Q&A threads, **[unverified]** |

## 4. ntfy

Sources: https://docs.ntfy.sh/publish/ , https://docs.ntfy.sh/config/

- Publish: `POST` or `PUT` to `https://ntfy.sh/<topic>` (or self-hosted base URL); body = message text. Topic names: `[-_A-Za-z0-9]`, up to 64 characters; no sign-up so on ntfy.sh the topic name acts as the password (use a long random topic).
- Headers (aliases in brackets): `Title` [X-Title, ti, t]; `Priority` [X-Priority, prio, p] 1 min, 2 low, 3 default, 4 high, 5 max/urgent; `Tags` comma separated [X-Tags, ta]; `Click` URL [X-Click]; `Markdown: yes|true|1` [md] (or `Content-Type: text/markdown`); `Actions` (max 3, `;`-separated); `Delay`/`At`/`In`; `Icon`; `Attach`. UTF-8 in headers is supported by ntfy but not every client library; if titles show `?`, use the JSON form.
- Auth: `Authorization: Bearer tk_...` (access token, created via `ntfy token` or the web app) or Basic (`Authorization: Basic base64(user:pass)`). Self-hosted default `auth-default-access` is read-write; docs recommend deny-all for private instances.
- JSON publish: POST to the **root URL** (`https://ntfy.sh/`, not the topic URL) with `{ "topic": "...", "message": "...", "title": "...", "tags": ["warning"], "priority": 4, "click": "https://...", "actions": [...], "markdown": true }`; `topic` is the only required field. Use this form because it avoids header encoding problems.
- Response: a message JSON object with `id`, `time`, `event` ("message"), `topic`, `message` ... (shape shown at https://docs.ntfy.sh/publish/ ; exact publish-response fields **[unverified]**). Treat HTTP 200 as success.
- Limits: message up to 4096 bytes (longer becomes an attachment, so truncate); title 1 KB and tags 512 bytes combined, exceeding gives HTTP 400; request bucket 60 burst then 1 per 5 s per visitor (IPv6 /64 grouped); on ntfy.sh the daily message limit is 250, attachments 2 MB. Excess requests return an error status (429 expected **[unverified]**); repeated abuse may IP-ban. 
- Implication: ntfy.sh public is limited to ~250 messages/day, so apply per-channel rate limit and digesting.

## 5. Generic webhook

Convention source: GitHub https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries : header `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body keyed by the secret>`; verify over unmodified raw bytes; compare with a constant-time function (`crypto.timingSafeEqual`), never `==`.

Recommended ATC contract (our design, not an external standard):
- `POST <url>`, `Content-Type: application/json; charset=utf-8`, `User-Agent: ATC-Server/<version>`.
- Headers: `X-ATC-Event` (e.g. `alert.firing`, `alert.resolved`, `test`), `X-ATC-Delivery` (UUID, stable across retries = idempotency key), `X-ATC-Timestamp` (unix seconds), `X-ATC-Signature-256: sha256=<hex>`; signature input is `${timestamp}.${rawBody}` or just rawBody (decide once; GitHub signs the body only; including the timestamp lets receivers reject replays).
- Body: `{ id, event, status:'firing'|'resolved', fingerprint, severity, host, rule, summary, value, startedAt, resolvedAt, url }`.
- Timeouts: 10 s total via `AbortSignal.timeout(10_000)`; response body capped (read at most 64 KB, then discard). 2xx = delivered; 410 = receiver unsubscribed, disable the channel and notify the admin; 4xx other than 408/429 = permanent failure, no retry; 408, 429 (honor `Retry-After`), 5xx, network error = retry.
- Backoff: exponential with jitter. AWS Architecture Blog "Exponential Backoff and Jitter" names the "Full Jitter" algorithm (sleep = random(0, min(cap, base * 2^attempt))) and compares it with Equal and Decorrelated jitter: https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/ (formula text not retrievable in my fetch; the page confirms the three variants). Our schedule is in section 8.

## 6. SSRF protection for server-side fetch

Facts read:
- Fetch spec `redirect` modes: `follow` (default), `error` (network error on redirect), `manual` (opaque-redirect in browsers). Redirect statuses 301, 302, 303, 307, 308. (https://fetch.spec.whatwg.org/#concept-request-redirect-mode ; MDN notes that outside browsers, e.g. undici, `manual` may expose the real 3xx status and `Location` header: https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch). undici's fetch docs list `redirect: 'error' | 'follow' | 'manual'` and `signal` (https://github.com/nodejs/undici/blob/main/docs/docs/api/Fetch.md). Verify in a unit test that `manual` returns the 3xx with `Location` on Node 26.
- `AbortSignal.timeout(ms)` aborts with a `TimeoutError` DOMException; catch `error.name === 'TimeoutError'` (MDN Using Fetch).
- `dns.lookup(host, { all: true, order })` returns `[{address, family}]`; it uses `getaddrinfo` (honors `/etc/hosts`), and runs on the libuv threadpool. (https://nodejs.org/docs/latest/api/dns.html)
- `net.BlockList`: `addAddress`, `addRange`, `addSubnet(net, prefix, 'ipv4'|'ipv6')`, `check(address, type)`; IPv4-mapped IPv6 such as `::ffff:7b7b:7b7b` is matched against IPv4 rules. (https://nodejs.org/docs/latest/api/net.html)
- undici supports a custom DNS hook: `new Client/Agent(origin, { connect: { lookup(hostname, options, callback) {...} } })`. (https://github.com/nodejs/undici/blob/main/docs/docs/api/Client.md)

Blocked ranges (all "Globally Reachable: False" or special per IANA):

| IPv4 | Name | RFC |
|---|---|---|
| 0.0.0.0/8 | this network | 791 |
| 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 | private | 1918 |
| 100.64.0.0/10 | shared address space (CGNAT) | 6598 |
| 127.0.0.0/8 | loopback | 1122 |
| 169.254.0.0/16 | link-local (incl. cloud metadata 169.254.169.254) | 3927 |
| 192.0.0.0/24 | IETF protocol assignments | 6890 |
| 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 | documentation | 5737 |
| 192.88.99.0/24 | deprecated 6to4 relay | 7526 |
| 198.18.0.0/15 | benchmarking | 2544 |
| 240.0.0.0/4, 255.255.255.255/32 | reserved, broadcast | 1112, 919/8190 |
(source https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml; 224.0.0.0/4 multicast also block - not in the registry rows read, **[unverified]** there)

| IPv6 | Name | RFC |
|---|---|---|
| ::1/128, ::/128 | loopback, unspecified | 4291 |
| ::ffff:0:0/96 | IPv4-mapped (unwrap and re-check as IPv4) | 4291 |
| 64:ff9b::/96 | NAT64 (globally reachable; unwrap and check embedded IPv4) | 6052 |
| 64:ff9b:1::/48 | local-use NAT64 | 8215 |
| 100::/64 | discard-only | 6666 |
| 2001::/23 (covers 2001::/32 Teredo, 2001:2::/48) | IETF protocol assignments | 2928, 4380, 5180 |
| 2001:db8::/32, 3fff::/20 | documentation | 3849, 9637 |
| 2002::/16 | 6to4 (unwrap embedded IPv4) | 3056 |
| fc00::/7 | unique local | 4193 |
| fe80::/10 | link-local | 4291 |
| 5f00::/16, 100:0:0:1::/64 | SRv6 SIDs, dummy prefix | 9602, 9780 |
(source https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml ; ff00::/8 multicast also block, **[unverified]** in rows read)

Algorithm (our design):
1. Parse URL with `new URL`; require `https:` (allow `http:` only for self-hosted ntfy/webhook if the admin opts in), no userinfo, port 443 unless allowed; reject hostnames that are IP literals unless they pass the range check.
2. Resolve with `dns.lookup(host, { all: true })`; reject if ANY address is in the blocklist; reject on empty result.
3. Prevent DNS rebinding: do not resolve twice. Pass a `connect.lookup` to an undici `Agent` that returns only the pre-validated address (or re-checks inside the lookup callback), so the socket connects to exactly what was checked while TLS SNI/Host still use the hostname.
4. `redirect: 'manual'`; on 301/302/303/307/308 either fail (default for webhooks, ntfy, push) or re-run steps 1-3 on `Location` with a hop limit of 3.
5. `signal: AbortSignal.timeout(10_000)`, response size cap, no cookies, no credentials forwarded on redirect (undici's redirect interceptor strips configured headers cross-origin, https://github.com/nodejs/undici/blob/main/docs/docs/api/Dispatcher.md).
6. Caveat **[unverified]**: a custom `dispatcher` passed to Node's built-in `fetch` must come from a compatible undici; install the `undici` package and call its own `fetch`, or use `node:https` with a `lookup` option.

## 7. Alert design conventions

Source: https://prometheus.io/docs/alerting/latest/configuration/ , https://prometheus.io/docs/alerting/latest/alertmanager/

- Grouping merges similar alerts into one notification; inhibition mutes alerts while a more important one is firing (`equal` labels must match); silences mute for a period.
- Route timers: `group_wait` default 30s (wait before first notification of a new group), `group_interval` default 5m (send again if alerts fired or resolved since the last one), `repeat_interval` default 4h (resend if nothing changed; should be a multiple of `group_interval`, rounded up otherwise).
- `send_resolved` is per receiver: true by default for webhook, Telegram, Pushover, PagerDuty and others; false by default for Email, Slack. (Source above.) Model: identify each alert by a stable fingerprint (rule id + host + labels); pair `firing` with `resolved` by that id; resolved messages quote the original start time and duration.
- ATC mapping: event identity = `fingerprint`; state machine pending -> firing -> resolved; flap suppression = `for` duration before firing plus resolve hysteresis (condition must be clear for N checks) and a minimum interval between re-notifications; digest = batch non-critical events over a window (our equivalent of `group_interval`).

## 8. Decisions for ATC Server

**Pin** (exact versions in `package.json`, no caret): `nodemailer@10.6.7`, `web-push@4.0.0`, `undici@8.14.1` (SSRF-safe client and its own `fetch`), `@types/nodemailer`, `@types/web-push`. Re-check `npm view` at implementation time.

**Channel config** (secrets encrypted with `APP_KEY`, write-only in the UI, shown as "set / not set"):

| Channel | Fields | Secrets |
|---|---|---|
| Email | host, port, secure (implicit TLS), requireTLS, user, pass, from, to[] | pass |
| Telegram | botToken, chatId, disableNotification, messageThreadId? | botToken |
| Web Push | VAPID subject (mailto/https), VAPID public key, VAPID private key; per-user subscriptions (endpoint, p256dh, auth, userAgent, createdAt) | VAPID private key, p256dh/auth |
| ntfy | baseUrl (default https://ntfy.sh), topic, priority map, authToken or user+pass | topic (treat as secret on ntfy.sh), token, password |
| Webhook | url, signing secret, extra headers | secret, header values |
Each channel also has: enabled, minSeverity, test button (sends `test` event), last success/last error, consecutive failure count.

**Outbox**: table with id, channel, fingerprint, event, payload JSON, deliveryId (UUID), attempt, nextAttemptAt, status (pending|sent|failed|dead). Retry schedule on transient errors: 1 min, 5 min, 15 min, 1 h, 6 h, then `dead` and an in-panel notice; each wait multiplied by random jitter (Full Jitter style, 0.5-1.0 of nominal). `Retry-After` / Telegram `retry_after` overrides the next delay if larger. Permanent errors (EAUTH, SMTP 5xx, HTTP 400/401/403/404 for ntfy/webhook, Telegram 400/401/403) go straight to `dead` and mark the channel "needs attention". Telegram per-chat send gap >= 1.1 s, global <= 25/s. After 10 consecutive failed deliveries, auto-disable the channel (optional).

**Repeat interval defaults** (per rule, editable): critical 1 h, warning 4 h (Alertmanager default), info never repeats; resolved is sent once per channel (Email too, unlike Alertmanager's default, because our users expect it); `for` 2 min before firing; resolve hysteresis 2 consecutive clear checks; digest window 15 min for info/warning on ntfy.sh and email, critical is never digested.

**SSRF policy**:
- Browser push endpoints: strict allowlist by host suffix (https only, port 443, no redirects): `fcm.googleapis.com`, `.push.services.mozilla.com`, `.push.apple.com`, `.notify.windows.com`; make the list a config constant. Validate when the subscription is stored and again at send; also run the IP blocklist (defence in depth). Reject and store nothing for other hosts. Delete subscriptions on 404/410.
- User webhooks, self-hosted ntfy, SMTP host: no host allowlist (admin-chosen), but mandatory blocklist from section 6, DNS pinning, no redirects, 10 s timeout, 64 KB response cap. Provide an explicit admin setting "allow private/LAN targets" (default off) because many homelab ntfy servers live on RFC 1918 addresses; log every use. SMTP connects via nodemailer's own socket, so run the same lookup/blocklist check before `createTransport` and pass the resolved IP as `host` with `tls.servername` set to the hostname.
- api.telegram.org and ntfy.sh are fixed hosts (still subject to the blocklist).
