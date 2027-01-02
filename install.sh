#!/usr/bin/env bash
# ATC Server installer for Ubuntu 22.04 / 24.04 / 26.04 and Debian 12 / 13 (amd64, arm64). Run as root.
#   curl -fsSL <url>/install.sh | sudo bash -s -- [--release vX.Y.Z] [--repo owner/name] [--token-file f]
#   sudo ./install.sh --from /path/to/checkout [--yes] [--port N] [--domain example.com] [--replace-caddy]
# The release is a GitHub release asset atc-server-<version>.tar.gz with its .sha256;
# without that it is not installed. A private repository needs a token: --token-file <file> or
# ATC_GITHUB_TOKEN in the environment.
# Idempotent: re-running updates the app and keeps /etc/atc-server.
set -euo pipefail

# The whole installer is one function that the last line calls: `curl … | bash` runs what it has
# read so far, and a transfer cut in the middle ran the first half of this file.
# Nothing runs before the file is whole. (The body is not indented, so that a change stays readable.)
main() {
NODE_VERSION="${ATC_NODE_VERSION:-v26.15.1}"
APP_DIR=/opt/atc-server
CONF_DIR=/etc/atc-server
DATA_DIR=/var/lib/atc-server
PANEL_USER=atc-panel
# runs the build of a release and owns nothing afterwards
BUILD_USER=atc-build
REPO="${ATC_REPO:-alitalipcalikoglu/atc-server}"
RELEASE="${ATC_RELEASE:-latest}"
TOKEN="${ATC_GITHUB_TOKEN:-${GITHUB_TOKEN:-}}"
FROM=""
DATABASE=""
REPLACE_CADDY=""
SETUP_ARGS=()

# The language of what is said: --lang, else what the setup wrote, else Turkish. Every message is
# given in both, side by side (scripts/language.test.mjs).
ATC_LANG="${ATC_LANG:-$(sed -n 's/^ATC_LANG=//p' "${ATC_CONF_DIR:-/etc/atc-server}/panel.env" 2>/dev/null | head -1 || true)}"
export ATC_LANG="${ATC_LANG:-tr}"
say() { if [ "$ATC_LANG" = en ]; then printf '%s' "${2:-$1}"; else printf '%s' "$1"; fi; }
log() { printf '\033[1;34m==>\033[0m %s\n' "$(say "$@")"; }
# What this run made and nobody needs after it: gone however the run ends (a run that is killed
# leaves them; install/prune-releases.sh clears those of earlier runs under the lock).
SCRATCH=()
BUILD_SWAP=""
BUILD_GROUP=""
# The panel takes no change while this run may still put the database of before back; it asks for the
# process named here (closedToChanges in src/lib/server/platform/new-work.ts).
CHANGING=/run/atc-server/changing.pid
# This run holds the lock, so a mark that is there is a dead one's or the updater's that runs it
# (ATC_CHANGING_BY); that one gets it back, as it has its own look at the new panel to come.
changes_close() {
	[ -d "${CHANGING%/*}" ] || return 0
	printf '%s' "$$" > "$CHANGING"
	chmod 0644 "$CHANGING"
}
changes_open() {
	[ "$(cat "$CHANGING" 2>/dev/null)" = "$$" ] || return 0
	if [ -n "${ATC_CHANGING_BY:-}" ] && kill -0 "$ATC_CHANGING_BY" 2>/dev/null; then
		printf '%s' "$ATC_CHANGING_BY" > "$CHANGING"
	else
		rm -f "$CHANGING"
	fi
}
cleanup() {
	[ -n "${GOING_BACK:-}" ] || changes_open
	build_off
	swap_off
	[ "${#SCRATCH[@]}" -eq 0 ] || rm -rf "${SCRATCH[@]}"
}
# A build that is still running when this run ends (stopped, or the disk is full) ends with it:
# `timeout` gave it a process group of its own, which a signal to this script does not reach.
build_off() {
	local group
	group="$(cat "${BUILD_GROUP:-/dev/null}" 2>/dev/null || true)"
	[ -n "$group" ] || return 0
	kill -TERM -- "-$group" 2>/dev/null || true
	for _ in $(seq 1 12); do kill -0 -- "-$group" 2>/dev/null || break; sleep 0.25; done
	kill -KILL -- "-$group" 2>/dev/null || true
}
# The swap file of the build (build_swap, further down) goes when the build ends, however it ends.
swap_off() {
	[ -n "$BUILD_SWAP" ] || return 0
	swapoff "$BUILD_SWAP" 2>/dev/null || true
	# still in use (no memory to take its pages back): it stays until the next run or restart
	if ! grep -q "^$BUILD_SWAP " /proc/swaps 2>/dev/null; then rm -f "$BUILD_SWAP"; fi
	BUILD_SWAP=""
}
trap cleanup EXIT
# Every download: an answer that does not begin in 20 seconds or crawls below 1 KB/s for a minute is
# given up and tried again, so a host that hangs cannot hold the installation (and the lock) for ever.
fetch() { curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 60 --retry 3 --retry-delay 2 "$@"; }
problem() { printf '\033[1;31m%s:\033[0m %s\n' "$(say HATA ERROR)" "$(say "$@")" >&2; }
die() { problem "$@"; exit 1; }

# (not read out of this file: under `curl … | bash` there is no file)
usage() {
	if [ "$ATC_LANG" = en ]; then
		cat <<'USAGE'
ATC Server installer (Ubuntu 22.04, 24.04, 26.04 and Debian 12, 13; amd64 and arm64). Run it as root.
  sudo bash install.sh [options]     (in the one-line command: … | sudo bash -s -- [options])

  --domain <name>      domain of the panel
  --ssl | --no-ssl     HTTPS on or off
  --port <n>           internal port of the panel (default 3900)
  --yes                asks nothing
  --lang <tr|en>       language of the installer and of the commands
  --release <vX.Y.Z>   a certain release (default: the latest)
  --database <file>    with an older release: the copy of the database from before the update
  --replace-caddy      gives up the configuration of a Caddy the server has already
  --token-file <file>  GitHub token (for a private repository or a used-up request limit)
  --repo <owner/name>  another repository
  --from <folder>      installs the source in this folder instead of downloading a release
USAGE
		return
	fi
	cat <<'USAGE'
ATC Server kurulumu (Ubuntu 22.04, 24.04, 26.04 ve Debian 12, 13; amd64 ve arm64). root olarak çalıştırın.
  sudo bash install.sh [seçenekler]     (tek satırlık komutta: … | sudo bash -s -- [seçenekler])

  --domain <ad>        panelin alan adı
  --ssl | --no-ssl     HTTPS açık ya da kapalı
  --port <n>           panelin iç portu (varsayılan 3900)
  --yes                soru sormaz
  --lang <tr|en>       kurucunun ve komutların dili (English: --lang en)
  --release <vX.Y.Z>   belirli bir sürüm (varsayılan: en son)
  --database <dosya>   eski bir sürümle: güncellemeden önceki veritabanı kopyası
  --replace-caddy      sunucudaki Caddy'nin kendi yapılandırmasını bırakır
  --token-file <dosya> GitHub belirteci (özel depo ya da dolan istek sınırı için)
  --repo <sahip/ad>    başka bir depo
  --from <klasör>      sürüm indirmek yerine bu klasördeki kaynağı kurar
USAGE
}
# the language first: what is wrong with another option is said in it
for ((i = 1; i <= $#; i++)); do
	j=$((i + 1))
	case "${!i}" in
		--lang) wanted="${!j:-}" ;;
		--lang=*) wanted="${!i#*=}" ;;
		*) continue ;;
	esac
	case "$wanted" in
		tr | en) ATC_LANG="$wanted" ;;
		*) die "--lang tr ya da en olmalı." "--lang is either tr or en." ;;
	esac
done
while [ $# -gt 0 ]; do
	case "$1" in
		--from|--release|--database|--repo|--token-file|--port|--domain|--origin|--lang)
			[ $# -ge 2 ] || die "$1 bir değer ister." "$1 needs a value." ;;
	esac
	case "$1" in
		--from) FROM="$2"; shift 2 ;;
		--from=*) FROM="${1#*=}"; shift ;;
		--release) RELEASE="$2"; shift 2 ;;
		--release=*) RELEASE="${1#*=}"; shift ;;
		--database) DATABASE="$2"; shift 2 ;;
		--database=*) DATABASE="${1#*=}"; shift ;;
		--repo) REPO="$2"; shift 2 ;;
		--repo=*) REPO="${1#*=}"; shift ;;
		--token-file) TOKEN="$(tr -d '\r\n' < "$2")"; shift 2 ;;
		--replace-caddy) REPLACE_CADDY=1; shift ;;
		--lang) shift 2 ;;
		--lang=*) shift ;;
		--yes|--port|--port=*|--domain|--domain=*|--ssl|--no-ssl|--origin|--origin=*)
			if [[ "$1" == --port || "$1" == --domain || "$1" == --origin ]]; then SETUP_ARGS+=("$1" "$2"); shift 2; else SETUP_ARGS+=("$1"); shift; fi ;;
		-h|--help) usage; exit 0 ;;
		*) die "bilinmeyen parametre: $1" "unknown option: $1" ;;
	esac
done

[ "$(id -u)" = 0 ] || die "root olarak çalıştırın (sudo)." "run this as root (sudo)."
# One installation, update or restore at a time: they all change the release in use or the database
# (install/update.sh and scripts/restore.mjs take the same lock; one started by another holds it).
ADMIN_LOCK=/run/lock/atc-server-admin.lock
if [ "${ATC_ADMIN_LOCK_HELD:-}" != 1 ]; then
	exec 9>"$ADMIN_LOCK"
	flock -n 9 || die "başka bir kurulum, güncelleme ya da geri yükleme sürüyor; bitince yeniden deneyin." "another installation, update or restore is running; try again when it ends."
	export ATC_ADMIN_LOCK_HELD=1
fi
. /etc/os-release

# ---- operating system ---------------------------------------------------------------------------
# All this script knows about a distribution. The agent's half is agent/src/os/<id>.ts; a test keeps
# the two lists of versions equal. Adding a system: docs/YENI-ISLETIM-SISTEMI.md.
# As long as the agent waits for the package lock (agent/src/os/apt.ts): the nightly patches of a
# new server hold it for minutes.
APT_WAIT=(-o DPkg::Lock::Timeout=120)
# --no-remove: a package of ours that cannot live beside one of the server never pushes it out.
# Installs what is missing of the packages named, and nothing when all are there: apt is not
# touched then, so an update of the panel does not depend on the lock or on every repository of the
# server answering. A list that cannot be refreshed is a warning; what counts is the installation.
apt_install() { # apt_install <package>...
	local p need=()
	for p in "$@"; do
		[ "$(dpkg-query -W -f='${db:Status-Status}' "$p" 2>/dev/null)" = installed ] || need+=("$p")
	done
	[ "${#need[@]}" -gt 0 ] || return 0
	export DEBIAN_FRONTEND=noninteractive
	apt-get "${APT_WAIT[@]}" update -qq || log "uyarı: paket listelerinin tamamı yenilenemedi; eldeki listelerle sürülüyor" "warning: not every package list could be refreshed; going on with the lists at hand"
	apt-get "${APT_WAIT[@]}" install -y -qq --no-install-recommends --no-remove "${need[@]}" >/dev/null \
		|| die "şu paketler kurulamadı: ${need[*]} (apt-get install çıktısına bakın; başka bir paket işlemi sürüyorsa bitince yeniden deneyin)." "these packages could not be installed: ${need[*]} (see the output of apt-get install; if other package work is running, try again when it ends)."
}
apt_packages() {
	apt_install ca-certificates curl gnupg gpgv libatomic1 rsync xz-utils build-essential python3 unzip git openssh-client debian-keyring debian-archive-keyring apt-transport-https
}
# What the panel manages but a minimal system may lack. Only on the first installation: later the
# administrator may have removed one on purpose.
apt_extras() {
	apt_install sudo ufw locales unattended-upgrades distro-info-data iproute2 dbus openssh-server
}
# The key a package repository signs with is the one known here: everything installed from it later,
# by root, is trusted for this key alone.
CADDY_KEY=65760C51EDEA2017CEA2CA15155B6D79CA56EA34
key_is() { # key_is <file> <fingerprint>: the file holds this primary key and no other
	[ "$(gpg --batch --show-keys --with-colons "$1" 2>/dev/null | awk -F: '$1 == "pub" { p = 1 } $1 == "fpr" && p { print $10; p = 0 }')" = "$2" ]
}
apt_caddy() {
	local key
	key="$(mktemp)"
	SCRATCH+=("$key")
	fetch --tlsv1.2 -o "$key" 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key'
	key_is "$key" "$CADDY_KEY" || die "Caddy deposunun imza anahtarı beklenen anahtar değil; hiçbir şey kurulmadı. Yeni bir ATC Server sürümü çıktıysa onu deneyin, çıkmadıysa bunu bildirin." "the signing key of the Caddy repository is not the expected one; nothing was installed. Try a newer ATC Server release if there is one, otherwise report this."
	gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg < "$key"
	fetch --tlsv1.2 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
	apt-get "${APT_WAIT[@]}" update -qq || log "uyarı: paket listelerinin tamamı yenilenemedi; eldeki listelerle sürülüyor" "warning: not every package list could be refreshed; going on with the lists at hand"
	apt-get "${APT_WAIT[@]}" install -y -qq --no-remove caddy >/dev/null || die "Caddy kurulamadı." "Caddy could not be installed."
}

case "${ID:-}" in
	ubuntu) OS_VERSIONS="22.04 24.04 26.04" ;;
	debian) OS_VERSIONS="12 13" ;;
	*) die "bu işletim sistemi desteklenmiyor: ${PRETTY_NAME:-${ID:-bilinmiyor}}. Desteklenenler: Ubuntu 22.04, 24.04, 26.04 ve Debian 12, 13." "this operating system is not supported: ${PRETTY_NAME:-${ID:-unknown}}. Supported: Ubuntu 22.04, 24.04, 26.04 and Debian 12, 13." ;;
esac
# a system with another package manager brings its own three functions
install_packages() { apt_packages; }
install_extras() { apt_extras; }
install_caddy() { apt_caddy; }
case " $OS_VERSIONS " in
	*" ${VERSION_ID:-} "*) ;;
	*) die "bu sürüm desteklenmiyor: ${PRETTY_NAME:-$ID}. Desteklenen sürümler: $OS_VERSIONS." "this version is not supported: ${PRETTY_NAME:-$ID}. Supported versions: $OS_VERSIONS." ;;
esac

case "$(uname -m)" in
	x86_64) NODE_ARCH=x64 ;;
	aarch64) NODE_ARCH=arm64 ;;
	*) die "desteklenmeyen mimari: $(uname -m)" "unsupported architecture: $(uname -m)" ;;
esac

# ---- what a first installation would take over ---------------------------------------------------
# Whether something listens on a port, asked of the kernel: a minimal system has no `ss`.
listens() { # listens <port>
	awk -v p=":$(printf '%04X' "$1")" '$4 == "0A" && substr($2, length($2) - 4) == p { found = 1 } END { exit !found }' \
		"${ATC_PROC_NET:-/proc/net}/tcp" "${ATC_PROC_NET:-/proc/net}/tcp6" 2>/dev/null
}
# The name of the program that does; empty when it cannot be told.
listener() { ss -H -ltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n 1; }
# A Caddyfile somebody wrote: not the one the package brings, or a Caddy that no package brought.
own_caddyfile() {
	local file="${ATC_CADDYFILE:-/etc/caddy/Caddyfile}" packaged
	[ -s "$file" ] || return 1
	packaged="$(dpkg-query -W -f='${Conffiles}\n' caddy 2>/dev/null | awk '$1 == "/etc/caddy/Caddyfile" { print $2 }')"
	[ "$(md5sum < "$file" | cut -d' ' -f1)" != "$packaged" ]
}
# Said before anything is changed. Found out at the end, the installation stopped half done, with
# Caddy unable to start; and the sites of a Caddy that was there went off without a word.
web_free() {
	local port name
	for port in 80 443; do
		listens "$port" || continue
		name="$(listener "$port")"
		[ "$name" != caddy ] || continue
		die "$port portunu başka bir program kullanıyor (${name:-adı okunamadı; 'ss -ltnp' ile bakın}). Panel ve siteler 80 ile 443 üzerinden yayınlanır. O programı durdurup açılışta başlamasını kapatın (örneğin: systemctl disable --now nginx), docker-proxy ise portu kullanan kapsayıcıyı durdurun, sonra yeniden deneyin. Sunucuda hiçbir şey değiştirilmedi." "another program uses port $port (${name:-its name could not be read; look with 'ss -ltnp'}). The panel and the sites are served on 80 and 443. Stop that program and keep it from starting at boot (for example: systemctl disable --now nginx); if it is docker-proxy, stop the container that uses the port. Then try again. Nothing on the server was changed."
	done
	if [ -z "$REPLACE_CADDY" ] && own_caddyfile; then
		die "bu sunucuda kendi yapılandırması olan bir Caddy var (/etc/caddy/Caddyfile). Panel Caddy'yi kendi yapılandırmasıyla çalıştırır: o dosyadaki siteler yayından kalkar, dosya silinmez. Siteleri kurulumdan sonra panelde yeniden ekleyecekseniz aynı komutu --replace-caddy ile çalıştırın. Sunucuda hiçbir şey değiştirilmedi." "this server has a Caddy with a configuration of its own (/etc/caddy/Caddyfile). The panel runs Caddy with its own configuration: the sites in that file go offline, the file is not deleted. If you will add the sites again in the panel after the installation, run the same command with --replace-caddy. Nothing on the server was changed."
	fi
}
# ufw and these two cannot be installed together: apt took them away with the saved rules of the
# server, and at the next boot its ports were open.
firewall_free() {
	local p
	for p in iptables-persistent netfilter-persistent; do
		[ "$(dpkg-query -W -f='${db:Status-Status}' "$p" 2>/dev/null)" = installed ] || continue
		die "bu sunucuda güvenlik duvarı kurallarını $p paketi yönetiyor (/etc/iptables). Panel ufw kullanır ve ikisi birlikte kurulamaz. Kurallarınızı kaydedin (iptables-save > /root/iptables.txt), paketi siz kaldırın (apt-get remove iptables-persistent netfilter-persistent), sonra yeniden deneyin; gereken portları kurulumdan sonra panelde Güvenlik bölümünden açın. Sunucuda hiçbir şey değiştirilmedi." "the package $p manages the firewall rules of this server (/etc/iptables). The panel uses ufw, and the two cannot be installed together. Save your rules (iptables-save > /root/iptables.txt), remove the package yourself (apt-get remove iptables-persistent netfilter-persistent), then try again; open the ports you need in the panel after the installation, in the Security section. Nothing on the server was changed."
	done
}
# What a first installation needs of the system, asked before the minutes of the build and not after.
can_run() { # can_run <panel port>
	[ -d "${ATC_SYSTEMD:-/run/systemd/system}" ] || die "bu sistemde systemd çalışmıyor (WSL ya da systemd'siz bir kapsayıcı olabilir). Panel systemd servisi olarak çalışır. Sunucuda hiçbir şey değiştirilmedi." "systemd is not running on this system (it may be WSL or a container without systemd). The panel runs as a systemd service. Nothing on the server was changed."
	! listens "$1" || die "$1 portunu başka bir program kullanıyor ($(listener "$1")). Panel iç port olarak bunu kullanır; başka bir port için --port <n> ekleyin. Sunucuda hiçbir şey değiştirilmedi." "another program uses port $1 ($(listener "$1")). The panel uses it as its internal port; add --port <n> for another one. Nothing on the server was changed." "another program uses port $1 ($(listener "$1")). The panel uses it as its internal port; add --port <n> for another one. Nothing on the server was changed."
}
if [ ! -e "$APP_DIR/current" ]; then
	first_port="$(sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -n 1 || true)"
	for ((i = 0; i < ${#SETUP_ARGS[@]}; i++)); do
		case "${SETUP_ARGS[i]}" in
			--port) first_port="${SETUP_ARGS[i + 1]}" ;;
			--port=*) first_port="${SETUP_ARGS[i]#*=}" ;;
		esac
	done
	first_port="${first_port:-3900}"
	[[ "$first_port" =~ ^[0-9]{1,5}$ ]] || die "geçersiz port: $first_port" "invalid port: $first_port"
	can_run "$first_port"
fi
[ -e "$APP_DIR/current" ] || web_free
[ -e "$APP_DIR/current" ] || firewall_free

log "Paketler" "Packages"
install_packages
[ -e "$APP_DIR/current" ] || install_extras
# a program that somebody put there alone has no service: the panel could not start it
caddy_ready() { command -v caddy >/dev/null && systemctl cat caddy.service >/dev/null 2>&1; }
if ! caddy_ready; then
	log "Caddy (resmi paket deposu)" "Caddy (official package repository)"
	install_caddy
fi

log "Kullanıcı ve dizinler" "User and folders"
getent group "$PANEL_USER" >/dev/null || groupadd --system "$PANEL_USER"
id "$PANEL_USER" >/dev/null 2>&1 || useradd --system --gid "$PANEL_USER" --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$PANEL_USER"
id "$BUILD_USER" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$BUILD_USER"
install -d -m 0755 "$APP_DIR" "$APP_DIR/releases" "$APP_DIR/runtime" "$APP_DIR/bin"
# passed through by everyone, listed by the panel only: a scheduled task runs as the user of its app
# and opens its script under tasks/, which 0750 refused to every user but root. Each file in here
# has a mode of its own.
install -d -m 0751 -o root -g "$PANEL_USER" "$CONF_DIR"
install -d -m 0750 -o "$PANEL_USER" -g "$PANEL_USER" "$DATA_DIR"
install -d -m 0750 -o root -g root /var/backups/atc-server

NODE_DIR="$APP_DIR/runtime/node-$NODE_VERSION-linux-$NODE_ARCH"
# A Node folder is whole when node says the version and npm runs: `bin/node` alone was taken for
# it, and an archive whose unpacking the disk or the power cut left a folder every later run
# believed and no build could use.
node_whole() { # node_whole <dir>
	[ "$("$1/bin/node" -v 2>/dev/null)" = "$NODE_VERSION" ] && PATH="$1/bin:$PATH" "$1/bin/npm" --version >/dev/null 2>&1
}
if ! node_whole "$NODE_DIR"; then
	log "Node $NODE_VERSION ($NODE_ARCH), SHA-256 doğrulamalı" "Node $NODE_VERSION ($NODE_ARCH), checked with SHA-256"
	# on the disk the folder ends up on: unpacked beside it, checked, then put in place in one step
	tmp=$(mktemp -d "$APP_DIR/runtime/.node.XXXXXX")
	SCRATCH+=("$tmp")
	tarball="node-$NODE_VERSION-linux-$NODE_ARCH.tar.xz"
	fetch -m 900 -o "$tmp/$tarball" "https://nodejs.org/dist/$NODE_VERSION/$tarball"
	# the sum of the version this installer names is written here: a list fetched from where the
	# archive comes from proves only that both came from there. Another version (ATC_NODE_VERSION)
	# has no sum here and is checked against the published list.
	case "$tarball" in
		node-v26.15.1-linux-x64.tar.xz) node_sum=382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae ;;
		node-v26.15.1-linux-arm64.tar.xz) node_sum=47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420 ;;
		*) node_sum="" ;;
	esac
	if [ -n "$node_sum" ]; then
		printf '%s  %s\n' "$node_sum" "$tarball" > "$tmp/sums"
	else
		fetch -m 60 "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep " $tarball\$" > "$tmp/sums"
	fi
	(cd "$tmp" && sha256sum -c sums >/dev/null) || die "Node arşivi SHA-256 doğrulaması başarısız." "the SHA-256 check of the Node archive failed."
	tar -xJf "$tmp/$tarball" -C "$tmp" --no-same-owner || die "Node arşivi açılamadı (disk dolu olabilir)." "the Node archive could not be unpacked (the disk may be full)."
	unpacked="$tmp/node-$NODE_VERSION-linux-$NODE_ARCH"
	node_whole "$unpacked" || die "açılan Node çalışmıyor; kurulmadı." "the unpacked Node does not run; it was not installed."
	chown -hR root:root "$unpacked"
	sync -f "$unpacked" 2>/dev/null || sync
	# a folder that is there is a half one: aside first (a process started from it keeps its files)
	if [ -e "$NODE_DIR" ]; then mv -T "$NODE_DIR" "$tmp/half"; fi
	mv -T "$unpacked" "$NODE_DIR"
	rm -rf "$tmp"
fi
# Node's archives name an ordinary account (1001) as the owner of their files, and tar run by root
# keeps what the archive says: an installation made before 1.62.2 has them so, and whoever has that
# number on the server could replace the program root runs. Root's, on every run.
chown -hR root:root "$APP_DIR/runtime"
# The Node the release in use runs on, before this run changes anything. The shared link
# (runtime/node, which the units start from) moves with `current`, not here: it used to move before
# the build, and a build that failed or a way back left the old release on a Node it was never
# tried with.
NODE_BEFORE="$(readlink -f "$APP_DIR/runtime/node" 2>/dev/null || true)"
# (the functions of install/update.sh are loaded over these further down: both take the same arguments)
point_node() { # point_node <node dir> <app dir>: in one rename, as point_current
	ln -sfn "$1" "$2/runtime/node.new" && mv -Tf "$2/runtime/node.new" "$2/runtime/node"
}
# what belongs to the release that runs (its database driver is built for its Node) is run with it
with_node_before() { if [ -n "$NODE_BEFORE" ] && [ -x "$NODE_BEFORE/bin/node" ]; then PATH="$NODE_BEFORE/bin:$PATH" "$@"; else "$@"; fi; }
export PATH="$NODE_DIR/bin:$PATH"
node -v >/dev/null || die "Node çalışmıyor." "Node does not run."

# ---- stage the release ------------------------------------------------------------------------
stage=$(mktemp -d "$APP_DIR/releases/.staging.XXXXXX")
SCRATCH+=("$stage")
if [ -n "$FROM" ]; then
	[ -f "$FROM/package.json" ] || die "--from dizininde package.json yok: $FROM" "no package.json in the --from folder: $FROM"
	log "Kaynak kopyalanıyor: $FROM" "Copying the source: $FROM"
	leave=(--exclude .runtime --exclude .svelte-kit --exclude test-results --exclude playwright-report --exclude .git)
	# (a release that was built for servers of this kind brings its packages and its build)
	[ -f "$FROM/.prebuilt" ] || leave+=(--exclude node_modules --exclude build --exclude build-agent)
	rsync -a "${leave[@]}" "$FROM/" "$stage/"
else
	# beside the releases, where the clearing of earlier runs finds it (a token is in it)
	hdr=$(mktemp "$APP_DIR/releases/.token.XXXXXX"); chmod 600 "$hdr"
	SCRATCH+=("$hdr")
	[ -n "$TOKEN" ] && printf 'Authorization: Bearer %s\n' "$TOKEN" > "$hdr"
	if [ "$RELEASE" = latest ]; then api="https://api.github.com/repos/$REPO/releases/latest"
	else api="https://api.github.com/repos/$REPO/releases/tags/$RELEASE"; fi
	log "Sürüm aranıyor: $REPO ($RELEASE)" "Looking for the release: $REPO ($RELEASE)"
	meta=$(fetch -m 60 -H "@$hdr" -H "Accept: application/vnd.github+json" "$api") \
		|| die "sürüm bilgisi alınamadı: $api (özel depo ya da GitHub istek sınırı (403) için --token-file verin)." "the release could not be read: $api (for a private repository or GitHub's request limit (403), give --token-file)."
	# without a token the files come from their public address: the API answers an address without one
	# 60 times an hour, shared by everybody behind it. A private repository needs the API and a token.
	# the archive built for this processor when the release has one (scripts/prebuilt.sh), else the source
	urls=$(printf '%s' "$meta" | ATC_WITH_TOKEN="${TOKEN:+1}" ATC_ARCH="$NODE_ARCH" ATC_BUILD="${ATC_BUILD:-}" node -e '
		const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
		const at = (x) => (process.env.ATC_WITH_TOKEN ? x?.url : x?.browser_download_url) ?? "";
		const named = (name) => (r.assets ?? []).find((x) => x.name === name);
		const a = (r.assets ?? []).find((x) => /^atc-server-.*\.tar\.gz$/.test(x.name));
		if (!a) process.exit(2);
		const built = a.name.replace(/\.tar\.gz$/, "-linux-" + process.env.ATC_ARCH + ".tgz");
		const sum = named(built + ".sha256sum");
		const take = !process.env.ATC_BUILD && named(built) && sum;
		const files = take ? [at(named(built)), at(sum)] : [at(a), at(named(a.name + ".sha256"))];
		process.stdout.write([...files, r.tag_name].join("\n"));' ) \
		|| die "sürümde atc-server-<sürüm>.tar.gz dosyası yok." "the release has no atc-server-<version>.tar.gz file."
	tar_url=$(printf '%s' "$urls" | sed -n 1p)
	sha_url=$(printf '%s' "$urls" | sed -n 2p)
	WANTED=$(printf '%s' "$urls" | sed -n 3p)
	log "Sürüm: $WANTED" "Release: $WANTED"
	# a release asked for by its number is that one, whatever the answer calls it
	[ "$RELEASE" = latest ] || WANTED=$RELEASE
	WANTED=${WANTED#v}
	[ -n "$WANTED" ] || die "sürümün numarası yok; kurulmaz." "the release has no number; it will not be installed."
	[ -n "$sha_url" ] || die "sürümün SHA-256 dosyası yok; kurulmaz." "the release has no SHA-256 file; it will not be installed."
	get() { fetch -H "@$hdr" -H "Accept: application/octet-stream" "$@"; }
	log "Sürüm indiriliyor" "Downloading the release"
	get -m 600 -o "$stage/release.tar.gz" "$tar_url" || die "indirme başarısız." "the download failed."
	want=$(get -m 60 "$sha_url" | awk '{print $1}') || die "SHA-256 dosyası indirilemedi." "the SHA-256 file could not be downloaded."
	echo "$want  $stage/release.tar.gz" | sha256sum -c --quiet || die "SHA-256 uyuşmuyor; kurulmaz." "the SHA-256 does not match; it will not be installed."
	log "SHA-256 doğrulandı" "SHA-256 verified"
	rm -f "$hdr"
	tar -xzf "$stage/release.tar.gz" -C "$stage" --strip-components=1 || die "arşiv açılamadı." "the archive could not be unpacked."
	rm -f "$stage/release.tar.gz"
fi
version=$(node -p "require('$stage/package.json').version")
# the checksum says that the archive came whole, not that it is the one it was offered as
[ -z "${WANTED:-}" ] || [ "$version" = "$WANTED" ] || die "arşivdeki sürüm ($version) istenen sürüm ($WANTED) değil; kurulmaz." "the release in the archive ($version) is not the one asked for ($WANTED); it will not be installed."
# nor is the newest one ever older than what runs here; going back is asked for with --release
installed=$(node -p "require('$APP_DIR/current/package.json').version" 2>/dev/null || true)
[ -z "${WANTED:-}" ] || [ "$RELEASE" != latest ] || [ -z "$installed" ] || [ "$(printf '%s\n' "$installed" "$version" | sort -V | tail -n 1)" = "$version" ] \
	|| die "en son sürüm diye sunulan $version, kurulu olandan ($installed) eski; kurulmaz. Geri dönmek için --release v$version verin." "$version, offered as the latest release, is older than the installed one ($installed); it will not be installed. To go back, give --release v$version."
# A newer release is installed by its own installer, as the panel's updater does it: this one names
# the Node it was written with and knows none of the steps and packages that came after it.
if [ -n "${WANTED:-}" ] && [ -f "$0" ] && [ -f "$stage/install.sh" ]; then
	own=$(node -p 'require(process.argv[1]).version' "$(dirname "$(readlink -f "$0")")/package.json" 2>/dev/null || true)
	if [ -n "$own" ] && [ "$own" != "$version" ] && [ "$(printf '%s\n' "$own" "$version" | sort -V | tail -n 1)" = "$version" ]; then
		log "Kurulum $version sürümünün kurucusuyla sürüyor" "The installation goes on with the installer of $version"
		rc=0
		bash "$stage/install.sh" --from "$stage" ${REPLACE_CADDY:+--replace-caddy} ${DATABASE:+--database "$DATABASE"} ${SETUP_ARGS[@]+"${SETUP_ARGS[@]}"} || rc=$?
		exit "$rc"
	fi
fi
release="$APP_DIR/releases/$version-$(date -u +%Y%m%d%H%M%S)"
# The functions an update shares with this script (install/update.sh): the database side of the way
# back and the room on the disks. One copy of that logic; a release before 1.31 has none of the disk
# functions, and then nothing is asked.
# (the release's own, if it has one, replaces this: 1.31 and older have none)
point_current() { ln -sfn "$1" "$2/current.new" && mv -Tf "$2/current.new" "$2/current"; }
ATC_UPDATE_LIB=1 . "$stage/install/update.sh"
# The way back is this script's own, defined after the release's file: that of an older release has none
# of these, or an earlier `settings_back`. Each is described in install/update.sh.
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
units_from() { # units_from <release dir>
	install -m 0644 "$1/install/atc-agent.service" /etc/systemd/system/atc-agent.service
	install -m 0644 "$1/install/atc-panel.service" /etc/systemd/system/atc-panel.service
	# (an old release has none)
	[ ! -f "$1/install/pm2-root.service" ] || install -m 0644 "$1/install/pm2-root.service" /etc/systemd/system/pm2-root.service
	systemctl daemon-reload
}
panel_answers() { # panel_answers <port> <version> <socket, empty for none> [deep]
	local body
	body="$(curl -fsS -m 10 ${3:+--unix-socket "$3"} "http://127.0.0.1:$1/api/health${4:+?deep=1}" 2>/dev/null || true)"
	printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q "\"version\":\"$2\"" &&
		[ "$(curl -s -o /dev/null -m 5 ${3:+--unix-socket "$3"} -w '%{http_code}' "http://127.0.0.1:$1/login")" -lt 500 ]
}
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
DB="$(db_path "$CONF_DIR")"
# The release in use (empty on a first installation).
# (-e: a first installation has none; -f named the link that was about to be made, and the way back
# made it point to itself)
PREV="$(readlink -e "$APP_DIR/current" 2>/dev/null || true)"
# A release from before a migration that dropped or renamed something starts on the database, answers
# and fails later, at the first page that asks for what is gone: refused here, before the build.
if [ -n "$DATABASE" ]; then
	[ -n "$PREV" ] && [ -f "$DB" ] || die "--database yalnız kurulu bir panelde kullanılır." "--database is for a server with the panel installed."
	[ -f "$DATABASE" ] && [ ! "$DATABASE" -ef "$DB" ] || die "veritabanı kopyası bulunamadı: $DATABASE" "the copy of the database was not found: $DATABASE"
	copy_fits "$stage" "$DATABASE" || die "$DATABASE bozuk ya da $version sürümünün okuyamayacağı kadar yeni; hiçbir şey değişmedi." "$DATABASE is damaged, or too new for $version to read; nothing was changed."
elif [ -n "$PREV" ] && [ -f "$DB" ] && schema_changed "$stage" "$PREV"; then
	missing="$(schema_missing "$stage" "$DB")" || die "veritabanının şeması $version ile karşılaştırılamadı; hiçbir şey değişmedi." "the schema of the database could not be compared with $version; nothing was changed."
	if [ -n "$missing" ]; then
		copy="$(copy_for "$stage" /var/backups/atc-server)" || die "veritabanını daha yeni bir sürüm değiştirmiş, $version okuyamıyor; /var/backups/atc-server içinde $version sürümünün okuyabileceği bir pre-update-*.db kopyası da yok. Hiçbir şey değişmedi." "a newer release has changed the database and $version cannot read it; nor is there a copy it can read among /var/backups/atc-server/pre-update-*.db. Nothing was changed."
		die "veritabanını daha yeni bir sürüm değiştirmiş, $version okuyamıyor; hiçbir şey değişmedi. O güncellemeden önceki kopyayla dönmek için (panelin o günden sonraki kayıtları gider) aynı komuta şunu ekleyin: --database $copy" "a newer release has changed the database and $version cannot read it; nothing was changed. To go back with the copy from before that update (what the panel recorded since is lost), add this to the same command: --database $copy"
	fi
fi
# The room a build takes, asked here when no update asks it (the updater watches the disks around
# this whole script and says so): run by hand, or by `npm run update`, the build and the copy of
# the database could fill the disk.
DISKS="$APP_DIR
/var/backups/atc-server
$(dirname "$DB")
/root"
watch_disks=0
if [ "${ATC_DISK_WATCHED:-}" != 1 ] && declare -F disk_short >/dev/null && declare -F disk_watched >/dev/null && declare -F db_bytes >/dev/null; then
	watch_disks=1
	if short="$(disk_short reserve "${RELEASE_BYTES:-943718400}" "$APP_DIR")" ||
		short="$(disk_short reserve "$(($(db_bytes "$DB") * 2))" /var/backups/atc-server "$APP_DIR")"; then
		read -r short_path short_free short_need <<<"$short"
		die "diskte yer yok ($short_path): $short_free MB boş, $short_need MB gerekiyor; etkin sürüm değişmedi." "no room on the disk ($short_path): $short_free MB free, $short_need MB needed; the active release was not changed."
	fi
fi
# The build is the heavy part and nothing waits for it: it yields the processor and the disk to the
# sites, databases and apps of the server, its memory is pressed back before theirs, the kernel ends
# it first when memory runs out, and it has an hour (ATC_BUILD_SECONDS). The switch after it runs
# outside all of this. (No `$` in what systemd-run is handed: newer versions fill such in.)
BUILD_SECONDS="${ATC_BUILD_SECONDS:-3600}"
# The build takes about 700 MB beside everything that runs (measured in a 1 GB system with an
# application, a database and Docker: without swap the kernel ends it within seconds, with 1 GB of
# swap it takes 48 seconds). A server that has less than BUILD_MB of memory and swap to give gets a
# swap file for as long as the build runs. Not in a container: swap is not a container's to manage.
BUILD_MB=1536
# The heap of the build: left to itself Node takes 480 MB more and is no faster for it.
BUILD_HEAP_MB=768
# What the build may take at most, set where no swap can be made (build_swap): past it the kernel ends
# the build. Without it a build that took the last of the memory left a server that answered nobody.
BUILD_CAP_MB=""
BUILD_LEAVE_MB=256
# below this an update is not begun where no swap can be made (agent/src/memory-guard.ts)
UPDATE_MIN_MB=1792
mem_free_mb() { # memory and swap that can be had, in MB
	# in a container meminfo is that of the machine it lies on: its own limit is in the control group
	# (agent/src/os/memory.ts reads it the same way)
	local cg="${ATC_CGROUP:-/sys/fs/cgroup}"
	awk -v max="$(cat "$cg/memory.max" 2>/dev/null)" -v used="$(cat "$cg/memory.current" 2>/dev/null)" \
		-v smax="$(cat "$cg/memory.swap.max" 2>/dev/null)" -v sused="$(cat "$cg/memory.swap.current" 2>/dev/null)" '
		$1 == "MemAvailable:" { mem = $2 / 1024 }
		$1 == "SwapFree:" { swap = $2 / 1024 }
		$1 ~ /^(active_file|inactive_file|slab_reclaimable)$/ { cache += $2 }
		END {
			if (smax ~ /^[0-9]+$/ && (smax - sused) / 1048576 < swap) swap = (smax - sused) / 1048576
			if (max ~ /^[0-9]+$/ && (max - used + cache) / 1048576 < mem) mem = (max - used + cache) / 1048576
			print int((mem > 0 ? mem : 0) + (swap > 0 ? swap : 0))
		}' "${ATC_MEMINFO:-/proc/meminfo}" "$([ -r "$cg/memory.stat" ] && echo "$cg/memory.stat" || echo /dev/null)"
}
build_swap() { # build_swap <file>
	local have want file="$1"
	# what a run that was cut left: off and away, so that swap never piles up
	if [ -e "$file" ]; then swapoff "$file" 2>/dev/null || true; rm -f "$file"; fi
	have="$(mem_free_mb)"
	if systemd-detect-virt --container --quiet 2>/dev/null; then
		# (a first installation has nothing to hold up: it is tried as it is)
		if [ -e "$APP_DIR/current" ]; then
			# an update can wait; one that began here left a server that answered nobody
			[ "$have" -ge "$UPDATE_MIN_MB" ] || die "güncelleme başlatılmadı: $have MB bellek boş, en az $UPDATE_MIN_MB MB gerekiyor ve kapsayıcıda takas alanı açılamaz. Başlasaydı sunucu kilitlenebilirdi. Sunucuya bellek ekleyin ya da bir uygulamayı durdurup yeniden deneyin." "the update was not started: $have MB of memory is free, at least $UPDATE_MIN_MB MB is needed, and a container cannot open swap space. The server could have locked up. Add memory to the server, or stop an app and try again."
			BUILD_CAP_MB=$((have - BUILD_LEAVE_MB))
		elif [ "$have" -lt "$BUILD_MB" ]; then
			log "uyarı: bellek dar ($have MB boş) ve kapsayıcıda takas alanı açılamaz; derleme belleğe sığmayabilir" "warning: memory is tight ($have MB free) and a container cannot open swap space; the build may not fit into memory"
		fi
		return 0
	fi
	[ "$have" -lt "$BUILD_MB" ] || return 0
	# in steps of 512 MB, and never the room the disk needs for the release itself
	want=$(( ( (BUILD_MB - have + 511) / 512 ) * 512 ))
	if [ "$(( $(df -Pk "$(dirname "$file")" | awk 'NR==2 { print $4 }') / 1024 ))" -lt "$((want + 1024))" ]; then
		log "uyarı: bellek dar ($have MB boş), takas alanı için diskte yer yok; derleme belleğe sığmayabilir" "warning: memory is tight ($have MB free) and the disk has no room for swap space; the build may not fit into memory"
		return 0
	fi
	log "Bellek dar ($have MB boş): derleme süresince $want MB takas alanı açılıyor" "Memory is tight ($have MB free): opening $want MB of swap space during the build"
	BUILD_SWAP="$file"
	if (umask 077 && dd if=/dev/zero of="$file" bs=1M count="$want" status=none) &&
		mkswap "$file" >/dev/null 2>&1 && swapon "$file" 2>/dev/null; then
		return 0
	fi
	rm -f "$file"; BUILD_SWAP=""
	log "uyarı: takas alanı açılamadı; derleme belleğe sığmayabilir" "warning: swap space could not be opened; the build may not fit into memory"
}
# how often the kernel ended a process for memory, here and (in a container) in this system
oom_kills() {
	{ awk '$1 == "oom_kill" { print $2 }' /proc/vmstat /sys/fs/cgroup/memory.events 2>/dev/null || true; } |
		awk '{ n += $1 } END { print n + 0 }'
}
build_release() {
	local quiet=()
	local scope=(systemd-run --scope --quiet -p CPUWeight=10 -p IOWeight=10 -p MemoryHigh=75%)
	local capped=("${scope[@]}" -p "MemoryMax=${BUILD_CAP_MB:-0}M")
	# (asked with the very limits: a system that cannot set one of them builds without the scope)
	if [ ! -d /run/systemd/system ]; then :
	elif [ -n "$BUILD_CAP_MB" ] && "${capped[@]}" true >/dev/null 2>&1; then quiet=("${capped[@]}")
	elif "${scope[@]}" true >/dev/null 2>&1; then quiet=("${scope[@]}"); fi
	if command -v choom >/dev/null 2>&1; then quiet+=(choom -n 500 --); fi
	# The packages and the build run code of hundreds of authors: under an account of its own, which
	# reads no key, no database and no site of this server, and without the token of a private
	# repository. The group is written down by root: who writes it says what `build_off` ends.
	local as=() home
	if [ "$(id -u)" = 0 ]; then
		home="$APP_DIR/.build-home"
		install -d -m 0700 -o "$BUILD_USER" -g "$BUILD_USER" "$home"
		chown -R "$BUILD_USER:$BUILD_USER" "$stage"
		as=(setpriv --reuid="$BUILD_USER" --regid="$BUILD_USER" --clear-groups --no-new-privs --
			env -u ATC_GITHUB_TOKEN -u GITHUB_TOKEN HOME="$home" USER="$BUILD_USER" LOGNAME="$BUILD_USER")
	fi
	# Only the packages with a part in C run a script of theirs when they are installed. Node's own
	# headers came with it: node-gyp would fetch them from nodejs.org again, and a build failed
	# when that one download did.
	# No `${…}` in this script: systemd-run of Ubuntu 26.04 replaces each with nothing, and the
	# loop at its end then removed the SQLite built for this processor too.
	cd "$stage" && "${quiet[@]}" nice -n 10 timeout -k 30 "$BUILD_SECONDS" \
		env NODE_OPTIONS="--max-old-space-size=$BUILD_HEAP_MB" BUILD_GROUP="$BUILD_GROUP" bash -c \
		'read -r _ _ _ _ group _ < /proc/self/stat; echo "$group" > "$BUILD_GROUP"; "$@"' build "${as[@]}" bash -c \
		'npm ci --ignore-scripts --no-audit --no-fund --loglevel=error && npm_config_nodedir="$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")" npm rebuild argon2 node-pty --loglevel=error && npm run build --silent && npm prune --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error && for f in node_modules/{node-pty,better-sqlite3}/{deps,third_party,prebuilds/*}; do case "$f" in */linux-*) ;; *) rm -rf "$f" ;; esac; done'
}
# A release that came built is taken as it is when it was built for this Node and this processor and
# its modules load here; anything else is built from the source in the same archive. ATC_BUILD=1
# builds in any case.
came_built() { # came_built <release dir>
	[ -z "${ATC_BUILD:-}" ] && [ "$(cat "$1/.prebuilt" 2>/dev/null)" = "$version $NODE_VERSION $NODE_ARCH" ] &&
		[ -f "$1/build/handler.js" ] && [ -f "$1/build-agent/agent.mjs" ] &&
		(cd "$1" && node -e 'require("argon2"); require("node-pty"); new (require("better-sqlite3"))(":memory:")') >/dev/null 2>&1
}
if came_built "$stage"; then
	log "Sürüm derlenmiş geldi ($version)" "The release came built ($version)"
	build_release() { :; }
else
	rm -rf "$stage/node_modules" "$stage/build" "$stage/build-agent"
	log "Derleme ($version)" "Build ($version)"
	build_swap "$APP_DIR/.build-swap"
fi
# (a copy of this folder that somebody changes is no release that came built)
rm -f "$stage/.prebuilt"
kills="$(oom_kills)"
built=0
BUILD_GROUP="$(mktemp "$APP_DIR/.build-group.XXXXXX")"
SCRATCH+=("$BUILD_GROUP")
if [ "$watch_disks" = 1 ]; then
	DISK_FULL=""
	disk_watched "" "$DISKS" build_release || built=$?
	if [ -n "$DISK_FULL" ]; then
		read -r short_path short_free short_need <<<"$DISK_FULL"
		die "derleme durduruldu, diskte yer kalmadı ($short_path): $short_free MB boş; etkin sürüm değişmedi." "the build was stopped, the disk is full ($short_path): $short_free MB free; the active release was not changed."
	fi
else
	(build_release) || built=$?
fi
if [ -n "${STOPPED:-}" ]; then die "derleme durduruldu; etkin sürüm değişmedi." "the build was stopped; the active release was not changed."; fi
rm -f "$BUILD_GROUP"; BUILD_GROUP=""
swap_off
[ "$built" != 124 ] || die "derleme $((BUILD_SECONDS / 60)) dakikada bitmedi ve durduruldu; etkin sürüm değişmedi." "the build did not end within $((BUILD_SECONDS / 60)) minutes and was stopped; the active release was not changed."
if [ "$built" != 0 ] && [ "$(oom_kills)" -gt "$kills" ]; then
	die "derleme bellek yetmediği için sonlandırıldı ($(mem_free_mb) MB boş); çalışan uygulamalara dokunulmadı, etkin sürüm değişmedi. Sunucuya bellek ya da takas alanı ekleyip yeniden deneyin." "the build was ended for lack of memory ($(mem_free_mb) MB free); running apps were not touched and the active release was not changed. Add memory or swap space to the server and try again."
fi
[ "$built" = 0 ] || die "derleme başarısız; etkin sürüm değişmedi." "the build failed; the active release was not changed."
# the Node this release was built with: it is started with it, and goes back to it
printf '%s\n' "$NODE_DIR" > "$stage/.node-dir"
# nothing of the build may still write there when it becomes root's
for _ in $(seq 1 20); do pkill -KILL -u "$BUILD_USER" 2>/dev/null || break; sleep 0.25; done
chown -R root:root "$stage"
chmod -R a+rX "$stage"

# ---- trial start, then the switch ---------------------------------------------------------------
# The database functions are the self-update's (install/update.sh): one copy of that logic.
SNAPSHOT=""
# Starts a release on a free port with a copy of the database, as the panel user, with the trial
# flag (migrations only, nothing that reaches outside); succeeds when it answers in time.
preflight() { # preflight <release dir>
	local dir port pid ok=1 envs node="$NODE_DIR/bin/node"
	# under the installation's own folder, which only root writes: in the data folder the panel's
	# account could put a link under the name before root wrote the copy there. The log
	# stays beside it, root's, for the same reason.
	dir="$(mktemp -d "$APP_DIR/.preflight.XXXXXX")"
	SCRATCH+=("$dir" "$dir.log")
	with_node_before db_snapshot "$PREV" "${DATABASE:-$DB}" "$dir/panel.db" || { rm -rf "$dir"; return 1; }
	chown -R "$PANEL_USER:$PANEL_USER" "$dir"
	port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
	mapfile -t envs < <(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$CONF_DIR/panel.env")
	# the keys of the panel go through the environment, never as arguments: every account of the
	# server reads the arguments of every process
	(
		cd "$1" && export "${envs[@]}" DATABASE_URL="$dir/panel.db" DATA_DIR="$dir" PORT="$port" \
			HOST=127.0.0.1 ATC_PREFLIGHT=1 &&
			exec runuser -u "$PANEL_USER" -- "$node" --max-old-space-size=256 --use-system-ca server/index.mjs
	) >"$dir.log" 2>&1 &
	pid=$!
	for _ in $(seq 1 60); do
		sleep 1
		if panel_answers "$port" "$version" ""; then ok=0; break; fi
		kill -0 "$pid" 2>/dev/null || break
	done
	kill "$pid" 2>/dev/null || true
	wait "$pid" 2>/dev/null || true
	[ "$ok" = 0 ] || tail -n 30 "$dir.log" >&2
	rm -rf "$dir" "$dir.log"
	return "$ok"
}
if [ -n "$PREV" ] && [ -f "$DB" ]; then
	log "Ön deneme: $version, veritabanının bir kopyasıyla ayrı bir portta açılıyor" "Trial start: $version opens on a separate port with a copy of the database"
	preflight "$stage" || die "$version ön denemede açılmadı; etkin sürüm değişmedi ($(basename "$PREV"))." "$version did not start in the trial; the active release was not changed ($(basename "$PREV"))."
	log "Ön deneme geçti" "The trial start passed"
	install -d -m 0750 /var/backups/atc-server
	changes_close
	SNAPSHOT="/var/backups/atc-server/pre-update-cli-$(date -u +%Y%m%dT%H%M%SZ).db"
	with_node_before db_snapshot "$PREV" "$DB" "$SNAPSHOT" || die "geri alma için veritabanı kopyası alınamadı; etkin sürüm değişmedi." "the copy of the database for the way back could not be made; the active release was not changed."
	# not on the way back to one of them: making the copy above could push out the very one asked for
	[ -n "$DATABASE" ] || prune_snapshots /var/backups/atc-server 6
fi
# From the switch on, any failure (units, configuration, services, Caddy, health) goes back to the
# release that ran: its units, its Caddy override, the configuration from before and, when the new
# release changed the schema, the database.
# A power cut cannot use the trap: the switch is recorded on disk first (install/update-txn.sh, the
# record under $DATA_DIR/.update with these copies), and atc-update-recover.service finishes it or
# goes back at the next boot.
load_record() { # load_record <release dir>
	if [ -f "$1/install/update-txn.sh" ]; then
		install -m 0755 "$1/install/update-txn.sh" "$APP_DIR/bin/atc-update-recover"
		install -m 0644 "$1/install/atc-update-recover.service" /etc/systemd/system/atc-update-recover.service
		systemctl daemon-reload
		systemctl enable atc-update-recover.service >/dev/null 2>&1 || true
	fi
	# a release before 1.32 has no record: the one a newer release installed here serves, and without
	# one only the copies for the trap are kept
	if [ -f "$APP_DIR/bin/atc-update-recover" ]; then
		ATC_TXN_LIB=1 . "$APP_DIR/bin/atc-update-recover"
		return 0
	fi
	TXN_DIR="$DATA_DIR/.update"
	txn_begin() {
		rm -rf "$TXN_DIR"
		install -d -m 0700 "$TXN_DIR" "$TXN_DIR/conf" && cp -a "$CONF_DIR/." "$TXN_DIR/conf/" || return 1
		cp -a /etc/systemd/system/caddy.service.d/atc.conf "$TXN_DIR/caddy.conf" 2>/dev/null || true
	}
	txn_phase() { :; }
	txn_end() { rm -rf "$TXN_DIR"; }
}
load_record "$stage"
CONF_BEFORE=""
CADDY_CONF=/etc/systemd/system/caddy.service.d/atc.conf
if [ -n "$PREV" ]; then
	txn_begin "$PREV" "$release" "$version" "$SNAPSHOT" "$({ [ -n "$DATABASE" ] || schema_changed "$PREV" "$stage"; } && echo 1 || echo 0)" "$NODE_BEFORE" \
		|| die "güncelleme kaydı diske yazılamadı; etkin sürüm değişmedi." "the record of the update could not be written to the disk; the active release was not changed."
	CONF_BEFORE="$TXN_DIR/conf"
fi
switch_back() {
	local rc=$? prev_version
	trap - EXIT
	# a second Ctrl-C in the middle would leave half of the way back, and its record open
	trap '' INT TERM HUP
	set +e
	[ "$rc" = 0 ] || GOING_BACK=1
	cleanup
	[ "$rc" = 0 ] && { [ -n "$CONF_BEFORE" ] && txn_end; return 0; }
	if [ -z "$PREV" ] || [ ! -d "$PREV" ]; then
		journalctl -u atc-panel -n 30 --no-pager >&2
		exit "$rc"
	fi
	prev_version="$(node -p "require('$PREV/package.json').version" 2>/dev/null || echo ?)"
	log "$version kurulamadı; $prev_version sürümüne dönülüyor" "$version could not be installed; going back to $prev_version"
	# said to the updater that runs this installer: the release was live and was taken back
	[ -z "${ATC_SWITCHED_BACK:-}" ] || : > "$ATC_SWITCHED_BACK"
	journalctl -u atc-panel -n 30 --no-pager >&2
	txn_phase rolling_back
	point_current "$PREV" "$APP_DIR"
	# and its Node with it: the release before is started with what it ran on
	[ -z "$NODE_BEFORE" ] || [ ! -x "$NODE_BEFORE/bin/node" ] || point_node "$NODE_BEFORE" "$APP_DIR"
	export PATH="${NODE_BEFORE:-$NODE_DIR}/bin:$PATH"
	settings_back "$TXN_DIR" "$CONF_DIR" "$CADDY_CONF" || settings_lost "$TXN_DIR"
	units_from "$PREV"
	# the new release's migrations may have changed the schema the old one reads
	if [ -n "$SNAPSHOT" ] && { [ -n "$DATABASE" ] || schema_changed "$PREV" "$release"; }; then
		systemctl stop atc-panel
		stamp="$(date -u +%Y%m%dT%H%M%SZ)"
		db_restore "$SNAPSHOT" "$DB" "$stamp" && log "veritabanı güncelleme öncesine döndü; yenisi $DB.failed-$stamp" "the database is back as it was before the update; the newer one is $DB.failed-$stamp" \
			|| log "veritabanı geri yüklenemedi; kopya: $SNAPSHOT" "the database could not be restored; copy: $SNAPSHOT"
	fi
	systemctl restart atc-agent atc-panel
	# every site is behind Caddy: it is restarted only when what it runs with was changed
	if [ "$CADDY_MOVED" = 1 ] || ! systemctl is-active --quiet caddy; then systemctl restart caddy; fi
	sync
	if panel_up "$panel_port" "$prev_version"; then
		txn_end
		problem "$version kurulamadı; $prev_version sürümüne dönüldü." "$version could not be installed; the server is back on $prev_version."
	else
		txn_phase rolled_back
		problem "$version kurulamadı ve $prev_version da açılamadı (journalctl -u atc-panel); önceki ayarlar: $CONF_BEFORE" "$version could not be installed and $prev_version did not start either (journalctl -u atc-panel); earlier settings: $CONF_BEFORE"
	fi
	changes_open
	exit "$rc"
}
# (a first installation has no panel.env yet: the port is read again once setup wrote it)
panel_port="$(sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" 2>/dev/null | head -1 || true)"
panel_port="${panel_port:-3900}"
# scripts/install-rollback-check.sh fails a step on purpose, or cuts the run there like a power loss
# (no trap runs: the boot-time recovery has to set it right)
fail_point() {
	[ "${ATC_FAIL_AFTER_SWITCH:-}" != "$1" ] || die "test: $1 failed on purpose"
	[ "${ATC_CUT_AFTER_SWITCH:-}" != "$1" ] || kill -9 $$
}
trap switch_back EXIT
mv "$stage" "$release"
point_node "$NODE_DIR" "$APP_DIR"
point_current "$release" "$APP_DIR"
# after the release has moved: a cut before that leaves the database of the one that ran alone
if [ -n "$DATABASE" ]; then
	systemctl stop atc-panel
	db_restore "$DATABASE" "$DB" "$(date -u +%Y%m%dT%H%M%SZ)" || die "veritabanı kopyası yerine konamadı: $DATABASE" "the copy of the database could not be put in place: $DATABASE"
	log "Veritabanı $DATABASE kopyasına döndü; önceki $SNAPSHOT olarak duruyor" "The database is back to the copy $DATABASE; the one before is kept as $SNAPSHOT"
fi

log "systemd birimleri" "systemd units"
units_from "$release"
install -d -m 0755 "$APP_DIR/runtimes" /srv/apps /srv/sites
# the Node versions of the apps were unpacked the same way (see the panel's own above)
chown -hR root:root "$APP_DIR/runtimes"
install -d /etc/systemd/system/caddy.service.d
caddy_verb=reload-or-restart
cmp -s "$release/install/caddy-override.conf" "$CADDY_CONF" || caddy_verb=restart
install -m 0644 "$release/install/caddy-override.conf" "$CADDY_CONF"
systemctl daemon-reload
fail_point units
# `atc doctor` is what the documents name first when the panel does not open: a first installation
# that fails below leaves the command there. An update puts the new one in place at its end.
if [ -z "$PREV" ] && [ -f "$release/install/atc" ]; then install -m 0755 "$release/install/atc" /usr/local/sbin/atc; fi

log "Yapılandırma" "Configuration"
(cd "$release" && node scripts/setup.mjs --install "${SETUP_ARGS[@]}")
fail_point config

log "Yedekleme aracı (restic)" "Backup tool (restic)"
node "$release/build-agent/agent.mjs" --install-tools || log "restic indirilemedi; Yedekler sayfasından kurulabilir" "restic could not be downloaded; it can be installed from the Backups page"

log "Servisler" "Services"
systemctl enable --now atc-agent atc-panel >/dev/null
# a pm2 daemon started by hand or from another checkout forks apps with its own files, which the app
# users may not be able to read: stop it so the unit brings up the installed one (apps resurrect)
if ! systemctl is-active --quiet pm2-root && [ -S /root/.pm2/rpc.sock ]; then
	PM2_HOME=/root/.pm2 node "$release/node_modules/pm2/bin/pm2" kill >/dev/null 2>&1 || true
fi
# a daemon whose release was deleted (installs before 1.3.0 did that) cannot start any app: bring it up
# from this release; the saved apps are resurrected
pm2_release=$(cat "$APP_DIR/pm2-release" 2>/dev/null || true)
if systemctl is-active --quiet pm2-root && { [ -z "$pm2_release" ] || [ ! -d "$pm2_release" ]; }; then
	log "pm2 yeniden başlatılıyor (uygulamalar kısa süre kapanıp açılır)" "restarting pm2 (apps go down for a moment)"
	systemctl restart pm2-root || true
fi
systemctl enable --now pm2-root >/dev/null 2>&1 || systemctl restart pm2-root || true
systemctl restart atc-agent atc-panel
systemctl enable caddy >/dev/null 2>&1 || true
# a reload keeps the hosted sites answering; a new unit file needs a restart
systemctl "$caddy_verb" caddy || systemctl restart caddy
fail_point services

# ---- the new panel, its agent and Caddy must answer; otherwise back to the release that ran ------
panel_port="$(sed -n 's/^PORT=//p' "$CONF_DIR/panel.env" | head -1)"
panel_port="${panel_port:-3900}"
panel_up "$panel_port" "$version" deep || die "panel $version sağlıklı açılmadı (journalctl -u atc-panel)." "panel $version did not start healthy (journalctl -u atc-panel)."
trap cleanup EXIT
# the new release on disk before the record says it answered; a cut from here on keeps it
sync
# (on a full disk the record cannot be moved on, but it can go: left as it was, a restart would go back)
txn_phase healthy || txn_end
# The release runs and nothing below goes back from it: a step that fails there is no failed update.
set +e
changes_open
# only now: until the new release answered, the one before is the way back (an update that calls
# this may still switch back to it after its own check, so it stays too)
bash "$release/install/prune-releases.sh" "$APP_DIR" 3 ${PREV:+"$PREV"}
txn_end
# the command the documents name: the scripts of the release in use with the panel's own Node (a
# release from before it has none)
if [ -f "$release/install/atc" ]; then install -m 0755 "$release/install/atc" /usr/local/sbin/atc; fi
log "Panel $version sağlıklı" "Panel $version is healthy"
(cd "$release" && node scripts/doctor.mjs) || true
(cd "$release" && node scripts/setup.mjs --print-setup-token)
return 0
}
main "$@"
