# Docker (research, 2026-12-14)

## Versions

- Engine **29.10.2** (2026-12-10), API **1.57** (min API **1.40**). Compose plugin **v5.8.1** (2026-11-27). Sources: https://api.github.com/repos/moby/moby/releases (tags now `docker-vX`, `api/vX`, `client/vX`), https://api.github.com/repos/docker/compose/releases, version matrix at https://docs.docker.com/reference/api/engine/
- Ubuntu supported by Docker's repo: 22.04 jammy, 24.04 noble (also 26.04); arches amd64, arm64, armhf, s390x, ppc64el (https://docs.docker.com/engine/install/ubuntu/).
- Do not use Ubuntu's `docker.io` package; the install guide removes it (and `docker-compose`, `docker-compose-v2`, `podman-docker`, `containerd`, `runc`) first.

## Install (official apt repo)

Verbatim from https://docs.docker.com/engine/install/ubuntu/ (the repo file is now **deb822 `.sources`**, not `.list`):

```sh
sudo apt remove $(dpkg --get-selections docker.io docker-compose docker-compose-v2 docker-doc docker-buildx podman-docker containerd runc | cut -f1)
sudo apt update
sudo apt install ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Docker is optional in ATC (phase 8); install it on demand from the panel as an agent job, not in `install.sh`.

### Engine 29 changes worth knowing (https://docs.docker.com/engine/release-notes/29/)
- containerd image store is the default on fresh installs.
- containerd 2.1.5: default container `nofile` ulimit dropped from 1048576 to **1024**. Raise per container (`HostConfig.Ulimits`) or via `default-ulimits` in `daemon.json` if databases complain.
- 29.0-29.2 required API >= 1.44; **29.3 lowered the minimum back to 1.40**. cgroup v1 deprecated (22.04/24.04 use cgroup v2 by default, fine).
- API >= 1.52 omits empty fields and drops `status`, `id`, `from` from `/events` (use `Action`, `Actor.ID`, `Actor.Attributes`).
- 29.10: the spec is now OpenAPI 3.2; Swagger 2.0 copy exists only up to v1.57.

## Engine API over `/var/run/docker.sock`

Spec: https://raw.githubusercontent.com/moby/moby/api/v1.57.1/api/swagger.yaml (also https://docs.docker.com/reference/api/engine/version/v1.57/).

- Socket is `root:docker 0660`. **Access to it = root on the host.** Only the agent (root) uses it; never add `atc-panel` or app users to the `docker` group.
- Node: plain `http.request({ socketPath: '/var/run/docker.sock', path: '/v1.47/containers/json' })` is enough. `dockerode` 5.0.1 (2026-06, npm) is an option but adds docker-modem/ssh2 deps; a thin typed client of ~15 endpoints is preferable for an allow-listed agent.

### Version negotiation
- `GET /version` returns `ApiVersion` (max) and `MinAPIVersion`; `GET /_ping` returns header `Api-Version`.
- Prefix every call with `/v1.NN/`. Unsupported version -> `400`. Unprefixed calls use the current version and are **deprecated** ("will be removed in a future release", spec text).
- Strategy: call `/_ping`, take `min(serverMax, ourMax)`, refuse if below our floor. Pin our floor to something all Engine 29.x accept (e.g. **1.44**; anything >= 1.40 works on 29.3+, but 29.0-29.2 need >= 1.44). Note response shape differences at >= 1.52 (empty fields omitted).
- Clients must ignore unknown response fields (open schema).

### Containers
- `POST /containers/create?name=<n>` body: `Image`, `Env: ["K=V"]`, `Cmd`, `Labels` (tag everything `atc.managed=true`, `atc.app=<slug>`), `ExposedPorts`, `Healthcheck`, `HostConfig: { PortBindings: {"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"5432"}]}, Mounts/Binds, RestartPolicy: {Name:"unless-stopped"}, Memory, NanoCpus, Ulimits, LogConfig }`, `NetworkingConfig`.
- `POST /containers/{id}/start`, `/stop?t=10&signal=SIGTERM`, `/restart?t=`, `/kill`, `DELETE /containers/{id}?v=&force=`.
- `GET /containers/json?all=1&filters={"label":["atc.managed=true"]}`; `GET /containers/{id}/json` (inspect).
- Exec (for dumps): `POST /containers/{id}/exec` then `POST /exec/{id}/start` (hijacked, multiplexed stream), `GET /exec/{id}/json` for `ExitCode`. Simpler alternative in the agent: `execFile('docker', ['exec', ...])` with stdout piped to a file.

### Logs (`GET /containers/{id}/logs`)
- Query: `follow`, `stdout`, `stderr` (both default **false**, set them), `since`, `until` (UNIX ts), `timestamps`, `tail` (default `all`; always pass e.g. `tail=500`).
- Spec: only works with `json-file` or `journald` log drivers (the `local` driver also works through Docker's dual-logging cache, https://docs.docker.com/engine/logging/dual-logging/). Set `LogConfig` json-file with `max-size`/`max-file` (or `local`); default json-file has **no rotation**.
- **Stream framing when the container has no TTY** (`application/vnd.docker.multiplexed-stream`): repeated frames of an 8-byte header `[STREAM_TYPE, 0, 0, 0, SIZE1..SIZE4]` (type 0 stdin, 1 stdout, 2 stderr; size big-endian uint32) followed by SIZE payload bytes. Frames do not align with lines or TCP chunks; buffer across chunks.
- **With `Tty: true`** the stream is raw (`application/vnd.docker.raw-stream`), no headers, stdout/stderr merged. Inspect `Config.Tty` before choosing the parser.

### Stats (`GET /containers/{id}/stats`)
- `stream=true` (default) pushes one JSON object about every second; `stream=false&one-shot=true` returns one sample without the 2-sample wait.
- CPU % = `(cpu_stats.cpu_usage.total_usage - precpu_stats.cpu_usage.total_usage) / (cpu_stats.system_cpu_usage - precpu_stats.system_cpu_usage) * online_cpus * 100`.
- Memory used = `memory_stats.usage - memory_stats.stats.inactive_file` (cgroup v2); limit `memory_stats.limit`.
- Many stats streams are heavy; for an overview page poll `one-shot` every few seconds instead.

### Events (`GET /events`)
- Long-lived stream of JSON objects; `filters={"type":["container"],"label":["atc.managed=true"]}`, `since`, `until`. Container actions include `start`, `die`, `oom`, `health_status`, `restart`, `destroy`. Use for crash notifications (phase 12); reconnect with `since=<last time>`.

## Compose CLI vs API

- There is **no Engine API for Compose**; Compose is a client that translates YAML into API calls. Compose v5 can be embedded as a **Go** SDK only (https://github.com/docker/compose/releases/tag/v5.0.0).
- Recommendation:
  - **Panel-managed databases and simple app containers: use the Engine API directly** (deterministic, typed, labels, no YAML templating).
  - **User-supplied `compose.yaml` app deploys: shell out to `docker compose`** via `execFile` with `-p <project> --project-directory <dir> -f <file> --progress json` (supported values: auto, tty, plain, json, quiet; https://docs.docker.com/reference/cli/docker/compose/). Use `docker compose config` to validate and `docker compose ps --format json` for status. Compose labels containers with `com.docker.compose.project`, so the API can still list/log/stat them.
- Validate user compose files for dangerous keys (`privileged`, `/var/run/docker.sock` mounts, `network_mode: host`, `pid: host`, host bind mounts outside the app dir) before running: a compose file is root-equivalent.

## Firewall gotcha: published ports bypass ufw

- "When you expose container ports using Docker, these ports bypass your firewall rules" (ufw/firewalld) - https://docs.docker.com/engine/install/ubuntu/#firewall-limitations. Docker DNATs in the `nat` table before ufw's filter rules (https://docs.docker.com/engine/network/packet-filtering-firewalls/).
- Mitigations:
  1. **Publish only to loopback**: `HostIp: "127.0.0.1"` and let Caddy proxy. Since Engine 28 loopback publishing is no longer reachable from the same L2 segment (https://docs.docker.com/engine/network/port-publishing/).
  2. Set the default bind address: `"ip": "127.0.0.1"` in `/etc/docker/daemon.json` (default bridge) and `com.docker.network.bridge.host_binding_ipv4=127.0.0.1` on ATC-created networks (or `default-network-opts`).
     - 2026-12-23 (1.62.3): every Compose project gets a bridge of its own, so `"ip"` alone left `ports: "8080:80"` of a stack open on `0.0.0.0` and `[::]` (measured on Engine 29.10 / Compose 5.8.1 with `ss -ltn`). The daemon file written at installation now also carries `"default-network-opts": {"bridge": {"com.docker.network.bridge.host_binding_ipv4": "127.0.0.1"}}`: "After changing the configuration and restarting the daemon, new networks that you create use these option configurations as defaults", and "changing this daemon configuration doesn't affect pre-existing networks" (https://docs.docker.com/reference/cli/dockerd/, "Default network options"; the example there is this very option).
     - Installations that exist, and daemon files written by hand, are not restarted for it. Instead `docker compose up|create` gets a second file on its standard input (`-f compose.yaml -f -`) that repeats the ports of each service with `host_ip: 127.0.0.1` where none is named, under `ports: !override`: "`!override` allows you to fully replace an attribute, bypassing the standard merge rules" (https://docs.docker.com/reference/compose-file/merge/, "Replace value"). A Compose that does not know the tag would add the second list to the first, so the agent first asks `config` what both files give together and, when ports without an address remain, starts the stack as written and says in the log that they are open.
  3. Databases: prefer **no published port at all**; apps reach them over a user-defined bridge network by container name. Publish to 127.0.0.1 only when a pm2 (host) app needs it.
- `"iptables": false` breaks container networking; not an option. The nftables backend is experimental.
- The panel's firewall page must state that ufw does not govern Docker-published ports and should show Docker's published ports separately.

## Official images (Docker Hub, checked 2026-12-14)

All are multi-arch with arm64.

| Image | Current tags | Notes |
|---|---|---|
| `postgres` | `latest` = **19** (19.0), also 18 (18.7), 17 (17.12), 16, 15; `-alpine`, `-trixie`, `-bookworm` | **PostgreSQL >= 18: `PGDATA=/var/lib/postgresql/<major>/docker` and the VOLUME is `/var/lib/postgresql`; mount there.** For <= 17 mount `/var/lib/postgresql/data` (mounting the parent silently loses data). https://github.com/docker-library/docs/blob/master/postgres/content.md |
| `mariadb` | `latest` = **13** (13.1.2, Ubuntu 26.04 base), `lts` = **12** (12.3.4, noble), 11.8, 11.4 | `lts` tag is the last LTS release. https://github.com/docker-library/docs/blob/master/mariadb/content.md |
| `redis` | `latest` = **8.12** (8.12.2); 8.10, 8.8, 8.6, 8.4, 8.2; `-alpine`, `-trixie` | License: Redis >= 8.0 is tri-licensed RSALv2 / SSPLv1 / **AGPLv3**; 7.4-7.8 RSAL/SSPL only; <= 7.2.4 BSD (https://github.com/docker-library/docs/blob/master/redis/license.md). |
| `valkey/valkey` | `latest` = **9.2** (9.2.2) | BSD-licensed Redis fork (Linux Foundation), wire compatible. Not a "library/" official image (namespace `valkey/`). |

Pin a major tag (`postgres:18`, `mariadb:lts` or `mariadb:11.8`, `redis:8`), never `latest`: a `latest` jump changes the major version and Postgres will refuse to start on an older data dir.
Recommendation: default to `postgres:18` until 19 has a couple of minor releases, `mariadb:lts`, `redis:8` (AGPL is fine for running it unmodified as a service; offer `valkey/valkey:9` as an alternative if licensing matters to the user).

### Init environment variables
- postgres: `POSTGRES_PASSWORD` (required unless `POSTGRES_HOST_AUTH_METHOD=trust`, never use trust), `POSTGRES_USER` (default `postgres`), `POSTGRES_DB`, `POSTGRES_INITDB_ARGS` (e.g. `--data-checksums`), `*_FILE` variants for secrets. Scripts in `/docker-entrypoint-initdb.d` run only on an empty data dir.
- mariadb: one of `MARIADB_ROOT_PASSWORD`, `MARIADB_RANDOM_ROOT_PASSWORD`, `MARIADB_ROOT_PASSWORD_HASH`, `MARIADB_ALLOW_EMPTY_ROOT_PASSWORD` is required; optional `MARIADB_DATABASE`, `MARIADB_USER`, `MARIADB_PASSWORD`, `MARIADB_AUTO_UPGRADE=1` (runs mariadb-upgrade on major bumps, backs up system tables). Data dir `/var/lib/mysql`. Health: `healthcheck.sh --connect --innodb_initialized`.
- redis: no auth env var. **Protected mode is off in the image**; set a password via command `redis-server --requirepass <pw> --appendonly yes` or a mounted `redis.conf` (secrets on the command line show up in `docker inspect`/`ps`; prefer a conf file mounted read-only). Data in `/data`.
- All init variables are ignored once the data dir is initialized; password changes later must be done with SQL / `CONFIG SET`.

## Dump and restore (via `docker exec`)

Run from the agent with `execFile`, streaming stdout to a file (no shell). Avoid `-t` (TTY corrupts binary output).

PostgreSQL (https://www.postgresql.org/docs/current/app-pgdump.html):
```sh
docker exec <c> pg_dump -U <user> -d <db> -Fc            > db.dump      # custom format
docker exec -i <c> pg_restore -U <user> -d <db> --clean --if-exists --no-owner < db.dump
docker exec <c> pg_dumpall -U postgres --globals-only     > globals.sql  # roles
```
MariaDB (https://mariadb.com/kb/en/mariadb-dump/):
```sh
docker exec <c> mariadb-dump -uroot -p"$PW" --single-transaction --routines --triggers --events --databases <db> > db.sql
docker exec -i <c> mariadb -uroot -p"$PW" < db.sql
```
`-p<pw>` on argv is visible in the container's process list; prefer `-e MYSQL_PWD=...` on `docker exec` (`--env`) or a `--defaults-extra-file`.
Redis (https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/):
```sh
docker exec <c> redis-cli -a "$PW" --no-auth-warning BGSAVE      # poll LASTSAVE until it changes
docker cp <c>:/data/dump.rdb ./dump.rdb
# restore: stop container, replace /data/dump.rdb (and remove/disable appendonly dir if AOF is on), start
```
`redis-cli --rdb <file>` can also pull an RDB over the protocol. With AOF enabled (`appendonly yes`), Redis loads AOF over RDB on start; restore must account for that.

Pipe dumps straight into restic with `restic backup --stdin --stdin-filename <db>.dump` (or `--stdin-from-command`) to avoid temp files (see restic.md).

## MySQL and MongoDB (2026-12-27)

Measured with the official images on arm64, sources: https://hub.docker.com/_/mysql, https://hub.docker.com/_/mongo, https://dev.mysql.com/doc/refman/9.7/en/mysql-command-options.html, https://www.mongodb.com/docs/manual/administration/production-notes/ (processors), https://www.mongodb.com/docs/database-tools/mongorestore/.

- `mysql:9` = 9.7 (LTS, also `lts`), `mysql:8.4` = the LTS before. `mongo:9.0` and `mongo:8.0` are major releases; `mongo:8` is a minor one (8.3).
- Without the binary log and `performance_schema`, MySQL idles at about 200 MB; the image starts with a limit of 384 MB. MongoDB idles at about 130 MB, but its first start runs `mongosh`, which is killed at 256 MB: 512 MB works.
- `mysql --binary-mode` with a file on standard input obeys no client command but `DELIMITER`: `\!`, `system`, `\.`, `tee` and `pager` in the file fail.
- `mysqladmin ping` ends with 0 when the login is refused, so a health check needs no password.
- `mongorestore --drop` also drops accounts that are not in the archive, the one it works with among them. Without it the accounts of the archive are merged over those that are there, passwords included.
- `mongorestore` ends with an error for an archive that is cut off at any point.
- The `mongo` image declares two volumes; `/data/configdb` is of no use to a single server and would leave an unnamed volume with every container.
