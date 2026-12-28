#!/usr/bin/env bash
# Takes ATC Server off a server. Run as root:
#   bash /opt/atc-server/current/install/uninstall.sh [--stop-hosting] [--yes]
# Without options only the panel and its agent go: sites, apps, scheduled tasks and the VPN work on.
# --stop-hosting also ends what the panel set up to run: apps, tasks, remote disks and the panel's
# Caddy configuration. No folder is deleted either way; what is left is listed at the end.
set -euo pipefail

# tests run it on a made-up system
ROOT="${ATC_ROOT:-}"
UNITS="$ROOT/etc/systemd/system"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mHATA:\033[0m %s\n' "$*" >&2; exit 1; }

drop_unit() { # drop_unit <unit>: stopped, not started at boot, its file gone
	systemctl disable --now "$1" >/dev/null 2>&1 || systemctl stop "$1" >/dev/null 2>&1 || true
	if systemctl is-active --quiet "$1"; then die "$1 durmadı; durdurup yeniden deneyin."; fi
	rm -f -- "${UNITS:?}/${1:?}"
}
drop_units() { # drop_units <pattern>
	local file
	for file in "$UNITS"/$1; do
		if [ -e "$file" ]; then drop_unit "$(basename "$file")"; fi
	done
}

# The ports that open for VPN devices only are closed on the path of Docker by rules that do not
# outlive a restart of the server; the agent set them again each time, and it is going. A unit of its
# own does that from here on, from the rules the agent kept as text. Audit 2026-12-23: after the first
# restart such a port of a container was open to everyone.
GUARDS="$ROOT/var/lib/atc-server"
KEEP="$ROOT/etc/atc-vpn-guards"
keep_vpn_guards() {
	local family ports
	[ -s "$GUARDS/vpn-guards.v4" ] || [ -s "$GUARDS/vpn-guards.v6" ] || return 0
	install -d -m 0755 "$KEEP"
	for family in v4 v6; do
		if [ -s "$GUARDS/vpn-guards.$family" ]; then install -m 0600 "$GUARDS/vpn-guards.$family" "$KEEP/$family"
		else rm -f -- "$KEEP/$family"; fi
	done
	install -m 0755 "$(dirname "$(readlink -f "$0")")/vpn-guards.sh" "$KEEP/apply"
	cat >"$UNITS/atc-vpn-guards.service" <<-'UNIT'
		[Unit]
		Description=Ports open to VPN devices only stay closed on the path of Docker (left by ATC Server)
		Documentation=file:/etc/atc-vpn-guards/apply
		Before=docker.service
		PartOf=docker.service
		ConditionPathExists=/etc/atc-vpn-guards/apply

		[Service]
		Type=oneshot
		RemainAfterExit=yes
		ExecStart=/bin/sh /etc/atc-vpn-guards/apply

		[Install]
		WantedBy=multi-user.target docker.service
	UNIT
	systemctl daemon-reload
	systemctl enable --now atc-vpn-guards.service >/dev/null 2>&1 ||
		log "atc-vpn-guards birimi başlatılamadı: systemctl status atc-vpn-guards"
	ports=$(cat "$KEEP"/v4 "$KEEP"/v6 2>/dev/null | sed -n 's/.*-p \([a-z]*\) .*--ctorigdstport \([0-9]*\) .*/\2\/\1/p' | sort -u | tr '\n' ' ')
	echo "Yalnız VPN'den açılan portlar Docker tarafında kapalı kalır: ${ports% }"
	echo "  Bunu artık atc-vpn-guards birimi sağlar (sunucu her açıldığında kuralları yeniden kurar). Kaldırmak için:"
	echo "    systemctl disable --now atc-vpn-guards && rm -r /etc/atc-vpn-guards /etc/systemd/system/atc-vpn-guards.service"
}
# A change to SSH or the firewall that still waits to be kept: the agent would have put the earlier
# settings back when its time was up, and a timer of systemd would do so without the agent. Whoever
# takes the panel off is at the server with the settings of now: they stay, and nothing changes them
# later with nobody there to be told. An undo that is running already is left to end.
PENDING="$ROOT/var/lib/atc-server/undo"
keep_pending_changes() {
	local area
	for area in ssh firewall; do
		systemctl stop "atc-undo-$area.timer" >/dev/null 2>&1 || true
		[ -e "$PENDING/$area.waiting.json" ] || continue
		rm -f -- "$PENDING/$area.waiting.json"
		case "$area" in
			ssh) echo "SSH ayarlarındaki deneme süresi bitirildi: şu anki ayarlar kalır, önceki ayarlara dönülmez." ;;
			*) echo "Güvenlik duvarındaki deneme süresi bitirildi: şu anki kurallar kalır, önceki kurallara dönülmez." ;;
		esac
	done
}
# What the firewall keeps of the VPN: nothing manages these rules any more, so they are named with
# the command that takes each one away.
show_vpn_rules() {
	local rules
	command -v ufw >/dev/null 2>&1 || return 0
	rules=$(ufw show added 2>/dev/null | grep -e "comment 'atc-vpn'" || true)
	[ -n "$rules" ] || return 0
	echo "Güvenlik duvarında panelin Yalnız VPN kuralları yerinde kalır (SSH kuralı da): bu portlara yalnız VPN cihazları ulaşır."
	echo "  Artık hiçbir şey bu kuralları yönetmiyor. İstemediğiniz kuralı şu komutla silersiniz:"
	printf '%s\n' "$rules" | sed -e "s/ comment 'atc-vpn'\$//" -e 's/^ufw /    ufw delete /'
}

# The password of a site was checked by the panel, which Caddy asked before it served anything of
# the site: with the panel gone such a site would answer nobody. Caddy checks those passwords
# itself from here on (caddy-standalone.mjs), without the limits the panel kept.
CADDY_CONFIG="$ROOT/etc/caddy/atc.json"
keep_site_passwords() {
	local node sites
	[ -s "$CADDY_CONFIG" ] || return 0
	node="$ROOT/opt/atc-server/runtime/node/bin/node"
	[ -x "$node" ] || node="$(command -v node || true)"
	if [ -z "$node" ] || ! sites=$("$node" "$(dirname "$(readlink -f "$0")")/caddy-standalone.mjs" "$CADDY_CONFIG"); then
		echo "Parola korumalı siteler panel olmadan açılmaz: parolayı panel denetliyordu ve Caddy yapılandırması çevrilemedi."
		return 0
	fi
	[ -n "$sites" ] || return 0
	systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1 ||
		log "Caddy yeni yapılandırmayı almadı: journalctl -u caddy"
	echo "Parola korumalı sitelerin parolasını bundan sonra Caddy kendisi denetler: $sites"
	echo "  Yanlış denemeleri sınırlayan ve adresi kilitleyen panel artık yok."
}

hosting="" yes=""
while [ $# -gt 0 ]; do
	case "$1" in
		--stop-hosting) hosting=1 ;;
		--yes) yes=1 ;;
		-h|--help) sed -n '2,7p' "$0"; exit 0 ;;
		*) die "bilinmeyen parametre: $1" ;;
	esac
	shift
done
[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || die "root olarak çalıştırın (sudo)."
[ -e "$UNITS/atc-panel.service" ] || [ -e "$UNITS/pm2-root.service" ] || die "bu sunucuda ATC Server kurulu değil."
# not under an installation, an update or a restore
exec 9>"$ROOT/run/lock/atc-server-admin.lock"
flock -n 9 || die "bir kurulum, güncelleme ya da geri yükleme sürüyor; bitince yeniden deneyin."

echo "Kaldırılacak: panel ve ajanı."
if [ -n "$hosting" ]; then
	echo "Durdurulacak: panelden kurulan uygulamalar, zamanlanmış görevler, uzak disk bağlantıları. Panelden eklenen siteler yayından kalkar."
else
	echo "Siteler, uygulamalar, zamanlanmış görevler ve VPN çalışmaya devam eder."
fi
echo "Hiçbir klasör silinmez. Kapsayıcılara, sunucu kullanıcılarına, yedeklere, SSH ve güvenlik duvarı ayarlarına dokunulmaz."
if [ -z "$yes" ]; then
	{ : </dev/tty; } 2>/dev/null || die "onay sorulamıyor; emin olunca --yes ekleyin."
	read -r -p "Devam etmek için KALDIR yazın: " answer </dev/tty
	[ "$answer" = KALDIR ] || die "vazgeçildi; hiçbir şey değişmedi."
fi

log "Panel ve ajan"
# first what would start the two again
drop_unit atc-watchdog.timer
for name in atc-watchdog atc-panel atc-agent atc-update-recover; do drop_unit "$name.service"; done
# the panel's memory ceiling for this server, written by the agent
rm -rf -- "${UNITS:?}/atc-panel.service.d"
# and the memory it had kept for the panel, SSH, Caddy and Docker
rm -f -- "${UNITS:?}"/*.d/atc-memory.conf
keep_pending_changes
keep_vpn_guards
[ -n "$hosting" ] || keep_site_passwords

if [ -n "$hosting" ]; then
	log "Zamanlanmış görevler"
	drop_units 'atc-task-*.timer'
	drop_units 'atc-task-*.service'
	log "Uygulamalar"
	drop_unit pm2-root.service
	log "Uzak diskler"
	drop_units 'atc-disk-*.service'
	log "Caddy"
	rm -f -- "${UNITS:?}/caddy.service.d/atc.conf"
	# and to the program of its package: the panel's own build names the panel's configuration
	rm -f -- "${UNITS:?}/caddy.service.d/zz-atc-filter.conf"
	systemctl daemon-reload
	# back to the configuration Caddy came with
	systemctl restart caddy || log "Caddy kendi yapılandırmasıyla açılamadı: journalctl -u caddy"
fi
systemctl daemon-reload
systemctl reset-failed 2>/dev/null || true
# the command of the panel's scripts: there is no panel for it any more
rm -f -- "$ROOT/usr/local/sbin/atc"

log "ATC Server kaldırıldı. Kurulum komutunu yeniden çalıştırınca aynı yerden devam eder."
show_vpn_rules
if [ -z "$hosting" ]; then
	echo "Uygulamaları çalıştıran pm2 ve Node /opt/atc-server içinde; o klasörü silmeyin. Panel olmadan yedek alınmaz ve izleme yapılmaz."
else
	echo "Kalan klasörler; artık gerekmiyorsa elle silebilirsiniz:"
	echo "  /opt/atc-server       program dosyaları"
	echo "  /etc/atc-server       ayarlar ve şifreleme anahtarı"
	echo "  /var/lib/atc-server   veritabanı: kullanıcılar, kayıtlı parolalar"
	echo "  /srv/apps, /srv/sites uygulama ve site dosyaları"
	echo "  /srv/stacks           Docker yığınlarının dosyaları; kapsayıcıları çalışmaya devam eder"
	echo "  /srv/atc-git          bağlı Git hesaplarındaki depoların kopyaları"
	echo "  /root/.pm2            uygulamaların süreç listesi, ortam değişkenleri ve günlükleri"
	echo "  /var/log/atc-server   güncelleme günlükleri"
	echo "  /var/cache/atc-server önbellek; uzak disklere henüz yüklenmemiş dosyalar da burada olabilir"
	echo "  /var/log/caddy        ziyaretçi günlükleri (IP adresleri)"
	echo "  /etc/caddy/atc.json   panelin Caddy yapılandırması"
	echo "  /var/backups          yedekler; parolalı bir depo parolası olmadan açılamaz, parolanın sizde kayıtlı olduğundan emin olun"
	echo "Kalan hesaplar: atc-panel, atc-build ve uygulamaların hesapları. Kalan paketler: Caddy, kurduysanız Docker."
	echo "Hepsini silen komutlar: docs/KURULUM.md, Tam silme bölümü."
fi
