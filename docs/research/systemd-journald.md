# systemd and journald (machine-readable control)

Checked 2026-12-14.

- Ubuntu 22.04 ships **systemd 249**.11 (249.11-0ubuntu3.23).
- Ubuntu 24.04 ships **systemd 255**.4 (255.4-1ubuntu8.19) ([Launchpad](https://launchpad.net/ubuntu/+source/systemd)).
- Everything below works on both unless noted.

## Listing units

### `systemctl list-units --output=json`: works on 249 and 255, but undocumented

- Both the [jammy](https://manpages.ubuntu.com/manpages/jammy/man1/systemctl.1.html) and [noble](https://manpages.ubuntu.com/manpages/noble/man1/systemctl.1.html) man pages (and [upstream latest](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html)) document `-o/--output=` **only for `status`** journal lines.
- The source contradicts the docs:
  - `output_table()` calls `table_print_json()` when `--output` is `json`/`json-pretty`/`json-short` ([v249 systemctl-util.c L831](https://github.com/systemd/systemd/blob/v249/src/systemctl/systemctl-util.c), same in [v255](https://github.com/systemd/systemd/blob/v255/src/systemctl/systemctl-util.c)).
  - `list-units`, `list-sockets`, `list-timers` and `list-unit-files` use it. 255 adds `list-automounts` and `list-paths`.
- Keys come from the table headers ([list-units.c](https://github.com/systemd/systemd/blob/v249/src/systemctl/systemctl-list-units.c)):
  - list-units: `unit`, `load`, `active`, `sub`, `description`. `job` is hidden when there are no jobs, so it may be absent.
  - list-unit-files: `unit_file` and `state`, plus `vendor_preset` on 249 but **`preset` on 255**. The header was renamed, and spaces are mangled to underscores.
- Treat this as a convenience with a fallback. Pin parsing in tests on both releases.

```
systemctl list-units --type=service --all --output=json --no-pager
systemctl list-unit-files --type=service --output=json --no-pager
```

### `systemctl show` (documented, stable)

```
systemctl show -p Id,Description,LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStartTimestamp,MemoryCurrent,CPUUsageNSec,NRestarts,FragmentPath foo.service bar.service
```

- Output is `KEY=VALUE` lines; multiple units are separated by a blank line.
- `--value` (since 246) drops the names. With several `-p`, values come in **systemd's property order, not the `-p` order**: `bus_message_print_all_properties` walks the GetAll reply ([v249 systemctl-show.c L1949](https://github.com/systemd/systemd/blob/v249/src/systemctl/systemctl-show.c)). So **parse KEY=VALUE; do not use `--value` with more than one property.**
- Missing units still print `LoadState=not-found` with exit 0.
- `MemoryCurrent=[not set]` appears when accounting is off.
- Timestamps are localized strings. Request `…TimestampMonotonic` or use `--timestamp=unix` for numbers ([man](https://manpages.ubuntu.com/manpages/jammy/man1/systemctl.1.html)).

### D-Bus (`org.freedesktop.systemd1`)

Source: [org.freedesktop.systemd1(5)](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.systemd1.html).

Methods on `/org/freedesktop/systemd1`, interface `org.freedesktop.systemd1.Manager`:

```
ListUnits(out a(ssssssouso))      # name, description, load, active, sub, following, unit_path, job_id, job_type, job_path
ListUnitsFiltered(in as states, out a(ssssssouso))
ListUnitsByPatterns(in as states, in as patterns, out a(ssssssouso))   # e.g. [], ["*.service"]
ListUnitsByNames(in as names, out ...)
ListUnitFiles / ListUnitFilesByPatterns(in as states, in as patterns, out a(ss))
GetUnitFileState(in s file, out s state)
StartUnit|StopUnit|RestartUnit|ReloadUnit|TryRestartUnit(in s name, in s mode, out o job)
EnableUnitFiles(in as files, in b runtime, in b force, out b carries_install_info, out a(sss) changes)
DisableUnitFiles(in as files, in b runtime, out a(sss) changes)
Reload()            # = daemon-reload. Needed after Enable/DisableUnitFiles (systemctl enable does it for you)
Subscribe() / Unsubscribe()
```

- `mode` is one of `replace`, `fail`, `isolate`, `ignore-dependencies`, `ignore-requirements`. Use **`replace`**, which is what `systemctl` uses.
- The start/stop call returns as soon as the **job is queued**. The result arrives in signal `JobRemoved(u id, o job, s unit, s result)`, with `result` one of done/canceled/timeout/failed/dependency/skipped.
- `systemctl start` blocks until the job finishes by default (`--no-block` to not wait). Through the CLI the agent gets this for free.
- Signals after `Subscribe()`:
  - `UnitNew`, `UnitRemoved`, `JobNew`, `JobRemoved`, `UnitFilesChanged` and `Reloading(b)`.
  - Unit state changes arrive as `org.freedesktop.DBus.Properties.PropertiesChanged` on `/org/freedesktop/systemd1/unit/<escaped>`.
  - Subscriptions are tracked per connection; there is no need to Unsubscribe.
- `ListUnits` returns **loaded units only**. Use `ListUnitFiles` for installed-but-unloaded ones (what `--all` plus `list-unit-files` show).

**busctl --json** has existed since systemd 240 ([NEWS](https://github.com/systemd/systemd/blob/main/NEWS)), so it is available on both releases:

```
busctl call --json=short org.freedesktop.systemd1 /org/freedesktop/systemd1 \
  org.freedesktop.systemd1.Manager ListUnitsByPatterns asas 0 1 '*.service'
# -> {"type":"a(ssssssouso)","data":[[["ssh.service","OpenBSD Secure Shell server","loaded","active","running","","/org/freedesktop/systemd1/unit/ssh_2eservice",0,"","/"],…]]}
busctl get-property --json=short org.freedesktop.systemd1 /org/freedesktop/systemd1/unit/ssh_2eservice org.freedesktop.systemd1.Unit ActiveState
```

- Object paths escape non-alphanumerics as `_XX` hex.
- `busctl monitor --json=short --match=...` can stream signals, but needs root (BecomeMonitor) and is noisy.

### Node D-Bus libraries

| Package | Latest | Status |
|---|---|---|
| `dbus-next` | 0.10.2 (2021-10-10) | No release for 5 years; repo last push 2024-06; ~50 open issues ([npm](https://registry.npmjs.org/dbus-next), [GitHub](https://github.com/dbusjs/node-dbus-next)) |
| `@jellybrick/dbus-next` | 0.11.4 (2026-09-27) | Community fork |
| `dbus-native` | 0.16.3 (2026-10-28) | Older API, maintained again |
| `@homebridge/dbus-native` | 0.7.9 (2026-08-15) | Homebridge fork |

**Recommendation:** no D-Bus library in phase 3.

- Use `execFile('systemctl', [...])` with `show -p` / `list-units --output=json` (with fallback), and `busctl --json=short` where structured data is needed. That is zero native deps and matches the "argv arrays, no shell" rule.
- For live state, poll `ListUnitsByPatterns` every 2–5 s only while a page is open.
- If push events become necessary later, evaluate `@jellybrick/dbus-next`.

## Control commands (agent allow-list)

```
systemctl start|stop|restart|reload|try-restart <unit>          # blocking; add --no-block for long ones and watch state
systemctl enable|disable [--now] <unit>                         # does daemon-reload implicitly
systemctl daemon-reload
systemctl is-active <unit>   # exit 0 = active; prints state
systemctl is-enabled <unit>  # enabled|disabled|static|masked|...
systemctl reset-failed <unit>
```

- Validate unit names against a regex (`^[A-Za-z0-9@._:-]+\.(service|timer|socket|target|path|mount)$`). Always pass `--` before names.
- Refuse to stop or disable protected units: `atc-agent`, `atc-panel`, `ssh`/`sshd`, `caddy` without confirmation, and `systemd-*`.
- Exit codes follow LSB. `is-active` returns 3 for inactive. That is a state, not an error.

## journalctl

Source: [jammy man](https://manpages.ubuntu.com/manpages/jammy/man1/journalctl.1.html), [JSON format spec](https://systemd.io/JOURNAL_EXPORT_FORMATS/).

```
journalctl -u nginx.service -o json --no-pager -n 200                    # last 200, oldest first
journalctl -u foo.service -o json --no-pager -n 100 --follow              # tail -f; one JSON object per line
journalctl -o json --no-pager --after-cursor "<cursor>" --follow          # resume after reconnect
journalctl -o json --output-fields=MESSAGE,PRIORITY,_SYSTEMD_UNIT,SYSLOG_IDENTIFIER,_PID -n 500
journalctl -o json -p warning..emerg --since "2026-12-14 00:00:00" --until "…" -r
journalctl -o json --cursor-file=/var/lib/atc/journal.cursor               # stateful incremental reads
```

- `-n` is implied (10) with `--follow`. `--no-tail` shows everything.
- `-r` reverses order. It cannot be combined meaningfully with `--follow`.
- `--output-fields` (since 236) always includes `__CURSOR`, `__REALTIME_TIMESTAMP`, `__MONOTONIC_TIMESTAMP` and `_BOOT_ID`. It reduces output size a lot.
- `-o json-seq` (RS-prefixed) and `-o json-sse` also exist. Plain `json` (NDJSON) is easiest to split by `\n`.
- The cursor format is private and opaque: store it, don't parse it.

### Fields

| Field | Meaning |
|---|---|
| `__CURSOR` | opaque position string; use with `--after-cursor` |
| `__REALTIME_TIMESTAMP` | **string** of µs since epoch, e.g. `"1765700000123456"`. `Number()` loses nothing until about 2255, but BigInt is the clean option |
| `__MONOTONIC_TIMESTAMP`, `_BOOT_ID`, `__SEQNUM`, `__SEQNUM_ID` | metadata |
| `MESSAGE` | the log line |
| `PRIORITY` | `"0"`..`"7"` as a **string** (0 emerg … 3 err, 4 warning, 6 info, 7 debug) |
| `_SYSTEMD_UNIT` | trusted unit name |
| `SYSLOG_IDENTIFIER` | program tag (untrusted) |
| `_PID`, `_UID`, `_COMM`, `_EXE`, `_HOSTNAME`, `_TRANSPORT` | trusted (underscore-prefixed fields are set by journald) |

Gotchas from the [JSON format spec](https://systemd.io/JOURNAL_EXPORT_FORMATS/):

- **Values that contain non-printable or non-UTF-8 bytes are emitted as an array of byte numbers.** ANSI colour codes (ESC = 0x1b) from npm/pm2/Node apps trigger this, so `MESSAGE` can be `[27,91,51,50,109,…]`. Decode with `Buffer.from(arr).toString('utf8')`, then strip ANSI or render it.
- A field that appears multiple times in one entry becomes a **JSON array of values**.
- Fields over 4096 bytes are emitted as **`null`** unless `--all`/`-a` is given. Use `-a` for the viewer.
- All values are strings, including numbers.

Other operational notes:

- **Access:** root reads everything. A non-root user needs group `systemd-journal` or `adm`. Because the agent streams logs, the panel user needs neither.
- **Process handling:** spawn with `execFile`/`spawn` (no shell). Kill the child when the WebSocket/SSE client goes away, and cap concurrent followers per client. Each `--follow` keeps inotify watches and fds open.
- `-u foo.service` also matches messages *about* the unit from PID 1 (start/stop lines). That is desired.
- Journal size: `journalctl --disk-usage`, `--vacuum-size=`. Persistent storage is on by default in Ubuntu (`/var/log/journal`).
