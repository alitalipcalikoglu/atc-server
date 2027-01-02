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

# The language of what is said: --lang, else what the setup wrote, else Turkish. Every message is
# given in both, side by side (scripts/language.test.mjs).
ATC_LANG="${ATC_LANG:-$(sed -n 's/^ATC_LANG=//p' "$ROOT/etc/atc-server/panel.env" 2>/dev/null | head -1 || true)}"
export ATC_LANG="${ATC_LANG:-tr}"
say() { if [ "$ATC_LANG" = en ]; then printf '%s' "${2:-$1}"; else printf '%s' "$1"; fi; }
log() { printf '\033[1;34m==>\033[0m %s\n' "$(say "$@")"; }
tell() { printf '%s\n' "$(say "$@")"; }
die() { printf '\033[1;31m%s:\033[0m %s\n' "$(say HATA ERROR)" "$(say "$@")" >&2; exit 1; }

drop_unit() { # drop_unit <unit>: stopped, not started at boot, its file gone
	systemctl disable --now "$1" >/dev/null 2>&1 || systemctl stop "$1" >/dev/null 2>&1 || true
	if systemctl is-active --quiet "$1"; then die "$1 durmadı; durdurup yeniden deneyin." "$1 did not stop; stop it and try again."; fi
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
		log "atc-vpn-guards birimi başlatılamadı: systemctl status atc-vpn-guards" "the unit atc-vpn-guards could not be started: systemctl status atc-vpn-guards"
	ports=$(cat "$KEEP"/v4 "$KEEP"/v6 2>/dev/null | sed -n 's/.*-p \([a-z]*\) .*--ctorigdstport \([0-9]*\) .*/\2\/\1/p' | sort -u | tr '\n' ' ')
	tell "Yalnız VPN'den açılan portlar Docker tarafında kapalı kalır: ${ports% }" "The ports open for the VPN only stay closed on Docker's side: ${ports% }"
	tell "  Bunu artık atc-vpn-guards birimi sağlar (sunucu her açıldığında kuralları yeniden kurar). Kaldırmak için:" "  The unit atc-vpn-guards sees to it from now on (it sets the rules again at every boot). To remove it:"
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
			ssh) tell "SSH ayarlarındaki deneme süresi bitirildi: şu anki ayarlar kalır, önceki ayarlara dönülmez." "The trial period of the SSH settings was ended: the present settings stay, the earlier ones do not come back." ;;
			*) tell "Güvenlik duvarındaki deneme süresi bitirildi: şu anki kurallar kalır, önceki kurallara dönülmez." "The trial period of the firewall was ended: the present rules stay, the earlier ones do not come back." ;;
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
	tell "Güvenlik duvarında panelin Yalnız VPN kuralları yerinde kalır (SSH kuralı da): bu portlara yalnız VPN cihazları ulaşır." "The panel's VPN-only rules stay in the firewall (the one for SSH too): only VPN devices reach these ports."
	tell "  Artık hiçbir şey bu kuralları yönetmiyor. İstemediğiniz kuralı şu komutla silersiniz:" "  Nothing manages these rules any more. Delete a rule you do not want with its command:"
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
		tell "Parola korumalı siteler panel olmadan açılmaz: parolayı panel denetliyordu ve Caddy yapılandırması çevrilemedi." "Password-protected sites do not open without the panel: it checked the password, and the Caddy configuration could not be converted."
		return 0
	fi
	[ -n "$sites" ] || return 0
	systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1 ||
		log "Caddy yeni yapılandırmayı almadı: journalctl -u caddy" "Caddy did not take the new configuration: journalctl -u caddy"
	tell "Parola korumalı sitelerin parolasını bundan sonra Caddy kendisi denetler: $sites" "From now on Caddy itself checks the password of password-protected sites: $sites"
	tell "  Yanlış denemeleri sınırlayan ve adresi kilitleyen panel artık yok." "  The panel, which limited wrong attempts and locked addresses, is gone."
}

# What limited where the apps connect to. The agent followed the addresses of the names in it: left
# behind, the rules would cut an app off as soon as one of them moved.
drop_walls() {
	[ -e "$UNITS/atc-walls.service" ] || [ -d "$ROOT/var/lib/atc-walls" ] || return 0
	drop_unit atc-walls.service
	nft delete table inet atc_walls >/dev/null 2>&1 || true
	nft delete table bridge atc_walls >/dev/null 2>&1 || true
	rm -rf -- "$ROOT/var/lib/atc-walls"
	tell "Uygulamaların nereye bağlanabileceğini sınırlayan kurallar kalktı: izin verilen adları panel izliyordu. Uygulamalar artık her yere bağlanabilir." "The rules that limited where the apps connect to are gone: the panel followed the allowed names. The apps can connect anywhere now."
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
[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || die "root olarak çalıştırın (sudo)." "run this as root (sudo)."
[ -e "$UNITS/atc-panel.service" ] || [ -e "$UNITS/pm2-root.service" ] || die "bu sunucuda ATC Server kurulu değil." "ATC Server is not installed on this server."
# not under an installation, an update or a restore
exec 9>"$ROOT/run/lock/atc-server-admin.lock"
flock -n 9 || die "bir kurulum, güncelleme ya da geri yükleme sürüyor; bitince yeniden deneyin." "an installation, update or restore is running; try again when it ends."

tell "Kaldırılacak: panel ve ajanı." "To be removed: the panel and its agent."
if [ -n "$hosting" ]; then
	tell "Durdurulacak: panelden kurulan uygulamalar, zamanlanmış görevler, uzak disk bağlantıları. Panelden eklenen siteler yayından kalkar." "To be stopped: apps installed from the panel, scheduled tasks, remote disk connections. Sites added in the panel go offline."
else
	tell "Siteler, uygulamalar, zamanlanmış görevler ve VPN çalışmaya devam eder." "Sites, apps, scheduled tasks and the VPN go on working."
fi
tell "Hiçbir klasör silinmez. Kapsayıcılara, sunucu kullanıcılarına, yedeklere, SSH ve güvenlik duvarı ayarlarına dokunulmaz." "No folder is deleted. Containers, server users, backups, SSH and firewall settings are not touched."
if [ -z "$yes" ]; then
	{ : </dev/tty; } 2>/dev/null || die "onay sorulamıyor; emin olunca --yes ekleyin." "the confirmation cannot be asked for; add --yes once you are sure."
	read -r -p "$(say "Devam etmek için KALDIR yazın: " "Type REMOVE to go on: ")" answer </dev/tty
	[ "$answer" = "$(say KALDIR REMOVE)" ] || die "vazgeçildi; hiçbir şey değişmedi." "given up; nothing was changed."
fi

log "Panel ve ajan" "Panel and agent"
# first what would start the two again
drop_unit atc-watchdog.timer
for name in atc-watchdog atc-panel atc-agent atc-update-recover; do drop_unit "$name.service"; done
# the panel's memory ceiling for this server, written by the agent
rm -rf -- "${UNITS:?}/atc-panel.service.d"
# and the memory it had kept for the panel, SSH, Caddy and Docker
rm -f -- "${UNITS:?}"/*.d/atc-memory.conf
keep_pending_changes
keep_vpn_guards
drop_walls
[ -n "$hosting" ] || keep_site_passwords

if [ -n "$hosting" ]; then
	log "Zamanlanmış görevler" "Scheduled tasks"
	drop_units 'atc-task-*.timer'
	drop_units 'atc-task-*.service'
	log "Uygulamalar" "Apps"
	drop_unit pm2-root.service
	log "Uzak diskler" "Remote disks"
	drop_units 'atc-disk-*.service'
	log "Caddy"
	rm -f -- "${UNITS:?}/caddy.service.d/atc.conf"
	# and to the program of its package: the panel's own build names the panel's configuration
	rm -f -- "${UNITS:?}/caddy.service.d/zz-atc-filter.conf"
	systemctl daemon-reload
	# back to the configuration Caddy came with
	systemctl restart caddy || log "Caddy kendi yapılandırmasıyla açılamadı: journalctl -u caddy" "Caddy did not start with its own configuration: journalctl -u caddy"
fi
systemctl daemon-reload
systemctl reset-failed 2>/dev/null || true
# the command of the panel's scripts: there is no panel for it any more
rm -f -- "$ROOT/usr/local/sbin/atc"

log "ATC Server kaldırıldı. Kurulum komutunu yeniden çalıştırınca aynı yerden devam eder." "ATC Server was removed. Run the install command again to go on where you left off."
show_vpn_rules
# what clears the temporary folders of the apps goes with them
[ -z "$hosting" ] || rm -f -- "$ROOT/etc/tmpfiles.d/atc-apps.conf"
if [ -z "$hosting" ]; then
	tell "Uygulamaları çalıştıran pm2 ve Node /opt/atc-server içinde; o klasörü silmeyin. Panel olmadan yedek alınmaz ve izleme yapılmaz." "pm2 and Node, which run your apps, are in /opt/atc-server; do not delete that folder. Without the panel there are no backups and no monitoring."
else
	tell "Kalan klasörler; artık gerekmiyorsa elle silebilirsiniz:" "Folders left behind; delete them by hand once you do not need them:"
	tell "  /opt/atc-server       program dosyaları" "  /opt/atc-server       program files"
	tell "  /etc/atc-server       ayarlar ve şifreleme anahtarı" "  /etc/atc-server       settings and the encryption key"
	tell "  /var/lib/atc-server   veritabanı: kullanıcılar, kayıtlı parolalar" "  /var/lib/atc-server   database: users, stored passwords"
	tell "  /var/lib/atc-rewind   veritabanlarının saklanan değişiklikleri ve tam kopyaları" "  /var/lib/atc-rewind   kept changes and full copies of the databases"
	tell "  /srv/apps, /srv/sites uygulama ve site dosyaları" "  /srv/apps, /srv/sites files of apps and sites"
	tell "  /srv/site-builds      sunucuda derlenen sitelerin çalışma klasörleri" "  /srv/site-builds      working folders of the sites built on the server"
	tell "  /srv/stacks           Docker yığınlarının dosyaları; kapsayıcıları çalışmaya devam eder" "  /srv/stacks           files of the Docker stacks; their containers go on running"
	tell "  /srv/atc-git          bağlı Git hesaplarındaki depoların kopyaları" "  /srv/atc-git          copies of the repositories of connected Git accounts"
	tell "  /root/.pm2            uygulamaların süreç listesi, ortam değişkenleri ve günlükleri" "  /root/.pm2            process list, environment variables and logs of the apps"
	tell "  /var/log/atc-server   güncelleme günlükleri" "  /var/log/atc-server   update logs"
	tell "  /var/cache/atc-server önbellek; uzak disklere henüz yüklenmemiş dosyalar da burada olabilir" "  /var/cache/atc-server cache; files not yet uploaded to remote disks may be here too"
	tell "  /var/log/caddy        ziyaretçi günlükleri (IP adresleri)" "  /var/log/caddy        visitor logs (IP addresses)"
	tell "  /etc/caddy/atc.json   panelin Caddy yapılandırması" "  /etc/caddy/atc.json   the panel's Caddy configuration"
	tell "  /etc/caddy/atc-certs, /var/lib/caddy  sertifikalar ve özel anahtarları" "  /etc/caddy/atc-certs, /var/lib/caddy  certificates and their private keys"
	tell "  /var/backups          yedekler; parolalı bir depo parolası olmadan açılamaz, parolanın sizde kayıtlı olduğundan emin olun" "  /var/backups          backups; a repository with a password cannot be opened without it, make sure you have it written down"
	tell "  /var/backups/atc-restic  panelin kendi yedek deposu: parolasızdır, içinde şifreleme anahtarı ve veritabanları vardır; sunucuyu devrederken silin" "  /var/backups/atc-restic  the panel's own backup repository: it has no password and holds the encryption key and the databases; delete it when you hand the server over"
	tell "Kalan hesaplar: atc-panel, atc-build ve uygulamaların hesapları. Kalan paketler: Caddy, kurduysanız Docker." "Accounts left behind: atc-panel, atc-build and those of the apps. Packages left behind: Caddy, and Docker if you installed it."
	tell "Hepsini silen komutlar: docs/KURULUM.md, Tam silme bölümü." "The commands that delete all of it: docs/en/installation.md, the section on complete removal."
fi
