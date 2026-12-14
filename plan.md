# ATC Server — Plan (taslak)

Tarayıcıdan yönetilen Ubuntu sunucu paneli. Tek komutla herhangi bir Ubuntu 22.04/24.04 sunucuya (amd64/arm64) kurulur, internete açık çalışır. İlk test ortamı: Parallels VM `10.211.55.6` (arm64, 2 CPU, 3,8 GB RAM).

## Mimari

```
Tarayıcı ──HTTPS──▶ Caddy ──▶ Panel (SvelteKit, kullanıcı: atc-panel, root DEĞİL)
                     │              │ Unix soket /run/atc/agent.sock (0660, grup atc-panel)
                     │              ▼
                     │        Ajan (root, systemd) ── izinli işlem listesi, zod şemalı, shell string yok
                     │              ├─ systemd / journalctl / apt / ufw / kullanıcılar
                     │              ├─ pm2 (uygulamalar kendi unix kullanıcılarıyla)
                     │              ├─ Docker (uygulamalar + PostgreSQL/MariaDB/Redis)
                     │              ├─ Caddy admin API (localhost)
                     │              └─ restic (yedek: yerel / S3 / SFTP)
                     └──▶ Barındırılan siteler (statik: Caddy, Node: pm2 veya Docker)
```

- **Panel**: web arayüzü + SQLite (Drizzle). Root yetkisi yok; her ayrıcalıklı iş ajana tipli bir istek.
- **Ajan**: aynı repoda ayrı giriş noktası (TypeScript). Yalnız tanımlı işlemler (`service.restart{name}`, `app.deploy{slug}` …), her istek zod ile doğrulanır, argümanlar dizi olarak `execFile`'a gider, her işlem denetim kaydına yazılır. Uzun işler iş (job) olur, canlı log akar.
- **Panel ve ajan systemd servisleri** (pm2 kullanıcı uygulamalarına ait; panel pm2'ye bağımlı olursa pm2 sorunu paneli de düşürür). Global §2'nin pm2 kuralı bu projede geçersiz (CLAUDE.md).
- **Node çalışma zamanı**: panel kendi Node'unu `/opt/atc-server/.runtime` altında tutar (checksum doğrulamalı); sunucunun Node'una dokunmaz. Uygulamalar için `engines`/`.nvmrc` → kurulu sürüm veya uygulamaya özel indirme, pm2 `interpreter` açıkça ayarlanır.

## Güvenlik (internete açık)
- Tek yönetici, argon2, TOTP 2FA zorunlu, kurtarma kodları, oturum sınırı, giriş hız limiti + geçici kilit.
- İlk kurulum sihirbazı yalnızca kurulumda konsola basılan tek kullanımlık token ile açılır (kurulum anında paneli başkası sahiplenemez).
- Hassas işlemler (terminal, dosya yazma, silme, firewall, yedek geri yükleme) için "sudo modu": son 10 dk içinde 2FA ile yeniden doğrulama.
- CSP (inline yok), güvenlik başlıkları, CSRF, SSRF izin listesi, sırlar `APP_KEY` ile şifreli, denetim kaydı.
- Panel portu yalnızca localhost'ta; dışarı sadece Caddy (80/443) + SSH. ufw varsayılan "reddet".

## Fazlar

| # | Faz | Çıktı |
|---|---|---|
| 0 | Araştırma + iskelet | `docs/research/` (Caddy API, pm2 API, Docker Engine API, restic, node-pty, systemd D-Bus/journal); SvelteKit iskeleti, shadcn-svelte + proje sarmalayıcıları, lint (dup-check), test altyapısı, ajan iskeleti + soket protokolü |
| 1 | Kurulum + kimlik | `install.sh` (tek komut: bağımlılıklar, kullanıcılar, systemd birimleri, Caddy, izole Node), kurulum sihirbazı, giriş, 2FA, oturumlar, denetim kaydı, sudo modu |
| 2 | İzleme | CPU/RAM/disk/ağ/yük canlı + geçmiş (SQLite, örnek seyreltme), disk kullanımı, sistem bilgisi, panel ana sayfası (sağlık uyarıları) |
| 3 | Servisler ve sistem | systemd servisleri (başlat/durdur/yeniden başlat/etkinleştir), süreç listesi + sonlandır, journalctl log görüntüleyici, apt güncellemeleri (iş olarak), yeniden başlatma |
| 4 | Terminal + dosyalar | xterm.js + node-pty, root terminal (ajan üzerinden, sudo modu zorunlu), dosya yöneticisi (gez, yükle — akışla, indir, düzenle — atomik yazma, izinler, arşiv aç/paketle), `safeResolve` |
| 5 | Caddy + alan adları | Caddy kurulum/durum, siteler (alan adı → statik/proxy), otomatik SSL, sertifika durumu, panelin kendi alan adı + HTTPS |
| 6 | Node uygulamaları (pm2) | Uygulama = unix kullanıcısı + dizin + ecosystem dosyası; git (deploy key, branch, "N commit geride") ve arşiv deploy; tarif adımları (install/build/test/reload), canlı log, kilit, geri alma, sağlık kontrolü + otomatik geri alma, env yönetimi, pm2 logları, `pm2 save`/startup |
| 7 | Statik siteler | git/arşiv deploy, Caddy dosya sunumu, sürüm geçmişi + geri alma |
| 8 | Docker | Docker kurulumu, uygulama konteynerleri (compose), loglar, imaj/volume temizliği |
| 9 | Veritabanları | PostgreSQL / MariaDB / Redis konteynerleri; veritabanı + kullanıcı oluştur, bağlantı bilgisi, dump/geri yükle |
| 10 | Güvenlik duvarı ve erişim | ufw kuralları, SSH ayarları + anahtarlar, fail2ban, Linux kullanıcıları |
| 11 | Yedekler | restic depoları (yerel / S3 / SFTP, panelden ayarlanır), zamanlama (DST güvenli), saklama, DB dump'ları, geri yükleme + doğrulama |
| 12 | Bildirimler | Kanallar: SMTP, Telegram, web push (PWA), webhook; kurallar (disk, servis, SSL, deploy, yedek), outbox + yeniden deneme, olay kimliği (düştü/düzeldi eşleşir), tekrar sınırı + özet |
| 13 | Kendini güncelleme + sürüm | Staging dizininde build, rename ile takas, DB yedeği, watchdog ile otomatik geri alma; temiz VM'de kurulum smoke testi, tam regresyon, v1.0.0 |

Her faz: §9 faz kontrol listesi (typecheck + lint + unit + fazın E2E'si + 390/1440 px ekran görüntüleri), commit + push, `project_state.md` güncellemesi.

## pm2-apps'ten alınan dersler (tasarıma işlendi)
- git/npm her zaman uygulamanın uid/gid'iyle; temiz env ile; iş süreç grubunu öldür (`kill(-pid)`), adım zaman aşımı.
- `git fetch` özel ref'e (`refs/panel/remote/<branch>`); detached HEAD ve lockfile değişiklikleri pull öncesi ele alınır; çalışma dizini başına kilit.
- pm2 programatik API + her çağrıda zaman aşımı; `updateEnv: true`; bus yeniden bağlanma; panelin başlattığı restart'lar "çöktü" uyarısı üretmez.
- Sağlık kontrolü gecikme + tekrar ile; geri alma son sağlıklı deploy'a.
- Kendini güncelleme: staging build + rename + watchdog; yerinde `npm ci` asla.
- Bildirimler: tek `Channel` birleşik tipi + kanaldan bağımsız payload; uyarı = durum geçişi (N ardışık örnek → olay açılır, "düzeldi" aynı olay kimliğiyle), açık olaylar DB'de kalıcı; kanal başına outbox + Retry-After'a uyan backoff, 4xx kesin hata, dakika sınırı + özet; disk uyarısında histerezis (%90 / %85); SSL 14/7/1 gün; her kanalda "Test gönder" + sağlayıcı hatası satır içi. Ek kanal: ntfy.
- Web push: VAPID anahtarı ilk kullanımda üretilir, şifreli saklanır; 404/410'da abonelik silinir; push sunucusu host izin listesi (SSRF); iOS yalnızca ana ekrana eklenmiş PWA'da.
- Webhook SSRF: yönlendirme hata, özel/loopback IP engeli, DNS bağlanmadan önce çözülür; her gönderimde ~10 sn zaman aşımı; token/URL loglarda maskelenir.
