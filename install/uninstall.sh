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
for name in atc-panel atc-agent atc-update-recover; do drop_unit "$name.service"; done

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
	systemctl daemon-reload
	# back to the configuration Caddy came with
	systemctl restart caddy || log "Caddy kendi yapılandırmasıyla açılamadı: journalctl -u caddy"
fi
systemctl daemon-reload
systemctl reset-failed 2>/dev/null || true

log "ATC Server kaldırıldı. Kurulum komutunu yeniden çalıştırınca aynı yerden devam eder."
if [ -z "$hosting" ]; then
	echo "Uygulamaları çalıştıran pm2 ve Node /opt/atc-server içinde; o klasörü silmeyin. Panel olmadan yedek alınmaz ve izleme yapılmaz."
else
	echo "Kalan klasörler; artık gerekmiyorsa elle silebilirsiniz:"
	echo "  /opt/atc-server       program dosyaları"
	echo "  /etc/atc-server       ayarlar ve şifreleme anahtarı"
	echo "  /var/lib/atc-server   veritabanı: kullanıcılar, kayıtlı parolalar"
	echo "  /srv/apps, /srv/sites uygulama ve site dosyaları"
	echo "  /var/backups          yedekler; parolalı bir depo parolası olmadan açılamaz, parolanın sizde kayıtlı olduğundan emin olun"
fi
