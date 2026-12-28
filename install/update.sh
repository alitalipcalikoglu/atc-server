#!/usr/bin/env bash
# Self-update runner. Started by the agent as a transient systemd unit so that restarting the agent
# and the panel does not kill it. Writes its state to $STATE as JSON and its output to $LOG.
#   update.sh --id <id> (--from <dir> | --url <tarball> --sha256 <hex> --sig-url <signature>
#             [--repo owner/name --version <target version> [--prerelease]]) [--token-file <f>]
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

# The settings as they are before a release that may rewrite them, and the way back to them. The same
# two copies as the record of a switch (install/update-txn.sh), so either can be put back from.
settings_keep() { # settings_keep <settings folder> <Caddy override> <copies folder>
	install -d -m 0700 "$3" "$3/conf" && cp -a "$1/." "$3/conf/" || return 1
	if [ -f "$2" ]; then cp -a "$2" "$3/caddy.conf"; fi
}
# (CADDY_MOVED=1: Caddy has to be restarted to run with the override that came back)
CADDY_MOVED=0
settings_back() { # settings_back <copies folder> <settings folder> <Caddy override>
	[ -d "$1/conf" ] && cp -a "$1/conf/." "$2/" || return 1
	if [ -f "$1/caddy.conf" ] && ! cmp -s "$1/caddy.conf" "$3"; then
		install -D -m 0644 "$1/caddy.conf" "$3" || return 1
		CADDY_MOVED=1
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

# ---- signing-key rotations: walking through the releases in between ------------------------------
# A server trusts the keys its release lists: the active one and the next one. A rotation makes the
# next key the active one, so a server that missed several rotations trusts no key the newest release
# is signed with. The newest release signed by a key it does trust is a step it can take, and that
# release trusts the key of the release after it: the update installs the steps one by one, each
# checked like any update, until the newest release is signed by a key it trusts.

# Succeeds when the signature was made by a key in the allowed-signers file. Only the signer is
# compared here (to choose a step); verify_release checks the archive before it is installed.
signer_trusted() { # signer_trusted <signature> <allowed signers file>
	[ -s "$1" ] && [ -s "$2" ] &&
		ssh-keygen -Y find-principals -s "$1" -f "$2" 2>/dev/null | grep -qx atc-server-release
}

# The published releases between <current> and <target> (both left out), newest first, one per line:
# <version> <archive url> <sha256 url> <signature url>. Reads GitHub's release list (a JSON array)
# on stdin; a release without its archive, checksum and signature, a draft, a prerelease (unless
# asked for) or an asset outside https is no step.
release_steps() { # release_steps <current version> <target version> <prereleases 0|1> [public addresses 0|1]
	python3 -I -c '
import json, re, sys
def key(v):
    m = re.match(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$", v.strip())
    if not m:
        return None
    return (int(m[1]), int(m[2]), int(m[3]), 0 if m[4] else 1, m[4] or "")
cur, target, pre = key(sys.argv[1]), key(sys.argv[2]), sys.argv[3] == "1"
# without a token the files come from their public addresses, which the hourly limit of the API does not count
where = "browser_download_url" if len(sys.argv) > 4 and sys.argv[4] == "1" else "url"
if cur is None or target is None:
    sys.exit(2)
steps = []
for r in json.load(sys.stdin):
    if not isinstance(r, dict) or r.get("draft") or (r.get("prerelease") and not pre):
        continue
    k = key(str(r.get("tag_name", "")))
    if k is None or not (cur < k < target):
        continue
    assets = {a.get("name"): a.get(where) or a.get("url", "") for a in r.get("assets") or [] if isinstance(a, dict)}
    tar = next((n for n in assets if re.fullmatch(r"atc-server-[0-9A-Za-z.-]+\.tar\.gz", n or "")), None)
    if not tar:
        continue
    urls = [assets.get(tar), assets.get(tar + ".sha256"), assets.get(tar + ".sig")]
    if not all(u and re.fullmatch(r"https://[^\s]+", u) for u in urls):
        continue
    steps.append((k, str(r["tag_name"]).lstrip("v"), urls))
for k, v, urls in sorted(steps, reverse=True):
    print(v, *urls)
' "$@"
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

# The next step: the newest release on stdin (release_steps lines) whose signature a key in
# <allowed> made. Prints its line; its signature is left as <dir>/step.sig.
next_step() { # next_step <allowed signers> <dir>
	local v tar sha sig
	while read -r v tar sha sig; do
		[ -n "$sig" ] || continue
		rm -f "$2/step.sig"
		fetch_to "$sig" "$2/step.sig" 60 || continue
		if signer_trusted "$2/step.sig" "$1"; then
			printf '%s %s %s %s\n' "$v" "$tar" "$sha" "$sig"
			return 0
		fi
	done
	rm -f "$2/step.sig"
	return 1
}

# Every release of the repository as one list in <dir>/releases.json. GitHub gives a hundred at a time:
# with the first page alone, a server older than the hundredth release found no step to go through.
all_releases() { # all_releases <dir>
	local page hdr=()
	if [ -n "${TOKEN_FILE:-}" ] && [ -s "$TOKEN_FILE" ]; then hdr=(-H "@$TOKEN_FILE"); fi
	echo '[]' >"$1/releases.part"
	for page in $(seq 1 20); do
		curl -fsSL --retry 3 -m 60 "${hdr[@]}" -H "Accept: application/vnd.github+json" \
			-o "$1/page.json" "https://api.github.com/repos/$REPO/releases?per_page=100&page=$page" || return 1
		# adds the page to the list; 3: it was the last one
		python3 -I -c '
import json, sys
whole, page = (json.load(open(p)) for p in sys.argv[1:3])
if not isinstance(page, list):
    sys.exit(1)
with open(sys.argv[1], "w") as f:
    json.dump(whole + page, f)
sys.exit(0 if len(page) == 100 else 3)' "$1/releases.part" "$1/page.json" && continue
		[ $? -eq 3 ] || return 1
		break
	done
	mv "$1/releases.part" "$1/releases.json"
	rm -f "$1/page.json"
}

# Installs the target (--url, its checksum, its signature in <dir>/target.sig) with install_url; while
# its key is not trusted yet, first the release in between that is (a step), then again from there.
# Each step is a whole update, checked and verified; a cut-off walk resumes from the step it reached.
walk_to_target() { # walk_to_target <dir>
	local step line step_version step_tar step_sha step_hex
	# at most 10 steps: a rotation is rare, and every step moves to a newer release
	for step in $(seq 1 11); do
		if signer_trusted "$1/target.sig" "$PREV/install/release-signing.pub"; then
			install_url "$URL" "$SHA" "$1/target.sig" "$TARGET_VERSION"
			return 0
		fi
		[ "$step" -le 10 ] || fail "arada çok fazla imza anahtarı değişikliği var" "there are too many changes of the signing key in between"
		# a key this release does not trust yet (or none): the newest release in between that it does
		[ -n "$REPO" ] && [ -n "$TARGET_VERSION" ] || fail "sürümün imzası doğrulanamadı; kurulmadı" "the signature of the release could not be verified; it was not installed"
		log "sürümü imzalayan anahtarı $(version_of "$PREV") tanımıyor; aradaki bir sürüm aranıyor" "$(version_of "$PREV") does not know the key that signed the release; looking for a release in between"
		if [ ! -s "$1/releases.json" ]; then
			all_releases "$1" || fail "sürüm listesi okunamadı" "the list of releases could not be read"
		fi
		line="$(release_steps "$(version_of "$PREV")" "$TARGET_VERSION" "$PRERELEASE" "$([ -n "${TOKEN_FILE:-}" ] && [ -s "$TOKEN_FILE" ] && echo 0 || echo 1)" <"$1/releases.json" |
			next_step "$PREV/install/release-signing.pub" "$1")" ||
			fail "$(version_of "$PREV") ile $TARGET_VERSION arasında bu sunucunun güvendiği anahtarla imzalanmış sürüm yok; en yeni install.sh ile elle kurun (docs/surum-imzasi.md)" "no release between $(version_of "$PREV") and $TARGET_VERSION is signed with a key this server trusts; install by hand with the newest install.sh (docs/en/release-signing.md)"
		read -r step_version step_tar step_sha _ <<<"$line"
		rm -f "$1/step.sha256"
		fetch_to "$step_sha" "$1/step.sha256" 60 || fail "SHA-256 dosyası indirilemedi" "the SHA-256 file could not be downloaded"
		step_hex="$(grep -oE '[0-9a-f]{64}' "$1/step.sha256" | head -1)"
		log "$step. adım: $(version_of "$PREV") -> $step_version, güvenilen anahtarla imzalı; sonraki anahtarı bu sürüm tanıyor" "step $step: $(version_of "$PREV") -> $step_version, signed with a trusted key; this release knows the next key"
		install_url "$step_tar" "$step_hex" "$1/step.sig" "$step_version"
		PREV="$(readlink -f "$APP_DIR/current")"
	done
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
LOG_DIR=/var/log/atc-server
ID="" FROM="" URL="" SHA="" SIG_URL="" TOKEN_FILE="" SWITCH="" REPO="" TARGET_VERSION="" PRERELEASE=0
while [ $# -gt 0 ]; do
	case "$1" in
		--id) ID="$2"; shift 2 ;;
		--from) FROM="$2"; shift 2 ;;
		--url) URL="$2"; shift 2 ;;
		--sha256) SHA="$2"; shift 2 ;;
		--sig-url) SIG_URL="$2"; shift 2 ;;
		--token-file) TOKEN_FILE="$2"; shift 2 ;;
		--switch) SWITCH="$2"; shift 2 ;;
		# where to find the releases in between when the target is signed by a key not trusted yet
		--repo) REPO="$2"; shift 2 ;;
		--version) TARGET_VERSION="$2"; shift 2 ;;
		--prerelease) PRERELEASE=1; shift ;;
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
STEPS=""
WORK=""
KEPT=""
tidy() {
	if [ -n "$WORK" ]; then
		# the backup did not end: an archive newer than its work folder is half a one
		find /var/backups/atc-server -maxdepth 1 -name 'atc-*.tar.gz' -newer "$WORK" -delete 2>/dev/null
		rm -rf "$WORK"
		WORK=""
	fi
	[ -z "$TOKEN_FILE" ] || rm -f "$TOKEN_FILE"
	# (the record of a switch is removed by the switch itself)
	case "$KEPT" in /var/backups/atc-server/.settings.*) rm -rf "$KEPT" ;; esac
	[ -z "$STEPS" ] || rm -rf "$STEPS"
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
fail() { log "HATA: $1" "ERROR: ${2:-$1}"; state failed "$PHASE" "$(say "$@")"; exit 1; }
port() { sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -1; }
health() { # health <expected version> [deep: the agent of that version and Caddy answer too]
	local p; p="$(port)"; p="${p:-3900}"
	for _ in $(seq 1 45); do
		sleep 2
		# its own socket when that release has one: the port may be another program's (server/listen.mjs)
		local sock=""; [ ! -S /run/atc-panel/panel.sock ] || sock=/run/atc-panel/panel.sock
		local body; body="$(curl -fsS -m 10 ${sock:+--unix-socket "$sock"} "http://127.0.0.1:$p/api/health${2:+?deep=1}" 2>/dev/null || true)"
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
	[ -z "$KEPT" ] || settings_back "$KEPT" "$CONF_DIR" "$CADDY_CONF" || log "önceki ayarlar geri konamadı; kopyası: $KEPT" "the earlier settings could not be put back; copy: $KEPT"
	units_from "$PREV"; point_current "$PREV" "$APP_DIR"
	node="$(node_of "$PREV" || true)"
	node="${node:-$NODE_BEFORE}"
	if [ -n "$node" ] && [ -x "$node/bin/node" ]; then point_node "$node" "$APP_DIR"; fi
	if [ "$SCHEMA_CHANGED" = 1 ] && [ -n "$SNAPSHOT" ] && [ -s "$SNAPSHOT" ]; then
		systemctl stop atc-panel
		local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
		if db_restore "$SNAPSHOT" "$DB" "$stamp"; then
			log "veritabanı güncelleme öncesine döndü; yenisi $DB.failed-$stamp olarak duruyor" "the database is back as it was before the update; the newer one is kept as $DB.failed-$stamp"
			ROLLED_DB="; database restored to its state before the update"
		else
			log "veritabanı geri yüklenemedi; kopyası: $SNAPSHOT" "the database could not be restored; copy: $SNAPSHOT"
			ROLLED_DB="; database restore failed, snapshot kept at $SNAPSHOT"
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
	# a manual switch keeps the database: one the release cannot read is refused before anything moves
	if [ -n "$PREV" ] && schema_changed "$RELEASE" "$PREV"; then
		missing="$(schema_missing "$RELEASE" "$DB")" || fail "veritabanının şeması $(version_of "$RELEASE") ile karşılaştırılamadı" "the schema of the database could not be compared with $(version_of "$RELEASE")"
		if [ -n "$missing" ]; then
			log "$(version_of "$RELEASE") sürümünün okuduğu şu alanlar veritabanında yok: $(printf '%s' "$missing" | tr '\n' ',' | sed 's/,$//')" "the database lacks these fields that $(version_of "$RELEASE") reads: $(printf '%s' "$missing" | tr '\n' ',' | sed 's/,$//')"
			fail "veritabanını daha yeni bir sürüm değiştirmiş, $(version_of "$RELEASE") okuyamıyor; önce o güncellemeden önceki kopyayı geri yükleyin (/var/backups/atc-server/pre-update-*.db)" "a newer release has changed the database and $(version_of "$RELEASE") cannot read it; first restore the copy from before that update (/var/backups/atc-server/pre-update-*.db)"
		fi
		log "veritabanında $(version_of "$RELEASE") sürümünün bilmediği değişiklikler var; yalnızca tablo ya da sütun eklemişler, sürüm okuyabiliyor" "the database has changes $(version_of "$RELEASE") does not know; they only added tables or columns, so the release can read it"
	fi
	# The switch by hand is recorded like an update's (install/update-txn.sh): the settings and the
	# Caddy override as they were are copied, and a power cut between the switch and its check is
	# set right at the next boot. It used to have neither, and a switch that went back left the
	# settings as the other release had written them.
	RECORDED=0
	if [ -n "$PREV" ] && [ "$PREV" != "$RELEASE" ] && [ -f "$APP_DIR/bin/atc-update-recover" ]; then
		ATC_TXN_LIB=1 . "$APP_DIR/bin/atc-update-recover"
		txn_begin "$PREV" "$RELEASE" "$(version_of "$RELEASE")" "" 0 "$NODE_BEFORE" || fail "geçiş kaydı diske yazılamadı; etkin sürüm değişmedi" "the record of the switch could not be written to the disk; the active release was not changed"
		RECORDED=1
	fi
	switched=1
	units_from "$RELEASE"
	node="$(node_of "$RELEASE" || true)"
	[ -z "$node" ] || point_node "$node" "$APP_DIR"
	point_current "$RELEASE" "$APP_DIR"
	if ! (cd "$RELEASE" && node scripts/setup.mjs --install --yes >/dev/null 2>&1); then
		log "$(version_of "$RELEASE") yapılandırmayı yazamadı" "$(version_of "$RELEASE") could not write the configuration"
		switched=0
	fi
	if [ "$switched" = 1 ]; then
		systemctl restart atc-agent atc-panel
		PHASE=verify; state running "$PHASE"
		if health "$(version_of "$RELEASE")" deep; then
			[ "$RECORDED" = 0 ] || { sync; txn_phase healthy; txn_end; }
			state done "$PHASE"; log "$(version_of "$RELEASE") sürümüne geçildi" "switched to $(version_of "$RELEASE")"; exit 0
		fi
	fi
	# the release did not come up: back to the one that ran, with its settings (the database was not
	# touched)
	if [ -n "$PREV" ] && [ "$PREV" != "$RELEASE" ]; then
		log "panel $RELEASE ile sağlıklı açılmadı; $PREV sürümüne dönülüyor" "the panel did not start healthy with $RELEASE; going back to $PREV"
		if [ "$RECORDED" = 1 ]; then
			txn_phase rolling_back
			KEPT="$TXN_DIR"
		fi
		roll_back
		if health "$(version_of "$PREV")"; then
			[ "$RECORDED" = 0 ] || txn_end
			state rolled_back "$PHASE" "$(version_of "$RELEASE") did not start; switched back to $(version_of "$PREV")"; exit 1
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
		# the installer swaps only after a successful build, so a failure here leaves the old release live
		CUR="$(readlink -f "$APP_DIR/current" || true)"
		if [ "$CUR" != "$PREV" ] && [ -n "$PREV" ]; then
			log "kurulum, sürüm değiştikten sonra başarısız oldu; geri dönülüyor" "the installation failed after the release was switched; going back"
			roll_back
			state rolled_back "$PHASE" "installer failed; previous release restored$ROLLED_DB"
		elif [ -n "$DISK_FULL$STOPPED" ]; then
			# (the lock is this update's: no other installation has a folder of these names)
			rm -rf "$APP_DIR"/releases/.staging.* "$APP_DIR"/.preflight.*
			[ -z "$STOPPED" ] || fail "güncelleme durduruldu; etkin sürüm değişmedi" "the update was stopped; the active release was not changed"
			# shellcheck disable=SC2086
			no_room $DISK_FULL
		elif [ -e "$ATC_SWITCHED_BACK" ]; then
			# the installer had switched and went back by itself: the services restarted twice
			rm -f "$ATC_SWITCHED_BACK"
			state rolled_back "$PHASE" "new release failed after the switch; previous release restored"
		else
			state failed "$PHASE" "installer failed; previous release still live"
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
		if health "$(version_of "$PREV")"; then state rolled_back "$PHASE" "new release failed the health check; previous release restored$ROLLED_DB"; exit 1; fi
	fi
	fail "yeni sürüm sağlık denetiminden geçemedi, geri dönüş de paneli açamadı" "the new release did not pass the health check, and going back did not start the panel either"
}

# Downloads an archive, checks its checksum and its signature against the running release's keys,
# then installs it.
install_url() { # install_url <archive url> <sha256 hex> <signature file> [version it must be]
	PHASE=download; state running "$PHASE"
	local dir tar
	dir="$(mktemp -d "$APP_DIR/releases/.download.XXXXXX")"
	tar="$dir/release.tar.gz"
	log "indiriliyor: $1" "downloading: $1"
	watched "indirilemedi" fetch_to "$1" "$tar" 600
	[ -n "$2" ] || fail "sürümün SHA-256 dosyası yok; kurulmadı" "the release has no SHA-256 file; it was not installed"
	echo "$2  $tar" | sha256sum -c --quiet || fail "SHA-256 uyuşmuyor; kurulmadı" "the SHA-256 does not match; it was not installed"
	log "SHA-256 doğrulandı" "SHA-256 verified"
	verify_release "$tar" "$3" "$PREV/install/release-signing.pub" || fail "sürümün imzası doğrulanamadı; kurulmadı" "the signature of the release could not be verified; it was not installed"
	log "imza doğrulandı" "signature verified"
	watched "$(say "arşiv açılamadı" "the archive could not be unpacked")" unpack "$tar" "$dir"
	rm -f "$tar"
	# the archive is the release that was asked for, said before anything of it is run
	local got; got="$(version_of "$dir")"
	if [ -n "${4:-}" ] && [ "$got" != "$4" ]; then
		fail "arşivdeki sürüm ($got) istenen sürüm ($4) değil; kurulmadı" "the release in the archive ($got) is not the one asked for ($4); it was not installed"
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
	[ -n "$SIG_URL" ] || fail "sürüm imzalı değil; kurulmadı" "the release is not signed; it was not installed"
	STEPS="$(mktemp -d "$RUN_DIR/update-$ID.steps.XXXXXX")"
	PHASE=download; state running "$PHASE"
	fetch_to "$SIG_URL" "$STEPS/target.sig" 60 || fail "imza indirilemedi"
	walk_to_target "$STEPS"
fi
prune_failed_dbs "$DB" || true
state done "$PHASE"
exit 0
