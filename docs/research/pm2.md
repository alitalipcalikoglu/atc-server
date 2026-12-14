# pm2 (hosted Node apps)

Checked 2026-12-14. pm2 runs only the hosted user apps; the panel and agent are systemd services (see `CLAUDE.md`).

## Version

- Latest: **pm2 7.1.4** (2026-12-04), `engines.node >=18` ([npm](https://registry.npmjs.org/pm2), [releases](https://github.com/Unitech/pm2/releases)).
- **7.0.0** (2026-05-02) changes ([CHANGELOG](https://github.com/Unitech/pm2/blob/master/CHANGELOG.md)):
  - Breaking: Node >= 18 required.
  - Internalised axon/axon-rpc/io-agent etc. (fewer deps).
  - Rewrote TreeKill.
  - Fixed command injection and prototype pollution.
  - Added Bun support and OpenTelemetry deps.
- **6.x** ended at 6.0.14. No API break is listed between 6 and 7 apart from the Node floor.
- Changes since 7.0 that matter to us:
  - 7.0.1: an interpreter path containing "bun" (e.g. `/home/ubuntu/...`) was mis-detected as Bun. Fixed.
  - 7.0.4: `start`/`restart` RPC hung forever when a cluster worker died before `online`. Fixed.
  - 7.0.4: `.ts` apps are run with native type stripping.
  - 7.1.0: shell env vars named like pm2 options (`name`, `port`, `instances`, …) no longer override the app config or reach fork-mode apps. Declare them in `env`.
  - 7.1.0: in cluster mode with `uid`/`gid`, log files are now chowned to the app user. This fixed an EACCES crash loop.
  - 7.1.1: `connect()` right after `disconnect()` crashed. Fixed.
  - 7.1.1: an fd leak per restart in the daemon. Fixed.
  - **7.1.2 (breaking):** `filter_env: true` works again. Apps then inherit only PATH, HOME, USER, locales and a few OS vars. Apps started before keep their old env until `pm2 delete` + start.
  - 7.1.2: `pm2 update` under a `pm2 startup` unit no longer gets killed by `ExecStop=pm2 kill` ([#5000](https://github.com/Unitech/pm2/issues/5000)).
  - 7.1.2: `disconnect()` no longer calls back twice.
  - 7.1.3: TAR module path/shell injection fixes (GHSA-wg6h-79r6-hmj7, GHSA-47x5-53jc-g6m5).
  - 7.1.4: `ws` security bump.
  - So: **pin >= 7.1.4**.

## Programmatic API

Signatures are from [`types/index.d.ts`](https://github.com/Unitech/pm2/blob/master/types/index.d.ts). Docs: [pm2-api](https://pm2.keymetrics.io/docs/usage/pm2-api/). The API is callback-style; wrap it in promises with timeouts.

```ts
import pm2 from 'pm2';                  // default instance; PM2_HOME read at require time
const api = new pm2.custom({ pm2_home: '/root/.pm2' }); // explicit home (index.js exports .custom = API class)

connect(errback): void
connect(noDaemonMode: boolean, errback): void   // noDaemonMode=true => in-process pm2 that dies with the script (do NOT use)
disconnect(errback?): void                      // alias close(); daemon + apps keep running
start(options: StartOptions, cb: (err, proc) => void)
start(script: string, options: StartOptions, cb)
start(jsonConfigFile: string, cb)               // ecosystem file
stop(process: string|number, cb)
restart(process: string|number, [options: { updateEnv?: boolean }], cb)
reload(process: string|number, [options: { updateEnv?: boolean }], cb)   // zero-downtime only in cluster mode
delete(process, cb)
describe(process: string|number, cb: (err, ProcessDescription[]) => void)
list(cb: (err, ProcessDescription[]) => void)
dump(cb)                                        // = `pm2 save` -> $PM2_HOME/dump.pm2
flush(process, cb); reloadLogs(cb)
launchBus(cb: (err, bus) => void)
sendSignalToProcessName(signal, process, cb)
sendDataToProcessId(proc_id, { id, type: 'process:msg', topic, data }, cb)
killDaemon(cb)
```

- `ProcessDescription` has `name`, `pid`, `pm_id`, `monit: { memory /*bytes*/, cpu /*%*/ }` and `pm2_env`. `pm2_env` includes `status`, `pm_uptime`, `restart_time`, `unstable_restarts`, `pm_out_log_path`, `pm_err_log_path`, `exec_interpreter`, `pm_exec_path` and `pm_cwd`.
- Status values: `online | stopping | stopped | launching | waiting restart | errored | one-launch-status` ([docs](https://pm2.keymetrics.io/docs/usage/pm2-api/)).
- StartOptions we need: `name`, `script`, `cwd`, `args`, `interpreter`, `interpreter_args`, `node_args`, `exec_mode`, `instances`, `env`, `namespace`, `out_file`, `error_file`, `merge_logs`, `kill_timeout`, `wait_ready`, `listen_timeout`, `max_memory_restart`, `autorestart`, `filter_env`, `uid` and `gid`.
- **Types gap:** `uid`/`gid`/`user` are **not declared in `StartOptions`** in `index.d.ts`, although the code honours them ([lib/API.js](https://github.com/Unitech/pm2/blob/master/lib/API.js) L1014, [lib/Common.js](https://github.com/Unitech/pm2/blob/master/lib/Common.js) L778+). Augment the type locally.

### Bus events (`launchBus`)

- `process:event` carries `{ event: 'start'|'online'|'exit'|'restart'|'restart overlimit'|…, manually: boolean, process: {...pm2_env} }`. Use `manually` to suppress "crashed" alerts for restarts the panel started.
- `log:out` and `log:err` carry `{ process: { name, pm_id, … }, data: string, at }`. One chunk is roughly one line.
- `log:PM2` is a daemon log line.
- `pm2:kill` fires when the daemon is going away. Reconnect after it.
- `process:msg` carries app `process.send({ type: 'process:msg', data })`.

## `uid` / `gid` (apps as their own unix users)

Source: [lib/Common.js](https://github.com/Unitech/pm2/blob/master/lib/Common.js) L778-831, [lib/God/ForkMode.js](https://github.com/Unitech/pm2/blob/master/lib/God/ForkMode.js) L108.

- Options are `uid` (or `user`) and `gid`. They accept a **name or a numeric id**: [`passwd.js`](https://github.com/Unitech/pm2/blob/master/lib/tools/passwd.js) maps both keys from `/etc/passwd`.
- The **client process must be root** (`process.getuid() !== 0` returns the error "To use UID and GID please run PM2 as root"). The daemon must also be root to `spawn` with another uid. So the agent (root) talks to a root daemon.
- pm2 sets `env.HOME` to the user's home and `gid` to the user's primary group unless `gid` is given. The child is spawned with `child_process.spawn({ uid, gid })`.
- **Gotcha:** supplementary groups from `/etc/group` are **lost**. The process gets only uid plus the primary gid ([#5315](https://github.com/Unitech/pm2/issues/5315), open). Do not rely on extra groups; use the primary group or ACLs for shared files.
- **Gotcha:** default log files live in `$PM2_HOME/logs` (root-owned). Set `out_file`/`error_file` explicitly, e.g. `/srv/apps/<slug>/logs/`. The root daemon writes them; 7.1.0 chowns them in cluster mode.
- The `interpreter` binary and every path of the app must be readable/executable by the app user. Example: a per-app Node under `/opt/atc-server/runtimes/...` must be world-executable or group-readable.
- **Alternative: one pm2 daemon per user** (`PM2_HOME=/home/<app>/.pm2`, started as that user). It isolates better, but means N daemons, N startup units, and the agent connecting to each home via `new pm2.custom({ pm2_home })` while running as root. The pm2 sockets in that home would then be created by root unless the agent drops privileges. Recommendation: **single root daemon + `uid`/`gid`**, as planned. Revisit if isolation becomes a requirement.

## `pm2 startup` (systemd, root)

Source: [lib/API/Startup.js](https://github.com/Unitech/pm2/blob/master/lib/API/Startup.js), [systemd.tpl](https://github.com/Unitech/pm2/blob/master/lib/templates/init-scripts/systemd.tpl).

```
pm2 startup systemd -u root --hp /root [--service-name pm2-root]   # writes /etc/systemd/system/pm2-root.service, systemctl enable
pm2 save                                                              # dump.pm2, resurrected at boot
pm2 unstartup systemd
```

- Template: `Type=forking`, `User=%USER%`, `Environment=PATH=<node dir>:…`, `Environment=PM2_HOME=<hp>/.pm2`, `PIDFile=<PM2_HOME>/pm2.pid`, `Restart=on-failure`, `ExecStart=pm2 resurrect`, `ExecReload=pm2 reload all`, `ExecStop=pm2 kill`.
- `PM2_HOME` is `path.resolve(--hp, '.pm2')`, so a custom home must end in `.pm2`.
- The PATH baked in is the Node used to run `pm2 startup`. Run it with the isolated runtime (`/opt/atc-server/.runtime/bin/node .../pm2 startup ...`) so the unit does not depend on the system Node.
- The installer can write this unit itself instead of calling `pm2 startup`. That is simpler to template and audit.

## pm2-logrotate

- Latest is 3.0.1 (2026-11-04). Install with **`pm2 install pm2-logrotate`** (not npm). It runs as a pm2 module inside the same daemon ([README](https://github.com/keymetrics/pm2-logrotate)).
- Keys (`pm2 set pm2-logrotate:<key> <value>`):
  - `max_size`: default `10M`.
  - `retain`: default `30`.
  - `compress`: default `false`.
  - `dateFormat`: default `YYYY-MM-DD_HH-mm-ss`.
  - `rotateModule`: default `true`.
  - `workerInterval`: seconds, default `30`.
  - `rotateInterval`: cron, default `0 0 * * *`.
  - `TZ`.
- It only rotates files pm2 knows (`pm_out_log_path` / `pm_err_log_path`). With custom paths it still works.
- Alternative: system `logrotate` with `copytruncate`, or `pm2 reloadLogs` in `postrotate`. That avoids a pm2 module, a network install and `pm2 install` running npm as root.

## Known hangs / failure modes

| Problem | Source | Mitigation |
|---|---|---|
| `connect()` **spawns a daemon if none answers**. Called from the agent, the daemon would land in the agent's systemd cgroup and die (with all apps) on agent restart. | [pm2-api docs](https://pm2.keymetrics.io/docs/usage/pm2-api/), [lib/Client.js](https://github.com/Unitech/pm2/blob/master/lib/Client.js) | Agent checks `systemctl is-active pm2-root` (or the `$PM2_HOME/rpc.sock`/`pm2.pid`) **before** connect. Never let the agent be the daemon's parent. Start the daemon only via the unit. |
| RPC calls have no global timeout. Historic hangs: start with worker dying before online (fixed 7.0.4); `pm2 update` from scripts ([#5000](https://github.com/Unitech/pm2/issues/5000)); ENOTCONN / fork-bomb style hangs ([#5539](https://github.com/Unitech/pm2/issues/5539), open). | issues | Wrap every call in a timeout (plan already says so). On timeout, disconnect and reconnect. |
| **Daemon/library version mismatch**: CLI prints "In-memory PM2 is out-of-date, do: pm2 update". The programmatic API does not auto-update. | [#3825](https://github.com/Unitech/pm2/issues/3825) | Ship one pinned pm2 under `/opt/atc-server`, used by both the unit and the agent's `require`. After upgrading, run `pm2 update` (save → kill → resurrect). |
| **Bus subscriber that stops reading** makes the God daemon's heap grow until OOM. Apps survive as orphans, then `resurrect` doubles them. | [PR #6157](https://github.com/Unitech/pm2/pull/6157) (open, adds `PM2_PUB_MAX_PENDING_BYTES`) | Always drain bus events in the agent, even with no UI subscriber. Do not pause the socket; drop on the panel side instead. |
| Bus is not re-established when the daemon restarts (`pm2 update`, kill). | plan.md lessons | Listen for `pm2:kill` and socket close. Re-`launchBus` with backoff. |
| "Process list not in sync with saved list" at boot. | [#4556](https://github.com/Unitech/pm2/issues/4556) | Call `pm2.dump()` after every start/delete the panel does. |
| `connect()` right after `disconnect()` crashed (`reading 'sock'`). | fixed 7.1.1 ([#6002](https://github.com/Unitech/pm2/issues/6002)) | Keep one long-lived connection. |
