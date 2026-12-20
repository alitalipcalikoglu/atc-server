#!/usr/bin/env bash
# A release switch that survives a power cut. install.sh writes, before it switches, a record of the
# switch to disk (fsync'ed): the release that ran, the new one, the configuration as it was, the Caddy
# override and the database snapshot. The record moves on to `healthy` once the new release answered
# and goes away when the update ended. A switch cut off in between (power loss, kernel panic, kill)
# leaves the record behind; at the next boot atc-update-recover.service runs this script before the
# agent, the panel and Caddy start:
#   switching / rolling_back  the new release never answered: back to the one that ran (its units,
#                             configuration, Caddy override and, when the schema changed, database)
#   healthy                   the new release answered; only the cleanup was left: it is finished
#   rolled_back               the rollback ended (the release before did not answer): record dropped
# install.sh sources it with ATC_TXN_LIB=1 for the txn_* functions; installed as
# /opt/atc-server/bin/atc-update-recover. ATC_ROOT prefixes every path (tests run it on a temp root)
# and ATC_SYSTEMCTL replaces systemctl.
set -uo pipefail

TXN_ROOT="${ATC_ROOT:-}"
TXN_APP="$TXN_ROOT/opt/atc-server"
TXN_DATA="$TXN_ROOT/var/lib/atc-server"
TXN_DIR="$TXN_DATA/.update"
TXN_CONF="$TXN_ROOT/etc/atc-server"
TXN_UNITS="$TXN_ROOT/etc/systemd/system"
TXN_BACKUPS="$TXN_ROOT/var/backups/atc-server"
TXN_LOCK="$TXN_ROOT/run/lock/atc-server-admin.lock"

txn_log() { printf 'atc-update-recover: %s\n' "$*" >&2; }

# Writes <file> through a temp file, fsync'ed, renamed into place, and the folder fsync'ed: after a
# power cut the file is either the old one or the new one, never empty.
txn_write() { # txn_write <file> <content>
	(umask 077 && printf '%s' "$2" >"$1.tmp") && sync -- "$1.tmp" && mv -f "$1.tmp" "$1" &&
		sync -- "$(dirname "$1")"
}

# The value of <key> in the record.
txn_get() { # txn_get <key>
	sed -n "s/^$1=//p" "$TXN_DIR/state" 2>/dev/null | head -1
}

# Records a switch about to happen, with copies of what it changes. Everything written before is
# flushed to disk first (the new release, the configuration copy), then the record itself.
txn_begin() { # txn_begin <previous release> <new release> <new version> <snapshot or ""> <schema changed 0|1>
	rm -rf "$TXN_DIR"
	install -d -m 0700 "$TXN_DIR" "$TXN_DIR/conf" || return 1
	cp -a "$TXN_CONF/." "$TXN_DIR/conf/" || return 1
	cp -a "$TXN_UNITS/caddy.service.d/atc.conf" "$TXN_DIR/caddy.conf" 2>/dev/null || true
	sync
	txn_write "$TXN_DIR/state" "phase=switching
previous=$1
release=$2
version=$3
snapshot=$4
schema_changed=$5
" && sync -- "$TXN_DATA"
}

# Moves the record on to <phase>.
txn_phase() { # txn_phase <switching|rolling_back|rolled_back|healthy>
	[ -f "$TXN_DIR/state" ] || return 0
	txn_write "$TXN_DIR/state" "$(sed "s/^phase=.*/phase=$1/" "$TXN_DIR/state")
"
}

# The update ended: the record and its copies go.
txn_end() {
	rm -rf "$TXN_DIR" && sync -- "$TXN_DATA"
}

# Points current at a release in one rename (as install/update.sh's point_current).
txn_point_current() { # txn_point_current <release dir>
	ln -sfn "$1" "$TXN_APP/current.new" && mv -Tf "$TXN_APP/current.new" "$TXN_APP/current"
}

# A release folder the record may name: a direct child of the releases folder, never a hidden one.
txn_release_ok() { # txn_release_ok <path>
	case "$1" in
		"$TXN_APP"/releases/*) ;;
		*) return 1 ;;
	esac
	local name="${1#"$TXN_APP"/releases/}"
	[ -n "$name" ] && [ "${name#*/}" = "$name" ] && [ "${name#.}" = "$name" ] && [ -d "$1" ] && [ ! -L "$1" ]
}

# The record must be this user's (root's) and writable by nobody else: the panel's user owns the data
# folder, and a record it could write would choose what root restores.
txn_trusted() {
	local me f
	me="$(id -u)"
	for f in "$TXN_DIR" "$TXN_DIR/state"; do
		[ ! -L "$f" ] || return 1
		[ "$(stat -c %u "$f" 2>/dev/null)" = "$me" ] || return 1
		[ $((0$(stat -c %a "$f") & 022)) = 0 ] || return 1
	done
}

txn_systemctl() { ${ATC_SYSTEMCTL:-systemctl} "$@"; }

# Back to the release that ran: current, units, Caddy override, configuration, database.
txn_roll_back() {
	local prev="$1" new="$2" snapshot schema db owner group stamp s u
	snapshot="$(txn_get snapshot)"
	schema="$(txn_get schema_changed)"
	txn_phase rolling_back
	txn_point_current "$prev" || return 1
	for u in atc-agent atc-panel pm2-root; do
		[ -f "$prev/install/$u.service" ] && install -m 0644 "$prev/install/$u.service" "$TXN_UNITS/$u.service"
	done
	if [ -f "$TXN_DIR/caddy.conf" ]; then
		install -d "$TXN_UNITS/caddy.service.d"
		install -m 0644 "$TXN_DIR/caddy.conf" "$TXN_UNITS/caddy.service.d/atc.conf"
	fi
	cp -a "$TXN_DIR/conf/." "$TXN_CONF/" || return 1
	# the new release's migrations may have run before the cut: the snapshot from before it goes back
	if [ "$schema" = 1 ] && [ -n "$snapshot" ] && [ -s "$snapshot" ]; then
		case "$snapshot" in
			"$TXN_BACKUPS"/pre-update-*.db) ;;
			*) txn_log "snapshot outside $TXN_BACKUPS: $snapshot; database left as it is"; snapshot="" ;;
		esac
	else
		snapshot=""
	fi
	if [ -n "$snapshot" ]; then
		db="$(sed -n 's/^DATABASE_URL=//p' "$TXN_CONF/panel.env" 2>/dev/null | head -1)"
		db="$TXN_ROOT${db:-/var/lib/atc-server/panel.db}"
		owner="$(stat -c %U "$db" 2>/dev/null || echo root)"
		group="$(stat -c %G "$db" 2>/dev/null || echo root)"
		stamp="$(date -u +%Y%m%dT%H%M%SZ)"
		for s in "" -wal -shm; do
			if [ -e "$db$s" ]; then mv "$db$s" "$db.failed-$stamp$s" || return 1; fi
		done
		install -m 0644 -o "$owner" -g "$group" "$snapshot" "$db" || return 1
		txn_log "database restored to its state before the update; the other one is $db.failed-$stamp"
	fi
	sync
	txn_systemctl daemon-reload || true
	txn_log "the update to $(txn_get version) was cut off; back to $(basename "$prev")"
	return 0
}

# Releases half made when the power went (never a release in use: those have no dot).
txn_clean_leftovers() {
	rm -rf "$TXN_APP"/releases/.staging.* "$TXN_APP"/releases/.download.* "$TXN_DATA"/.preflight.* \
		"$TXN_APP/current.new" 2>/dev/null
	return 0
}

txn_recover() {
	local phase prev new
	# an installation, update or restore that runs now owns the record
	if [ -d "$(dirname "$TXN_LOCK")" ]; then
		exec 8>"$TXN_LOCK"
		flock -n 8 || { txn_log "an installation or update is running; nothing done"; return 0; }
	fi
	if [ ! -e "$TXN_DIR/state" ]; then
		txn_clean_leftovers
		return 0
	fi
	txn_trusted || { txn_log "$TXN_DIR is not root's alone; ignored"; return 1; }
	phase="$(txn_get phase)"
	prev="$(txn_get previous)"
	new="$(txn_get release)"
	case "$phase" in
		healthy)
			# the new release answered before the cut; its cleanup is what was left
			if txn_release_ok "$new"; then txn_point_current "$new"; fi
			txn_end
			txn_log "the update to $(basename "$new") had answered; finished"
			;;
		rolled_back)
			txn_end
			;;
		switching | rolling_back)
			txn_release_ok "$prev" || { txn_log "the release before the update is not a release folder: $prev"; return 1; }
			txn_roll_back "$prev" "$new" || { txn_log "the rollback failed; the record stays for the next try"; return 1; }
			txn_end
			;;
		*)
			txn_log "unknown phase: $phase"
			return 1
			;;
	esac
	txn_clean_leftovers
}

[ "${ATC_TXN_LIB:-}" = 1 ] && return 0
txn_recover
