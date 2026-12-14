# ATC Server — Proje durumu

## Fazlar

| # | Faz | Durum |
|---|---|---|
| 0 | Araştırma + iskelet | tamam (2026-12-14) |
| 1 | Kurulum + kimlik | sırada |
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
- 2026-12-14 — Araştırma tamam (`docs/research/`, 10 dosya). Sonuçlar: SvelteKit 3 (#lib, TS 6.0.x, Vite 8), Node 26 LTS; WebSocket için özel `server.js` + `ws`, loglar SSE; Caddy admin API yalnız root Unix soketi, `caddy-api.service`, tek `POST /load`, WS için `stream_close_delay`; Docker portları ufw'yu atlar → veritabanlarına yayınlanmış port yok; ajan pm2 daemon'unu başlatmaz, pm2 ≥ 7.1.4; restic resmi ikili 0.20 (apt değil); node-pty arch başına önceden derlenir; SSL uyarısı "yenileme gecikti" olarak.
- 2026-12-14 — Açık sorular kullanıcı tarafından Claude'a bırakıldı ("ne gerekiyorsa yap"): Redis + Valkey ikisi de sunulur, varsayılan Valkey; CSP: tema sunucu tarafında (cookie → `<html class>`), inline script yok; `style-src 'unsafe-inline'` yalnız terminal sayfasında; UI kit = shadcn-svelte bileşenleri + proje sarmalayıcıları, ui-rules ve dup-check lint kuralları geçerli (raw-element kontrolleri shadcn bileşenlerine göre).
- 2026-12-14 — Tarayıcı testleri: rutin Playwright testleri bu sunucuda headless (Chromium/Firefox/WebKit arm64 destekli); gerçek macOS Safari/Chrome kontrolü için MacBook'ta `playwright run-server`, VM'den `wsEndpoint` ile bağlanılır (onay bekliyor).
- 2026-12-14 — Faz 0 tamam: SvelteKit 3 + shadcn-svelte (vega, zinc) iskeleti, config/DB/audit/settings servisleri, CSP (hash modu, inline yok), sunucu tarafı tema, TR/EN, root ajan iskeleti (NDJSON Unix soket, zod'lu op kaydı, exec sarmalayıcı), `scripts/dup-check.mjs` lint (15 kural), systemctl sarmalayıcı script'ler, doctor. Kapılar: check 0 hata, lint temiz, unit 31+19, E2E 22 (desktop+phone), build temiz.
- 2026-12-14 — Sapmalar (panel ajanı raporundan): CSP'ye `style-src-attr 'unsafe-hashes' sha256` (SvelteKit svelte-announcer inline style attribute); shadcn sidebar'da iki dosya yamalandı (inline style → layout.css); form doğrulama hatası 200 döner (400 console error üretiyor); Paraglide dil çerezi istemcide yazılır, SESSION_SECURE'u izlemez (faz 1'de sunucuya taşınacak); tema çerez yoksa açık.
- 2026-12-14 — Kurulum notları (faz 1): sunucuda `libatomic1` Node 26 için zorunlu; panel env: NODE_ENV, APP_KEY, PORT, HOST=127.0.0.1, ORIGIN; `drizzle/` release içinde, WorkingDirectory uygulama kökü; Paraglide build'i CDN'e ihtiyaç duyar (release tarball CI'da üretilir); `setup|update|backup|restore` script'leri faz 1'de.
