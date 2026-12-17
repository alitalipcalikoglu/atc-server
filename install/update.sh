#!/usr/bin/env bash
# Self-update runner. Started by the agent as a transient systemd unit so that restarting the agent
# and the panel does not kill it. Writes its state to $STATE as JSON and its output to $LOG.
#   update.sh --id <id> (--from <dir> | --url <tarball> [--sha256 <hex>] [--sig-url <url>]
#             [--require-signature]) [--token-file <f>]
# A signature is checked against install/release-key.pub of the release that is running now.
#   update.sh --id <id> --switch <release dir>      # roll back / forward to an existing release
set -uo pipefail
# the ATC_* paths are for scripts/update-signature.test.mjs
APP_DIR=${ATC_APP_DIR:-/opt/atc-server}
CONF_DIR=/etc/atc-server
RUN_DIR=${ATC_RUN_DIR:-/run/atc-server}
LOG_DIR=${ATC_LOG_DIR:-/var/log/atc-server}
ID="" FROM="" URL="" SHA="" TOKEN_FILE="" SWITCH="" SIG_URL="" REQUIRE_SIG=0
while [ $# -gt 0 ]; do
	case "$1" in
		--id) ID="$2"; shift 2 ;;
		--from) FROM="$2"; shift 2 ;;
		--url) URL="$2"; shift 2 ;;
		--sha256) SHA="$2"; shift 2 ;;
		--token-file) TOKEN_FILE="$2"; shift 2 ;;
		--switch) SWITCH="$2"; shift 2 ;;
		--sig-url) SIG_URL="$2"; shift 2 ;;
		--require-signature) REQUIRE_SIG=1; shift ;;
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
state() { # state <status> <phase> [error]
	printf '{"id":"%s","status":"%s","phase":"%s","previous":"%s","release":"%s","error":%s,"at":"%s"}\n' \
		"$ID" "$1" "$2" "$PREV" "${RELEASE:-}" "$(printf '%s' "${3:-}" | python3 -c 'import json,sys; s=sys.stdin.read(); print(json.dumps(s) if s else "null")')" \
		"$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE.tmp" && mv "$STATE.tmp" "$STATE"
}
log() { printf '%s ==> %s\n' "$(date -u +%H:%M:%S)" "$*"; }
fail() { log "FAILED: $*"; state failed "$PHASE" "$*"; exit 1; }
port() { sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -1; }
health() { # health <expected version>
	local p; p="$(port)"; p="${p:-3900}"
	for _ in $(seq 1 45); do
		sleep 2
		local body; body="$(curl -fsS -m 3 "http://127.0.0.1:$p/api/health" 2>/dev/null || true)"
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
state running "$PHASE"

# ---- switch to an existing release (rollback) ---------------------------------------------------
if [ -n "$SWITCH" ]; then
	RELEASE="$SWITCH"
	[ -d "$RELEASE/server" ] || fail "release not found: $RELEASE"
	PHASE=switch; state running "$PHASE"
	log "switching $PREV -> $RELEASE"
	units_from "$RELEASE"
	ln -sfn "$RELEASE" "$APP_DIR/current"
	(cd "$RELEASE" && node scripts/setup.mjs --install --yes >/dev/null 2>&1) || log "setup refresh skipped"
	systemctl restart atc-agent atc-panel
	PHASE=verify; state running "$PHASE"
	if health "$(version_of "$RELEASE")"; then state done "$PHASE"; log "switched to $(version_of "$RELEASE")"; exit 0; fi
	fail "panel did not come back healthy on $RELEASE"
fi

# ---- backup -------------------------------------------------------------------------------------
PHASE=backup; state running "$PHASE"
if [ -n "$PREV" ] && [ -f "$PREV/scripts/backup.mjs" ]; then
	(cd "$PREV" && node scripts/backup.mjs) && log "panel database backed up" || fail "backup failed"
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
	if [ -n "$SHA" ]; then
		echo "$SHA  $TAR" | sha256sum -c --quiet || fail "checksum mismatch"
		log "checksum ok"
	fi
	if [ -n "$SIG_URL" ]; then
		AUTH=(); [ -n "$TOKEN_FILE" ] && [ -s "$TOKEN_FILE" ] && AUTH=(-H "@$TOKEN_FILE")
		curl -fsSL --retry 3 -m 60 "${AUTH[@]}" -H "Accept: application/octet-stream" -o "$TAR.sig" "$SIG_URL" || fail "signature download failed"
		# the copy of this script runs from /run, so the key comes from the running release
		KEY="$PREV/install/release-key.pub"
		[ -s "$KEY" ] || fail "no release key at $KEY"
		openssl pkeyutl -verify -pubin -inkey "$KEY" -rawin -in "$TAR" -sigfile "$TAR.sig" >/dev/null 2>&1 \
			|| fail "signature check failed: the package was not published by ATC Server"
		rm -f "$TAR.sig"
		log "signature ok"
	elif [ "$REQUIRE_SIG" = 1 ]; then
		fail "the release has no signature; an unsigned package is not installed"
	fi
	tar -xzf "$TAR" -C "$FROM" --strip-components=1 || fail "archive extraction failed"
	rm -f "$TAR"
fi
[ -f "$FROM/package.json" ] || fail "no package.json in $FROM"
[ -f "$FROM/install.sh" ] || fail "no install.sh in $FROM"
NEW_VERSION="$(version_of "$FROM")"
log "updating $(version_of "$PREV") -> $NEW_VERSION"

# ---- build + swap through the installer (it stages, builds, swaps, restarts) -----------------------
PHASE=build; state running "$PHASE"
if ! bash "$FROM/install.sh" --from "$FROM" --yes; then
	# the installer swaps only after a successful build, so a failure here leaves the old release live
	CUR="$(readlink -f "$APP_DIR/current" || true)"
	if [ "$CUR" != "$PREV" ] && [ -n "$PREV" ]; then
		log "installer failed after the swap; rolling back"
		units_from "$PREV"; ln -sfn "$PREV" "$APP_DIR/current"; systemctl restart atc-agent atc-panel
		state rolled_back "$PHASE" "installer failed; previous release restored"
	else
		state failed "$PHASE" "installer failed; previous release still live"
	fi
	exit 1
fi
RELEASE="$(readlink -f "$APP_DIR/current")"
case "$FROM" in "$APP_DIR"/releases/.download.*) rm -rf "$FROM" ;; esac

# ---- verify, roll back when the new panel does not answer -------------------------------------------
PHASE=verify; state running "$PHASE"
if health "$NEW_VERSION"; then
	state done "$PHASE"
	log "update to $NEW_VERSION verified"
	exit 0
fi
log "new panel unhealthy; rolling back to $PREV"
if [ -n "$PREV" ] && [ -d "$PREV" ]; then
	units_from "$PREV"; ln -sfn "$PREV" "$APP_DIR/current"; systemctl restart atc-agent atc-panel
	if health "$(version_of "$PREV")"; then state rolled_back "$PHASE" "new release failed the health check; previous release restored"; exit 1; fi
fi
fail "new release failed the health check and rollback did not recover"
