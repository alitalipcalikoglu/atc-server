# restic (backups: local / S3 / SFTP)

Checked 2026-12-14.

## Versions: apt vs official binary

| Source | Version | Notes |
|---|---|---|
| GitHub latest | **0.20.0** (2026-11-19) | `restic_0.20.0_linux_{amd64,arm64}.bz2`, `SHA256SUMS` and `SHA256SUMS.asc` ([release](https://github.com/restic/restic/releases/tag/v0.20.0)). Includes 2 restore security fixes (ownership-by-name fallback to uid 0; symlink/dir name collision writing outside the target). |
| Ubuntu 22.04 jammy | **0.12.1**-2ubuntu0.3 | [Launchpad](https://launchpad.net/ubuntu/+source/restic). Same in -updates/-security. No backport. |
| Ubuntu 24.04 noble | **0.16.4**-2ubuntu0.24.04.3 | [Launchpad](https://launchpad.net/ubuntu/+source/restic) |

Why apt is not good enough:

- **0.12.1 cannot read repository format v2.** Compression and the v2 format came in 0.14.0, and v2 is the default for `init` ([CHANGELOG 0.14.0](https://github.com/restic/restic/blob/master/CHANGELOG.md)).
- 0.12.1 also lacks:
  - restore progress / `restore --json` (0.16.0)
  - `--retry-lock` (0.16.0)
  - exit codes 10/11/12 (0.17.x)
  - `check --json` (0.18.0)
  - JSON `exit_error` on stderr (0.18.0)
  - `prune --json` (0.20.0)
- Noble's 0.16.4 also lacks the later items.
- **Decision:** the installer downloads the pinned official binary for `uname -m` (amd64/arm64) to `/opt/atc-server/bin/restic`. It verifies the SHA-256 from `SHA256SUMS`, and optionally the GPG signature. The key is 0x91A6868BD3F7A907, fingerprint `CF8F 18F2 8445 7597 3F79 D4E1 91A6 868B D3F7 A907` ([installation docs](https://restic.readthedocs.io/en/stable/020_installation.html)).
- `restic self-update` exists **only in official release binaries**:
  - Source: `cmd_self_update.go` has `//go:build selfupdate`, and the release builder passes `-tags selfupdate` ([source](https://github.com/restic/restic/blob/master/cmd/restic/cmd_self_update.go), [build-release-binaries](https://github.com/restic/restic/blob/master/helpers/build-release-binaries/main.go)).
  - Distro builds do not have the command.
  - It verifies the GPG signature itself.
  - `--output` writes elsewhere.
  - `GITHUB_ACCESS_TOKEN` avoids API rate limits.
  - Prefer our own pinned download in panel self-update. That keeps versions reproducible.

## Repository URLs and environment

Source: [Preparing a new repository](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html).

| Target | Repo string | Credentials |
|---|---|---|
| Local | `/srv/backups/restic` | none |
| SFTP | `sftp:user@host:/abs/path`, `sftp:user@host:rel/path` (relative to home; `~` not expanded), `sftp://user@[::1]:2222//abs/path` (URL form, `//` = absolute) | Passwordless SSH key only. A prompt breaks automation. Use `-o sftp.args='-i /etc/atc-server/keys/x -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/atc-server/known_hosts'`, or `-o sftp.command=...` (overrides args), or an ssh_config alias. Add `ServerAliveInterval 60` / `ServerAliveCountMax 240`. |
| S3 (AWS) | `s3:s3.us-east-1.amazonaws.com/bucket[/prefix]` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` (opt.), `AWS_SHARED_CREDENTIALS_FILE`. Virtual-hosted URL form not supported in the repo string. |
| S3-compatible (MinIO, Wasabi, B2-S3, R2…) | `s3:https://host[:port]/bucket[/prefix]` | Same env plus region via `AWS_DEFAULT_REGION` or `-o s3.region=...` (default `us-east-1`). `-o s3.bucket-lookup=auto\|dns\|path` (auto = dns for AWS/Google, path otherwise). `-o s3.disable-dualstack=true` (0.20). |
| REST server | `rest:https://user:pass@host:8000/repo/` | `RESTIC_REST_USERNAME` / `RESTIC_REST_PASSWORD` |

General environment variables ([scripting](https://restic.readthedocs.io/en/stable/075_scripting.html)):

- `RESTIC_REPOSITORY` or `RESTIC_REPOSITORY_FILE`. The file must not be empty (enforced since 0.20).
- `RESTIC_PASSWORD_FILE`, `RESTIC_PASSWORD_COMMAND` or `RESTIC_PASSWORD`.
- `RESTIC_CACHE_DIR`, `RESTIC_PROGRESS_FPS`, `RESTIC_COMPRESSION` (v2 repos only) and `TMPDIR`.
- Flags override env.
- Since 0.19 restic errors out on invalid env values.
- The agent passes a **clean env** to `execFile`: secrets decrypted into a 0600 tmpfs file (`RESTIC_PASSWORD_FILE`) or env vars. Never on argv, since argv is visible in `ps`.
- Losing the repository password means the data is unrecoverable. The wizard must make the user store it (and offer a download).

`init`: `restic init --json` returns `{"message_type":"initialized","id":…,"repository":…}`. `--repository-version 2` is the default.

## JSON output (`--json`)

Source: [scripting docs](https://restic.readthedocs.io/en/stable/075_scripting.html).

- NDJSON (one object per line): `backup`, `restore`, `check`, `prune`, `init`, `ls`, `diff`, `tag`.
- Single JSON document: `snapshots` (array), `forget` (array of groups; `--prune` appends prune NDJSON), `stats` and `version`.
- Status lines come about 10/s even when not a TTY. `RESTIC_PROGRESS_FPS=1` throttles them; `--quiet` disables them.
- Fatal errors give one final line on **stderr**: `{"message_type":"exit_error","code":N,"message":"..."}` (0.18+). Go panics and flag-parse errors may not be JSON.

backup:
- `status`: `seconds_elapsed`, `seconds_remaining`, `percent_done` (0..1), `total_files`, `files_done`, `total_bytes`, `bytes_done`, `error_count`, `current_files[]`.
- `verbose_status` (with `-v`): `action` new|unchanged|modified|scan_finished, `item`, …
- `error` (stderr): `error.message`, `during`, `item`.
- `summary`: `files_new/changed/unmodified`, `dirs_*`, `data_added`, `data_added_packed`, `total_files_processed`, `total_bytes_processed`, `backup_start`, `backup_end`, `total_duration`, `snapshot_id` (absent if `--skip-if-unchanged` skipped it).

restore:
- `status`: `seconds_elapsed`, `percent_done`, `total_files`, `files_restored`, `files_skipped`, `files_deleted`, `total_bytes`, `bytes_restored`, `bytes_skipped`.
- `verbose_status` (with `--verbose=2`).
- `error`.
- `summary`.

snapshots:
- Array of `{ id, short_id (deprecated), time, parent, tree, paths[], hostname, username, uid, gid, excludes[], tags[], program_version, summary{…} }`.

check:
- `summary`: `num_errors`, `broken_packs[]`, `suggest_repair_index`, `suggest_prune`.
- `error` on stderr.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | failure |
| 2 | Go runtime error |
| 3 | backup could not read some source data / forget could not remove snapshots. The snapshot **was** created: treat as a warning. |
| 10 | repo does not exist |
| 11 | lock failed |
| 12 | wrong password |
| 130 | cancelled (SIGINT/SIGTERM) |

Unknown codes mean failure.

## Retention

Source: [forget docs](https://restic.readthedocs.io/en/stable/060_forget.html).

```
restic forget --json --prune --group-by host,paths,tags \
  --keep-last 3 --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --keep-yearly 3 [--tag atc-db] [--dry-run]
```

- Other policy flags: `--keep-hourly`, `--keep-within 2y5m7d3h`, `--keep-within-{hourly,daily,weekly,monthly,yearly}` and `--keep-tag`. Each takes `unlimited` (since 0.16).
- Policies apply **per group** (default host+paths). Tag each backup kind (`files`, `db:<name>`), keep paths stable, and filter with `--tag` so DB-dump retention and file retention do not interfere.
- An empty policy removes nothing. A tag policy that would remove every snapshot in a group errors.
- Calendar buckets use natural boundaries (weeks Mon–Sun).
- `prune --max-unused 5%` is the default. `--max-repack-size` limits repacking. On a full disk use `--max-repack-size 0`.
- Prune locks the repo exclusively, so backups wait or fail. Schedule it apart from backups. Run `check` after.

## Verification

Source: [working with repos](https://restic.readthedocs.io/en/stable/045_working_with_repos.html).

- `restic check` checks structure only; it does not verify that pack contents are intact.
- `--read-data` downloads everything. It is expensive on S3.
- `--read-data-subset=n/t` gives deterministic rotation (e.g. weekly `1/4…4/4` covers all). `x%` and `500M` pick random subsets.
- `check` uses a temporary cache unless `--with-cache` is given.
- Panel "verify" can do `check --read-data-subset=<rotating n>/12` plus a test `restore` of a small random file to a tmp dir, comparing its hash.
- `check --json` gives `suggest_repair_index` / `suggest_prune`. Surface those as actions.

## Locks

Source: [references, Locks](https://restic.readthedocs.io/en/stable/100_references.html).

- Locks are files in `locks/` holding `{time, exclusive, hostname, username, pid}`.
- Exclusive locks: one, and no others alongside. Non-exclusive: many at once.
- A lock is stale if older than 30 min, **or** if same host and the pid is gone.
- `restic unlock` removes only stale locks. `unlock --remove-all` removes all. Never automate `--remove-all`.
- `--retry-lock 5m` waits instead of failing with exit 11 (0.16+).
- The agent should also serialize restic jobs per repository itself: a per-repo job lock in SQLite or a file lock.
- On SIGTERM restic shuts down cleanly (0.17+). Lock refresh after standby or slow links was fixed in 0.16.
- Never kill restic with SIGKILL: a lock is left behind until it goes stale.

## Database dumps

Stream dumps straight in, for example `docker exec … pg_dump -Fc | restic backup --stdin --stdin-filename db/<name>.dump --tag db:<name>`. The alternative is `--stdin-from-command -- <cmd>`: restic runs the command and fails the snapshot if it exits non-zero; its hang was fixed in 0.19.0. **Prefer `--stdin-from-command`**: with a plain pipe, restic cannot see a failed `pg_dump`. See docker.md for the dump commands.
