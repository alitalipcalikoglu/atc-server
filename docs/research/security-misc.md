# Security: ufw, fail2ban, TOTP, argon2

Checked 2026-12-14. Package versions come from Launchpad (`getPublishedSources`) and packages.ubuntu.com, npm versions from registry.npmjs.org.

## ufw

Versions: jammy `0.36.1-4ubuntu0.1`, noble `0.36.2-6` (https://launchpad.net/ubuntu/+source/ufw). Reference: `man ufw` (https://manpages.ubuntu.com/manpages/noble/man8/ufw.8.html).

### Commands

The agent calls these through `execFile('ufw', [...])` with no shell:

```
ufw status verbose | ufw status numbered
ufw default deny incoming ; ufw default allow outgoing
ufw allow 22/tcp comment 'ssh'           # comment '' removes, a new comment updates
ufw limit 22/tcp                          # denies an IP after 6+ connections in 30 s
ufw allow proto tcp from 203.0.113.4 to any port 443 comment 'x'
ufw insert 1 deny from 198.51.100.0/24
ufw prepend deny from 198.51.100.7        # puts the rule at the top (needed for IPv6 ordering)
ufw --force delete 3                      # by number, no prompt
ufw delete allow 80/tcp                   # by rule spec
ufw --force enable | ufw disable | ufw reload | ufw --force reset
ufw --dry-run <anything>                  # shows the iptables changes, applies nothing
ufw app list | ufw app info OpenSSH       # profiles live in /etc/ufw/applications.d/
ufw show added                            # the added rules as CLI commands, even when inactive
```

- `delete NUM` and `reset` ask for confirmation. Pass `--force`, or the agent hangs waiting on stdin. Also give the child stdin `'ignore'`.
- Up to 15 ports in one multiport rule (`80,443,8080:8090`). A multiport rule needs `proto`.

### `status numbered` parsing

- The output has no JSON mode. Each line looks like `[ 1] 22/tcp   ALLOW IN   Anywhere   # ssh`.
- IPv6 copies are separate numbered lines with ` (v6)` after the port and the source. Deleting one number deletes only that family.
- Numbers shift after every delete. Re-read the list before each delete, or delete by rule spec (that removes both v4 and v6).
- Safer machine source: `ufw show added`, which emits CLI-form rules. The raw stores are `/etc/ufw/user.rules` and `user6.rules` (only read them). Keep the panel's own rule model and use the rule `comment` as an ID tag (e.g. `atc:<id>`) to match rules back.
- IPv6: `IPV6=yes` in `/etc/default/ufw` is the Ubuntu default. `insert NUM` cannot place a v6 rule among the v4 numbers, so use `prepend` for "deny first" rules.

### Gotchas

- **Lockout:** `ufw enable` flushes the chains and can drop the current SSH session. Always add the SSH allow (on the real sshd port) before `enable` ("REMOTE MANAGEMENT" in the man page). The installer should detect the port from `sshd -T`.
- **Docker bypasses ufw.** "traffic to and from that container gets diverted before it goes through the ufw firewall settings", because published ports are handled in the `nat` table (https://docs.docker.com/engine/network/packet-filtering-firewalls/). For the DB containers this means:
  - publish only on `127.0.0.1:` (or not at all; use a Docker network);
  - the UI must not suggest that ufw protects published container ports;
  - this affects plan phases 8, 9 and 10.

## fail2ban (sshd)

Versions: jammy `0.11.2-6`, noble `1.0.2-3ubuntu0.1`. Upstream latest is 1.1.1 (2026-08-15) (https://github.com/fail2ban/fail2ban/blob/master/ChangeLog).

- The **noble** release `1.0.2-3` was broken on Python 3.12 (asynchat/asyncore removed). `1.0.2-3ubuntu0.1` in noble-updates fixes it (LP #2055114, https://launchpad.net/ubuntu/+source/fail2ban/1.0.2-3ubuntu0.1/+changelog). Install with updates enabled (`apt-get update` first).
- noble fail2ban **Depends** on `python3-systemd`; jammy only Recommends it (https://packages.ubuntu.com/noble/fail2ban, https://packages.ubuntu.com/jammy/fail2ban).
- Upstream 1.1.1 switched the Debian sshd backend to systemd (gh-3292). Older versions read `/var/log/auth.log` (`backend = auto`).
- Recommendation: write **`/etc/fail2ban/jail.d/atc.local`** and set the backend explicitly. Never edit `jail.conf`.
  ```ini
  [sshd]
  enabled  = true
  backend  = systemd        # sshd logs to the journal on both releases; on jammy make sure python3-systemd is installed
  port     = ssh            # or the real port
  maxretry = 5
  findtime = 10m
  bantime  = 1h
  # banaction = ufw         # optional: bans show up as ufw rules (action.d/ufw.conf); default is iptables-multiport / nftables
  ```
- Commands:
  - `fail2ban-client status` (jail list)
  - `fail2ban-client status sshd` (currently/total failed and banned, plus the banned IP list)
  - `fail2ban-client set sshd unbanip <ip>`
  - `fail2ban-client set sshd banip <ip>`
  - `fail2ban-client reload`
  - `fail2ban-client -t` (test the config)

  Output is text. Parse the `Banned IP list:` line.
- Consider a jail for the panel login too: a custom filter on the panel's journal lines (`journalmatch = _SYSTEMD_UNIT=atc-panel.service`). This is optional; the panel already has its own rate limit and lockout.

## TOTP libraries

| Lib | Version | Status |
|---|---|---|
| `otplib` | 13.6.0 (2026-10-31) | Maintained. **v13 (2026-01-10) is a full rewrite after 12.0.1 (2020)**. https://github.com/yeojz/otplib |
| `otpauth` | 9.6.0 (2026-11-02) | Maintained, single dependency `@noble/hashes`. https://github.com/hectorm/otpauth |

### otplib v13

Source: https://github.com/yeojz/otplib/tree/main/packages/otplib, docs https://otplib.yeojz.dev.

- The old `authenticator` export is **removed**. Use `generateSecret()`, `await generate({secret})`, `await verify({secret, token, epochTolerance: 30})` and `generateURI({issuer, label, secret})`.
- `verify` returns a `VerifyResult`: use `.valid`, not a boolean. Calls are async by default; `verifySync` needs a sync crypto plugin.
- Default crypto is `@noble/hashes` + `@scure/base`.
- The API lists `afterTimeStep` / `AfterTimeStepError` / `getTimeStepUsed` for replay protection. Store the last used time step per user and reject reuse.
- **Every v12-era tutorial (`authenticator.check`) is obsolete.**

### otpauth

- `new OTPAuth.TOTP({issuer, label, secret: OTPAuth.Secret.fromBase32(s)})`
- `totp.validate({token, window: 1})` returns a delta or `null`. Use the delta to compute the time step for replay protection.
- `totp.toString()` gives the otpauth:// URI.

Either library is fine. otpauth has fewer dependencies and a stable API. Pick one and also generate the QR server-side (e.g. the `qrcode` package) to keep CSP free of inline script.

## Password hashing: argon2 options

| Option | Version | arm64 | Notes |
|---|---|---|---|
| `argon2` (node-argon2) | 0.45.3 (2026-12-12) | Prebuilds **in the tarball** (`prebuilds/linux-arm64/argon2.armv8.glibc.node`, plus musl and x64), loaded via `node-gyp-build`. No download at install. | Reference C implementation. PHC-string `hash`/`verify`/`needsRehash`. https://github.com/ranisalt/node-argon2 |
| `argon2` 1.0.0-beta.1 (next tag, 2026-11-24) | | No native code | `engines: node >=24.7.0`, deps only `@phc/format`. A wrapper over **`node:crypto` argon2** |
| `@node-rs/argon2` | 2.2.2 (2026-10-06) | Per-platform `optionalDependencies` (`@node-rs/argon2-linux-arm64-gnu` etc.) | Rust (argon2 crate since #1188). https://github.com/napi-rs/node-rs |
| `node:crypto.argon2()` / `argon2Sync()` | Node ≥ 24.7.0 (built in) | Built in | Raw KDF: you produce the PHC string and do the constant-time compare yourself. https://github.com/nodejs/node/blob/main/doc/api/crypto.md#cryptoargon2algorithm-parameters-callback |

- **@node-rs/argon2 has an unreleased salt fix.** PR #1247 (merged 2026-11-19, https://github.com/napi-rs/node-rs/commit/23705cf95a54cc7153c42001bb555c07f7c2c22a) changes salt generation from `rand::random()` to the OS RNG. Before the fix, VM snapshot clones could produce identical salts. 2.2.2 predates it.
- `optionalDependencies` break when installing with `--no-optional`, or when a lockfile was made on another OS/arch with an old npm. Prebuilds inside the tarball (node-argon2) avoid that.
- **Recommendation:** the panel runs its own pinned Node runtime (plan). On Node 24.7+ or 26 LTS, use `node:crypto.argon2` (no native module) with a small PHC encoder (`@phc/format`) and `crypto.timingSafeEqual`, or `argon2@1.x` once it is stable. Otherwise use `argon2@0.45.x`.
- To verify: whether `node:crypto` argon2 depends on the bundled OpenSSL ≥ 3.2. Official nodejs.org binaries bundle it; a distro Node linked to Ubuntu 22.04's OpenSSL 3.0 may lack it.
- Parameters, OWASP argon2id minimums (https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html): `m=47104 (46 MiB), t=1, p=1` or `m=19456 (19 MiB), t=2, p=1`; equivalents down to `m=7168, t=5`. On the 3.8 GB test VM, 19–64 MiB per hash is fine with a single admin.
- node-argon2's defaults follow the Argon2 team's recommendation. Its README says there is no need to change them.
- Salt 16 bytes and tag 32 bytes. Store the PHC string (`$argon2id$v=19$m=...,t=...,p=...$salt$hash`) so parameters can be upgraded (`needsRehash`).
