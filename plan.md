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
                     │              ├─ Caddy admin API (yalnız root Unix soketi)
                     │              └─ restic (yedek: yerel / S3 / SFTP)
                     └──▶ Barındırılan siteler (statik: Caddy, Node: pm2 veya Docker)
```

- **Panel**: web arayüzü + SQLite (Drizzle). Root yetkisi yok; her ayrıcalıklı iş ajana tipli bir istek.
- **Ajan**: aynı repoda ayrı giriş noktası (TypeScript). Yalnız tanımlı işlemler (`service.restart{name}`, `app.deploy{slug}` …), her istek zod ile doğrulanır, argümanlar dizi olarak `execFile`'a gider, her işlem denetim kaydına yazılır. Uzun işler iş (job) olur, canlı log akar.
- **Panel ve ajan systemd servisleri** (pm2 kullanıcı uygulamalarına ait; panel pm2'ye bağımlı olursa pm2 sorunu paneli de düşürür). Global §2'nin pm2 kuralı bu projede geçersiz (CLAUDE.md).
- **Terminal ve canlı akışlar**: SvelteKit'te yerel WebSocket yok → özel `server.js` (adapter-node `handler.js` + `ws`, `noServer`); kimlik ve Origin kontrolü upgrade aşamasında (orada `hooks.server` çalışmaz). Loglar SSE ile.
- **Node çalışma zamanı**: panel kendi Node'unu (Node 26 LTS) `/opt/atc-server/.runtime` altında tutar (checksum doğrulamalı); sunucunun Node'una dokunmaz. Uygulamalar için `engines`/`.nvmrc` → kurulu sürüm veya uygulamaya özel indirme, pm2 `interpreter` açıkça ayarlanır.

## Güvenlik (internete açık)
- Tek yönetici, argon2, TOTP 2FA zorunlu, kurtarma kodları, oturum sınırı, giriş hız limiti + geçici kilit.
- İlk kurulum sihirbazı yalnızca kurulumda konsola basılan tek kullanımlık token ile açılır (kurulum anında paneli başkası sahiplenemez).
- ~~Hassas işlemler için "sudo modu"~~ 2026-12-14 kararı: doğrulama kodu yalnızca girişte bir kez sorulur, sonrasında hiç sorulmaz (eski metin: son 10 dk içinde 2FA ile yeniden doğrulama.
- CSP (inline yok; istisnalar açık soru: xterm.js 6 inline `<style>` ekliyor, mode-watcher inline script — nonce veya tema sunucu tarafında), güvenlik başlıkları, CSRF, SSRF izin listesi, sırlar `APP_KEY` ile şifreli, denetim kaydı.
- Panel portu yalnızca localhost'ta; dışarı sadece Caddy (80/443) + SSH. ufw varsayılan "reddet". Docker'ın yayınladığı portlar ufw'yu atlar: veritabanlarına yayınlanmış port yok (bridge ağı) ya da yalnız 127.0.0.1; firewall sayfası bunu açıkça söyler.

## Fazlar

| # | Faz | Çıktı |
|---|---|---|
| 0 | Araştırma + iskelet | `docs/research/` (tamam); SvelteKit 3 iskeleti (#lib, TS 6.0.x, Vite 8), özel `server.js` (ws), shadcn-svelte + proje sarmalayıcıları, lint (dup-check), test altyapısı, ajan iskeleti + soket protokolü |
| 1 | Kurulum + kimlik | `install.sh` (tek komut: bağımlılıklar, kullanıcılar, systemd birimleri, Caddy `caddy-api.service` + Unix soket, izole Node 26, restic resmi sabit sürüm ikilisi — apt değil; node-pty arch başına önceden derlenmiş `.node` olarak gelir), kurulum sihirbazı, giriş, 2FA, oturumlar, denetim kaydı, sudo modu |
| 2 | İzleme | CPU/RAM/disk/ağ/yük canlı (SSE) + geçmiş (SQLite, örnek seyreltme), disk kullanımı, sistem bilgisi, panel ana sayfası (sağlık uyarıları) |
| 3 | Servisler ve sistem | systemd servisleri (başlat/durdur/yeniden başlat/etkinleştir), süreç listesi + sonlandır, journalctl log görüntüleyici (`-o json -a`, bayt dizisi MESSAGE'ları çözülür; servis listesi `systemctl`/`busctl --json` ile execFile), apt güncellemeleri (iş olarak), yeniden başlatma |
| 4 | Terminal + dosyalar | @xterm/xterm 6 + node-pty, root terminal (Caddy reload'unda bağlantı kopmasın diye `stream_close_delay` + ajanda pty için yeniden bağlanma süresi) (ajan üzerinden, sudo modu zorunlu), dosya yöneticisi (gez, yükle — akışla, indir, düzenle — atomik yazma, izinler, arşiv aç/paketle), `safeResolve` |
| 5 | Caddy + alan adları | Caddy kurulum/durum, siteler (alan adı → statik/proxy), otomatik SSL, sertifika durumu (API yok: sertifika dosyaları `crypto.X509Certificate` ile okunur), tüm config tek `POST /load` ile atomik, panelin kendi alan adı + HTTPS |
| 6 | Node uygulamaları (pm2) | Uygulama = unix kullanıcısı + dizin + ecosystem dosyası; git (deploy key, branch, "N commit geride") ve arşiv deploy; tarif adımları (install/build/test/reload), canlı log, kilit, geri alma, sağlık kontrolü + otomatik geri alma, env yönetimi (pm2 ≥ 7.1.4 `filter_env` → env açıkça tanımlı), pm2 logları; ajan pm2 daemon'unu asla kendisi başlatmaz (`pm2-root` systemd birimi), bus sürekli okunur, `pm2 save`/startup |
| 7 | Statik siteler | git/arşiv deploy, Caddy dosya sunumu, sürüm geçmişi + geri alma |
| 8 | Docker | Docker kurulumu, uygulama konteynerleri (kullanıcı compose dosyaları `docker compose` CLI ile; panel yönetimindekiler Engine API ile), loglar, imaj/volume temizliği |
| 9 | Veritabanları | PostgreSQL 19 (volume `/var/lib/postgresql`) / MariaDB `lts` 12.3 / Redis 8 veya Valkey (lisans: açık soru) konteynerleri, Engine API ile; veritabanı + kullanıcı oluştur, bağlantı bilgisi, dump/geri yükle |
| 10 | Güvenlik duvarı ve erişim | ufw kuralları (`--force`, silmeden sonra numaralar kayar → her işlemden önce yeniden oku), SSH ayarları + anahtarlar, fail2ban (`backend = systemd`), Linux kullanıcıları |
| 11 | Yedekler | restic 0.20 depoları (yerel / S3 / SFTP, panelden ayarlanır), zamanlama (DST güvenli), saklama, DB dump'ları, geri yükleme + doğrulama |
| 12 | Bildirimler | Kanallar: SMTP, Telegram, web push (PWA), webhook; kurallar (disk, servis, SSL — sabit gün değil "yenileme gecikti", deploy, yedek), outbox + yeniden deneme, olay kimliği (düştü/düzeldi eşleşir), tekrar sınırı + özet |
| 13 | Kendini güncelleme + sürüm | Staging dizininde build, rename ile takas, DB yedeği, watchdog ile otomatik geri alma; temiz VM'de kurulum smoke testi, tam regresyon, v1.0.0 |
| 14 | Git hesapları + esnek başlangıç | 14a başlangıç dosyası isteğe bağlı: boşsa `ecosystem.config.{cjs,js,json}` (ajan dosyayı ayrı bir node süreciyle JSON'a çevirir, her girdiyi `<pm2Name>:<girdi>` adıyla başlatır; durum/log/yeniden başlat tüm girdileri kapsar) ya da `package.json` `start` betiği; 14b GitHub hesapları (kişisel erişim anahtarı; `APP_KEY` ile şifreli, salt yazılır; `GET /user` ile doğrulanır), Uygulamalar → "Git hesapları" sekmesi; 14c depo listesi (`/user/repos`, dallar) + uygulama oluştururken hesap → depo → dal seçimi, uygulamanın dağıtım anahtarı depoya API ile kaydedilir (başarısızsa bugünkü elle adım); 14d GitHub OAuth cihaz akışı (kullanıcının kendi OAuth uygulaması, yalnız client id) |
| 15 | Geri bildirim taraması + Docker yönetimi + sunucu ayarları | 15a canlı testteki geri bildirimler (ikon düğmeler, "…" eki, satır başına ipucu yok, yenile düğmeleri, SSE anında açılır, iletişim kutuları önce kapanır) tüm sayfalarda taranır ve düzeltilir; 15b Docker: kapsayıcı oluştur/düzenle (yeniden oluştur), kapsayıcı detayında inceleme (env, bağlar, ağlar, yeniden başlatma kuralı), kapsayıcı içinde konsol (`docker.exec` pty), imaj detayları ve etiketleme, birim oluştur/incele, ağ listesi/oluştur, compose projeleri (yığınlar) yükle/kaldır — terminal gerekmeden; 15c Sunucu › Ayarlar: saat/zaman dilimi/NTP/ana makine adı (tamam), takas (swap) dosyası, otomatik güvenlik güncellemeleri, yeniden başlat/kapat, ağ arayüzleri + IP'ler (salt okunur) |
| 16 | Ortak tablo (v1.3.2) | `RecordTable` + `RowMenu`/`RowMenuItem`; 37 dosyadaki elle yazılmış tabloların hepsi; lint `raw-table`, `raw-row-menu`; eski/yeni tabloların otomatik karşılaştırması (başlık, hücre, düğme, menü, görünürlük) |
| 17 | Sunucu kimliği + yama kayıtları | 17a otomatik güvenlik yamalarının çalışma kayıtları (`unattended-upgrades.log`: gün gün kurulan paketler, kurulamayanlar, hata; bekleyen yamalar); 17b Kimlik kartı: dış IP, işletim sistemi + güvenlik desteğinin bitişi (`distro-info`), sanallaştırma/sağlayıcı (DMI), kullanıcının sunucu notu |
| 18 | Sertifika yönetimi | Siteler satır menüsü "Sertifikalar…": alan adı başına süre, yenileme tarihi, sil ve yeniden oluştur; süresi bitmiş ve sahipsiz sertifikaların temizliği; bildirim kuralı yalnızca kullanılan sertifikalar için |
| 19 | Uzak diskler | Sunucu › Diskler "Uzak disk ekle…": 19a ortak model (systemd `.mount`/`.automount`, açılışı bekletmez, zaman aşımı, kopukken klasör yazmaya kapalı, sırlar DB'de şifreli + sunucuda root 0600 dosyada), SMB/CIFS, NFS, SSHFS; 19b S3 (rclone, resmi sabit sürüm) ve WebDAV (rclone); 19c bağlantı testi, durum/doluluk, yeniden bağla, kaldır, kopma bildirimi, dosya yöneticisinde aç; veritabanı verisi için uyarı. iSCSI yok (kullanıcı kararı) |
| 20 | Tekrar eden kod → komponent | 20a `SectionCard` (kart başlığı, 67 yer), `PageTabs` (sekmeli sayfa iskeleti, 14 dosya), `SettingsForm` (kaydetme formu, 23 yer); 20b `runAction` (istek + bekleme + bildirim, 20 yer), `RecordTable` arama ve boş durum seçenekleri (12 dosya), ortak `href()` (36 yer), `SwitchRow` (23 yer); 20c `SavedAlert`, `Muted`, pencere aç/kapat yardımcısı, terminal durum renkleri, yeni parola alanları. Her adım: önce/sonra karşılaştırması + o kalıbı yasaklayan lint kuralı |
| 21 | Sunucu ayarları, yeni kartlar | 21a DNS sunucuları (`systemd-resolved`, denenmeden kaydedilmez, çözümleme bozulursa eskiye döner); 21b Bakım saati (yamaların saati: `apt-daily-upgrade.timer` ek dosyası; gerekirse yeniden başlatma açık/kapalı + saat); 21c Bellek davranışı (`vm.swappiness`, takas kartında); 21d Dil ve bölge (`localectl`, yalnızca kurulu ya da üretilebilen diller) |
| 22 | Arka plan işçileri + çoklu yedek deposu | 22a ağır ajan işlemleri `system-atcworker.slice` içinde (`systemd-run --scope`, nice 19, ionice idle, CPU/IO ağırlığı 10, bellek sınırı), iş durdurma; 22b `backup_repo` tablosu, depo başına sıra, disk bağlı mı denetimi, sayfalar depoyu beklemez; 22c büyük işler penceresi, menü ve seçilmeyen yazılar |
| 23 | İşletim sistemi katmanı | 23a `agent/src/os/`: `Platform` sözleşmesi, sürücüler (apt, ufw, unattended-upgrades, locale-gen, Docker deposu), Ubuntu profili; ajan ve metinler dağıtım adı bilmez (lint `os-specific`); 23b ortak profil testleri + gerçek makinede `--check-os`; 23c `install.sh` işletim sistemi bölümü, `docs/YENI-ISLETIM-SISTEMI.md`. Davranış Ubuntu'da aynı (önce/sonra karşılaştırması). Debian bu katmanın üstüne ayrı faz |
| 24 | Debian + yeni Ubuntu | Debian 12/13 profili, Ubuntu 26.04; `npm run test:os`: temiz systemd kapsayıcılarına `install.sh` ile kurulum + sisteme özgü bütün işlemler gerçekten çalıştırılır |
| 25 | Yedekten yerine geri yükleme | 25a yedek tamamlanır: yayındaki sürüm (`current`) girer, eski sürümler ve `node_modules` girmez; panel yığınlarının volume'ları ve içlerindeki veritabanlarının tutarlı dökümü ("Docker verileri"); 25b açılmış yedekte "İçindekiler…": Siteler, Uygulamalar, Veritabanları, Docker, Panel verileri sekmeleri, süzme; veritabanları aynı yedeklemenin `db:` anlık görüntüsünden; 25c öğeyi yerine geri yükleme: dosya + kayıt + ilişkiler (alan adı, ortam değişkeni, port, anahtar), önce çakışma denetimi, mevcut kenara alınır, sağlık denetimi geçmezse geri döner, geçerse silinir. Eski yedeklerde yayın dosyası yok: Git kaynağı yeniden çekilir, arşiv kaynağı nedeni yazılarak kapalı |
| 26 | Docker: site bağlama + imaj güncelleme | 25'ten önce yapılır. 26a kapsayıcıya ve yığının her servisine "Site ekle…"; site türü `container` (yığın+servis ya da kapsayıcı adı + iç port), adres Docker'dan çözülür ve kapsayıcı yenilenince kendiliğinden güncellenir; web sunmayan servisler dışarıda; yönlendirme denetimi; 26b "Güncellemeleri indir ve uygula…", çalışandan yeni imaj için "Güncelleme hazır" rozeti |
| 26b | Güvenlik sıkılaştırma | 1.12.0'dan hemen sonra, faz 27'den önce. (a) Oturum süresi Ayarlar › Güvenlik'ten seçilir: 1 gün, 7 gün, 30 gün (varsayılan), 4 ay, süresiz; kısaltma açık oturumlara da uygulanır. (b) Oturum kapatılınca ya da süresi dolunca açık terminal ve canlı akışlar da kesilir (bugün yalnızca bağlanırken denetleniyor). (c) Değişiklik yapan her istek (JSON dahil) kaynak adresi denetiminden geçer. (d) `//` gibi bozuk adresler 500 yerine 404 döner. (e) HTTPS'te HSTS başlığı. (f) İmzalı güncelleme paketleri: kullanıcı kararıyla yapılmadı (2026-12-18). Yetkisiz erişim taraması kalıcı test olur: `src/routes` altındaki her sayfa, API ve form işlemi oturumsuz ve sahte oturumla denenir; yeni eklenen korumasız bir adres testi düşürür |
| 27 | Depoyu tanıyan uygulama kurulumu | 26 ve 25'ten sonra. Amaç: bilgisayarda çalışan bir depo panelde ayar bilmeden çalışır. Kurallar genel, hiçbir projeye özel değil; depo değiştirilmez. 27a uygulama eklenirken depo okunur (`package.json`, kilit dosyası, `engines`/`.nvmrc`/`.node-version`, `.env.example` türevleri, `.gitignore`, veritabanı ayarları) ve öneriler kaynağıyla birlikte gösterilir; kullanıcı onaylar ya da değiştirir. 27b Node sürümü projenin istediğinden seçilir, kurulu değilse indirilir. 27c örnek env dosyasındaki eksik değişkenler ilk dağıtımdan önce sorulur; gizli görünenler için değer üretme önerilir. 27d SQLite dosyaları ve yükleme klasörleri kalıcı yol olarak önerilir; çalışan uygulamanın sürüm klasörüne yazdığı yeni dosyalar bulunursa "sonraki dağıtımda kaybolur" uyarısı ve tek tıkla kalıcı yapma (taşıma + bağlama + yeniden başlatma). 27e başarısız dağıtımın üstünde nedeni ve yapılacak işi anlatan açıklama (eksik değişken, yanlış Node sürümü, bozuk kilit dosyası, dolu bellek, dinlenmeyen port); ham günlük altında kalır. 27f "Kalıcı yollar", başlangıç dosyası ve dağıtım adımları gelişmiş ayarlara iner. Çıktı: birim + E2E; `test:os` içindeki açık projeler hiçbir ayar girilmeden açılır |
| 28 | Uygulama disk sınırı | Faz 27'den sonra. Kullanıcı onayladı (2026-12-17). Uygulama başına isteğe bağlı, MB ya da GB olarak girilir; varsayılan sınırsız. Çekirdeğin kullanıcı kotasıyla uygulanır (kurulum ve dosya sistemi desteği ajan tarafında, desteklenmiyorsa açıkça söylenir). Uygulama sayfasında doluluk çubuğu, %80/%95 bildirimi; sınır mevcut kullanımın altına çekilirken uyarı; sınır dolunca dağıtım anlaşılır hatayla durur. Docker, veritabanı ve statik siteler için yalnızca uyarı. Çıktı: birim + E2E + `test:os` |
| 29 | PWA: yerel uygulama gibi | Faz 28'den sonra. Kullanıcı onayladı (2026-12-17): eksik kalmayacak, yerel uygulama gibi çalışacak. "Uygulamayı yükle" (Android/masaüstü düğmesi, iOS için adımlar), yeni sürümde "Yenile" uyarısı, iOS güvenli alanı ve açılış ekranı, aşağı çekip yenileme, uygulama simgesinde okunmamış bildirim sayısı, simge kısayolları, bildirime dokununca ilgili sayfa. HTTPS gerektiği panelde açıkça yazılır. Veri çevrimdışı saklanmaz: önbellekte yalnızca uygulamanın kendi dosyaları durur, sunucuya ulaşılamayınca verisiz bir "Sunucuya ulaşılamıyor" ekranı çıkar ve bağlantı gelince kendiliğinden geri döner (kullanıcının son onayı bekleniyor). Çıktı: iki sürümle güncelleme testi, önbellekte sayfa/veri olmadığını doğrulayan test |
| 30 | Sayfa yerine pencere | Faz 28'den sonra, 29'dan önce. Kullanıcı onayladı (2026-12-18): basit işler sayfa değiştirmeden pencerede yapılır; pencere, sayfadaki kart/form bileşeninin kendisini kullanır (ikinci sürüm yazılmaz). Siteler › Dağıt olduğu gibi kalır. Kapsam: Panel kurulum kartı (yedek planı, 2FA, bildirim kanalı, Caddy), güncellemeler ve sürüm güncellemesi, servis ve kapsayıcı günlükleri, Docker kurulumu, uzak disk ekleme, disk sınırları. Çıktı: her pencere için E2E (sayfada kalır, aynı bileşen) |

Her faz: §9 faz kontrol listesi (typecheck + lint + unit + fazın E2E'si + 390/1440 px ekran görüntüleri), commit + push, `project_state.md` güncellemesi.

## pm2-apps'ten alınan dersler (tasarıma işlendi)
- git/npm her zaman uygulamanın uid/gid'iyle; temiz env ile; iş süreç grubunu öldür (`kill(-pid)`), adım zaman aşımı.
- `git fetch` özel ref'e (`refs/panel/remote/<branch>`); detached HEAD ve lockfile değişiklikleri pull öncesi ele alınır; çalışma dizini başına kilit.
- pm2 programatik API + her çağrıda zaman aşımı; `updateEnv: true`; bus yeniden bağlanma; panelin başlattığı restart'lar "çöktü" uyarısı üretmez.
- Sağlık kontrolü gecikme + tekrar ile; geri alma son sağlıklı deploy'a.
- Kendini güncelleme: staging build + rename + watchdog; yerinde `npm ci` asla.
- Bildirimler: tek `Channel` birleşik tipi + kanaldan bağımsız payload; uyarı = durum geçişi (N ardışık örnek → olay açılır, "düzeldi" aynı olay kimliğiyle), açık olaylar DB'de kalıcı; kanal başına outbox + Retry-After'a uyan backoff, 4xx kesin hata, dakika sınırı + özet; disk uyarısında histerezis (%90 / %85); SSL için "yenileme gecikti" uyarısı (Let's Encrypt süreleri 2027-02'de 64, 2028-02'de 45 güne iniyor, sabit 14/7/1 gün normal çalışmada tetiklenir); her kanalda "Test gönder" + sağlayıcı hatası satır içi. Ek kanal: ntfy.
- Web push: VAPID anahtarı ilk kullanımda üretilir, şifreli saklanır; 404/410'da abonelik silinir; push sunucusu host izin listesi (SSRF); iOS yalnızca ana ekrana eklenmiş PWA'da.
- Webhook SSRF: yönlendirme hata, özel/loopback IP engeli, DNS bağlanmadan önce çözülür; her gönderimde ~10 sn zaman aşımı; token/URL loglarda maskelenir.

## Faz 25 tasarımı (2026-12-17)

**25a yedeğin içeriği**
- `releases/*` dışarıda, yalnızca yayındaki sürüm içeride: restic'e her uygulama ve statik site için `!<releaseDir>` olumsuz deseni. `node_modules` girmez, geri yüklemede kurulum adımı yeniden çalışır.
- Docker: yalnızca `stack` tablosundaki yığınlar ve panelden oluşturulan kapsayıcılar (`atc.kind=container`). Elle açılan hiçbir şey girmez. Yığın başına bir anlık görüntü (`docker`, `stack:<ad>`): volume klasörleri. Tanınan veritabanı servisleri (postgres, mariadb/mysql) önce döküm olarak alınır (`docker`, `stackdb:<ad>.<servis>`), dökümü alınan servisin volume'u kopyalanmaz. Kimlik bilgisi kapsayıcının kendi ortamından, kapsayıcının içinde okunur; komut satırına yazılmaz.
- Plan ayarı `includeDocker` (varsayılan açık).
- Aynı yedeklemeye ait anlık görüntüler: `files` görüntüsünün zamanından sonraki, bir sonraki `files` görüntüsünden önceki görüntüler.

**25b içindekiler** (`/backups/restores/[id]`, açılmış yedeğin satırında "İçindekiler…")
- Kaynak: açılmış klasördeki `backup/panel.db`. Ajan bir kopyasını panelin okuyabileceği yere koyar, panel kopyada kendi migration'larını çalıştırır (eski yedekler bugünkü şemaya gelir), okur, siler. Yedek daha yeni bir panelden ise açıklanarak reddedilir.
- Sekmeler: Siteler, Uygulamalar, Veritabanları, Docker, Panel verileri. Her satır: adı, şu an sunucuda var mı, geri yüklenebilir mi (değilse nedeni).

**25c yerine geri yükleme** (her öğe bir iş; `exclusive`)
- Sıra: çakışma denetimi → mevcut kenara → yedekten kopya (açılmış yedek bozulmaz) → kayıt → başlat → sağlık → başarılıysa kenardaki silinir, değilse geri dönülür.
- Site: kayıt + dosyalar + Caddy. Alan adı başka sitedeyse durur. Dosyası olmayan eski yedek: Git kaynağı yeniden çekilir, arşiv kaynağı kapalı.
- Uygulama: kullanıcı, klasör, `npm ci` benzeri kurulum, pm2, sağlık. Port doluysa yenisi verilir (siteler uygulamaya kimlikle bağlı). Yedekte bağlı olan siteler yeniden bağlanır.
- Veritabanı: yedekteki kayıt yeni bir volume ile kurulur ve döküm yüklenir; eski volume başarıya kadar durur.
- Yığın: `down`, volume klasörleri kenara, yedekten kopya, `up`, veritabanı servislerine döküm; bağlı siteler yeniden bağlanır.
- Panel verileri: ayarlar ve Git hesapları. Kullanıcılar ve parolalar bu ekrandan geri yüklenmez.
