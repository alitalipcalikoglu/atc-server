#!/usr/bin/env bash
# Self-update runner. Started by the agent as a transient systemd unit so that restarting the agent
# and the panel does not kill it. Writes its state to $STATE as JSON and its output to $LOG.
#   update.sh --id <id> (--from <dir> | --url <tarball> --sha256 <hex> --sig-url <signature>) [--token-file <f>]
#   update.sh --id <id> --switch <release dir>      # roll back / forward to an existing release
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

# Puts a snapshot back in place of the database; the current one is kept as <db>.failed-<stamp>.
db_restore() { # db_restore <snapshot> <db> <stamp>
	local owner group s
	owner="$(stat -c %U "$2" 2>/dev/null || echo root)"
	group="$(stat -c %G "$2" 2>/dev/null || echo root)"
	for s in "" -wal -shm; do
		if [ -e "$2$s" ]; then mv "$2$s" "$2.failed-$3$s" || return 1; fi
	done
	install -m 0644 -o "$owner" -g "$group" "$1" "$2"
}

# The tables and columns a release's code expects (its newest drizzle snapshot) that the database
# lacks, one per line; nothing when the release can read the database. A newer database that only
# added tables or columns fits an older release; one where a migration dropped or renamed something
# that release still uses does not.
schema_missing() { # schema_missing <release dir> <db>
	python3 -I - "$1/drizzle/meta" "$2" <<'PY'
import json, sqlite3, sys
meta, path = sys.argv[1], sys.argv[2]
entries = json.load(open(f"{meta}/_journal.json"))["entries"]
if not entries:
    sys.exit(0)
snap = json.load(open(f"{meta}/{entries[-1]['idx']:04d}_snapshot.json"))
db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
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

# A release archive is signed by the release workflow on GitHub (its key lives only there); the
# public half ships in every release as install/release-signing.pub. The running release's copy is
# what a download is checked against: a release that is not signed by that key is never installed.
verify_release() { # verify_release <file> <signature> <allowed signers file>
	[ -s "$2" ] && [ -s "$3" ] &&
		ssh-keygen -Y verify -f "$3" -I atc-server-release -n atc-server-release -s "$2" <"$1" >/dev/null 2>&1
}

# Keeps the newest <n> pre-update snapshots.
prune_snapshots() { # prune_snapshots <dir> <n>
	ls -1t "$1"/pre-update-*.db 2>/dev/null | tail -n +"$(($2 + 1))" | xargs -r rm -f
}

[ "${ATC_UPDATE_LIB:-}" = 1 ] && return 0

APP_DIR=/opt/atc-server
CONF_DIR=/etc/atc-server
RUN_DIR=/run/atc-server
LOG_DIR=/var/log/atc-server
ID="" FROM="" URL="" SHA="" SIG_URL="" TOKEN_FILE="" SWITCH=""
while [ $# -gt 0 ]; do
	case "$1" in
		--id) ID="$2"; shift 2 ;;
		--from) FROM="$2"; shift 2 ;;
		--url) URL="$2"; shift 2 ;;
		--sha256) SHA="$2"; shift 2 ;;
		--sig-url) SIG_URL="$2"; shift 2 ;;
		--token-file) TOKEN_FILE="$2"; shift 2 ;;
		--switch) SWITCH="$2"; shift 2 ;;
		*) echo "unknown argument: $1" >&2; exit 2 ;;
	esac
done
[ -n "$ID" ] || { echo "--id required" >&2; exit 2; }
mkdir -p "$LOG_DIR" "$RUN_DIR"
STATE="$RUN_DIR/update-$ID.json"
LOG="$LOG_DIR/update-$ID.log"
exec >>"$LOG" 2>&1
PREV="$(readlink -f "$APP_DIR/current" || true)"
PHASE=start
# one installation, update or restore at a time (install.sh and scripts/restore.mjs take it too);
# the installer this runs sees it held
if [ "${ATC_ADMIN_LOCK_HELD:-}" != 1 ]; then
	exec 9>/run/lock/atc-server-admin.lock
	if ! flock -n 9; then
		ID_BUSY=1
	fi
	export ATC_ADMIN_LOCK_HELD=1
fi
state() { # state <status> <phase> [error]
	printf '{"id":"%s","status":"%s","phase":"%s","previous":"%s","release":"%s","error":%s,"at":"%s"}\n' \
		"$ID" "$1" "$2" "$PREV" "${RELEASE:-}" "$(printf '%s' "${3:-}" | python3 -c 'import json,sys; s=sys.stdin.read(); print(json.dumps(s) if s else "null")')" \
		"$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE.tmp" && mv "$STATE.tmp" "$STATE"
}
log() { printf '%s ==> %s\n' "$(date -u +%H:%M:%S)" "$*"; }
fail() { log "FAILED: $*"; state failed "$PHASE" "$*"; exit 1; }
port() { sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -1; }
health() { # health <expected version> [deep: the agent of that version and Caddy answer too]
	local p; p="$(port)"; p="${p:-3900}"
	for _ in $(seq 1 45); do
		sleep 2
		local body; body="$(curl -fsS -m 10 "http://127.0.0.1:$p/api/health${2:+?deep=1}" 2>/dev/null || true)"
		if printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q "\"version\":\"$1\""; then return 0; fi
	done
	return 1
}
units_from() { # units_from <release dir>
	install -m 0644 "$1/install/atc-agent.service" /etc/systemd/system/atc-agent.service
	install -m 0644 "$1/install/atc-panel.service" /etc/systemd/system/atc-panel.service
	install -m 0644 "$1/install/pm2-root.service" /etc/systemd/system/pm2-root.service 2>/dev/null || true
	systemctl daemon-reload
}
version_of() { node -p "require('$1/package.json').version" 2>/dev/null || echo unknown; }
export PATH="$APP_DIR/runtime/node/bin:$PATH"
DB="$(db_path "$CONF_DIR")"
SNAPSHOT=""
SCHEMA_CHANGED=0
# rolls the code back to $PREV and, when the new release changed the schema, the database too;
# echoes what was done for the state message
roll_back() {
	units_from "$PREV"; ln -sfn "$PREV" "$APP_DIR/current"
	if [ "$SCHEMA_CHANGED" = 1 ] && [ -n "$SNAPSHOT" ] && [ -s "$SNAPSHOT" ]; then
		systemctl stop atc-panel
		local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
		if db_restore "$SNAPSHOT" "$DB" "$stamp"; then
			log "database restored to its state before the update; the new one is kept as $DB.failed-$stamp"
			ROLLED_DB="; database restored to its state before the update"
		else
			log "database restore failed; the snapshot is $SNAPSHOT"
			ROLLED_DB="; database restore failed, snapshot kept at $SNAPSHOT"
		fi
	fi
	systemctl restart atc-agent atc-panel
}
ROLLED_DB=""
[ -z "${ID_BUSY:-}" ] || fail "another installation, update or restore is running"
state running "$PHASE"

# ---- switch to an existing release (rollback) ---------------------------------------------------
if [ -n "$SWITCH" ]; then
	RELEASE="$SWITCH"
	[ -d "$RELEASE/server" ] || fail "release not found: $RELEASE"
	PHASE=switch; state running "$PHASE"
	log "switching $PREV -> $RELEASE"
	# a manual switch keeps the database: one the release cannot read is refused before anything moves
	if [ -n "$PREV" ] && schema_changed "$RELEASE" "$PREV"; then
		missing="$(schema_missing "$RELEASE" "$DB")" || fail "the database schema could not be compared with $(version_of "$RELEASE")"
		if [ -n "$missing" ]; then
			log "the database lacks what $(version_of "$RELEASE") reads: $(printf '%s' "$missing" | tr '\n' ',' | sed 's/,$//')"
			fail "the database was changed by a newer release and $(version_of "$RELEASE") cannot read it; restore a snapshot from before that update (/var/backups/atc-server/pre-update-*.db) first"
		fi
		log "the database has migrations $(version_of "$RELEASE") does not know; they only added tables or columns, so it reads it"
	fi
	units_from "$RELEASE"
	ln -sfn "$RELEASE" "$APP_DIR/current"
	(cd "$RELEASE" && node scripts/setup.mjs --install --yes >/dev/null 2>&1) || log "setup refresh skipped"
	systemctl restart atc-agent atc-panel
	PHASE=verify; state running "$PHASE"
	if health "$(version_of "$RELEASE")"; then state done "$PHASE"; log "switched to $(version_of "$RELEASE")"; exit 0; fi
	# the release did not come up: back to the one that ran (the database was not touched)
	if [ -n "$PREV" ] && [ "$PREV" != "$RELEASE" ]; then
		log "panel did not come back healthy on $RELEASE; switching back to $PREV"
		roll_back
		if health "$(version_of "$PREV")"; then state rolled_back "$PHASE" "$(version_of "$RELEASE") did not start; switched back to $(version_of "$PREV")"; exit 1; fi
	fi
	fail "panel did not come back healthy on $RELEASE"
fi

# ---- backup -------------------------------------------------------------------------------------
PHASE=backup; state running "$PHASE"
if [ -n "$PREV" ] && [ -f "$PREV/scripts/backup.mjs" ]; then
	(cd "$PREV" && node scripts/backup.mjs) && log "panel database backed up" || fail "backup failed"
fi
if [ -n "$PREV" ] && [ -f "$DB" ]; then
	SNAPSHOT="/var/backups/atc-server/pre-update-$ID.db"
	install -d -m 0750 /var/backups/atc-server
	db_snapshot "$PREV" "$DB" "$SNAPSHOT" && log "database snapshot for a rollback: $SNAPSHOT" || fail "database snapshot failed"
	prune_snapshots /var/backups/atc-server 3
fi

# ---- fetch source --------------------------------------------------------------------------------
PHASE=download; state running "$PHASE"
if [ -n "$URL" ]; then
	FROM="$(mktemp -d "$APP_DIR/releases/.download.XXXXXX")"
	TAR="$FROM/release.tar.gz"
	log "downloading $URL"
	if [ -n "$TOKEN_FILE" ] && [ -s "$TOKEN_FILE" ]; then
		curl -fL --retry 3 -m 600 -H "@$TOKEN_FILE" -H "Accept: application/octet-stream" -o "$TAR" "$URL" || fail "download failed"
	else
		curl -fL --retry 3 -m 600 -H "Accept: application/octet-stream" -o "$TAR" "$URL" || fail "download failed"
	fi
	[ -n "$SHA" ] || fail "no checksum for the release: it is not installed"
	echo "$SHA  $TAR" | sha256sum -c --quiet || fail "checksum mismatch"
	log "checksum ok"
	[ -n "$SIG_URL" ] || fail "the release has no signature: it is not installed"
	if [ -n "$TOKEN_FILE" ] && [ -s "$TOKEN_FILE" ]; then
		curl -fsSL --retry 3 -m 60 -H "@$TOKEN_FILE" -H "Accept: application/octet-stream" -o "$TAR.sig" "$SIG_URL" || fail "signature download failed"
	else
		curl -fsSL --retry 3 -m 60 -H "Accept: application/octet-stream" -o "$TAR.sig" "$SIG_URL" || fail "signature download failed"
	fi
	verify_release "$TAR" "$TAR.sig" "$PREV/install/release-signing.pub" || fail "the release signature does not check out: it is not installed"
	log "signature ok"
	rm -f "$TAR.sig"
	tar -xzf "$TAR" -C "$FROM" --strip-components=1 || fail "archive extraction failed"
	rm -f "$TAR"
fi
[ -f "$FROM/package.json" ] || fail "no package.json in $FROM"
[ -f "$FROM/install.sh" ] || fail "no install.sh in $FROM"
NEW_VERSION="$(version_of "$FROM")"
if [ -n "$PREV" ] && schema_changed "$PREV" "$FROM"; then
	SCHEMA_CHANGED=1
	log "the new release changes the database schema; a rollback restores the database too"
fi
log "updating $(version_of "$PREV") -> $NEW_VERSION"

# ---- build + swap through the installer (it stages, builds, swaps, restarts) -----------------------
PHASE=build; state running "$PHASE"
if ! bash "$FROM/install.sh" --from "$FROM" --yes; then
	# the installer swaps only after a successful build, so a failure here leaves the old release live
	CUR="$(readlink -f "$APP_DIR/current" || true)"
	if [ "$CUR" != "$PREV" ] && [ -n "$PREV" ]; then
		log "installer failed after the swap; rolling back"
		roll_back
		state rolled_back "$PHASE" "installer failed; previous release restored$ROLLED_DB"
	else
		state failed "$PHASE" "installer failed; previous release still live"
	fi
	exit 1
fi
RELEASE="$(readlink -f "$APP_DIR/current")"
case "$FROM" in "$APP_DIR"/releases/.download.*) rm -rf "$FROM" ;; esac

# ---- verify, roll back when the new panel does not answer -------------------------------------------
PHASE=verify; state running "$PHASE"
if health "$NEW_VERSION" deep; then
	state done "$PHASE"
	log "update to $NEW_VERSION verified"
	exit 0
fi
log "new panel unhealthy; rolling back to $PREV"
if [ -n "$PREV" ] && [ -d "$PREV" ]; then
	roll_back
	if health "$(version_of "$PREV")"; then state rolled_back "$PHASE" "new release failed the health check; previous release restored$ROLLED_DB"; exit 1; fi
fi
fail "new release failed the health check and rollback did not recover"
