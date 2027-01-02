#!/usr/bin/env bash
# Self-update runner. Started by the agent as a transient systemd unit so that restarting the agent
# and the panel does not kill it. Writes its state to $STATE as JSON and its output to $LOG.
#   update.sh --id <id> (--from <dir> | --url <tarball> --sha256 <hex>
#             [--version <target version>]) [--token-file <f>]
#   update.sh --id <id> --switch <release dir>      # roll back / forward to an existing release
#             [--database <copy>]    # and the database from before an update the release cannot read
set -uo pipefail

# ---- database side of the rollback (a test sources these with ATC_UPDATE_LIB=1) -------------------
# An update whose release
# brings new migrations changes the schema when the new panel boots; rolling back only the code
# would leave the old release on a schema it may not read. So before the swap the database is
# copied, and a rollback after a schema change puts that copy back (the new one is kept aside).

# The panel database file.
db_path() { # db_path <conf dir>
	local p; p="$(sed -n 's/^DATABASE_URL=//p' "$1/panel.env" 2>/dev/null | head -1)"
	printf '%s\n' "${p:-/var/lib/atc-server/panel.db}"
}

# The migrations a release carries, one tag per line.
migration_tags() { # migration_tags <release dir>
	python3 -c 'import json,sys; print("\n".join(e["tag"] for e in json.load(open(sys.argv[1]))["entries"]))' \
		"$1/drizzle/meta/_journal.json" 2>/dev/null
}

# Succeeds when the new release has a migration the previous one does not.
schema_changed() { # schema_changed <previous release> <new release>
	local new; new="$(comm -13 <(migration_tags "$1" | sort) <(migration_tags "$2" | sort))"
	[ -n "$new" ]
}

# A consistent copy of a live SQLite database (VACUUM INTO), made with the release's own driver.
db_snapshot() { # db_snapshot <release dir> <db> <out>
	rm -f "$3"
	(cd "$1" && node -e 'const D=require("better-sqlite3");const d=new D(process.argv[1],{readonly:true});d.exec("VACUUM INTO "+JSON.stringify(process.argv[2]).replace(/^"|"$/g,"'"'"'"));d.close()' "$2" "$3") &&
		chmod 0600 "$3"
}

# The settings as they are before a release that may rewrite them, and the way back to them. The same
# two copies as the record of a switch (install/update-txn.sh), so either can be put back from.
settings_keep() { # settings_keep <settings folder> <Caddy override> <copies folder>
	install -d -m 0700 "$3" "$3/conf" && cp -a "$1/." "$3/conf/" || return 1
	if [ -f "$2" ]; then cp -a "$2" "$3/caddy.conf"; fi
}
# (CADDY_MOVED=1: Caddy has to be restarted to run with the override that came back)
CADDY_MOVED=0
settings_back() { # settings_back <copies folder> <settings folder> <Caddy override>
	local rc=0
	{ [ -d "$1/conf" ] && cp -a "$1/conf/." "$2/"; } || rc=1
	# each on its own: Caddy serves every site, whatever became of the settings of the panel
	if [ -f "$1/caddy.conf" ] && ! cmp -s "$1/caddy.conf" "$3"; then
		if install -D -m 0644 "$1/caddy.conf" "$3"; then CADDY_MOVED=1; else rc=1; fi
	fi
	return "$rc"
}
settings_lost() { # settings_lost <copies folder>
	# the copies go with the record of the update; these stay, for the person who puts them back
	local kept; kept="/var/backups/atc-server/settings-$(date -u +%Y%m%dT%H%M%SZ)"
	# on a full disk a copy is cut short; a second name for the same files takes no room
	if cp -a "$1/conf" "$kept" || { rm -rf "$kept"; cp -al "$1/conf" "$kept"; }; then
		[ ! -f "$1/caddy.conf" ] || cp -a "$1/caddy.conf" "$kept.caddy.conf" || cp -al "$1/caddy.conf" "$kept.caddy.conf" || true
		log "önceki ayarların tümü geri konamadı; kopyaları: $kept, $kept.caddy.conf" "not all of the earlier settings could be put back; copies: $kept, $kept.caddy.conf"
	elif rm -rf "$kept"; kept="$(dirname "$1")-settings-kept-$(date -u +%Y%m%dT%H%M%SZ)"; mv "$1/conf" "$kept"; then
		# not even the names of a copy had room: a new name for the copies themselves takes none, and
		# keeps them from going with the record. A link stands where they were: the recovery at boot
		# puts them back from there as long as the record is open. Beside the data folder, not in it:
		# that one is the panel's, which could put a folder of its own under the name root reads from
		chmod 0700 "$kept"
		ln -s "$kept" "$1/conf" || true
		if [ -f "$1/caddy.conf" ] && mv "$1/caddy.conf" "$kept.caddy.conf"; then ln -s "$kept.caddy.conf" "$1/caddy.conf" || true; fi
		log "önceki ayarların tümü geri konamadı; kopyaları: $kept, $kept.caddy.conf" "not all of the earlier settings could be put back; copies: $kept, $kept.caddy.conf"
	else
		log "önceki ayarlar geri konamadı ve kopyalanamadı" "the earlier settings could not be put back, nor copied"
	fi
}

# Puts a snapshot back in place of the database; the current one is kept as <db>.failed-<stamp>.
# The copy is whole and on disk before the database in use moves: it used to move first, and a copy
# the full disk cut short left the panel with no database, which it then made anew, empty.
# When the copy cannot be written nothing has changed. The same steps as the recovery
# at boot (install/update-txn.sh, which has to stand alone).
db_restore() { # db_restore <snapshot> <db> <stamp>
	local owner group s
	owner="$(stat -c %U "$2" 2>/dev/null || stat -c %U "$(dirname "$2")" 2>/dev/null || echo root)"
	group="$(stat -c %G "$2" 2>/dev/null || stat -c %G "$(dirname "$2")" 2>/dev/null || echo root)"
	if ! install -m 0644 -o "$owner" -g "$group" "$1" "$2.restoring" || ! sync -- "$2.restoring"; then
		rm -f "$2.restoring"
		return 1
	fi
	for s in "" -wal -shm; do
		if [ -e "$2$s" ]; then mv "$2$s" "$2.failed-$3$s" || return 1; fi
	done
	mv -f "$2.restoring" "$2" && sync -- "$(dirname "$2")" || return 1
	# the one set aside now is the one to look into; those of earlier ways back go
	find "$(dirname "$2")" -maxdepth 1 -name "$(basename "$2").failed-*" ! -name "$(basename "$2").failed-$3*" -delete 2>/dev/null || true
}

# Of the databases a way back set aside (<db>.failed-<stamp>, with their -wal and -shm) only the
# newest stays: they were never removed, each the size of the database.
prune_failed_dbs() { # prune_failed_dbs <db>
	local keep
	keep="$(ls -1t "$1".failed-* 2>/dev/null | grep -Ev -- '-(wal|shm)$' | head -1)"
	[ -n "$keep" ] || return 0
	ls -1 "$1".failed-* 2>/dev/null | grep -Fv -- "$keep" | xargs -r -d '\n' rm -f --
}

# The tables and columns a release's code expects (its newest drizzle snapshot) that the database
# lacks, one per line; nothing when the release can read the database. A newer database that only
# added tables or columns fits an older release; one where a migration dropped or renamed something
# that release still uses does not. A database no migration of which is newer than the release lacks
# only what the release itself adds when it starts.
schema_missing() { # schema_missing <release dir> <db>
	python3 -I - "$1/drizzle/meta" "$2" <<'PY'
import json, sqlite3, sys
meta, path = sys.argv[1], sys.argv[2]
entries = json.load(open(f"{meta}/_journal.json"))["entries"]
if not entries:
    sys.exit(0)
snap = json.load(open(f"{meta}/{entries[-1]['idx']:04d}_snapshot.json"))
db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
if db.execute("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").fetchone():
    done = db.execute("SELECT max(created_at) FROM __drizzle_migrations").fetchone()[0]
    if done is not None and float(done) <= max(e.get("when", 0) for e in entries):
        sys.exit(0)
for table in snap["tables"].values():
    have = {r[1] for r in db.execute(f"PRAGMA table_info(\"{table['name']}\")")}
    if not have:
        print(f"table {table['name']}")
        continue
    for col in table["columns"].values():
        if col["name"] not in have:
            print(f"column {table['name']}.{col['name']}")
PY
}
# Rules a newer release set up and an older one knows nothing of, once the older one runs: with nobody
# to keep them up to date they would hold containers that start later.
drop_walls_for() { # drop_walls_for <release dir>
	[ -d /var/lib/atc-walls ] && ! grep -qs atc_walls "$1/install/uninstall.sh" || return 0
	systemctl disable --now atc-walls.service >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/atc-walls.service
	nft delete table inet atc_walls >/dev/null 2>&1 || true
	nft delete table bridge atc_walls >/dev/null 2>&1 || true
	rm -rf /var/lib/atc-walls
	log "bu sürüm uygulamaların nereye bağlanabileceğini sınırlayamaz; sınırlar kalktı, uygulamalar her yere bağlanabilir" "this release cannot limit where the apps connect to; the limits are gone and the apps can connect anywhere"
}
# An older release looks for the DNS account in the settings, where it was before there could be
# several. Before it starts: with none there it lets go of the certificates that came through it.
dns_account_for() { # dns_account_for <release dir> <db>
	[ ! -e "$1/drizzle/0094_dns_accounts.sql" ] && [ -f "$2" ] || return 0
	python3 -I - "$2" <<'PY' || log "DNS hesabı bu sürümün ayarlarına yazılamadı; Ayarlar › DNS sayfasında yeniden bağlayın" "the DNS account could not be written to the settings of this release; connect it again in Settings › DNS"
import sqlite3, sys
db = sqlite3.connect(sys.argv[1], timeout=20)
if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'dns_account'").fetchone():
    with db:
        db.execute('''INSERT OR REPLACE INTO setting (key, value, updated_at)
            SELECT 'dns_provider', json_object('kind', kind, 'tokenEnc', token_enc, 'zones', json(zones), 'checkedAt', checked_at), created_at
            FROM dns_account ORDER BY created_at, id LIMIT 1''')
PY
}
# Succeeds when a copy of the database is whole and the release can read it.
copy_fits() { # copy_fits <release dir> <copy>
	[ -s "$2" ] && [ "$(python3 -I -c 'import sqlite3, sys
print(sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True).execute("PRAGMA quick_check").fetchone()[0])' "$2" 2>/dev/null)" = ok ] &&
		[ "$(schema_missing "$1" "$2" 2>/dev/null || echo unread)" = "" ]
}
# The newest copy from before an update that the release can read; fails when there is none.
copy_for() { # copy_for <release dir> <copies folder>
	local copy
	while read -r copy; do
		if copy_fits "$1" "$copy"; then printf '%s\n' "$copy"; return 0; fi
	done < <(ls -1t "$2"/pre-update-*.db 2>/dev/null)
	return 1
}

# Keeps the newest <n> pre-update snapshots. An update makes two (update.sh and install.sh), and going
# back to the oldest kept release needs the one from before the update after it: six for three releases.
prune_snapshots() { # prune_snapshots <dir> <n>
	ls -1t "$1"/pre-update-*.db 2>/dev/null | tail -n +"$(($2 + 1))" | xargs -r rm -f
}

# Points <app dir>/current at a release in one rename: `ln -sfn` unlinks and creates, and a power cut
# between the two leaves no current release at all.
point_current() { # point_current <release dir> <app dir>
	ln -sfn "$1" "$2/current.new" && mv -Tf "$2/current.new" "$2/current"
}

# The Node a release was built with (install.sh writes it into the release); nothing for a release
# from before that, or when the folder is gone.
node_of() { # node_of <release dir>
	local dir; dir="$(head -1 "$1/.node-dir" 2>/dev/null || true)"
	[ -n "$dir" ] && [ -x "$dir/bin/node" ] && printf '%s\n' "$dir"
}
# Points the shared Node link (the units start from it) at a folder, in one rename.
point_node() { # point_node <node dir> <app dir>
	ln -sfn "$1" "$2/runtime/node.new" && mv -Tf "$2/runtime/node.new" "$2/runtime/node"
}

# ---- the disks an update fills --------------------------------------------------------------------
# The agent checks an operation's disks while it runs, but it only starts this script: from here on
# the update looks after them itself. The numbers are those of src/lib/shared/disk-room.ts: work does
# not begin below the reserve (5 % of the disk, 512 MB to 3 GB, a tenth of a small one at most) and is
# stopped at half of it. Going back to a release that is there builds nothing and is never refused.

# What building a release beside the running one takes at its peak (measured: 714 MB), in bytes.
RELEASE_BYTES=943718400

# The first of the disks with less than its reserve (or `floor`: half of it) and <bytes> more, as
# "<path> <free MB> <needed MB>"; fails when all have it. One that does not answer is passed over.
# Free is the worse of bytes and file entries (inodes), as in src/lib/shared/disk-room.ts: a release
# is tens of thousands of small files. "inodes" is added when the entries are what is short.
disk_short() { # disk_short <reserve|floor> <bytes> <path>...
	local kind="$1" more="$2" path at avail blocks size files ffree total free entries keep tight
	shift 2
	for path in "$@"; do
		at="$path"
		while [ ! -e "$at" ] && [ "$at" != / ]; do at="$(dirname "$at")"; done
		read -r avail blocks size files ffree < <(timeout -s KILL 5 stat -f -c '%a %b %S %c %d' -- "$at" 2>/dev/null) || continue
		total=$((blocks * size))
		[ "$total" -gt 0 ] || continue
		keep=$((total / 20))
		[ "$keep" -ge 536870912 ] || keep=536870912
		[ "$keep" -le 3221225472 ] || keep=3221225472
		[ "$keep" -le $((total / 10)) ] || keep=$((total / 10))
		[ "$kind" = reserve ] || keep=$((keep / 2))
		free=$((avail * size)) tight=""
		# a file system that counts no entries says 0; bytes per entry first, the product would overflow
		if [ "${files:-0}" -gt 0 ] && [ "$total" -ge "$files" ]; then
			entries=$((total / files * ${ffree:-0}))
			[ "$entries" -ge "$free" ] || { free=$entries; tight=" inodes"; }
		fi
		if [ "$free" -lt $((keep + more)) ]; then
			echo "$path $((free / 1000000)) $(((keep + more) / 1000000))$tight"
			return 0
		fi
	done
	return 1
}

# Runs a command and ends it, with everything it started, when one of the disks gets to its floor;
# what was short is left in DISK_FULL. Once <record> is written the switch to the new release has
# begun: from then on it is left to end, stopping it would do more harm than the disk. A command that
# switches nothing has no record (""). It may be a function of this script.
disk_watched() { # disk_watched <record> <disks, one per line> <command>...
	local record="$1" disks pid short since
	mapfile -t disks <<<"$2"
	shift 2
	DISK_FULL=""
	STOPPED=""
	local asked="" looks=0
	# (`systemctl stop` of the update, or Ctrl-C by hand: what runs is in a group of its own and would
	# go on alone)
	trap 'asked=1' TERM INT
	since="$(date +%s)"
	# a process group of its own (setsid runs no functions)
	set -m
	"$@" &
	pid=$!
	set +m
	while kill -0 "$pid" 2>/dev/null; do
		# the disks once a second: every look starts a process per disk, for minutes beside a build.
		# The record last: the switch may begin while they are asked
		if { [ -n "$asked" ] || { [ $((looks++ % 5)) = 0 ] && short="$(disk_short floor 0 "${disks[@]}")"; }; } &&
			[ "$(stat -c %Y "$record" 2>/dev/null || echo 0)" -lt "$since" ]; then
			if [ -n "$asked" ]; then STOPPED=1; else DISK_FULL="$short"; fi
			kill -TERM -- "-$pid" 2>/dev/null
			for _ in $(seq 1 20); do kill -0 -- "-$pid" 2>/dev/null || break; sleep 0.25; done
			kill -KILL -- "-$pid" 2>/dev/null
			wait "$pid" 2>/dev/null
			trap - TERM INT
			return 1
		fi
		sleep 0.2
	done
	trap - TERM INT
	wait "$pid"
}

# How much a copy of the database takes at most, in bytes.
db_bytes() { # db_bytes <db>
	echo $(($(stat -c %s "$1" 2>/dev/null || echo 0) + $(stat -c %s "$1-wal" 2>/dev/null || echo 0)))
}

# The panel's own backup, made by the release that runs. Its work folder and a cut-off archive go.
back_up() { # back_up <release dir> <work folder>
	(cd "$1" && TMPDIR="$2" node scripts/backup.mjs)
}

# Unpacks a checked archive.
unpack() { # unpack <archive> <dir>
	tar -xzf "$1" -C "$2" --strip-components=1
}

# Succeeds when <a> is an older release than <b> (a prerelease is older than its release).
version_older() { # version_older <a> <b>
	python3 -I -c '
import re, sys
def key(v):
    m = re.match(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$", v.strip())
    return (int(m[1]), int(m[2]), int(m[3]), 0 if m[4] else 1, m[4] or "") if m else None
a, b = key(sys.argv[1]), key(sys.argv[2])
sys.exit(0 if a and b and a < b else 1)' "$1" "$2"
}

# Downloads a release asset (with the token when the repository is private).
fetch_to() { # fetch_to <url> <out file> <max seconds>
	if [ -n "${TOKEN_FILE:-}" ] && [ -s "$TOKEN_FILE" ]; then
		curl -fsSL --retry 3 -m "$3" -H "@$TOKEN_FILE" -H "Accept: application/octet-stream" -o "$2" "$1"
	else
		curl -fsSL --retry 3 -m "$3" -H "Accept: application/octet-stream" -o "$2" "$1"
	fi
}

# The units of a release, and whether the panel came up: the same for the updater, the installer and
# the way back of both. install.sh carries these with `settings_back` once more, for a release whose
# file has none or older ones (scripts/install-fresh.test.mjs holds the two copies the same).
units_from() { # units_from <release dir>
	install -m 0644 "$1/install/atc-agent.service" /etc/systemd/system/atc-agent.service
	install -m 0644 "$1/install/atc-panel.service" /etc/systemd/system/atc-panel.service
	# (an old release has none)
	[ ! -f "$1/install/pm2-root.service" ] || install -m 0644 "$1/install/pm2-root.service" /etc/systemd/system/pm2-root.service
	systemctl daemon-reload
}
# The panel's /api/health on <port> answers ok with <version>, and the sign-in page renders. With
# `deep` the agent (same version, a management operation) and Caddy must answer too; a release before
# 1.31 ignores it.
panel_answers() { # panel_answers <port> <version> <socket, empty for none> [deep]
	local body
	body="$(curl -fsS -m 10 ${3:+--unix-socket "$3"} "http://127.0.0.1:$1/api/health${4:+?deep=1}" 2>/dev/null || true)"
	printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q "\"version\":\"$2\"" &&
		[ "$(curl -s -o /dev/null -m 5 ${3:+--unix-socket "$3"} -w '%{http_code}' "http://127.0.0.1:$1/login")" -lt 500 ]
}
# A minute and a half for the installed panel, at its own socket when that release has one: its port may
# be another program's (server/listen.mjs)
panel_up() { # panel_up <port> <version> [deep]
	local sock
	for _ in $(seq 1 45); do
		sleep 2
		sock=/run/atc-panel/panel.sock
		[ -S "$sock" ] || sock=""
		panel_answers "$1" "$2" "$sock" "${3:-}" && return 0
	done
	return 1
}

[ "${ATC_UPDATE_LIB:-}" = 1 ] && return 0

APP_DIR=/opt/atc-server
CONF_DIR=/etc/atc-server
# The language of what is said: what the setup wrote, else Turkish. Every message is given in both,
# side by side (scripts/language.test.mjs).
ATC_LANG="${ATC_LANG:-$(sed -n 's/^ATC_LANG=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -1 || true)}"
export ATC_LANG="${ATC_LANG:-tr}"
say() { if [ "$ATC_LANG" = en ]; then printf '%s' "${2:-$1}"; else printf '%s' "$1"; fi; }
RUN_DIR=/run/atc-server
CHANGING="$RUN_DIR/changing.pid"
LOG_DIR=/var/log/atc-server
ID="" FROM="" URL="" SHA="" TOKEN_FILE="" SWITCH="" DATABASE="" TARGET_VERSION=""
while [ $# -gt 0 ]; do
	case "$1" in
		--id) ID="$2"; shift 2 ;;
		--from) FROM="$2"; shift 2 ;;
		--url) URL="$2"; shift 2 ;;
		--sha256) SHA="$2"; shift 2 ;;
		--token-file) TOKEN_FILE="$2"; shift 2 ;;
		--switch) SWITCH="$2"; shift 2 ;;
		--database) DATABASE="$2"; shift 2 ;;
		# what the archive has to be
		--version) TARGET_VERSION="$2"; shift 2 ;;
		*) echo "$(say "bilinmeyen seçenek: $1" "unknown option: $1")" >&2; exit 2 ;;
	esac
done
[ -n "$ID" ] || { echo "$(say "--id gerekli" "--id is needed")" >&2; exit 2; }
mkdir -p "$LOG_DIR" "$RUN_DIR"
STATE="$RUN_DIR/update-$ID.json"
LOG="$LOG_DIR/update-$ID.log"
# the logs of the last twenty updates stay
find "$LOG_DIR" -maxdepth 1 -name 'update-*.log' -printf '%T@ %p\n' 2>/dev/null | sort -rn | tail -n +20 | cut -d' ' -f2- | xargs -r -d '\n' rm -f -- || true
exec >>"$LOG" 2>&1
PREV="$(readlink -f "$APP_DIR/current" || true)"
# the Node the release in use runs on: a way back puts the link there again
NODE_BEFORE="$(readlink -f "$APP_DIR/runtime/node" 2>/dev/null || true)"
PHASE=start
# what this run was handed and made is gone with it: the token (before: it stayed until the next
# restart of the server), the downloaded steps, and the copy of this script the agent made
WORK=""
KEPT=""
tidy() {
	[ "$(cat "$CHANGING" 2>/dev/null)" != "$$" ] || rm -f "$CHANGING"
	if [ -n "$WORK" ]; then
		# the backup did not end: an archive newer than its work folder is half a one
		find /var/backups/atc-server -maxdepth 1 -name 'atc-*.tar.gz' -newer "$WORK" -delete 2>/dev/null
		rm -rf "$WORK"
		WORK=""
	fi
	[ -z "$TOKEN_FILE" ] || rm -f "$TOKEN_FILE"
	# (the record of a switch is removed by the switch itself)
	case "$KEPT" in /var/backups/atc-server/.settings.*) rm -rf "$KEPT" ;; esac
	# a download that was not installed; another update's is not touched
	[ -n "${ID_BUSY:-}" ] || rm -rf "$APP_DIR"/releases/.download.*
	case "$0" in "$RUN_DIR"/update-*.sh) rm -f "$0" ;; esac
}
trap tidy EXIT
# one installation, update or restore at a time (install.sh and scripts/restore.mjs take it too);
# the installer this runs sees it held
if [ "${ATC_ADMIN_LOCK_HELD:-}" != 1 ]; then
	exec 9>/run/lock/atc-server-admin.lock
	if ! flock -n 9; then
		ID_BUSY=1
	fi
	export ATC_ADMIN_LOCK_HELD=1
fi
# The panel takes no change from here to the end: the database of before may come back with a rollback
# (closedToChanges in src/lib/server/platform/new-work.ts)
changes_close() { printf '%s' "$$" > "$CHANGING"; chmod 0644 "$CHANGING"; }
[ -n "${ID_BUSY:-}" ] || changes_close
export ATC_CHANGING_BY="$$"
state() { # state <status> <phase> [error]
	# An end is told once nothing of this run is left and the lock is free: what was downloaded and
	# built took seconds to remove after it, and an update started right after one that had failed was
	# refused because another one was running (seen in CI, 2026-12-25)
	if [ "$1" != running ]; then
		tidy
		flock -u 9 2>/dev/null || true
	fi
	printf '{"id":"%s","status":"%s","phase":"%s","previous":"%s","release":"%s","error":%s,"at":"%s"}\n' \
		"$ID" "$1" "$2" "$PREV" "${RELEASE:-}" "$(printf '%s' "${3:-}" | python3 -c 'import json,sys; s=sys.stdin.read(); print(json.dumps(s) if s else "null")')" \
		"$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE.tmp" && mv "$STATE.tmp" "$STATE"
}
log() { printf '%s ==> %s\n' "$(date +%H:%M:%S)" "$(say "$@")"; }
# back on the release of before: said in the language of the panel, and the run ends
went_back() { state rolled_back "$PHASE" "$(say "$@")$ROLLED_DB"; exit 1; }
fail() { log "HATA: $1" "ERROR: ${2:-$1}"; state failed "$PHASE" "$(say "$@")"; exit 1; }
port() { sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -1; }
health() { # health <expected version> [deep]
	local p; p="$(port)"
	panel_up "${p:-3900}" "$1" "${2:-}"
}
# the folder as an argument, never as a piece of the program text
version_of() { node -p "require(process.argv[1] + '/package.json').version" "$1" 2>/dev/null || echo unknown; }
export PATH="$APP_DIR/runtime/node/bin:$PATH"
DB="$(db_path "$CONF_DIR")"
SNAPSHOT=""
SCHEMA_CHANGED=0
CADDY_CONF=/etc/systemd/system/caddy.service.d/atc.conf
# KEPT, where the settings of before are: the record of a switch, or a copy of this update's own (the
# installer drops its record when it is content; the deep check that comes after it may not be)
# rolls the code back to $PREV with its settings and, when the new release changed the schema, the
# database too; echoes what was done for the state message
roll_back() {
	local node
	# a second Ctrl-C (or a stop of the unit) in the middle would leave half of the way back
	trap '' INT TERM HUP
	[ -z "$KEPT" ] || settings_back "$KEPT" "$CONF_DIR" "$CADDY_CONF" || settings_lost "$KEPT"
	units_from "$PREV"; point_current "$PREV" "$APP_DIR"
	node="$(node_of "$PREV" || true)"
	node="${node:-$NODE_BEFORE}"
	if [ -n "$node" ] && [ -x "$node/bin/node" ]; then point_node "$node" "$APP_DIR"; fi
	if [ "$SCHEMA_CHANGED" = 1 ] && [ -n "$SNAPSHOT" ] && [ -s "$SNAPSHOT" ]; then
		systemctl stop atc-panel
		local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
		if db_restore "$SNAPSHOT" "$DB" "$stamp"; then
			log "veritabanı güncelleme öncesine döndü; yenisi $DB.failed-$stamp olarak duruyor" "the database is back as it was before the update; the newer one is kept as $DB.failed-$stamp"
			ROLLED_DB="$(say "; veritabanı güncelleme öncesine döndü" "; database restored to its state before the update")"
		else
			log "veritabanı geri yüklenemedi; kopyası: $SNAPSHOT" "the database could not be restored; copy: $SNAPSHOT"
			ROLLED_DB="$(say "; veritabanı geri yüklenemedi, kopyası: $SNAPSHOT" "; database restore failed, snapshot kept at $SNAPSHOT")"
		fi
	fi
	systemctl restart atc-agent atc-panel
	[ "$CADDY_MOVED" = 0 ] || systemctl restart caddy
}
ROLLED_DB=""
[ -z "${ID_BUSY:-}" ] || fail "başka bir kurulum, güncelleme ya da geri yükleme çalışıyor" "another installation, update or restore is running"
state running "$PHASE"

# ---- switch to an existing release (rollback) ---------------------------------------------------
if [ -n "$SWITCH" ]; then
	RELEASE="$SWITCH"
	[ -d "$RELEASE/server" ] || fail "sürüm bulunamadı: $RELEASE" "release not found: $RELEASE"
	PHASE=switch; state running "$PHASE"
	log "sürüm değiştiriliyor: $PREV -> $RELEASE" "switching the release: $PREV -> $RELEASE"
	now="$(version_of "$PREV")" wanted="$(version_of "$RELEASE")"
	if [ -n "$DATABASE" ]; then
		# the release starts with the copy: put back on its own, the running release would change it again
		# at its next start (atc restore)
		[ -n "$PREV" ] && [ "$PREV" != "$RELEASE" ] || fail "$wanted zaten etkin; yalnız veritabanı için: sudo atc restore $DATABASE" "$wanted is active already; for the database alone: sudo atc restore $DATABASE"
		[ -f "$DATABASE" ] && [ ! "$DATABASE" -ef "$DB" ] || fail "veritabanı kopyası bulunamadı: $DATABASE" "the copy of the database was not found: $DATABASE"
		copy_fits "$RELEASE" "$DATABASE" || fail "$DATABASE bozuk ya da $wanted sürümünün okuyamayacağı kadar yeni; hiçbir şey değişmedi" "$DATABASE is damaged, or too new for $wanted to read; nothing was changed"
	# a switch keeps the database: one the release cannot read is refused before anything moves
	elif [ -n "$PREV" ] && schema_changed "$RELEASE" "$PREV"; then
		missing="$(schema_missing "$RELEASE" "$DB")" || fail "veritabanının şeması $(version_of "$RELEASE") ile karşılaştırılamadı" "the schema of the database could not be compared with $(version_of "$RELEASE")"
		if [ -n "$missing" ]; then
			log "$(version_of "$RELEASE") sürümünün okuduğu şu alanlar veritabanında yok: $(printf '%s' "$missing" | tr '\n' ',' | sed 's/,$//')" "the database lacks these fields that $(version_of "$RELEASE") reads: $(printf '%s' "$missing" | tr '\n' ',' | sed 's/,$//')"
			copy="$(copy_for "$RELEASE" /var/backups/atc-server)" ||
				fail "veritabanını daha yeni bir sürüm değiştirmiş, $wanted okuyamıyor; /var/backups/atc-server içinde $wanted sürümünün okuyabileceği bir pre-update-*.db kopyası da yok" "a newer release has changed the database and $wanted cannot read it; nor is there a copy it can read among /var/backups/atc-server/pre-update-*.db"
			fail "veritabanını daha yeni bir sürüm değiştirmiş, $wanted okuyamıyor. O güncellemeden önceki kopyayla dönmek için (panelin o günden sonraki kayıtları gider): sudo bash $APP_DIR/current/install/update.sh --id $ID --switch $RELEASE --database $copy" "a newer release has changed the database and $wanted cannot read it. To go back with the copy from before that update (what the panel recorded since is lost): sudo bash $APP_DIR/current/install/update.sh --id $ID --switch $RELEASE --database $copy"
		fi
		log "veritabanında $(version_of "$RELEASE") sürümünün bilmediği değişiklikler var; yalnızca tablo ya da sütun eklemişler, sürüm okuyabiliyor" "the database has changes $(version_of "$RELEASE") does not know; they only added tables or columns, so the release can read it"
	fi
	# The switch by hand is recorded like an update's (install/update-txn.sh): the settings and the
	# Caddy override as they were are copied, and a power cut between the switch and its check is
	# set right at the next boot. It used to have neither, and a switch that went back left the
	# settings as the other release had written them.
	RECORDED=0
	trap '' INT TERM HUP
	if [ -n "$DATABASE" ] || { [ -n "$PREV" ] && [ -f "$DB" ] && schema_changed "$PREV" "$RELEASE"; }; then
		# the way back of this switch: the database as it is now, with nobody writing to it any more (a
		# newer release changes it at its start, and the one of before may not read it then)
		systemctl stop atc-panel
		install -d -m 0750 /var/backups/atc-server
		SNAPSHOT="/var/backups/atc-server/pre-update-$ID-$wanted-$(date -u +%Y%m%dT%H%M%SZ).db"
		SCHEMA_CHANGED=1
		if ! db_snapshot "$PREV" "$DB" "$SNAPSHOT"; then
			rm -f "$SNAPSHOT"
			systemctl start atc-panel
			fail "veritabanının kopyası alınamadı; etkin sürüm değişmedi" "the database could not be copied; the active release was not changed"
		fi
	fi
	if [ -n "$PREV" ] && [ "$PREV" != "$RELEASE" ] && [ -f "$APP_DIR/bin/atc-update-recover" ]; then
		ATC_TXN_LIB=1 . "$APP_DIR/bin/atc-update-recover"
		txn_begin "$PREV" "$RELEASE" "$wanted" "$SNAPSHOT" "$SCHEMA_CHANGED" "$NODE_BEFORE" || {
			[ -z "$SNAPSHOT" ] || systemctl start atc-panel
			fail "geçiş kaydı diske yazılamadı; etkin sürüm değişmedi" "the record of the switch could not be written to the disk; the active release was not changed"
		}
		RECORDED=1
	fi
	switched=1
	units_from "$RELEASE"
	node="$(node_of "$RELEASE" || true)"
	[ -z "$node" ] || point_node "$node" "$APP_DIR"
	point_current "$RELEASE" "$APP_DIR"
	# after the release has moved: a cut before that leaves the database of the one that ran alone
	if [ -n "$DATABASE" ]; then
		stamp="$(date -u +%Y%m%dT%H%M%SZ)"
		if db_restore "$DATABASE" "$DB" "$stamp"; then
			log "veritabanı $DATABASE kopyasına döndü; önceki $DB.failed-$stamp ve $SNAPSHOT olarak duruyor" "the database is back to the copy $DATABASE; the one before is kept as $DB.failed-$stamp and $SNAPSHOT"
		else
			log "veritabanı kopyası yerine konamadı: $DATABASE" "the copy of the database could not be put in place: $DATABASE"
			switched=0
		fi
	fi
	if [ "$switched" = 1 ] && ! (cd "$RELEASE" && node scripts/setup.mjs --install --yes >/dev/null 2>&1); then
		log "$(version_of "$RELEASE") yapılandırmayı yazamadı" "$(version_of "$RELEASE") could not write the configuration"
		switched=0
	fi
	if [ "$switched" = 1 ]; then
		dns_account_for "$RELEASE" "$DB"
		systemctl restart atc-agent atc-panel
		PHASE=verify; state running "$PHASE"
		if health "$(version_of "$RELEASE")" deep; then
			[ "$RECORDED" = 0 ] || { sync; txn_phase healthy; txn_end; }
			drop_walls_for "$RELEASE"
			state done "$PHASE"; log "$(version_of "$RELEASE") sürümüne geçildi" "switched to $(version_of "$RELEASE")"; exit 0
		fi
	fi
	# the release did not come up: back to the one that ran, with its settings (and its database, when
	# a copy was put in its place)
	if [ -n "$PREV" ] && [ "$PREV" != "$RELEASE" ]; then
		log "panel $RELEASE ile sağlıklı açılmadı; $PREV sürümüne dönülüyor" "the panel did not start healthy with $RELEASE; going back to $PREV"
		if [ "$RECORDED" = 1 ]; then
			txn_phase rolling_back
			KEPT="$TXN_DIR"
		fi
		roll_back
		if health "$(version_of "$PREV")"; then
			[ "$RECORDED" = 0 ] || txn_end
			tried="$(version_of "$RELEASE")" now="$(version_of "$PREV")"
			went_back "$tried açılmadı; $now sürümüne dönüldü" "$tried did not start; switched back to $now"
		fi
		[ "$RECORDED" = 0 ] || txn_phase rolled_back
	fi
	fail "panel $RELEASE ile sağlıklı açılmadı" "the panel did not start healthy with $RELEASE"
fi

# ---- room on the disks --------------------------------------------------------------------------
DISKS="$APP_DIR
/var/backups/atc-server
$(dirname "$DB")
/root"
no_room() { # no_room <path> <free MB> <needed MB> [inodes]
	[ "${4:-}" != inodes ] ||
		fail "diskte dosya düğümü (inode) kalmamak üzere ($1); çok sayıda küçük dosya tutan klasörleri silin; etkin sürüm değişmedi" "the disk is about to run out of file entries (inodes) ($1); delete folders that hold many small files; the active release was not changed"
	fail "diskte yer yok ($1): $2 MB boş, $3 MB gerekiyor; etkin sürüm değişmedi" "no room on the disk ($1): $2 MB free, $3 MB needed; the active release was not changed"
}
# before each release that is built: a walk over several takes the room several times
room_for_release() {
	local short disks copies
	mapfile -t disks <<<"$DISKS"
	# the copy for the way back, and the backup with the copy it is packed from
	copies=$(($(db_bytes "$DB") * 3))
	if short="$(disk_short reserve "$RELEASE_BYTES" "$APP_DIR")" ||
		short="$(disk_short reserve "$copies" /var/backups/atc-server)" ||
		short="$(disk_short reserve 0 "${disks[@]}")"; then
		# shellcheck disable=SC2086
		no_room $short
	fi
}
# a step before the installer: stopped when a disk gets to its floor, and the update ends there
watched() { # watched <text when it fails> <command>...
	local text="$1"
	shift
	disk_watched "" "$DISKS" "$@" && return 0
	[ -z "$SNAPSHOT" ] || [ "$PHASE" != backup ] || rm -f "$SNAPSHOT"
	# shellcheck disable=SC2086
	[ -z "$DISK_FULL" ] || no_room $DISK_FULL
	[ -z "$STOPPED" ] || fail "güncelleme durduruldu; etkin sürüm değişmedi" "the update was stopped; the active release was not changed"
	fail "$text"
}
room_for_release

# ---- backup -------------------------------------------------------------------------------------
PHASE=backup; state running "$PHASE"
if [ -n "$PREV" ] && [ -f "$PREV/scripts/backup.mjs" ]; then
	install -d -m 0750 /var/backups/atc-server
	WORK="$(mktemp -d /var/backups/atc-server/.update.XXXXXX)" || fail "yedek alınamadı" "the backup failed"
	watched "$(say "yedek alınamadı" "the backup failed")" back_up "$PREV" "$WORK"
	rm -rf "$WORK"
	WORK=""
	log "panel veritabanı yedeklendi" "the panel's database was backed up"
fi

# Installs the release in <dir> over the running one ($PREV) through its installer (it stages, builds,
# swaps and restarts) and checks the new panel; anything that fails goes back to $PREV and ends here.
install_from() { # install_from <dir>
	FROM="$1"
	[ -f "$FROM/package.json" ] || fail "$FROM içinde package.json yok" "no package.json in $FROM"
	[ -f "$FROM/install.sh" ] || fail "$FROM içinde install.sh yok" "no install.sh in $FROM"
	NEW_VERSION="$(version_of "$FROM")"
	room_for_release
	SNAPSHOT=""
	SCHEMA_CHANGED=0
	if [ -n "$PREV" ] && [ -f "$DB" ]; then
		SNAPSHOT="/var/backups/atc-server/pre-update-$ID-$NEW_VERSION.db"
		install -d -m 0750 /var/backups/atc-server
		PHASE=backup; state running "$PHASE"
		watched "$(say "veritabanının kopyası alınamadı" "the database could not be copied")" db_snapshot "$PREV" "$DB" "$SNAPSHOT"
		log "geri dönüş için veritabanı kopyası: $SNAPSHOT" "copy of the database for the way back: $SNAPSHOT"
		prune_snapshots /var/backups/atc-server 6
	fi
	if [ -n "$PREV" ] && schema_changed "$PREV" "$FROM"; then
		SCHEMA_CHANGED=1
		log "yeni sürüm veritabanının şemasını değiştiriyor; geri dönülürse veritabanı da geri yüklenir" "the new release changes the schema of the database; going back restores the database too"
	fi
	if [ -n "$PREV" ]; then
		[ -z "$KEPT" ] || rm -rf "$KEPT"
		KEPT="$(mktemp -d /var/backups/atc-server/.settings.XXXXXX)" && settings_keep "$CONF_DIR" "$CADDY_CONF" "$KEPT" ||
			fail "ayarların kopyası alınamadı; etkin sürüm değişmedi" "the settings could not be copied; the active release was not changed"
	fi
	log "güncelleniyor: $(version_of "$PREV") -> $NEW_VERSION" "updating: $(version_of "$PREV") -> $NEW_VERSION"

	PHASE=build; state running "$PHASE"
	# (the installer is told that its disks are watched here: run alone it watches them itself)
	export ATC_DISK_WATCHED=1
	# (and where it says that it switched and went back by itself)
	export ATC_SWITCHED_BACK="$RUN_DIR/update-$ID.switched-back"
	rm -f "$ATC_SWITCHED_BACK"
	if ! disk_watched "$(dirname "$DB")/.update/state" "$DISKS" bash "$FROM/install.sh" --from "$FROM" --yes; then
		# (an installer that was killed left its own number there)
		changes_close
		# the installer swaps only after a successful build, so a failure here leaves the old release live
		CUR="$(readlink -f "$APP_DIR/current" || true)"
		if [ "$CUR" != "$PREV" ] && [ -n "$PREV" ]; then
			log "kurulum, sürüm değiştikten sonra başarısız oldu; geri dönülüyor" "the installation failed after the release was switched; going back"
			roll_back
			went_back "kurulum başarısız oldu; önceki sürüme dönüldü" "installer failed; previous release restored"
		elif [ -n "$DISK_FULL$STOPPED" ]; then
			# (the lock is this update's: no other installation has a folder of these names)
			rm -rf "$APP_DIR"/releases/.staging.* "$APP_DIR"/.preflight.*
			[ -z "$STOPPED" ] || fail "güncelleme durduruldu; etkin sürüm değişmedi" "the update was stopped; the active release was not changed"
			# shellcheck disable=SC2086
			no_room $DISK_FULL
		elif [ -e "$ATC_SWITCHED_BACK" ]; then
			# the installer had switched and went back by itself: the services restarted twice
			rm -f "$ATC_SWITCHED_BACK"
			went_back "yeni sürüm devreye alındıktan sonra başarısız oldu; önceki sürüme dönüldü" "new release failed after the switch; previous release restored"
		else
			fail "kurulum başarısız oldu; önceki sürüm çalışmayı sürdürüyor" "installer failed; previous release still live"
		fi
		exit 1
	fi
	RELEASE="$(readlink -f "$APP_DIR/current")"
	case "$FROM" in "$APP_DIR"/releases/.download.*) rm -rf "$FROM" ;; esac

	# verify, roll back when the new panel does not answer
	PHASE=verify; state running "$PHASE"
	if health "$NEW_VERSION" deep; then
		log "$NEW_VERSION güncellemesi doğrulandı" "the update to $NEW_VERSION is verified"
		return 0
	fi
	log "yeni panel sağlıklı değil; $PREV sürümüne dönülüyor" "the new panel is not healthy; going back to $PREV"
	if [ -n "$PREV" ] && [ -d "$PREV" ]; then
		roll_back
		if health "$(version_of "$PREV")"; then went_back "yeni sürüm sağlık denetiminden geçemedi; önceki sürüme dönüldü" "new release failed the health check; previous release restored"; fi
	fi
	fail "yeni sürüm sağlık denetiminden geçemedi, geri dönüş de paneli açamadı" "the new release did not pass the health check, and going back did not start the panel either"
}

# Downloads an archive, checks its checksum and which release it is, then installs it.
install_url() { # install_url <archive url> <sha256 hex> [version it must be]
	PHASE=download; state running "$PHASE"
	local dir tar
	dir="$(mktemp -d "$APP_DIR/releases/.download.XXXXXX")"
	tar="$dir/release.tar.gz"
	log "indiriliyor: $1" "downloading: $1"
	watched "$(say "indirilemedi" "the download failed")" fetch_to "$1" "$tar" 600
	[ -n "$2" ] || fail "sürümün SHA-256 dosyası yok; kurulmadı" "the release has no SHA-256 file; it was not installed"
	echo "$2  $tar" | sha256sum -c --quiet || fail "SHA-256 uyuşmuyor; kurulmadı" "the SHA-256 does not match; it was not installed"
	log "SHA-256 doğrulandı" "SHA-256 verified"
	watched "$(say "arşiv açılamadı" "the archive could not be unpacked")" unpack "$tar" "$dir"
	rm -f "$tar"
	# the archive is the release that was asked for, said before anything of it is run
	local got; got="$(version_of "$dir")"
	if [ -n "${3:-}" ] && [ "$got" != "$3" ]; then
		fail "arşivdeki sürüm ($got) istenen sürüm ($3) değil; kurulmadı" "the release in the archive ($got) is not the one asked for ($3); it was not installed"
	fi
	if version_older "$got" "$(version_of "$PREV")"; then
		fail "arşivdeki sürüm ($got) çalışan sürümden ($(version_of "$PREV")) eski; eski bir sürüme Ayarlar › Güncelleme'deki sürüm listesinden dönülür" "the release in the archive ($got) is older than the running one ($(version_of "$PREV")); go back to an older release from the list under Settings › Updates"
	fi
	install_from "$dir"
}

# ---- fetch, install, verify ---------------------------------------------------------------------
if [ -z "$URL" ]; then
	install_from "$FROM"
else
	install_url "$URL" "$SHA" "$TARGET_VERSION"
fi
prune_failed_dbs "$DB" || true
state done "$PHASE"
exit 0
