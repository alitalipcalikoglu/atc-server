# ATC Server — Proje durumu

## Fazlar

| # | Faz | Durum |
|---|---|---|
| 0 | Araştırma + iskelet | tamam (2026-12-14) |
| 1 | Kurulum + kimlik | tamam (2026-12-14) |
| 2 | İzleme | tamam (2026-12-14) |
| 3 | Servisler ve sistem | tamam (2026-12-14) |
| 4 | Terminal + dosyalar | tamam (2026-12-14) |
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
- 2026-12-14 — Faz 1 tamam: `install.sh` (Ubuntu 22.04/24.04, amd64/arm64; apt bağımlılıkları, Caddy resmi depo, `atc-panel` sistem kullanıcısı, Node 26 SHA-256 doğrulamalı `/opt/atc-server/runtime`, sürümler `/opt/atc-server/releases/<ver>-<ts>` + `current` symlink, son 3 sürüm), systemd birimleri (`atc-agent` root + RuntimeDirectory, `atc-panel` sertleştirilmiş), Caddy `--config /etc/caddy/atc.json` drop-in + admin API root-only Unix soket, `scripts/setup.mjs` Türkçe görüşme (`/etc/atc-server/{panel,agent}.env`, APP_KEY bir kez), `backup` (VACUUM INTO + /etc) / `restore --verify`, `doctor`, `update --from`. Kimlik: kurulum sihirbazı (setup-token, 4 adım, zorunlu TOTP, kurtarma kodları), giriş + TOTP, oturumlar (5 sınır, kayan süre), sudo modu (10 dk), hız limiti + kilit, denetim kaydı, hesap/güvenlik/oturumlar sekmeleri. Kapılar: check 0, lint temiz, unit 99+19, E2E 49 (+7 atlanan, gerekçeli), Mac'te gerçek Chromium/WebKit 94 geçti.
- 2026-12-14 — Demo VM'de kurulu: http://10.211.55.6 (Caddy → 127.0.0.1:3900), sihirbaz bekliyor.
- 2026-12-14 — Faz 1 sapmaları: şifre değişince diğer oturumlar kapanmaz; 2FA kapatma yok (zorunlu); çıkış onaydan geçer; tema action'ı `/theme`; tarihler UTC sabit biçim; hesap değiştiren E2E'ler yalnız `desktop` projesinde (ortak yönetici), kilit testi yalnız desktop (IP başına limit).
- 2026-12-14 — Açık iş (sonraki fazlara): panel kendini güncelleme (faz 13), node-pty önceden derleme (faz 4), restic/Docker/pm2 kurulumu install.sh'a ilgili fazda eklenir.
- 2026-12-14 — Faz 2 tamam: örnekleyici (5 sn; ham 2 sa / 1 dk 48 sa / 15 dk 30 g), `/api/stats/stream` (SSE) + `/api/stats/history`, `/server` sayfası (canlı kutucuklar, 4 grafik layerchart `MetricChart`, aralık seçici `?range=`, sistem kartı, `?tab=disks`), ana sayfa ajan verisiyle + `AgentDownAlert`. Test dikişi: `ATC_E2E_FAKE_STATS=1` → `metrics-fake.ts` (tek adaptör `monitor.ts`). Kapılar: check 0, lint temiz, unit 137+19 (+ajan 32), E2E 67 yerel, Mac'te 127 geçti (21 atlanan). Sapmalar: shadcn `progress`/`toggle-group` inline style yamaları (CSP), `--chart-1..5` renkleri layout.css'te yeniden tanımlandı, grafikler mount sonrası çizilir (SSR inline style), `statsToPoint` paylaşımlı modülde (`metrics.ts` onu kullanır).
- 2026-12-14 — Faz 3–6 ajan tarafı önden hazır: servis/süreç/journal/apt/reboot op'ları (faz 3), pty terminal + dosya op'ları (faz 4), Caddy op'ları + panel tarafı `caddy/config.ts` üreticisi (faz 5), pm2 (tek root daemon, `pm2-root.service`, uygulamalar kendi unix kullanıcısıyla `uid`), `job.runSteps` (kilitli adımlı iş koşucusu, canlı log), `users.*`, `runtime.*` (`/opt/atc-server/runtimes`, SHA-256 doğrulamalı) op'ları (faz 6). Panel özel sunucu `server/index.mjs` (adapter-node handler + `ws`, `/ws/terminal` upgrade: Origin denetimi + `/api/terminal/auth` ile oturum + sudo), `install/atc-panel.service` ve Playwright bu girişi kullanır. Ajan paketi `node-pty` ve `pm2`'yi dışarıda bırakır (node_modules'tan yüklenir). pm2 notu: `start` çocuk süreci döndürür → sonradan `describe`; `dump(true)` boş listeyi kaydeder; uygulamanın env'ine HOME/USER/PATH açıkça yazılır.
- 2026-12-14 — Faz 3 tamam: `/services` (Servisler/Süreçler/Günlük/Güncellemeler sekmeleri, `?tab=`), `/services/[name]`, servis eylemleri sudo + denetim kaydıyla (`atc-agent`/`atc-panel` korumalı), süreç sonlandırma onaylı, journal görüntüleyici (filtreler URL'de, canlı akış SSE `/api/journal/stream`), apt güncellemeleri iş olarak (`src/lib/server/jobs.ts` genel iş kaydı + `/api/jobs/[id]/stream`), yeniden başlatma onaylı; ana sayfada güncelleme satırı (10 dk önbellek). Test dikişi `system-fake.ts`. Kapılar: check 0, lint temiz, unit 180, E2E 105 yerel (9 atlanan). Sapmalar: servis formu alanları `unit`/`verb` (gizli `action` alanı `form.action`'ı gölgeler); `journal.follow` için ayrı soket (`agent/stream.ts`) — istemcide artık `signal` ile `agent.cancel` var, sonraki temizlikte birleştirilecek.
- 2026-12-14 — Faz 4 terminal tamam: `/terminal` (xterm 6 + fit + web-links, sabit koyu palet), `server/index.mjs` köprüsü (`/ws/terminal`, Origin + oturum + sudo), devam ettirilebilir oturumlar (10 dk), kapatma onaylı. **Karar:** terminal sayfası kendi CSP'siyle (`style-src`/`style-src-attr 'unsafe-inline'`) gelir; istemci tarafı geçiş belgenin CSP'sini koruduğu için terminale giriş/çıkış tam sayfa yüklemedir (nav `data-sveltekit-reload`, sudo/giriş sonrası `window.location.assign`); regresyon testi `e2e/terminal.e2e.ts`. E2E'de sahte ajan (`e2e/fake-agent.ts`) gerçek WS köprüsünü çalıştırır. Dosya API'leri hazır: `GET /api/files/download`, `PUT /api/files/upload` (akışla, 1 MiB parçalar).
- 2026-12-14 — Canlı smoke: `npm run test:live` (`playwright.live.config.ts`, `e2e-live/`), kurulu sunucuda sihirbaz/giriş + sudo + gerçek root terminal + servisler + izleme; demo VM'de desktop+phone geçti (yönetici bilgileri `~/.cache/atc-live-admin.json`, depoda değil). Ajan: arm64 CPU adı implementer/part tablosundan; rutin op logları debug seviyesinde (journal gürültüsü).
- 2026-12-14 — Faz 5–7 veri katmanı hazır: `site`/`app`/`deploy` tabloları (`drizzle/0003`), `sites.ts` (CRUD, alan adı çakışması, Caddy config üretimi + `applyCaddy`), `apps.ts` (slug, port 4000–4999, şifreli env, tarif, sağlama: unix kullanıcı + dizin + deploy anahtarı), `deploy.ts` (git clone / arşiv → tarif → `current` symlink → pm2 → sağlık kontrolü → başarısızlıkta geri alma; son 5 sürüm). Karar: her sürüm taze sığ clone (fetch/ref yerine), app kullanıcısıyla; statik siteler `caddy` kullanıcısıyla.
- 2026-12-14 — Faz 4 dosya yöneticisi tamam: `/files` (`?path`, `?hidden`, `?sort`/`?order`, `?page` 200 öğe), `/files/edit` (metin ≤ 256 KB, `expectedMtime` çakışma uyarısı, görsel önizleme, ikili → indir), yükleme XHR ilerlemeli (`PUT /api/files/upload`, 409'da üzerine yazma onayı), form eylemleri mkdir/touch/rename/copy/move/delete/perms(chmod+chown)/extract/compress/search (hepsi denetim kayıtlı), arşiv işleri `startJob` + SSE günlük diyaloğu. Ortak `FormDialog` bileşeni. E2E sahte dosya ağacı `e2e/fake-fs.ts` (16 test, iki proje). Canlı smoke gerçek `/etc` ve `/etc/hostname` düzenleyicisini doğruluyor. Sapmalar: sıkıştırma işaretli satırlar üzerinden; fixtures 4xx konsol satırını yok sayıyor (409 üzerine yazma akışı).
- 2026-12-14 — Faz 5 ön hazırlık: panel alan adı/SSL değişimi ajan `panel.config.get|set|restart` (panel.env atomik yeniden yazım, gecikmeli yeniden başlatma) + `setPanelDomain` (Caddy → env → restart; site alan adı çakışması reddi). Arşiv yükleme uçları `PUT /api/{apps,sites}/[id]/archive` ve `deploy-jobs.ts` (hedef başına tek iş).
