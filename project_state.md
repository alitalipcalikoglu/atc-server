# ATC Server — Proje durumu

## Fazlar

| # | Faz | Durum |
|---|---|---|
| 0 | Araştırma + iskelet | bekliyor |
| 1 | Kurulum + kimlik | bekliyor |
| 2 | İzleme | bekliyor |
| 3 | Servisler ve sistem | bekliyor |
| 4 | Terminal + dosyalar | bekliyor |
| 5 | Caddy + alan adları | bekliyor |
| 6 | Node uygulamaları (pm2) | bekliyor |
| 7 | Statik siteler | bekliyor |
| 8 | Docker | bekliyor |
| 9 | Veritabanları | bekliyor |
| 10 | Güvenlik duvarı ve erişim | bekliyor |
| 11 | Yedekler | bekliyor |
| 12 | Bildirimler | bekliyor |
| 13 | Kendini güncelleme + sürüm | bekliyor |

## Karar kaydı

- 2026-12-14 — Ürün: herhangi bir Ubuntu sunucuya tek komutla kurulan panel; demo VM ilk test ortamı.
- 2026-12-14 — İlk sürüm kapsamı: izleme, servis/süreç yönetimi, web terminali + dosyalar, uygulama/site barındırma.
- 2026-12-14 — Root işleri ayrı yetkili ajan üzerinden (Unix soket, izinli işlem listesi); panel root çalışmaz.
- 2026-12-14 — İnternete açık; HTTPS + 2FA zorunlu.
- 2026-12-14 — Web sunucusu: Caddy (otomatik HTTPS, admin API ile atomik config).
- 2026-12-14 — Uygulamalar yalnızca Node veya statik. Node: sistemde pm2, ayrıca Docker seçeneği. Veritabanları Docker'da.
- 2026-12-14 — Veritabanları: PostgreSQL, MariaDB, Redis.
- 2026-12-14 — Tek yönetici hesabı.
- 2026-12-14 — Deploy: git deposundan + arşiv yükleme.
- 2026-12-14 — Yedek hedefleri: yerel disk, S3 uyumlu, SFTP; hepsi panelden ayarlanır.
- 2026-12-14 — Ad: ATC Server. Kurulum: tek komut (`install.sh`), panel kendini günceller.
- 2026-12-14 — Bildirimler: SMTP, Telegram, web push, webhook.
- 2026-12-14 — Arayüz dili: Türkçe + İngilizce.
- 2026-12-14 — Panel ve ajan systemd servisleri; pm2 yalnız kullanıcı uygulamaları için (global §2'deki pm2 kuralı bu projede geçersiz, CLAUDE.md'de).
- 2026-12-14 — Uzak repo: gh ile özel GitHub reposu (Claude oluşturur).
- 2026-12-14 — Web terminali her zaman root; sudo modu (2FA ile yeniden doğrulama) zorunlu.
- 2026-12-14 — Arayüz bileşenleri: shadcn-svelte (CLI ile eklenir); elle bileşen yazılmaz, proje sarmalayıcıları shadcn parçalarından oluşur.
