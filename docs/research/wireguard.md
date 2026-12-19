# WireGuard (faz 40) — araştırma notu

Kaynaklar:
- wg(8): https://man7.org/linux/man-pages/man8/wg.8.html — `wg show <if> dump`, `wg syncconf`, `wg set`, `wg genkey/pubkey`.
- wg-quick(8): https://man7.org/linux/man-pages/man8/wg-quick.8.html — `Address`, `ListenPort`, `PostUp`, `SaveConfig`; `wg-quick@<if>.service`.
- WireGuard protokolü: https://www.wireguard.com/protocol/ — anahtarlar Curve25519 (X25519), 32 bayt, base64.
- Node.js crypto `generateKeyPairSync('x25519')`: https://nodejs.org/api/crypto.html#cryptogeneratekeypairsynctype-options — JWK `d` (özel) ve `x` (genel) ham 32 bayt, base64url.
- dnsmasq(8): https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html — `interface`, `bind-interfaces`, `listen-address`, `address=/ad/ip`, `resolv-file`, `--keep-in-foreground`.
- Docker ve iptables: https://docs.docker.com/engine/network/packet-filtering-firewalls/ — yayınlanan portlar ufw'yi atlar; kullanıcı kuralları `DOCKER-USER` zincirine, DNAT sonrası; özgün port için `-m conntrack --ctorigdstport`.
- Caddy `remote_ip` eşleyicisi: https://caddyserver.com/docs/json/apps/http/servers/routes/match/remote_ip/

Bulgular:
1. Anahtar çifti panelde bellekte üretilir: `generateKeyPairSync('x25519')`, JWK `d`/`x` → base64. `wg genkey` gerekmez; argv'ye ya da geçici dosyaya gizli değer yazılmaz. Ön paylaşımlı anahtar (PSK) `randomBytes(32)`.
2. `wg show wg0 dump`: ilk satır arayüz (özel anahtar içerir: okunur, atılır, hiçbir yere yazılmaz), sonraki satırlar eş: `public-key preshared-key endpoint allowed-ips latest-handshake rx tx keepalive` (sekmeyle). `latest-handshake` 0 = hiç.
3. Eş değişikliği arayüzü düşürmeden: `wg syncconf wg0 /dev/stdin` (girdi `wg-quick strip` biçimi: `[Interface] PrivateKey ListenPort` + `[Peer]`ler). Adres/port değişince `systemctl restart wg-quick@wg0`.
4. Kalıcı yapılandırma `/etc/wireguard/wg0.conf` (root, 0600) `wg-quick` biçimi; açılışta `wg-quick@wg0` etkin.
5. Split tunnel: istemcinin `AllowedIPs` = VPN alt ağı; sunucuda IP yönlendirme gerekmez (istemci yalnız sunucunun VPN adresine ulaşır).
6. Özel DNS: `dnsmasq-base` (servissiz ikili) + kendi birimimiz `atc-vpn-dns.service`, `BindsTo=wg-quick@wg0.service`; yalnız `wg0`'da, VPN adresinde dinler (systemd-resolved 127.0.0.53 ile çakışmaz); "yalnız VPN" adları sunucunun VPN adresine, gerisi `/run/systemd/resolve/resolv.conf` üst sunucularına.
7. Atlatma engeli: ufw etkinken pm2 uygulamasının portu için `allow in on wg0` + `deny` (en başa, `atc-vpn` yorumuyla). Docker yayınları ufw'yi atlar: `DOCKER-USER` zincirine `! -i wg0 -m conntrack --ctorigdstport P -j DROP`. Kurallar ajanda saklanan (gizli değer içermeyen) bir durum dosyasından ajan açılışında yeniden kurulur; WireGuard kapalıyken de yerinde kalır (uygulama kapalı kalır, internete açılmaz).
8. Caddy: yalnız VPN sitesi/paneli için ilk rota `not remote_ip <cihaz adresleri>` → 403. Cihaz yoksa liste boş: herkese 403.
