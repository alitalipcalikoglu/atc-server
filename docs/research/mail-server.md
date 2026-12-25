# Posta sunucusu: docker-mailserver

Araştırma: 2026-12-25. Sürüm: `ghcr.io/docker-mailserver/docker-mailserver:18.1.0` (MIT, amd64 ve arm64).
"Ölçüldü" yazan satırlar Ubuntu 26.04 arm64 üzerinde bu imajla denendi; ötekiler resmî belgeden alındı.

## Neden bu yazılım

Karşılaştırılanlar: docker-mailserver, Stalwart, mailcow, Mailu, Mail-in-a-Box. Yönetim ekranını panel
verdiği için kendi paneli olan (mailcow, Mailu) ya da sunucunun tamamını isteyen (Mail-in-a-Box)
çözümler elendi. Stalwart'ın ilk kararlı sürümü Ekim 2026'da çıktı. Kararı sahibi verdi (2026-12-25).

## Ölçülenler

| Konu | Sonuç |
| --- | --- |
| Bellek, virüs taraması kapalı, boşta | 160 MB |
| İmajın boyutu | 1,01 GB |
| Kapsayıcının açılması | yaklaşık 10 saniye |
| Hesap ve takma ad dosyası değişince | yeniden başlatmadan uygulandı |
| Hesapla gönderilen posta | kutuya ulaştı, günlükte `DKIM_SIGNED` |
| Yabancıdan yabancıya posta | `554 5.7.1 Relay access denied` |

## Panelin kullanacağı dosyalar

Kapsayıcıda `/tmp/docker-mailserver/` olan ayar klasörü. `changedetector` 2 saniyede bir bakar.

| Dosya | Biçim |
| --- | --- |
| `postfix-accounts.cf` | `adres\|{SHA512-CRYPT}$6$…` |
| `postfix-virtual.cf` | `takma@alan hedef@alan` |
| `dovecot-quotas.cf` | `adres:5G` |
| `rspamd/dkim/<alan>-<seçici>.private` | DKIM özel anahtarı (RSA 2048) |
| `rspamd/override.d/dkim_signing.conf` | yol kalıbı bütün alan adlarını kapsar |

- İzlenen dosya silinmez, boşaltılır: silinen dosyadan üretilen ayar yenilenmez.
- `postfix-main.cf` ve ortam değişkenleri yalnız yeni kapsayıcıda geçerlidir.
- RSA 4096 kullanılmaz; bazı alıcılar doğrulayamaz (RFC 8301). Ed25519 desteği de güvenilir değildir.

## Sertifika

`SSL_TYPE=manual` ile `SSL_CERT_PATH` ve `SSL_KEY_PATH` izlenir; dosyalar değişince Postfix ve Dovecot
yeni sertifikayı alır. Sertifikayı Caddy alır ve yeniler; ajan onu posta klasörüne kopyalar.
`SSL_TYPE` boşken giden posta da şifrelenmez (`smtp_tls_security_level` = `none`, ölçüldü): sunucu
sertifikasız açılmaz.

## Güvenlik ayarları

- `DMS_TRUSTED_NETWORKS=none` (varsayılan): kimse oturum açmadan gönderemez. `host` ya da `subnet`,
  köprü ağ geçidinden gelenleri güvenilir sayıp açık aktarıcı yapabilir; panel bunu değiştirmez.
- `SPOOF_PROTECTION=1`: hesap yalnız kendi adresinden ve takma adlarından gönderir.
- `ENABLE_SRS=1`: iletilen postanın SPF'i bozulmaz. Varsayılan hâliyle sunucunun kendi postasının göndericisini de değiştirir; panel kendi alan adlarını `user-patches.sh` ile bunun dışında tutar.
- Dışarıya açılan portlar: 25, 465, 587, 993. 143 (düz IMAP) yayımlanmaz.
- Docker, adresi belirtilmeyen portu her adreste açar; panel bu yüzden portu bilerek `0.0.0.0` yazar.
- IPv6: kapsayıcının IPv6 adresi yoksa gelen IPv6 bağlantısı köprünün adresiyle görünür ve SPF bozulur.
  Posta adının `AAAA` kaydı ancak kapsayıcı ağında IPv6 açıkken yazılır.

## Spama düşmemek için gerekenler

| Kayıt ya da ayar | Kim yapar |
| --- | --- |
| MX, SPF, DKIM, DMARC, TLS-RPT | panel (Cloudflare) ya da kopyalanacak metin |
| MTA-STS: `_mta-sts` kaydı ve `https://mta-sts.<alan>/.well-known/mta-sts.txt` | panel (kayıt ve Caddy) |
| Ters DNS (PTR) sunucu adını gösterir | sunucu sağlayıcısında sahibi; panel denetler |
| Sunucu adı ileri ve geri aynı adresi verir | panel denetler |
| Giden 25 açık | panel denetler; kapalıysa aktarma hizmeti önerir |
| IP kara listede değil | panel denetler |

100 puan teknik ayarların tam olduğunu söyler. IP'nin geçmişi, alan adının yaşı ve içerik de
gelen kutusunu etkiler; panel bunu puanın yanında yazar.

## Kaynaklar

- <https://github.com/docker-mailserver/docker-mailserver/tree/v18.1.0/docs/content>
  (`config/environment.md`, `config/advanced/change-detection.md`, `config/security/ssl.md`,
  `config/best-practices/`, `config/advanced/ipv6.md`, `config/advanced/mail-forwarding/relay-hosts.md`)
- RFC 7208 (SPF), 6376 ve 8301 (DKIM), 7489 (DMARC), 8461 (MTA-STS), 8460 (TLS-RPT)
