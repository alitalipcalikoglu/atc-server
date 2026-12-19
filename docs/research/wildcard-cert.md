# Joker sertifika (faz 38) — araştırma

Tarih: 2026-12-19. Caddy 2.11.9 üzerinde geçici bir örnekle denendi (yönetim portu 2099, HTTPS 9443, kendinden imzalı `*.wild.test`).

## Seçenekler
1. **Cloudflare DNS modülü gömülü Caddy** (`caddy add-package github.com/caddy-dns/cloudflare` ya da `xcaddy`). Apt paketinin ikilisi değişir; her `apt upgrade` modülü siler, `add-package` deneysel ve indirilen ikili sağlama toplamıyla doğrulanamaz. **Seçilmedi.**
2. **Panel ACME DNS-01'i kendisi yürütür** (`acme-client`, TXT kaydı Cloudflare API ile), sertifikayı dosyaya yazar, Caddy `tls.certificates.load_files` ile yükler. Caddy ikilisi apt'nin olduğu gibi kalır. **Seçildi.**

## Denenenler (Caddy 2.11.9)
- `load_files` ile yüklenen `*.wild.test` sertifikası `a.wild.test` ve `b.wild.test` için SNI ile seçildi; ek `tls_connection_policies` ya da `tags` gerekmedi.
- Otomatik HTTPS bu adları atladı: `"skipping automatic certificate management because one or more matching certificates are already loaded"` (hem `a.wild.test` hem `*.wild.test`). Caddy kendi başına sertifika almaya çalışmıyor.
- Diskteki dosya yenisiyle değiştirildiğinde Caddy eski sertifikayı sunmaya devam etti. Aynı yapılandırmayla `POST /load` da etkisiz kaldı (Caddy değişmeyen yapılandırmayı yeniden yüklemiyor). Yapılandırma değişince (örnekte `tags`) yeni sertifika sunuldu. **Sonuç:** yenilenen sertifika her seferinde yeni bir dosya yoluna (seri numarası ya da parmak iziyle) yazılır ve yapılandırma o yolu gösterir.

## Kaynaklar
- https://caddyserver.com/docs/automatic-https — "Manually loading certificates (unless `ignore_loaded_certificates` is set)" otomatik HTTPS'i ilgili adlar için devre dışı bırakır; "Automatic HTTPS never overrides explicit configuration, it only augments it."
