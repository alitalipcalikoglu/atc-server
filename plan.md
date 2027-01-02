# ATC Server — Plan

Tarayıcıdan yönetilen Linux sunucu paneli. Tek komutla Ubuntu 22.04, 24.04, 26.04 ya da Debian 12, 13 çalıştıran bir sunucuya (amd64/arm64) kurulur, internete açık çalışır. İlk test ortamı: 2 CPU ve 3,8 GB RAM'li bir arm64 sanal makine.

## Mimari

```
Tarayıcı ──HTTPS──▶ Caddy ──▶ Panel (SvelteKit, kullanıcı: atc-panel, root DEĞİL)
                     │              │ Unix soket /run/atc-server/agent.sock (0660, grup atc-panel)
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
- **Terminal ve canlı akışlar**: SvelteKit'te yerel WebSocket yok → `server/index.mjs` (adapter-node `handler.js` + `ws`, `noServer`); kimlik ve Origin kontrolü upgrade aşamasında (orada `hooks.server` çalışmaz). Loglar SSE ile.
- **Node çalışma zamanı**: panel kendi Node'unu (Node 26 LTS) `/opt/atc-server/runtime` altında tutar (checksum doğrulamalı); sunucunun Node'una dokunmaz. Uygulamalar için `engines`/`.nvmrc` → kurulu sürüm veya uygulamaya özel indirme, pm2 `interpreter` açıkça ayarlanır.

## Güvenlik (internete açık)
- Yöneticiler ve salt okunur hesaplar (ilk tasarımda tek yönetici; faz 165–166), argon2, TOTP ile iki adımlı doğrulama (isteğe bağlı; 2026-12-14'teki ilk tasarımda zorunluydu), kurtarma kodları, oturum sınırı, giriş hız limiti + geçici kilit.
- İlk kurulum sihirbazı yalnızca kurulumda konsola basılan tek kullanımlık token ile açılır (kurulum anında paneli başkası sahiplenemez).
- ~~Hassas işlemler için "sudo modu"~~ 2026-12-14 kararı: doğrulama kodu yalnızca girişte bir kez sorulur, sonrasında hiç sorulmaz (eski metin: son 10 dk içinde 2FA ile yeniden doğrulama.
- CSP (satır içi betik ve stil yok; sayfanın kendi betikleri nonce ile), güvenlik başlıkları, CSRF, SSRF izin listesi, sırlar `APP_KEY` ile şifreli, denetim kaydı.
- Panel portu yalnızca localhost'ta; dışarı sadece Caddy (80/443) + SSH. ufw varsayılan "reddet". Docker'ın yayınladığı portlar ufw'yu atlar: veritabanlarına yayınlanmış port yok (bridge ağı) ya da yalnız 127.0.0.1; firewall sayfası bunu açıkça söyler.

## Fazlar

| # | Faz | Çıktı |
|---|---|---|
| 0 | Araştırma + iskelet | `docs/research/` (tamam); SvelteKit 3 iskeleti (#lib, TS 6.0.x, Vite 8), `server/index.mjs` (ws), shadcn-svelte + proje sarmalayıcıları, lint (dup-check), test altyapısı, ajan iskeleti + soket protokolü |
| 1 | Kurulum + kimlik | `install.sh` (tek komut: bağımlılıklar, kullanıcılar, systemd birimleri, Caddy (`caddy.service`, `caddy-override.conf`) + Unix soket, izole Node 26, restic resmi sabit sürüm ikilisi — apt değil; node-pty arch başına önceden derlenmiş `.node` olarak gelir), kurulum sihirbazı, giriş, 2FA, oturumlar, denetim kaydı (sudo modu 2026-12-14'te bırakıldı) |
| 2 | İzleme | CPU/RAM/disk/ağ/yük canlı (SSE) + geçmiş (SQLite, örnek seyreltme), disk kullanımı, sistem bilgisi, panel ana sayfası (sağlık uyarıları) |
| 3 | Servisler ve sistem | systemd servisleri (başlat/durdur/yeniden başlat/etkinleştir), süreç listesi + sonlandır, journalctl log görüntüleyici (`-o json -a`, bayt dizisi MESSAGE'ları çözülür; servis listesi `systemctl`/`busctl --json` ile execFile), apt güncellemeleri (iş olarak), yeniden başlatma |
| 4 | Terminal + dosyalar | @xterm/xterm 6 + node-pty, root terminal (Caddy reload'unda bağlantı kopmasın diye `stream_close_delay` + ajanda pty için yeniden bağlanma süresi) (ajan üzerinden), dosya yöneticisi (gez, yükle — akışla, indir, düzenle — atomik yazma, izinler, arşiv aç/paketle), `safeResolve` |
| 5 | Caddy + alan adları | Caddy kurulum/durum, siteler (alan adı → statik/proxy), otomatik SSL, sertifika durumu (API yok: sertifika dosyaları `crypto.X509Certificate` ile okunur), tüm config tek `POST /load` ile atomik, panelin kendi alan adı + HTTPS |
| 6 | Node uygulamaları (pm2) | Uygulama = unix kullanıcısı + dizin + ecosystem dosyası; git (deploy key, branch, "N commit geride") ve arşiv deploy; tarif adımları (install/build/test/reload), canlı log, kilit, geri alma, sağlık kontrolü + otomatik geri alma, env yönetimi (pm2 ≥ 7.1.4 `filter_env` → env açıkça tanımlı), pm2 logları; ajan pm2 daemon'unu asla kendisi başlatmaz (`pm2-root` systemd birimi), bus sürekli okunur, `pm2 save`/startup |
| 7 | Statik siteler | git/arşiv deploy, Caddy dosya sunumu, sürüm geçmişi + geri alma |
| 8 | Docker | Docker kurulumu, uygulama konteynerleri (kullanıcı compose dosyaları `docker compose` CLI ile; panel yönetimindekiler Engine API ile), loglar, imaj/volume temizliği |
| 9 | Veritabanları | PostgreSQL (birim `/var/lib/postgresql`), MariaDB, Redis ve Valkey kapsayıcıları (sürüm kurulurken seçilir), Engine API ile; veritabanı + kullanıcı oluştur, bağlantı bilgisi, dump/geri yükle |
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
| 31 | İç işler | Kullanıcı onayladı (2026-12-18), sıra: 31 → 32 → 33 → 34 → 35 → 36 → 37 → 38. 31a `project_state.md` faz tablosu güncel (5 tamam, 16–38 eklenir). 31b performans bütçesi testi: ilk yüklenen JS (gzip) ve en büyük parça için ölçülen değerin üstünde sabit sınır, `npm run test:budget` + kapıda; sınır aşılırsa test hangi dosyanın büyüdüğünü söyler |
| 32 | Git push ile otomatik dağıtım | Uygulama ve Git kaynaklı site başına "Otomatik dağıtım" anahtarı ve dal; açılınca panel gizli anahtarlı bir webhook adresi verir (GitHub ayarına girilecek adres + gizli değer, bir kez gösterilir, yenilenebilir). `POST /hooks/deploy/<id>`: HMAC-SHA256 (`X-Hub-Signature-256`) sabit zamanlı karşılaştırma, yalnız `push` ve seçili dal, gövde sınırı, hız sınırı, aynı commit iki kez dağıtılmaz, sürerken gelen istek kuyruğa (en son commit) alınır. GitHub hesabı bağlıysa webhook panelden tek tıkla depoya kurulur/kaldırılır. Dağıtım iş tepsisinde ve dağıtım geçmişinde "otomatik (commit)" diye görünür; başarısızlıkta bildirim. Denetim kaydına düşer |
| 33 | Erişilebilirlik izleme | Site başına (ve uygulama başına iç adres) HTTP kontrolü: adres, aralık (1/5/15 dk), zaman aşımı, beklenen durum kodu, isteğe bağlı aranan metin; SSRF korumalı istemci. 2 ardışık başarısızlıkta "çöktü", ilk başarıda "düzeldi" bildirimi (bildirim kuralları). Yanıt süresi ve sonuç geçmişi (seyreltilmiş), 24 s / 7 g / 30 g çalışma oranı; site listesinde durum rozeti, site sayfasında grafik. Yeni site açılınca kontrol varsayılan açık |
| 34 | Denetim kaydı ekranı | Ayarlar › Denetim kaydı: kim, ne zaman, hangi işlem, hangi nesne, hangi adresten; işlem türü/kullanıcı/tarih süzgeci (URL'de), sayfalama, CSV dışa aktarma; saklama süresi bakım ayarından. Kayıtlar okunur, düzenlenemez |
| 35 | Uygulama başına kaynak geçmişi | pm2 uygulamaları ve kapsayıcılar için CPU ve bellek örneklemesi (izleme örnekleyicisiyle aynı seyreltme), uygulama sayfasında 1 s / 24 s / 7 g grafik; bellek sürekli artıyorsa ve sınıra yaklaşıyorsa bildirim |
| 36 | Site ayarları | Site sayfasında "Erişim ve yönlendirme": www ↔ çıplak alan adı yönlendirmesi (yön seçilir), özel yönlendirmeler (kaynak yol → hedef, 301/302), parola koruması (kullanıcı + parola, bcrypt Caddy `basic_auth`), IP izin listesi (CIDR), bakım sayfası (açık/kapalı, metin, 503 + Retry-After), özel yanıt başlıkları. Hepsi Caddy yapılandırmasına atomik yazılır, geçersiz yapılandırma kaydedilmez |
| 37 | Zamanlanmış görevler | Sunucu › Zamanlanmış görevler. Görev: ad, komut (çok satır), kullanıcı (root değil önerilen; uygulama seçilirse klasörü ve ortamı), çalışma klasörü, zamanlama (hazır seçenekler veya cron ifadesi; Türkçe okunuşu + sonraki 5 çalışma; geçersizse kaydedilmez), süre sınırı (varsayılan 1 sa), üst üste binince atla, kaçırılanı açılışta çalıştır, bildirim (hata/her çalışma/hiç). Ajan systemd timer + service yazar (işçi dilimi, düşük öncelik, bellek sınırı). Geçmiş: son 50 çalışma (başlangıç, süre, çıkış kodu, çıktının sonu), "Şimdi çalıştır" iş tepsisinde canlı. Sistemdeki elle yazılmış crontab satırları salt okunur listelenir, tek tıkla panele taşınır. Yedeğe girer, geri yüklenir. Ekleme/değişiklik yeniden onay + denetim kaydı |
| 38 | DNS sağlayıcı + joker sertifika | Ayarlar › DNS sağlayıcı: Cloudflare (API token, yazma-yalnız, şifreli). Site eklerken alan adının A/AAAA kaydı panelden açılır/güncellenir (sunucu adresi otomatik); kayıt durumu site sayfasında. Joker alan adı (`*.alan.com`) için Caddy DNS-01 (Cloudflare modülü gömülü Caddy derlemesi gerekir: araştırma ilk adım). Kullanıcıdan token istenir |
| 38a | DNS sağlayıcı ayarı | Ayarlar › DNS sekmesi: Cloudflare API token (yazma-yalnız, `APP_KEY` ile şifreli, `dns_provider` ayarı), "Bağlantıyı dene" (bölge listesi, gereken izinler yazılı), token silme onaylı. `dns/cloudflare.ts` (safeFetch, yalnızca api.cloudflare.com), `dns/provider.ts` arayüzü + E2E sahte sağlayıcısı (`example.test` bölgesi). Birim + E2E |
| 38b | Sitenin DNS kayıtları | Site › Erişim sekmesinde DNS kartı: her alan adı için bölge, kayıt, sunucunun genel adresiyle karşılaştırma (doğru / başka adres / yok / bölge yönetilmiyor) ve "Kaydı bu sunucuya yönlendir" (A, IPv6 ise AAAA; Cloudflare proxy kapalı). Site ekleme penceresinde sağlayıcı varsa "DNS kayıtlarını oluştur" anahtarı. Denetim kaydı. Birim + E2E |
| 38c | Joker sertifika | `*.alan.com` alan adlı HTTPS siteleri için panel `acme-client` ile Let's Encrypt DNS-01 yürütür (TXT kaydı sağlayıcıyla açılır, iş sonunda silinir); sertifika `dns_cert` tablosunda (anahtar şifreli), ajan `caddy.certs.sync` ile `/etc/caddy/certs/<parmak izi>.pem` dosyalarını yazar/siler, yapılandırma `tls.certificates.load_files` ile o yolları gösterir; joker adlar `automatic_https.skip_certificates` içinde. Günlük yenileme (bitişe 30 gün kala), başarısızlıkta bildirim, Sertifikalar sekmesinde satır + "Şimdi yenile". Pebble + challtestsrv (Docker) ile gerçek ACME akış testi |
| 38d | Son | E2E (masaüstü + telefon), ekran görüntüleri (SHOTS), CHANGELOG, belgeler, sürüm |
| 39 | Docker kaynak geçmişi | Kullanıcı istedi (2026-12-19). Her kapsayıcının CPU ve RAM kullanımı dakikada bir (`docker.stats`) kaydedilir, kapsayıcı adıyla (yeniden oluşturulan kapsayıcının geçmişi sürer). Uygulama geçmişinin altyapısı genelleştirilir: tek `usage_sample` tablosu (`kind` app/container + hedef), aynı seyreltme (1 dk → 15 dk) ve saklama; `UsageCard` ortak bileşen, uygulama sayfası ve kapsayıcı Genel bakış sekmesi aynı kartı kullanır (1 s / 24 s / 7 g). Birim + E2E |
| 40 | WireGuard VPN | Kullanıcı istedi (2026-12-19). Sunucu › VPN. Sıra: 38c → 39 → 38d (1.20.0) → 43 (performans) → 40 (1.21.0) → 41 → 42 |
| 40a | Kurulum | `wg0` (alt ağ, varsayılan 10.88.0.0/24; UDP portu), anahtar çifti bellekte üretilir, özel anahtar şifreli; güvenlik duvarında port izni mevcut `firewall` katmanıyla. İstemci yapılandırması varsayılan split tunnel (`AllowedIPs` = VPN alt ağı) |
| 40b | Cihazlar | Ekle, sil, etkinleştir, devre dışı bırak; QR kod ve `.conf` indirme (istemci özel anahtarı yalnız o an gösterilir, saklanmaz). `wg show` ile bağlı mı, son el sıkışma, gelen/giden trafik |
| 40c | Özel DNS | Sunucunun VPN adresinde yalnız tünele cevap veren DNS: "yalnız VPN" sitelerin adları sunucunun VPN adresine, diğerleri sunucunun çözücüsüne. Herkese açık kaydı olmayan adların sertifikası 38c'nin DNS-01 altyapısıyla |
| 40d | Site/uygulama bazında VPN erişimi | Site ve uygulama ayarlarında "Yalnızca VPN üzerinden erişim" + izinli cihazların tek tek seçimi. Caddy: o yollar yalnız seçili cihazların VPN adreslerine (`remote_ip`), diğerlerine 403; herkese açık siteler değişmez. Doğrudan port atlatma engeli: pm2 uygulamasının portu ufw ile yalnız `wg0` + yerel; Docker yayınları `127.0.0.1`'e bağlanır ve `DOCKER-USER` zincirinde düşürme. VPN kapalıyken izin listesi kimseyle eşleşmez: uygulama kapalı kalır, internete açılmaz. Panel, SSH ve seçili portlar için de aynı seçenek; kilitlenme koruması (ayarı değiştiren bağlantı VPN'den gelmiyorsa ve bağlı cihaz yoksa reddedilir); güvenlik duvarı kapalıyken açılamaz |
| 40e | Son | E2E (masaüstü + telefon), ekran görüntüleri, belgeler, sürüm |
| 41 | REST API ve API anahtarları | Kullanıcı istedi (2026-12-19). Ayarlar › API anahtarları: ad, izin kapsamları (bölüm × okuma/yazma, örn. `sites:read`, `apps:write`), isteğe bağlı bitiş tarihi ve IP izin listesi; anahtar bir kez gösterilir, yalnız özeti (SHA-256) saklanır, son kullanım zamanı ve adresi görünür, iptal onaylı. `/api/v1/*`: `Authorization: Bearer`, oturum çerezi kabul edilmez (CSRF yok), anahtar başına hız sınırı, her yazma denetim kaydına "API: <anahtar adı>" diye düşer. Uç noktalar mevcut sunucu servislerini çağırır (form eylemleriyle aynı fonksiyonlar, ikinci sürüm yazılmaz); zod şemalarından OpenAPI 3.1 belgesi `/api/v1/openapi.json` ve panelde okunur sayfa. Kapsam: sunucu durumu, siteler, uygulamalar (başlat/durdur/dağıt), kapsayıcılar, yedekler, işler (durum + günlük). Komut satırı örnekleri (curl) belgede |
| 42 | Uygulama mağazası | Kullanıcı istedi (2026-12-19). Docker › Mağaza: WordPress, Nextcloud, n8n, Grafana… tek tıkla kurulum. Soyutlama: her uygulama bir şablon klasörü (`store/<id>/app.json` + `compose.yaml` + logo); `app.json` ad, açıklama, kategori, sürüm, sorulacak alanlar (tür: metin, parola (üretilebilir), alan adı, port, seçim; varsayılan, doğrulama), yayınlanan web servisi ve portu, kalıcı birimler, kurulum sonrası notlar. Kaynaklar: yerleşik katalog + kullanıcının eklediği katalog (Git deposu ya da URL, imza/özet doğrulamalı) + panelden şablon ekle/düzenle (şema doğrulamalı editör, önizleme). Kurulum mevcut compose yığını altyapısıyla: değişkenler yerine konur, gizli değerler şifreli, site (alan adı + HTTPS) isteğe bağlı otomatik, yedeğe girer. Yönetim: kurulu uygulamalar listesi, şablonun yeni sürümüne güncelleme (önce yedek), kaldırma (veriler isteğe bağlı) |
| 43 | Performans | Kullanıcı istedi (2026-12-19); 38d'den hemen sonra, 40'tan önce. Öncelik (kullanıcı kararı): panelin sunucudan az kaynak tüketmesi, arayüz hızı ikinci. Sıra: 43o → merkezi toplama (43f, 43g) → sorgular (43a, 43j) → bellek (43b, 43e) → arka plan (43d, 43h, 43c) → arayüz (43i, 43k–43n). 43o kaynak bütçesi: ilk adım ölçüm altyapısı; boşta panel ve ajan RSS'i, boşta CPU (dakikalık işler dahil), veritabanı boyutunun saklama sürelerinde sabitlenmesi. Sanal sunucuda 24 saatlik dayanıklılık testi (çok sayıda site, uygulama, kapsayıcı, izleme, büyük dizin): RSS düz, sorgu süreleri veri arttıkça artmaz; bütçe aşılırsa test hangi kalemin büyüdüğünü söyler. Sayılar ilk ölçümden sonra sabit sınır olarak yazılır ve sürüm kapısına girer. 43a izleme geçmişi: ham örnekler 2 gün, saatlik ve günlük özetler (metrik seyreltmesiyle aynı desen), 24 s / 7 g / 30 g oranları özetlerden; liste ve sayfa ham satır taramaz. 43b önbellek: `Cached` süresi dolan kaydı siler, kayıt sınırı + LRU, periyodik temizlik. 43c dosya yöneticisi: ajan `fs.list` sayfalı (sıralama ad üzerinden, `stat` yalnız istenen sayfa için, eşzamanlı disk işlemi sınırı); panel sayfayı ajandan ister. 43d ajan zaman aşımı: panel zaman aşımında `agent.cancel` gönderir; ajan ağır işlemler (`fs`, `docker`, `restic`, `du`) için eşzamanlılık sınırı ve öncelik. 43e SSE: gönderim kuyruğu sınırı ve geri basınç; metrikte yalnız son değer, günlükte kaldığı yerden devam (olay kimliği). 43f Docker istatistikleri: ajan tarafında eşzamanlılık sınırı, panelde tek toplayıcı + kısa önbellek; sayfa ve kaynak geçmişi aynı toplayıcıdan. 43g tekrarlanan sorgular: izleme için site/uygulama listesi bir kez, pm2 listesi ortak kısa önbellek ve `Map` gruplama, bellek uyarısında tek toplu sorgu. 43h izleme zamanlaması: sabit gruplar yerine 6 eşzamanlı işçili kuyruk. 43i sayfa yükleyicileri: bağımsız ajan/DB işlemleri paralel, pencere/grafik verisi açılınca. 43j görev geçmişi: her görevin son çalışması tek sorgu (pencere fonksiyonu/indeks), liste sorgularında çıktı sütunu yok. 43k grafik kütüphanesi (layerchart, `MetricChart`) dinamik import: grafiği olmayan sayfa onu indirmez, yüklenirken aynı boyutta yer tutucu. 43l terminal: xterm zaten yalnız tarayıcıda yükleniyor; CSS'i ve eklentileri de bileşen açılınca, terminali olmayan sayfaların paketinden çıkar (paket bütçe testiyle doğrulanır). 43m büyük tablo ve günlüklerde sanal kaydırma: `RecordTable` belli satır sayısının üstünde ve günlük görünümü (`LogView`) yalnız görünen satırları çizer; arama, seçim, klavye ve ekran okuyucu davranışı korunur. 43n arka plandaki sekme: `document.visibilityState` gizliyken zamanlayıcılı yenilemeler ve canlı akışlar durur (SSE kapanır), sekme görünür olunca bir kez yenilenip kaldığı yerden devam eder; ortak bir `whenVisible` yardımcısı, her yenileyici onu kullanır. Her madde için ölçüm (önce/sonra) ve regresyon testi |

| 44 | Canlı durum etiketleri | Kullanıcı istedi (2026-12-19): servis başlatılınca başlıktaki etiket sayfa yenilenmeden değişmiyor. Kullanıcı kararı: yoklama yok, olay ve cevap tabanlı. 44a envanter (her durum gösterimi nereden beslenir); 44b işlem cevabı etkilenen nesnenin yeni durumunu taşır (ajan zaten döndürüyor: `service.action` → `active/enabled`), istemci yalnız o nesneyi yerinde günceller, `invalidateAll` yok; başlık, satır, menü tek kaynaktan; 44c kendiliğinden değişenler için tek izleyici (systemd D-Bus PropertiesChanged, `docker events`, panel iş/bildirim olayları) → açık sayfalara tek SSE ile yalnız değişen nesne; sayfa yokken boşta; 44d çok nesneli işlemlerde yalnız etkilenen kapsam yenilenir; 44e her tür için E2E (işlem sonrası ağ isteği olmadan değişim + dışarıdan değişim yansır) ve bildirilen hatanın regresyon testi |
| 45 | Dayanıklılık ve kaynak verimliliği | Kullanıcı istedi (2026-12-19, 15 madde). Yeni bağımlılık yok, mimari korunur. 45a uptime: saat sınırını aşan/geç biten kontrol başladığı saatin özetine; 45b 7/30 gün oranı saatlik özetlerden örnek ağırlıklı kesin, kesin olmayan yerde "yaklaşık"; 45c REST API listeleri SQLite `LIMIT/OFFSET` + `COUNT`; 45d toplu silmeler tek yardımcıyla parça parça (olay döngüsüne nefes); 45e gecelik SQLite bakımı (WAL checkpoint TRUNCATE, haftalık `quick_check`, eşikte `incremental_vacuum`); 45f soak: geçerli/hatalı anahtar, oturum, akış ayrı gruplar, ayrı p50/p95/p99 ve hata oranı; 45g mağaza imaj denetimi: aynı imaj tek sorgu, önbellek, sınırlı paralellik; 45h kısmi yedek yalnız ilgili kapsayıcıları inceler, `prune` haftalık bakıma; 45i yük eşiğinde kritik olmayan metrikler seyrekleşir; 45j ağır işler tek sıra + eşzamanlılık sınırı, `nice/ionice`, systemd `CPUWeight/IOWeight`; 45k panel/ajan öz izleme (RSS, heap, olay döngüsü gecikmesi, fd, API p95, önbellek isabeti, kuyruk) Sunucu sayfasında; 45l arka plan işleri: artan beklemeli yeniden deneme, kilit + idempotency, yeniden başlamada güvenli devam; 45m AMD64: GitHub Actions amd64 üzerinde kurulum/güncelleme/geri yükleme; 45n GitHub Actions: check, lint, unit, E2E (sahte ajan), bütçe, kurulum smoke, kısa soak eşik karşılaştırması; 45o demo VM'de 24 s sonra 72 s soak, saatlik kayıt ve rapor (gerçek AMD64 sunucuda uzun test kullanıcı erişimi gerektirir) |
| 45p | VPN bağlantı tanılama | Kullanıcı bildirdi (2026-12-19): cihaz "Bağlı değil", 0 B. Hiç el sıkışmamış cihaz için VPN sayfasında tanılama: arayüz ayakta mı, port ufw'de açık mı, sunucuya paket geliyor mu (WireGuard sayaçları), uç nokta dış adres mi (özel/CDN adresi uyarısı); paket gelmiyorsa "sağlayıcı güvenlik duvarında <port>/udp açın" |
| 46 | Dayanıklılık 2 | Kullanıcı istedi (2026-12-19, 11 madde). Mimari ve bağımlılıklar korunur; her düzeltmeye regresyon testi. 46a yük testi senaryoları: geçerli istekler, hatalı anahtar ve aşırı büyük gövde ayrı senaryolarda (ayrı kaynak adresinden), başarılı isteklerin gecikmesi ayrı ölçülür, her uç nokta için en az başarılı istek sayısı; 46b GitHub Actions'ta gerçek geri yükleme: yedekten sonra veri değiştirilir, geri yüklenir, panel yeniden başlar, verinin geri geldiği doğrulanır; 46c ağır iş yönetimine veritabanı yedeği/geri yüklemesi, restic budama, uygulama betikleri ve çalışma zamanı kurulumu girer, bekleyen ağır iş sırasına üst sınır; 46d uygulama silme, site silme, bağımlılık yenileme, sistem dili, VPN uygulama arka plan işi olur (ilerleme, iptal, hata); 46e ajan tarafında kaynak başına kilit (Docker kapsayıcı/yığın, pm2 uygulaması, systemd servisi): çakışan ikinci komut reddedilir; 46f VACUUM, quick_check ve WAL checkpoint sürelerinin ölçümü, maliyetliler olay döngüsü dışında; 46g metrik ortalamaları zamana göre ağırlıklı; 46h zamanlanmış görevlerin başlangıç/bitiş/hata kaydı kalıcı, yarım kalanlar tespit edilir, yalnız güvenle tekrarlanabilenler yeniden çalışır; 46i öz izleme: panel ve ajan işlemci geçmişi, API gecikmesi, açık dosya tanımlayıcısı, önbellek isabeti, ajan işlem bekleme süresi; 46j CI'daki ajan RSS artışının (28,8 MB) kaynağı araştırılır; 46k ARM64 VM'de 24 ve 72 saatlik koşu (AMD64 uzun test sunucu gelene kadar açık) |
| 47 | Dayanıklılık 3 | Kullanıcı istedi (2026-12-20, 15 madde). 47a zamanlanmış yedek ve doğrulama, iş sıraya girince değil gerçekten bitince başarılı sayılır; 47b çalışan görevin ayarı değişince görev "çalışıyor"da takılmaz; 47c kurtarma sırasında ikinci kesintide kurtarma bilgisi kaybolmaz; 47d (imza faz 212 ile kaldırıldı, SHA-256 şartı sürüyor) sürüm paketi GitHub Actions'ta imzalanır (anahtar yalnız orada), kurulum imza ve SHA-256 olmadan devam etmez; 47e komut satırı kurulum/güncelleme: yeni sürüm sağlıklı olmadan etkin sürüm değişmez, sağlık başarısızsa geri alınır; 47f komut satırı geri yükleme: eski veritabanı silinmez, herhangi bir adım başarısızsa eski hâle dönülür; 47g WireGuard erişim kuralları: güvenlik duvarına uygulanamazsa veritabanı değişikliği geri alınır; 47h VPN işi iptal ya da kesintide güvenlik duvarı, WireGuard ve Caddy birlikte tutarlı kalır (doğrulanır, testli); 47i Docker kilidi: ad, kısa ve tam kimlik tek kaynak; yığın işlemi içindeki kapsayıcıları da kilitler; 47j ağır iş sırasında baştan iptal edilmiş iş hiç başlamaz; 47k önbellekte bitmemiş sorgulara da üst sınır; 47l iş günlüğüne bayt sınırı; 47m uptime ve bildirimlerde DNS çözümleme de zaman aşımına dahil; 47n geri yükleme hata senaryoları (disk dolu, kesinti, servis başlamıyor, bozuk yapılandırma) otomatik testli; 47o Docker birimi, uygulama dosyaları ve harici veritabanları için uçtan uca gerçek yedekleme ve geri yükleme testleri |
| 48 | Dayanıklılık 4 | Kullanıcı istedi (2026-12-20, 9 madde). 48a (faz 212 ile kaldırıldı) imza anahtarı geçişi: birden fazla güvenilen anahtar (biri yedek), anahtar ekleme/emekliye ayırma, eski anahtarla imzalı sürüm yeni anahtarı tanıtır; 48b yayın iş akışı yalnızca CI'ı geçmiş commit'i imzalar (faz 212'den beri imzalamaz, yayımlar); 48c güncellemede geçişten sonraki her adımın (systemd, Caddy, yapılandırma) hatası da otomatik geri alınır; 48d sağlık denetimi ajan bağlantısını ve temel bir yönetim işlemini de doğrular; 48e geri yüklemede işaretçi yazılamazsa panel açılır, geri alma sağlıksız biterse işaretçi kalır; 48f kurulum, güncelleme ve geri yükleme için ortak sistem kilidi; 48g VPN geri alması yalnızca kendi yazdığı değer hâlâ duruyorsa geri koyar; 48h ilk VPN kurulumu yarıda kalırsa sunucudaki kısmi WireGuard yapılandırması da temizlenir; 48i arka planda süren DNS çözümlemelerine üst sınır ve aynı ada tek çözümleme, yoğun DNS hatasında birikme testi |
| 49 | Dayanıklılık 5 | Kullanıcı istedi (2026-12-20, üç liste). VPN: 49a doğrudan port, SSH, uygulama ve Docker port kuralları yalnızca kuralın seçtiği cihaz adreslerine açılır (ufw ve DOCKER-USER); 49b Docker portları IPv6'da da kapalı (ip6tables DOCKER-USER ve docker-proxy yolu ufw ile); 49c Docker koruması gerekirken DOCKER-USER zinciri yoksa hata; 49d kapsayıcı listesi alınamazsa VPN uygulanmaz, mevcut korumalar kalır; 49e Docker port kuralları tek işlemde (iptables-restore) değişir, arada korumasız an yok. Docker: 49f imaj, volume ve ağ işlemlerine kaynak kilidi (budama hepsiyle çakışır); 49g kimliği çözülemeyen kapsayıcı adı/ID'si başka bir adla gelen işlemle çakışamaz; 49h başarısız uzun Docker işlemlerinden sonra kapsayıcı, ağ ve volume durumu doğrulanır ve yarım kalan geri alınır; 49i Docker yeniden başlayınca VPN port korumaları kendiliğinden yeniden kurulur, testli. Dağıtım: 49j uygulama sağlık denetiminde beklenen durum kodları ayarlanabilir, varsayılan 2xx/3xx; 49k geri dönülen sürüm de aynı sağlık denetiminden geçer, geçmezse açıkça bildirilir; 49l dağıtım sırasında panel/sunucu kapanırsa kalıcı işlem kaydıyla yarım dosya ve symlink değişiklikleri açılışta toparlanır; 49m dağıtım betiğinin migration'ları sürüme dönüşle geri alınmaz: sınır arayüzde ve belgede açıkça yazılır. Uygulama mağazası: 49n harici Compose şablonları ayrı güvenlik denetiminden geçer; root kapsayıcı, Docker soketi, host klasör bağlantıları ve host ağı kullanıcıya gösterilir; 49o mağaza güncellemesi başarısız olursa önceki Compose yapılandırması ve image'larla otomatik geri dönülür; 49p kurulan sürümün image digest'leri saklanır, geri yükleme aynı digest'le tekrarlanabilir; 49q güncelleme öncesi yedek eksikse (başarılı görünse de) güncelleme başlamaz. Yedekler: 49r çok bileşenli yedeğin sonucu üçe ayrılır (başarılı, kısmen başarılı, başarısız); bir bileşen kaydedildi diye iş başarılı sayılmaz; 49s Docker kaynakları okunamazsa Docker bölümü atlanmaz, bileşen başarısız sayılır; 49t veritabanı dökümü başarısızsa canlı volume kopyası tutarlı yedek gibi sunulmaz (bileşen başarısız, kopya yalnızca açıkça 'tutarsız olabilir' etiketiyle); 49u eksik yedekten sonra saklama politikası eski tam yedekleri silmez; 49v dosya, volume ve veritabanı yedeklerinin farklı anlarda alındığı belirtilir ve mümkün olanda (yığın durdurma seçeneği / döküm anı kaydı) tutarlılık penceresi gösterilir; güncelleme öncesi yedekte kısmi başarı tam sayılmaz. Geri yükleme: 49w kurtarma işaretçisi ve kopyalar fsync ile diske yazılır (dosya + klasör); 49x WAL checkpoint sonucu (busy/log/checkpointed) doğrulanmadan veritabanı kopyalanmaz; 49y panelden bölüm geri yüklemede VPN, Caddy veya systemd uygulaması başarısız olursa veritabanı değişiklikleri de geri alınır; 49z uptime kontrolleri ve zamanlanmış görevler geri yüklenirken mevcut geçmiş korunur (aynı kimlikli kayıt güncellenir, geçmiş silinmez) ve davranış arayüzde yazılır; 49aa geri yükleme testlerine MySQL/MariaDB, büyük veri ve başka sunucuya geri yükleme senaryoları eklenir. Veritabanı bakımı: 49ab uzun süre bakımsız kalmış büyük veritabanında özetleme satırları belleğe toplamadan parça parça yapılır; 49ac çok uygulama, kapsayıcı ve uptime kontrolü olan sunucuda veritabanı büyüme eğrisi ölçülür (rapor); 49ad uzun testlerde WAL boyutu, sorgu gecikmesi ve event loop gecikmesi izlenir. Kuyruk ve kilitler: 49ae kalıcı dağıtım kuyruğunda iş başladıktan sonra sunucu kapanırsa iş ne iki kez çalışır ne kaybolur (kalıcı yürütme durumu); 49af dosya işlemlerinin yol kilitleri gerçek yol üzerinden (sembolik bağlantılar çözülerek) çakışır; 49ag önbellek dolduğunda ve kuyruk taştığında kullanıcı tutarlı hata/yeniden dene yanıtı alır, testli. Terminal ve akışlar: 49ah WebSocket terminal çıktısında yavaş istemci için toplam bekleyen veri sınırı; 49ai terminali ajana bağlayan istemcide istek zaman aşımı ve en büyük çerçeve sınırı; 49aj aynı WebSocket'ten eşzamanlı terminal açma istekleri tek terminal açar; 49ak SSE keepalive mesajları da kuyruk doluluk denetiminden geçer; 49al çok büyük dizin listelemesi tüm adları belleğe almadan sayfalanır, yüz binlerce dosyayla performans testi. Bildirimler: 49am kanallar birbirini beklemez (yavaş SMTP/webhook diğerlerini geciktirmez; kanal başına bağımsız gönderim ve zaman aşımı); 49an teslimat semantiği açık: en az bir kez (at-least-once), gönderimden hemen sonra kapanışta tekrar olabileceği belgede ve arayüzde yazılır, mümkün kanallarda idempotency anahtarı; 49ao SMTP TLS politikası daha güvenli varsayılan: port 25'te de STARTTLS zorunlu (açıkça kapatılmadıkça), şifresiz bağlantıda kimlik doğrulama yok; 49ap çok sayıda uptime hedefiyle kaynak ve gecikme testi. Yayın zinciri: 49aq birden fazla anahtar değişimini kaçırmış eski sunucu güncellemede güvenli ara sürümler üzerinden kendiliğinden geçer (her ara sürüm bir öncekinin güvendiği anahtarla doğrulanır); 49ar ilk kurulum betiği bağımsız doğrulanabilir (install.sh'in sha256'sı yayında, imzası faz 212 ile kaldırıldı; belgede indirip doğrulayıp çalıştırma adımları); 49as GitHub Actions bağımlılıkları sabit commit kimlikleriyle (etiket yorumda); 49at güncelleme sırasında ani kesintiden sonra otomatik kurtarma testli (geçişin her adımında öldürülen kurulum, açılışta tutarlı sürüm). Girişler ve istemci adresi: 49au giriş işlemlerinin kaynak tüketimi sınırlı (argon2 doğrulamaları için eşzamanlılık üst sınırı ve bekleme kuyruğu sınırı, dolunca 429/503 + Retry-After; parola uzunluk sınırı; bilinmeyen kullanıcıda da sabit maliyet); 49av proxy üzerinden istemci IP doğrulaması: yönlendirme başlığına yalnızca güvenilen proxy'den (Caddy, loopback) gelen istekte güvenilir, hop sayısı doğrulanır, doğrudan gelen istekte soket adresi; testli. Kullanıcının öncelik sırası (2026-12-20): VPN cihaz bazlı erişim, Docker IPv4/IPv6 tutarlılığı, kısmi yedek, geri yükleme ve elektrik kesintisi, giriş kaynak sınırı, proxy istemci IP'si, ajan ve WebSocket akış sınırları, başarısız uygulama ve mağaza güncellemesinin geri alınması; yeni özelliklerden önce kapanacak |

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

## Faz 49 doğrulama (2026-12-20)

Kullanıcının kuralı: her bulgu önce kodda görülür, sonra plana girer. Durum: **var** (bulgu kodda doğrulandı), **kısmen** (bir kısmı zaten vardı), **yok** (kod zaten karşılıyor). 49n–aa ve 49af–al'yi çalışan alt ajanlar aynı kuralla doğruluyor; sonuçları geldiğinde bu tabloya eklenecek.

| Madde | Durum | Kanıt |
|---|---|---|
| 49a cihaz bazlı port erişimi | var | `agent/src/ops/vpn.ts` ufw kuralı yalnızca `in on wg0`, DOCKER-USER yalnızca `! -i wg0`; `vpn/access.ts` `vpnGuards` cihaz adresi taşımıyordu (site ve panel Caddy'de cihaz bazlı) |
| 49b Docker IPv6 | var | yalnızca `iptables`; bu VM'de `ip6tables -S DOCKER-USER` zinciri var ve boştu |
| 49c zincir yokken sessiz başarı | var | `applyDockerGuards`: `if (list.code !== 0) return;` |
| 49d kapsayıcı listesi alınamazsa boş liste | var | `vpn/apply.ts` `listContainers(true).catch(() => [])`; ayrıca durmuş kapsayıcının portları listede yok (`toContainer` yalnızca `Ports`), korumaları düşüyordu |
| 49e sil-sonra-ekle arası korumasız | var | DOCKER-USER ve ufw `setTagged` önce siliyor sonra ekliyordu |
| 49f imaj/volume/ağ kilitleri | var | `agent/src/resource-lock.ts` `resourcesOf` yalnızca container/compose/pm2/service |
| 49g çözülemeyen kapsayıcı kimliği | var | çözülemeyen başvuru yalnızca `container:<ref>` tutuyor; çözücü her hatada `null` (`docker.ts` lockResolvers) |
| 49h başarısız uzun işlem sonrası tutarlılık | var | `docker.network.update` önce siliyor sonra oluşturuyor, oluşturma düşerse ağ kayboluyor; başlatılamayan kapsayıcı durmuş hâlde kalıyor |
| 49i Docker yeniden başlayınca korumalar | var | `atc-agent.service` yalnızca `After=network.target`; açılışta Docker henüz yoksa koruma sessizce hiç kurulmuyordu, Docker yeniden başlatılması için yol yoktu |
| 49j sağlık denetimi < 500 | var | `src/lib/server/deploy.ts` `healthCheck`: `r.status < 500` |
| 49k geri dönen sürüm denetlenmiyor | var | `deploy.ts` geri dönüş yalnızca `switchTo` + `startFor`, `verifyStarted`/`healthCheck` yok, sonuç yine `rolled_back` |
| 49l dağıtım ortasında kapanış | var | açılışta `interruptOnBoot` yalnızca kaydı `failed` yapıyor; symlink çevrildikten sonra kapanırsa symlink yeni sürümde, veritabanı eskisinde kalıyor |
| 49m migration sınırı | var | belgede ve arayüzde yazmıyor |
| 49n Compose güvenlik incelemesi | kısmen | ajan root eşdeğerlerini reddediyordu (`docker.ts`), ama kurulumdan önce kullanıcıya hiçbir bulgu gösterilmiyordu; root kullanıcı, diğer cap_add, proje içi bağlamalar raporlanmıyordu (ajan 1) |
| 49o mağaza güncellemesinde geri dönüş | var | `store.ts` yeni compose'u yazıp `up` yapıyordu, eski hâle dönüş yoktu (ajan 1) |
| 49p imaj özetleri | var | `store_install`'da özet yok, geri yükleme etiketle kuruyordu (ajan 1) |
| 49q eksik yedekle güncelleme | var | `follow(runBackup)` eksik yedekte de başarılı dönüyordu (ajan 1) |
| 49r kısmi yedek başarılı | var | `backups.ts` `saved === 0 ? failed : []` (ajan 1) |
| 49s Docker okunamazsa atlanıyor | var | "docker skipped" + kayıtlı liste boşla eziliyordu (ajan 1) |
| 49t döküm yerine canlı kopya | var | kopya normal başarılı parça sayılıyordu (ajan 1) |
| 49u eksik yedekte saklama | var | herhangi bir parça kaydedilince forget/prune çalışıyordu (ajan 1) |
| 49v parçalar farklı zamanda | kısmen | zamanlar kayıtlıydı ama gösterilmiyor, sınır anlatılmıyordu (ajan 1) |
| 49w kayıt fsync | kısmen | `swapIn` fsync ediyordu; kayıt içeriği, kaydın silinmesi ve yeni klasörler etmiyordu (ajan 1) |
| 49x WAL checkpoint sonucu | var (komut satırı) / yok (panel) | `restore-core.mjs` sonucu okumuyordu; panel SQLite backup API'si kullanıyor (ajan 1) |
| 49y bölüm geri yüklemesinde yarım kalma | var | VPN/Caddy/systemd hatasında veritabanı değişmiş kalıyordu (ajan 1) |
| 49z geçmişin silinmesi | var | sil-yeniden-ekle, FK cascade ölçüm/çalışma/gönderim geçmişini siliyordu (ajan 1) |
| 49aa MySQL/büyük veri/başka sunucu testleri | var | `e2e-real` yalnızca PostgreSQL (ajan 1) |
| 49af metin yol kilitleri | var | `path-claims.ts` yolları metin olarak karşılaştırıyordu (ajan 2) |
| 49ag önbellek/sıra dolu cevapları | kısmen | sayfa/API 500 dönüyor, dosyalar "ajan çalışmıyor" diyordu; SSE ve kalıcı sıra sorunsuzdu (ajan 2) |
| 49ah yavaş terminal istemcisi | var | köprü `bufferedAmount`a bakmadan yazıyordu (ajan 2) |
| 49ai köprü zaman aşımı ve çerçeve sınırı | var | `server/agent.mjs` `call()` sınırsız (ajan 2) |
| 49aj çift terminal açma | var | `sessionId` await'ten sonra atanıyordu (ajan 2) |
| 49ak SSE keepalive | var | keepalive `full()` denetimsizdi (ajan 2) |
| 49al çok büyük klasör | var | `readdir` bütün adları belleğe alıyordu; 300.000 dosyada ilk sayfa 260 ms, bellek sabit (ajan 2) |
| 49ab parça parça özetleme | var | `metrics.ts` `rollup` son özetten beri bütün satırları `.all()` ile belleğe alıyor; uptime özeti tek büyük SQL |
| 49ac büyüme eğrisi | var | ölçüm yok |
| 49ad WAL, sorgu, event loop | var | `scripts/soak.mjs` yalnızca istek gecikmesi, RSS, tanımlayıcı |
| 49ae kalıcı kuyruk | kısmen | kuyruk girdisi iş başlayınca siliniyor; iş başladıktan sonra kapanışta push kayboluyor (iş `interrupted`, yeniden çalışmıyor) |
| 49am sıralı kanallar | var | `notify/outbox.ts` kanallar ve gruplar `for … await send` |
| 49an teslimat semantiği | var | gönder → kaydet arasında kapanış tekrar gönderir; belgede yok |
| 49ao SMTP port 25 TLS | var | `notify/channels/smtp.ts` `requireTLS: !secure && port !== 25` |
| 49ap çok hedefli uptime | var | yük testi yok |
| 49aq ara sürümlerden otomatik geçiş | var | 1.91.0'da imzayla birlikte kalktı |
| 49ar kurulum betiğinin doğrulanması | var | README `curl …/main/install.sh \| sudo bash`, betiğin kendi imzası yok |
| 49as Actions sabit commit | var | `actions/*@v4` |
| 49at elektrik kesintisi | var | `install.sh` geri dönüşü EXIT tuzağına bağlı, önceki ayarlar `/tmp`'de; SIGKILL/kesintide kurtarma kaydı yok |
| 49au giriş kaynak sınırı | kısmen | parola en çok 256, bilinmeyen kullanıcıda sabit maliyet var; eşzamanlı argon2 (64 MiB) doğrulama sınırı ve kuyruk sınırı yok |
| 49av proxy istemci IP'si | var | panel 127.0.0.1'de; Caddy'yi atlayan yerel bir süreç `X-Forwarded-For` uydurabiliyor (`server/client-address.mjs` yalnızca boşsa dolduruyor) |

### Faz 49, arayüz gözlemleri (kullanıcı, 2026-12-20; önce doğrulandı)

| Madde | Durum | Kanıt |
|---|---|---|
| 49aw işlemci modeli "bilinmiyor" | var | Node arm64'te `os.cpus()[0].model` için `"unknown"` metni veriyor; `agent/src/ops/system.ts` `cpuModel` bunu geçerli sayıp `/proc/cpuinfo` üretici/çekirdek kimliğine düşmüyordu (bu VM: Parallels arm64) |
| 49ax dosya zamanı gelecekte | var | `FileManager.svelte` göreli zamanı tarayıcı saatiyle ve sayfa açılırken bir kez alınan `now` ile hesaplıyordu; sonradan oluşan dosya ve ileri sunucu saati "x sonra" gösteriyordu |
| 49ay elle çalıştırılan görevin geçmişi gecikiyor | var | `task-actions.ts` "çalıştırıldı" diyor ama yalnızca birimi başlatıyor; geçmiş dakikalık `collectRuns` ile yazılıyor |
| 49az ilk yüklemede boş içerik | var | gömülü `FileManager` (disk, sürüm ve uygulama dosyaları pencereleri) ilk çizimde `loading=false` ve boş yer tutucu ile başlıyor, liste gelene kadar "Bu klasör boş" görünüyordu. Diğer istemci yüklemeleri (`UsageCard`, `MetricChart`, `BrowserTab`) bekleme metni gösteriyor; sayfa verisi SSR `load` ile geliyor |
| 49ba PostgreSQL bağlantı sınaması | var | `databases/[id]/ConnectionTab.svelte` yalnızca bilgileri gösteriyor, sınama yok |
| 49bc ürün adı sabit yazılı | var | `server_self_title` (Sunucu sayfası kartı), `deps_name_panel/agent`, mağazanın yerleşik kaynak adı (`store.ts` `builtinName = 'ATC Server'`), webhook örneği (`notifications.ts`), API belgesi başlığı (`openapi.ts`) ve bildirim yedek başlığı (service worker) ayardaki uygulama adını kullanmıyordu |
| 49bb düşük yetkili görev kullanıcısı | var | `task-actions.ts` `loadTasks` kullanıcıları giriş kabuğu olanlar + uygulama kullanıcıları; ikisi de yoksa yalnızca root |
| 49bd izleme düzenlemede boş adres | var | `uptime-actions.ts` `monitorSaveAction` boş adresi `urlProblem('')` ile "geçersiz" sayıyordu; ekleme ve `updateCheck` boş adresi hedefin kendi adresi sayıyor |
| 49be volume yedeğinin menüsünde geri yükleme | kısmen | volume geri yükleme var ama yalnızca "dosyalar" anlık görüntüsü açılıp Docker sekmesine girilerek; `SnapshotsTab.svelte` menüsü `docker` türü için hiçbir geri yükleme sunmuyor |
| 49bf yedeği başka veritabanına geri yükleme | var | `database-actions.ts` `restoreAction` ve `restoreDatabase` yalnızca dökümün kendi veritabanının üzerine yazıyor |
| 49bg VPN bağlantı geçmişi | var | `vpn/view.ts` son bağlantı ve trafiği yalnızca `wg` sayaçlarından okuyor; `vpn_device` tablosunda alan yok, arayüz yeniden kurulunca sıfırlanıyor |
| 49bh hiç dağıtılmamış uygulamada arşiv açıklaması | var | `apps/[id]/+page.server.ts` git olmayan her kaynağı "son dağıtım arşivden" sayıyordu |
| 49bi İngilizce bildirim olayları | var | olay başlık ve metinleri sunucuda İngilizce sabit yazılı (`notify/rules.ts`, `tasks.ts`, `updates.ts`, `db/care.ts`, `dns/wildcard.ts`, `store/sources.ts`, `schedule-ledger.ts`), `EventsTab.svelte` olduğu gibi gösteriyor |
| 49bj kısa süreli API anahtarı | var | `api/actions.ts` `API_EXPIRY_DAYS` en kısa 30 gün |
| 49bk PM2'nin kullandığı eski sürüm | kısmen | otomatik temizlik (`install/prune-releases.sh`) `pm2-release` kaydını koruyor; elle silme (`agent/src/ops/panel.ts` `panel.release.remove`) yalnızca etkin sürümü koruyor |

Aynı listenin 4, 6, 7, 8, 12 ve 13. maddeleri 49ay, 49aw, 49ax, 49az, 49ba ve 49bb ile aynı.

**Durum (2026-12-20):** 49a–49bk kodda ve testlerde tamam. Canlı VM'de ayrıca doğrulandı: iki gerçek WireGuard cihazıyla cihaz bazlı Docker portu (IPv4 ve IPv6), Docker yeniden başlayınca korumaların dönmesi, uydurma `X-Forwarded-For` başlığının yok sayılması, dökümün yeni veritabanına yüklenmesi, Docker anlık görüntüsünden geri yükleme yolu, VPN geçmişinin WireGuard yeniden başlayınca korunması. Açık kalan: 24 ve 72 saatlik koşular (kullanıcı onayı bekliyor); `update.sh --switch` ve kendi geri dönüşü kalıcı kayıt kullanmıyor.

## Faz 50: sabit metin ve değerler (2026-12-20)

Kullanıcının istediği iki taramanın (sabit metinler; yol, port, adres ve sınırlar) sonucu.

| Madde | Çıktı |
| --- | --- |
| 50a sabit metinler | kanal denemesi, izleme ve kanal hataları, hata sayfası, `doctor` ve `update.sh` panelin dilinde; `notice-literal` denetimi |
| 50b SSH portu | bütün portlar okunur ve korunur, varsayılan 22 yok, port değişince VPN koruması taşınır |
| 50c sertifika uyarısı | Siteler sayfası `notify_rules.certDays` kullanır |
| 50d ev klasörü | görevlerde kullanıcının gerçek ev klasörü |
| 50e Docker veri klasörü | Docker'ın bildirdiği `DockerRootDir` |
| 50f yinelenen sabitler | `APPS_DIR`, parola uzunluğu, süreç sınırı, dağıtım kaydı ve günlük sınırı tek yerde |
| 50g altı ayar | uygulama disk ve bellek eşikleri, saklanan sürüm, oturum sınırı, izleme geçmişi, günlük işlerin saati |

## Faz 51: güvenlik ve veri kaybı düzeltmeleri (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 51a uygulama yalıtımı | `agent/src/app-dir.ts`, `install/cluster-runner.mjs`, `agent/src/cluster.ts`; hesap devralma engeli |
| 51b dosya ve site çıktısı | indirme başlıkları, yayın öncesi bağlantı denetimi, Compose denetimi, Caddy dosya izni |
| 51c veritabanı verisi | veri biriminin bulunması, ana sürüm denetimi, temizlikte koruma |
| 51d kapsayıcı değiştirme | `container-swap.ts`: yenisi ayakta kalmazsa eskisi döner, yarıda kalan iş açılışta biter |
| 51e ortam dosyası | `env-text.ts`: tek okuyucu ve yazıcı |
| 51f özetle geri yükleme | imajlar durdurmadan önce iner; etiketle kurma kullanıcı seçimi |

## Faz 52: dışarıda kalmama (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 52a güvenlik duvarı kapalıyken | `ufw show added` okunur; VPN kuralları duvar kapalıyken de yazılır, açınca VPN yeniden uygulanır |
| 52b SSH'ye kim ulaşır | `src/lib/shared/firewall.ts`: sıra, engel, adres ve arayüz sayılır |
| 52c kim girebilir | `src/lib/shared/ssh-access.ts`: bütün SSH ve kullanıcı işlemleri aynı işlevi kullanır; sshd'nin kullandığı ayar istenenle karşılaştırılır |
| 52d VPN'de son cihaz | `strandedBy`: panel ya da SSH'yi cihazsız bırakan değişiklik reddedilir |
| 52e giriş kilidi | hesap kilidi bilinen adresleri engellemez |
| 52f geri dönüş komutu | `scripts/recover.mjs`, `docs/KURULUM.md` 12 |
| 52g fail2ban portu, terminal kökeni, denetim günlüğü | `syncJailPorts`, `server/origin.mjs`, `auditRead` |
| 52h `test:os` | gerçek yasaklama, iki SSH portu, taşınmış Docker klasörü, duvarı kapatıp açma |
| 52i kullanıcı bildirimleri | SSH anahtarı okuma (`readKey`), taşan pm2 notu, indirme sonrası yükleniyor çubuğu (`markFileLink`), dönem değişince yerinde kalan grafikler (`RangeHistory`, `HistoryCharts`, E2E `expectSteady`) |

## Faz 53: sessiz bozulma ve test ağı (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 53a bildirim kuralları | ajan iki kaçırmada, servisler okunamayınca kapanmaz; açık uyarılar yinelenir; sessiz saat (`quietFrom/quietTo`) |
| 53b çökmeler | `notify/crashes.ts`: uygulama ve kapsayıcı; örnek adlı servisler listede |
| 53c dış gözetim, kapalı kalınan süre | `notify/heartbeat.ts`, `notify/downtime.ts`, `HeartbeatCard` |
| 53d yedek | `backup.missed`, başlayamayan görev, `allBackupsHere` |
| 53e ad çözümleme ve gönderim iptali | `server/names.ts` (sıralar ayrı, iptal edilebilir), `outbox` iptal sinyali, SMTP soketi |
| 53f ölçülmeyen süre | `uptime_gap`, `measured_at`, `delay_ms` (0043); kuyruk ATC Server kartında |
| 53g WAL kırpma | ayrı iş parçacığı, `busyNights` |
| 53h yama listesi, uzak disk | `periodicConf`, `retryStoppedDisks` |
| 53i test ağı | `e2e/sweep.e2e.ts` + `e2e/pages.ts`, ajan birim testleri (günlük, kullanıcı, Node sürümü) |
| 53j araç pencereleri | `ToolWindows`, `tool-windows.svelte.ts`, `TerminalDialog` (tek terminal penceresi), `FileEditorDialog`; `/files` ve `/terminal` yalnız form işlemleri ve pencereye yönlendirme |
| 53k menü ve Servisler | yeni menü düzeni (`e2e/menu.e2e.ts`); `/server?tab=services&view=…`, `services-view.ts` |
| 53l layout kayması | yüklenen pencereler son boyutuyla açılır; `sweep.e2e.ts` kaymayı ölçer |
| 53m pm2 yenileme | `pm2.renew` (ajan), `pm2-renew.ts`, `ReleasesCard`; dağıtım sürerken başlamaz |
| 53n kullanıcı bildirdi | Günlük sekmesi (`?tab=journal`, `loadJournal`); terminal oturum listesi ve dosya listesi sabit yükseklikte kayar; iş bitince `JobDialog` sayfayı yeniler; aynı imaj başka kimlikle güncelleme sayılmaz (`sameImage`); Panel, Sunucu, Ayarlar açıklama satırı |
| 53o testler etkiye göre | `scripts/affected-tests.mjs` (+ `affected-tests.test.mjs`), `npm run test:affected`; yerel kapı yalnız etkilenen tarayıcı testlerini koşar, tam koşu CI'da |
| 53p 1.34.1 kullanıcı bildirdi | günlükte her saniye tekrar eden transient birim satırı (ajan yalnız durum değişikliği satırlarına bakar), güncelleme penceresinde Kapat/Yenile tek satırda |

## Faz 54: dağıtım güvenliği (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 54a geçişten önceki hata | `switched_at`, `was_running` (0044); çalışan sürüme dokunulmaz, klasör silinir, ilk dağıtımda süreç kaldırılır |
| 54b durdurma | `cancellable` dağıtım işi, sonuç `cancelled`, bildirimsiz |
| 54c yarıda kalan dağıtım | `deploy-recovery.ts`, `deploy_recovery` tablosu, `deploy.recovery` olayı, uygulama sayfasında uyarı |
| 54d veritabanı | `deploy-db.ts`: adımları tanıma, dağıtımdan önce yedek, `DbChangeNotice` |
| 54e süreç ayarları | `start-plan.ts` ayarları her başlatma biçimine uygular; ajan alt süreçleri ölçer (`treeMemory`, `watchLimits`); süreç başına günlük |
| 54f sağlık kodları | `health_code`, `healthNote`, tek tıkla 200-399 |
| 54g yığın silme | durmayan yığın listede kalır; `forget` |
| 54h port, kaynak, geçmiş | `busyPorts`, dal değişince hesap korunur, site geçmişi ayrı |
| 53q 1.35.1 kullanıcı bildirdi | iPhone uygulamasında menü açıkken alttaki siyah şerit: kaydırma kilidi gövdenin taşma ayarını değiştirmiyor |
| 53r 1.35.2 ölçüm | `ViewportProbe.svelte`: menüdeki sürüme beş dokunuşla ekran ölçüleri (iPhone siyah şeridi tahminle değil ölçüyle çözmek için) |

## Faz 55: veritabanı ve yedek (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 55a yedek saati, saklama, biçim | kurulumdaki saat ilk planda; `forget` yalnız bu sunucunun etiketiyle; döküm biçimi içerikten |
| 55b adres | `server-identity.ts` güncel adres, IPv4 ve IPv6 ayrı denetim |
| 55c crontab | ortam satırları görevle taşınır |
| 55d bozuk panel veritabanı | `restore.mjs --list/--latest/--repo`, `panel-copies.mjs`, doctor denetimi |
| 55e sürüm değiştirme | `database-upgrade.ts`, yeni sürüme geri yükleme, kapsayıcıyı yeniden oluşturma |
| 55f bütün veritabanları | döküm bütün veritabanları ve rolleri alır; klasör, dış birim, durmuş kapsayıcı; SQLite tutarlı kopya (`sqlite.ts`) |
| 55g durdurma | `backup-pause.ts`: ön kopya, kısa duruş, süre sınırı |
| 55h elektrik kesintisi | `db/durable.ts` `onDisk`; deneme diskinde gerçek test |
| 55i gerçek uygulamalar | `e2e-real/live-writes.real.spec.ts`: WordPress, Nextcloud, SQLite yazarken yedek ve geri yükleme |
| 55j testler | `databases.e2e` sürüm değiştirme, `backups.e2e` durdurma seçimi; yedekte durdurulan uygulama ve kapsayıcı çökme bildirimi doğurmaz (pm2 `stopped`, Docker 0/143 çıkışı zaten bildirilmiyor) |
| 53s 1.36.1 iPhone şeridi | Ölçüm (ViewportProbe): kaydırma kilidi pencereyi 956→894 kısaltıyordu; menü açıkken gövdeye dokunulmuyor, dokunuşu karartma alıyor |

## Faz 56: sunucu taşıma ve kaldırma (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 56a hepsini geri yükle | `restoreAll`, `RestoreAllTab`; sıra `ORDER`, hata veren öğe atlanır |
| 56b sunucu ayarları | `server-copy.ts`: güvenlik duvarı, SSH, fail2ban; yalnız tek tek uygulanır |
| 56c kaldırma | `install/uninstall.sh` (`--stop-hosting`); klasör silmez |
| 56d anahtar değiştirme | `recover.mjs new-key`, `rekey-core.mjs` |
| 56e uçtan uca | `test:os`: anahtar değişir, her şey silinir, yedekten bütün sunucu geri gelir, panel kaldırılır |

## Faz 57: her projeyi kurabilme (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 57a kök klasör | `app.root_dir`, `deploy.root_dir` (0045); çalışma alanlarında kurulum tepeden; inceleme klasörleri listeler |
| 57b başlatma biçimi | `start_command`, `static_dir`; `start-plan.ts` türleri `command`, `static` |
| 57c Git sunucuları | `git-host.ts` (GitHub, GitLab, Gitea/Forgejo), `git_account.base_url` (0046) |
| 57d ortak kaynak formu | `SourceFields.svelte`, `source-input.ts`; yeni uygulama, uygulama ve site kaynak kartı |
| 57e siteler | hesapla dağıtım (`site.<id>` yansısı), yayımlanacak klasör |
| 57f alt modül ve LFS | `git-fetch.ts`, `MIRROR_SCRIPT`; `git.lfs.ensure`, isteğe bağlı paket `git-lfs` |

## Faz 58: şifreli depolar ve sitelerin önü (2026-12-20)

| Madde | Çıktı |
| --- | --- |
| 58a depo hesapları | `registry_account` (0047), `registry-accounts.ts` (panel ve ajan); `docker.registries.set`, `docker.registry.check`; çekme, Compose ve güncelleme denetimi |
| 58b kapsayıcı sınırları | bellek ve işlemci alanları; düzenleme, güncelleme ve yedekte korunur |
| 58c ön vekil | `trusted-proxies.ts`, `trusted_proxies` ayarı; Cloudflare listesi haftada bir yenilenir |
| 58d kendi sertifikası | `uploaded_cert` (0048), `uploaded-certs.ts`; bitince otomatik sertifikaya dönüş |
| 58e yol yönlendirme, HTTPS hedef | `rules.paths`, `proxyHandler` taşıma ayarı |
| 58f gerçek denemeler | `caddy-front.real.spec.ts`, `registry-accounts.real.spec.ts` |

## Faz 59–80 (2026-12-21 – 2026-12-23)

Kullanıcının yapıştırdığı incelemeler ve proje analizi; her biri bir sürümdür. Kararlar `docs/decisions` içindedir.

- **Faz 59: Arayüz ve belge bağlantıları** (1.41.0)
- **Faz 60: Dayanıklılık incelemesi** (1.39.0)
- **Faz 61: Geri yükleme ve kapsayıcı değişiminin kurtarılması** (1.41.1, 1.42.0, 1.44.0)
- **Faz 62: Gizli dosya yolları, eşzamanlılık raporu E** (1.45.0)
- **Faz 63: Geri alma adımları** (1.46.0)
- **Faz 64: Yedek setleri** (1.47.0)
- **Faz 65: Saklama ve parça listeleri** (1.48.0)
- **Faz 66: Docker geri alma** (1.49.0)
- **Faz 67: Büyük yanıtlar, yığın geri alma** (1.50.0)
- **Faz 68: Anlık görüntü listesinin akışı** (1.51.0)
- **Faz 69: Compose okuyucu** (1.52.0)
- **Faz 70: Proje analizi, birinci bölüm** (1.53.0)
- **Faz 71: Proje analizi, ikinci bölüm** (1.54.0)
- **Faz 72: Beş işletim sistemi CI'da** (1.55.0)
- **Faz 73: Sekizinci inceleme: giriş korumaları** (1.56.0)
- **Faz 74: Dokuzuncu inceleme** (1.57.0)
- **Faz 75: Onuncu inceleme** (1.58.0)
- **Faz 76: On birinci inceleme: başıboş işçiler** (1.59.0)
- **Faz 77: Dolan diske karşı koruma** (1.60.0)
- **Faz 78: Disk payı, dolu diskte açılış** (1.61.0)
- **Faz 79: Yanıt vermeyen diskler** (1.62.0)
- **Faz 80: SSH servisinin başlatma sınırı** (1.62.1)

## Tarama 2026-12-23: Faz 81 ve sonrası

1.62.1 üzerinde projenin tamamı tarandı (28 alan; her bulgu kodda ikinci bir okumayla doğrulandı). Tekil bulgu: 444 (P0 3 · P1 60 · P2 167 · P3 214); P0 olanlar ilk fazdadır. Madde listesi ve kanıtlar özel iş planındadır; güvenlikle ilgili ayrıntılar düzeltmeyi taşıyan sürümle birlikte CHANGELOG'a yazılır. Her faz bir sürümdür, her düzeltme regresyon testiyle gelir.

Sahibi 2026-12-23'te fazların tamamını onayladı: 81'den 103'e sırayla yapılır. Biten fazın sürümü `project_state.md` karar günlüğündedir; Faz 81, 1.62.2 ile; Faz 82, 1.62.3 ile; Faz 83, 1.62.4 ile; Faz 84, 1.62.5 ile; Faz 85, 1.62.6 ile; Faz 86, 1.62.7 ile; Faz 87, 1.62.8 ile; Faz 88, 1.62.9 ile; Faz 89, 1.62.10 ile; Faz 90, 1.62.11 ile; Faz 91, 1.62.12 ile; Faz 92, 1.62.13 ile; Faz 93, 1.62.14 ile; Faz 94, 1.62.15 ile; Faz 95, 1.62.16 ile; Faz 96, 1.62.17 ile; Faz 97, 1.62.18 ile; Faz 98, 1.62.19 ile; Faz 99 ve Faz 100, 1.62.20 ile yayımlandı; Faz 101 parça parça yayımlanıyor (ilk bölümü 1.62.21, ikinci bölümü 1.62.22, üçüncü bölümü 1.62.23, dördüncü bölümü 1.62.24, beşinci bölümü 1.62.25, altıncı bölümü 1.62.26, yedinci bölümü 1.62.27); Faz 102, 1.62.28 ve 1.62.29 ile; Faz 103, 1.62.29 ile.

| Faz | Konu | Hedef | Bulgu |
| --- | --- | --- | --- |
| 81 | Acil düzeltmeler | Taramanın en yüksek öncelikli bulguları, başka hiçbir şey beklenmeden ayrı bir düzeltme sürümüyle kapanır. | 7 (P0 3 · P1 2 · P2 1 · P3 1) |
| 82 | Güvenlik sertleştirmesi: sunucu, ajan ve ağ | Root ajanın uygulama klasörlerindeki dosya işlemleri, uygulama değişkenleri, Docker portları, VPN port korumaları ve sudo yetkisi için bulunan açıklar kapanır; SSH ve güvenlik duvarı değişiklikleri deneme süresine girer. Ayrıntılar CHANGELOG 1.62.3 bölümündedir. | 16 (P1 5 · P2 5 · P3 6) |
| 83 | Güvenlik sertleştirmesi: web yüzü, vekil ve dış girdiler | Site parolası, statik sitelerin gizli dosyaları, Cloudflare güveni, düz http ile çalışan panel, oturumsuz isteklerin bellek ve günlük sınırları ve ajanın çıktı sınırları için bulunan açıklar kapanır; alan adı olmayan panel HTTPS ile açılabilir. Ayrıntılar CHANGELOG 1.62.4 bölümündedir. | 24 (P1 5 · P2 8 · P3 11) |
| 84 | Kesinti ve çökme dayanıklılığı | Tek bir hatanın paneli, ajanı, Caddy'yi ya da bütün uygulamaları durdurduğu ve süren işleri kestiği yollar kapanır; çöken ya da takılan süreç fark edilir ve bildirilir. | 22 (P1 11 · P2 8 · P3 3) |
| 85 | Yedekleme ve geri yükleme doğruluğu | "Başarılı" görünen her yedek gerçekten geri yüklenebilir olur; saklama, doğrulama ve onarım her durumda çalışır; döküm ancak diske yazıldıktan sonra başarılı sayılır. | 23 (P1 4 · P2 7 · P3 12) |
| 86 | Veritabanı geri yükleme ve yedek akışlarının kesinti dayanıklılığı | Geri yükleme yarıda kalınca eski veri yerinde durur ve geri alma adımı yinelenebilir olur; kesilen ya da durdurulan yedek geride kayıtsız parça, durmuş uygulama ya da yanlış "iyi yedek" bırakmaz. | 13 (P1 4 · P2 7 · P3 2) |
| 87 | Disk: sınırsız büyüyenler ve yazma güvenliği | Diskte büyüyen her şeyin sınırı, temizliği ve görünürlüğü olur; elektrik kesintisinde, taşımada ya da dolu diskte veri ve ayar dosyası kaybolmaz. | 24 (P1 8 · P2 8 · P3 8) |
| 88 | Barındırılan uygulamalar: dağıtım, görevler, günlükler | Dağıtım ve geri dönüş yarıda kalınca sağlam sürüm ve veri korunur; zamanlanmış görevler uygulamanın kendi Node sürümü ve ortam değişkenleriyle çalışır, durdurulabilir; günlükler gün içinde de sınırlanır; çöken uygulama sunucuyu yormaz. | 28 (P1 4 · P2 14 · P3 10) |
| 89 | Caddy, siteler ve sertifikalar | Üretilen Caddy yapılandırması siteleri birbirinden korur, tek sitenin hatası hepsini kilitlemez; vekil süreleri 502 üretmez; sertifika işleri yarıda kalınca geçerli sertifika kaybolmaz. | 25 (P1 3 · P2 13 · P3 9) |
| 90 | Güncelleme ve kurulum sağlamlığı | Kurucu ve güncelleyici yarıda kalınca, kilitle karşılaşınca ya da küçük sunucuda kendini ve uygulamaları bozmaz; geri dönüş her adımda güvenlidir. | 20 (P1 4 · P2 8 · P3 8) |
| 91 | Kurtarma betikleri ve komut satırı | Kurtarma betikleri panel çalışmazken ve temiz sunucuda da işler; anahtar değişimi ve geri yükleme yarıda kalınca veri okunur kalır; yanlış yazılan seçenek geri dönüşsüz iş yapmaz. | 17 (P1 1 · P2 7 · P3 9) |
| 92 | Docker, yönetilen veritabanları ve ağ | Kapsayıcı, ağ ve yönetilen veritabanı işlemleri yarıda kalınca ya da iptal edilince panel kaydı ile sunucu aynı kalır; aynı hedefte iki iş birbirini bozmaz; kaynak sınırları ayarlanır. | 18 (P1 1 · P2 8 · P3 9) |
| 93 | Mağaza, yığınlar ve Compose denetimi | Mağaza ve yığın kurulumu, güncellemesi ve kaldırması yarıda kalınca geri dönülebilir kalır; güncelleme sonrası sağlık denetlenir; dışarıdan gelen Compose dosyasının denetimi bütün yazım biçimlerini görür. | 15 (P1 2 · P2 9 · P3 4) |
| 94 | Sessizce yutulan hatalar: panel | "Soru yanıtsız kaldı" ile "yok" ayrı gösterilir; yutulan her hata ya iş günlüğüne ve yöneticiye ulaşır ya da işlemi başarısız kılar. | 19 (P1 2 · P2 10 · P3 7) |
| 95 | Sessizce yutulan hatalar: ajan | Ajanın "tamam" dediği her işlem sunucuda gerçekten olmuştur: başarısız kalan adım işlemi başarısız kılar ya da uyarı olarak panele döner; geri alma adımının hatası ilk hatayı örtmez. | 17 (P2 3 · P3 14) |
| 96 | Boşta kaynak ve bellek verimi | Kimse bakmazken panel ve ajan daha az uyanır, daha az süreç başlatır ve daha az bellek tutar; uzun çalışmada hiçbir şey birikmez. | 27 (P1 1 · P2 5 · P3 21) |
| 97 | Ajan işlemleri ve API: doğruluk ve sınırlar | Ajan işlemlerinin ve API uçlarının kalan doğruluk hataları, süre ve boyut sınırları, iptal davranışı ve durum kodları düzeltilir. | 20 (P2 3 · P3 17) |
| 98 | Gözlem ve bildirimler | Sessiz kalan arızalar (başarısız yama, alınamayan sertifika, bozulan saat, sağlıksız kapsayıcı, ulaşmayan bildirim) yöneticiye söylenir; doctor gerçek arızaları denetler. | 12 (P2 8 · P3 4) |
| 99 | Ön yüz hızı ve tarayıcı tarafı | Sayfalar daha az veri ve istekle açılır; bileşenler arkalarında zamanlayıcı ve bağlantı bırakmaz, geç gelen yanıt yenisinin üstüne yazmaz, canlı akış kopunca satır kaybolmaz. | 22 (P1 2 · P2 8 · P3 12) |
| 100 | Arayüz kuralları | Bağlayıcı arayüz kurallarından kalan sapmalar giderilir ve her kural için bir lint denetimi olur. | 9 (P2 1 · P3 8) |
| 101 | Test boşlukları | Gerçek sistemde hiç denenmeyen işlemler, sahteyle yetinen testler ve ölçülmeyen bütçeler kapanır; her kural için bir denetim olur. | 32 (P2 19 · P3 13) |
| 102 | Kod temizliği ve mimari | Yinelenen mantık tek yere toplanır, kullanılmayan kod kaldırılır, büyük işlevler bölünür. | 10 (P3 10) |
| 103 | Belgeler | Belgeler kodun bugünkü davranışını anlatır; eksik kurtarma yönergeleri ve özellik belgeleri yazılır; plan ve durum tabloları güncellenir. | 16 (P2 2 · P3 14) |

Faz dışında, sahibinin kararını bekleyen 8 madde vardır (uzun dayanıklılık koşuları, amd64 sunucu, önbellek planı, GitHub'dan bağımsızlık ve büyük yetenek istekleri).

## Faz 104–106 (2026-12-25, sahibi onayladı)

| Faz | Konu | Hedef |
| --- | --- | --- |
| 104 | Kesintisiz uygulama dağıtımı | Yeni sürüm geçici bir portta yedek kopya olarak açılıp denetlenir; ziyaretçiler ona geçer, asıl süreç kendi portunda yenilenir, sonra geri dönülür. Bozuk sürüm çalışan uygulamaya hiç dokunmaz. Uygulama başına ayardır. |
| 105 | Derlenen statik siteler | Statik site kaynağından kurulum ve derleme adımlarıyla üretilir; çıktı klasörünü Caddy sunar, sürekli çalışan süreç kalmaz. |
| 106 | Önbellek yönetimi | Site başına önbellek kuralları ve önbelleği temizleme. |

## Posta sunucusu: Faz 107–113 (2026-12-25, sahibi onayladı)

Panelde isteğe bağlı bir **Posta** bölümü. Altında docker-mailserver çalışır; panel kurar ve yönetir. Kurulmayan sunucuda hiçbir kapsayıcı, port ya da zamanlanmış iş yoktur. Araştırma: `docs/research/mail-server.md`.

Kararlar: tam posta kutuları (gönderme, alma, IMAP); gönderim doğrudan ya da aktarma hizmetiyle; DNS kayıtlarını onayla Cloudflare'e panel yazar, başka DNS'te gösterir; web posta hazır bir uygulamadır ve isteğe bağlıdır; ölçek birkaç alan adı ve 50'ye kadar kutu; virüs taraması varsayılan olarak kapalıdır.

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 107 | Kurulum, açma ve kapatma | Posta sayfası; bellek, disk ve port ön denetimi; sunucu adı ve sertifikası; kur, durdur, başlat, kaldır (kutular saklanır ya da silinir). Kapalıyken sunucuda posta süreci ve açık posta portu yoktur. |
| 108 | Alan adları, kutular, takma adlar | Alan adı, kutu, parola, kota ve takma ad ekranları; DKIM anahtarı alan adıyla üretilir; telefon ve bilgisayar için bağlantı bilgileri. Değişiklik yeniden başlatmadan uygulanır. |
| 109 | DNS ve kimlik doğrulama | MX, SPF, DKIM, DMARC, TLS-RPT, MTA-STS ve otomatik kurulum kayıtları; Cloudflare'e onayla yazma, var olan SPF ile birleştirme, her kaydın durumu. |
| 110 | Gönderim | Doğrudan ya da aktarma hizmeti; deneme postası; kuyruk; uygulamaların posta göndermesi için hazır değerler. |
| 111 | Teslim puanı | 100 üzerinden puan; PTR, sunucu adı, giden 25, TLS, kara liste, DNS; her eksiğin nedeni ve düzeltme adımı; gelen DMARC raporlarının özeti. |
| 112 | Web posta | Roundcube, isteğe bağlı, kendi adresinde, tek tıkla açılır ve kapanır. |
| 113 | İzleme, yedek, gerçek deneme | Kutular yedeğe girer ve geri yüklenir; ani gönderim artışı, dolan kutu, biten sertifika ve duran sunucu bildirimi; kaba kuvvet koruması; sahibinin sunucusunda gerçek alan adıyla uçtan uca deneme; belgeler. |

## Faz 114 (2026-12-26, canlı denemede bulundu)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 114 | Bellek bitince koruma | Belleği dolduran kapsayıcı ya da uygulama sunucu kilitlenmeden sonlandırılır ve bildirilir; panel, ajan, SSH, Caddy ve Docker'ın belleği korunur. Aynı yük canlıda koruma yokken kilitler, koruma varken kilitlemez. |

## Faz 115 (2026-12-26, v1.68.3 incelemesi)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 115 | Posta kayıtlarında eşzamanlılık, kesintisiz dağıtımın uç durumları, bellek korumasının sonucu | İncelemenin 16 maddesi kodla karşılaştırılır, doğru çıkanlar gerileme testiyle düzelir. Posta sunucusu gerçek motorda uçtan uca denenir (`e2e-real/mail-server.real.spec.ts`): SMTP, IMAP, imza, aktarma, spam, sertifika, rapor, kutu silme, yedekten dönme. |

## Faz 116 (2026-12-26, v1.68.4 incelemesi)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 116 | Posta geri yüklemesinin tek başına çalışması, geçici kopyaların kalıcı kaydı, portu dinleyenin süreçten tanınması | İncelemenin 9 kod maddesi gerileme testiyle düzelir; posta sunucusu gerçek motorda aynı sunucuya ve anahtarı başka bir sunucuya geri yüklenir; atc-canli'de panel dağıtımın ortasında kapatılıp geçici portun kapalı kaldığı ölçülür. Aynı makinede sürüm karşılaştırması ertelenmiş durumda kalır. |

## Faz 117 (2026-12-26, v1.68.5 incelemesi)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 117 | Sertifika ve DNS yazımının posta sırasına girmesi, uygulama başına tek iş, posta sunucusunun sağlığı, eski raporların içerikle eşleşmesi | İncelemenin 5 maddesi gerileme testiyle düzelir; CI ve WebKit yeşildir. |

## Faz 118 (2026-12-26, v1.68.6 incelemesi)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 118 | Uygulama süreçlerini değiştiren bütün işlerin aynı sıraya girmesi, posta sunucusunun tek başına kaldırılması, Caddy'nin almadığı değişikliğin yeniden denenmesi | İncelemenin 4 maddesi gerileme testiyle düzelir; CI ve WebKit yeşildir. |

## Faz 119–129 (2026-12-26, kalite incelemesi)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 119 | Veri kaybı ve açık kalan site: Docker temizliği, eksik yedekten geri yükleme, içine disk bağlı klasör, silinemeyen sitenin VPN kuralı, ortak nedenle kapanan siteler, ön denemenin gizli değerleri | Altı madde gerileme testiyle düzelir; CI ve WebKit yeşildir; atc-canli'de denenir. |
| 120 | Yerine yüklenen veritabanı yedeği, bağlantı sınaması, sertifikalar, ajanın sağlamlığı | On dört madde gerileme testiyle düzelir; yüklemeler gerçek PostgreSQL 17/18 ve MariaDB'de denenir; CI ve WebKit yeşildir. |
| 121 | Kilit tablosu ve onu zorlayan denetim; yedek ile geri yüklemenin, Docker sayfasının, VPN kaldırmanın ve Git çekiminin sırası | Her kilit `docs/DEVELOPMENT.md` tablosundadır ve test bunu denetler; sırasız süreç değişikliği testte hatadır; CI ve WebKit yeşildir. |
| 122 | Site, sertifika, VPN ve posta bulguları | Özel DNS gerçek dnsmasq ile, öbürleri testle denenir; CI ve WebKit yeşildir. |
| 123 | Uygulama ve dağıtım bulguları | Her bulgunun testi vardır; uygulama uçtan uca testleri, CI ve WebKit yeşildir. |
| 124 | Yedekleme bulguları | Her bulgunun testi vardır; onarım gerçek restic ile denenmiştir; CI ve WebKit yeşildir. |
| 125 | Docker, mağaza ve veritabanı bulguları | Her bulgunun testi vardır; alan adı bağlama ve kurulumu yeniden deneme uçtan uca denenir; CI ve WebKit yeşildir. |
| 126 | İzleme, arayüz ve API bulguları | Her bulgunun testi vardır ya da neden değiştirilmediği yazılıdır; CI ve WebKit yeşildir. |
| 127 | Yapı: birbirini yükleyen modüller, iki kez yazılmış kurallar, denetlenmeyen test taklitleri | Panelde ve ajanda içe aktarma döngüsü kalmaz, `dup-check` yenisini reddeder; taklitlerin yanıtları ajanın tablosuna uyar; CI ve WebKit yeşildir. |
| 128 | Testler ve devralma: adıyla sınanmayan modüller, telefonda davranış, yarıda kesilen geçiş, bağımlılık takibi, geliştirme belgesi | Projeye yeni gelen biri kuralları depoda bulur; belge testle denetlenir; CI ve WebKit yeşildir. |
| 129 | Yapı: konu klasörleri, veritabanı motorlarının sürücüleri, aşamalara ayrılan dağıtım, bildirim kanallarının tek tanımı | Davranış değişmez: bütün birim testleri ve ilgili uçtan uca testler aynı beklentilerle geçer; eksik motor ya da kanal yanıtı derlemede hata verir; CI ve WebKit yeşildir. |

## Faz 130–137 (2026-12-26, ikinci kalite incelemesi)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 130 | Yüksek ve orta önemdeki hatalar: geri yüklemede atlanan birim, iptal edilip yine de başlayan iş, yarıda kalan ayar denemesi, bağlantının arkasındaki disk | Her biri gerileme testiyle düzelir; CI ve WebKit yeşildir. |
| 131 | Düşük önemdeki hatalar | Her biri doğrulanır; doğru olan testiyle düzelir, yanlış olan gerekçesiyle yazılır. |
| 132 | Sunucu ve ajanın uzun dosyaları, işlem tablolarının türü, tek süreç yöneticisi, dosya boyu kuralı | Davranış değişmez; lint 500 satırı aşan dosyada gerekçe ister. |
| 133 | Arayüz: pencere başına bileşen, tipli istekler, rotalardaki iş kuralları | Uçtan uca testler aynı beklentilerle geçer. |
| 134 | Testler: ortak kurulum, uzun test dosyaları, taklitlerin sözleşmesi | Aynı testler, daha kısa dosyalar; taklitler gerçeğiyle aynı adımlardan geçer. |
| 135 | Test taklidinin ajan sınırına çekilmesi | Ürün kodunda taklit dalı kalmaz ya da kalanın gerekçesi yazılıdır. |
| 136 | Kalan tekrarlar, belgeler, betikler | İncelemede açık madde kalmaz. |
| 137 | İstendiğinde çalışan arayüz turu: menüler, sayfalar, sekmeler, pencereler; süreler ve API çağrıları | Tek komutla koşar, rapor yazar; CI'a ve sürüm denetimine girmez. |

## Faz 138 ve sonrası (2026-12-27)

| Faz | Konu | Bitti sayılması için |
| --- | --- | --- |
| 138 | Yedeğin kapsamı ve sahibi: yedekte olmayanların listesi, aynı adlı sunucuların yedekleri | Eksik olan listede görünür ve yedeği uyarılı bitirir; gerçek restic ile iki sunucu birbirinin yedeğini silmez. |
| 139 | Yarıda kesilen iş ve geri yükleme: güncelleme bekler, geri yüklemeden önce yedek, provada gerçek yükleme | Güncelleme süren yedeği kesmez; yedek alınamazsa geri yükleme başlamaz; gerçek PostgreSQL ve MariaDB dökümü yüklenir, bozuk olan bulunur. |
| 140 | Güvenlik: derleme hesabı, arşivin yerine konması, hesap bildirimleri, oturum sınırı, yedek imza anahtarı (faz 212 ile kaldırıldı) | Güncellemede root olarak paket kodu çalışmaz; yeni adresten giriş bildirilir; yedek anahtar GitHub'da değildir. |
| 141 | Uygulama başına süreç sınırı ve işlemci payı | Durmadan süreç açan bir uygulama sürerken öbür uygulama ve ajan cevap verir (gerçek sistemde denenir). |
| 142 | Kurulum öncesi denetim, lisans bildirimi, `SECURITY.md` ve sorun formları | Dolu 80/443 ve kurulu Caddy hiçbir şey değişmeden önce söylenir; lisans listesi yayın paketindedir. |
| 143 | Arayüz: ekleme düğmeleri, alan kenarları, pencerede ilk alan, izlenmeyen siteler, tablonun kayması | Yavaş yüklenen sayfa kaymaz; her kuralın tarayıcı testi vardır. |
| 144 | MySQL ve MongoDB | Oluşturma, parola, ad değiştirme, sürüm değişimi, döküm ve yükleme gerçek kapsayıcıda geçer. |
| 145 | Veritabanı arayüzü | Tablolar, kayıtlar, yapı, sorgu ve dosyaya aktarma altı motorda gerçek kapsayıcıda geçer. |
| 146 | Birden çok sunucu | Öteki sunucu listede görünür ve biri kapanınca bildirilir; bu panel onda hiçbir şey değiştiremez. |
| 147 | Yeni sunucuya SSH ile kurulum | Boş bir sunucu panelden kurulur ve listeye kendiliğinden girer; giriş bilgisi hiçbir yerde kalmaz. |
| 148 | 1.77.0 incelemesi | On sekiz bulgu doğrulandı ve düzeltildi; her birinin testi var. |
| 149 | 1.77.1 sorun listesi, öncelikliler | Altı sorun gerileme testiyle düzelir. |
| 150 | 1.77.1 sorun listesi, diğerleri | Her madde kodda doğrulanır; doğru olan testiyle düzelir, veritabanı ve Caddy davranışı gerçek sunucularda denenir. |
| 151 | Site başına erişim günlüğü | İstekler sitenin sekmesinde süzülür ve aranır; gerçek Caddy ile denenir. |
| 152 | İstek sınırı ve web uygulama güvenlik duvarı | Gerçek Caddy'de sınır 429, saldırı 403 alır; yükleme, WebDAV ve akış engellenmez. Derleme her makinede aynı baytları verir. |
| 153 | Güvenlik duvarında denetlenmeyen yollar | WordPress düzenleyicisi **Engelle** açıkken yazı kaydeder; yolun dışındaki saldırı 403 almayı sürdürür. |
| 154 | Koruma, geri yükleme, push ve uzak kurulumda kalan açıklar | Bileşen yokken korumalı site 503 verir; eksik yedekten sonra geri yükleme başlamaz; iptal edilen kurulum anahtar bırakmaz. |
| 155 | Canlı denemede bulunanlar | Güncellemeden önce açılmış yedek okunur; adı değişen bileşen siteleri kapatmaz. |
| 156 | Yedek ve veri kaybı düzeltmeleri | Kırk gecelik dizide her yeni yedek kalır; MongoDB yedeği uyarısız biter; UTF-8 olmayan satır ve dosya bozulmaz. |
| 157 | Barındırılan uygulamaya karşı korumalar, panelin soketi, pm2 kanalı, günlüklerin yaşı, Caddy ve Docker sürümleri | Panelin portunu alan bir program ne paneli durdurur ne ziyaretçisini alır; uygulamanın mesajı pm2'ye ulaşmaz; parola hiçbir sürecin komut satırında görünmez; aygıt içeren arşiv açılmaz; az ziyaretli sitede de kayıt 14 günde silinir. |
| 158 | Çalışmayan özellikler | Zorlu `start` betiği, Compose dosyası, `utf8mb4_unicode_ci` tablo ve yıldızlı yönlendirme gerçek sunucuda doğru çalışır; bellek azalınca veritabanı en sona kalır. |
| 159 | İzleme, bildirimler ve iş sırası | Bakımdaki, yıldızlı adlı ve parolalı site yanlış uyarı üretmez; uyarı susturulur; meşgul sunucuya gelen push kaybolmaz; bu sunucuya yönlenmeyen ad panelin adresi yapılmaz. |
| 160 | Kurulum, belgeler ve kalan güvenlik işleri | Kurulum yanlış ortamda hiçbir şeyi değiştirmeden durur, dışarıdan açılan adresi yazar ve kapalı duvarı söyler; yabancı depo anahtarı reddedilir; tabloyu yeniden kuran göç kayıt silmez. |
| 161 | Arayüz, sayfa yükü ve kod düzeni | Olmayan kayıt bunu söyler, pencereler odağı geri verir; sayfa açılışında gereksiz program başlamaz; bozuk tek satır listeyi ya da kanalı durdurmaz; karşılıklı klasör çiftleri ve işlev karmaşıklığı yalnızca azalır. |
| 164 | Git deposundaki Dockerfile'dan uygulama | Depo adresi ve dal girilir; imaj panelde derlenir, sağlık denetiminden sonra yayına alınır, push ile yenilenir ve önceki imaja dönülür. Derleme bellek ve disk sınırına uyar. |
| 165 | Birden çok kullanıcı: hesaplar ve yetki | Her yol, form işlemi, API ve canlı akış yetki listesindedir; listede olmayan yol testi düşürür. Salt okunur hesap hiçbir şeyi değiştiremez, terminale, dosya içeriğine ve gizli değerlere ulaşamaz. |
| 166 | Birden çok kullanıcı: arayüz | Yönetici davet eder, rol verir, oturumu kapatır ve hesabı siler; son yönetici silinemez. Denetim kaydı işi yapanın adını taşır. |
| 167 | PHP barındırma: çalıştırma | Sürüm panelden kurulur; her site kendi hesabı ve kendi PHP-FPM havuzuyla çalışır, öteki sitenin dosyasını okuyamaz. |
| 168 | PHP barındırma: kullanım | WordPress ve Composer kullanan bir proje panelden kurulur; PHP ayarları, kayıtlar, zamanlanmış görev, git ile dağıtım ve yedek aynı sayfalardan yönetilir. |
| 169 | Silinemeyen yedek deposu | Sunucunun elindeki bilgiyle eski yedek silinemez ve değiştirilemez; saklama süresi depo tarafında işler. Silme denemesi gerçek depoda reddedilir. |
| 170 | Daha geniş mağaza | Eklenen her uygulama sabit sürümle gelir, iki işlemci türünde de kurulur ve kurulum, güncelleme, yedek ve silme denemesinden geçer. |
| 171 | İngilizce belge ve kurulum | README, belgeler, kurucu, `atc` komutları ve paneldeki belge sayfası iki dildedir; bir dilde eksik kalan başlık testi düşürür. |
| 172 | Dockerfile uygulamalarında dönüş ve geri yükleme | Geri dönüş imajı kendi ayarlarıyla başlatır ve denetler; yarım kalan her dağıtım temizlenir; geri yükleme yedekteki commit'i derler. |
| 173 | PHP uygulamalarının yalıtımı ve sürümleri | Kod hiçbir uzantıyla dışarı verilmez; ziyaretçi adresi yalnız Caddy'den gelir; yamalar kendiliğinden kurulur; panelden önceki paketler kalır. |
| 174 | Yedek sunucusu, geri yükleme ve gizlilik | Silinemeyen depo her dosya türüyle denenir, saklama yedeği bölmez ve durunca bildirilir; bağlı veritabanları kilitlenir; günlükte ve salt okunur sayfada ziyaretçi verisi ya da ham hata kalmaz. |
| 175 | Uygulama başına sert bellek sınırı | Her uygulamanın belleğini çekirdek sınırlar; hızla büyüyen uygulama öbürlerinin belleğine dokunamaz ve panel bildirir. |
| 176 | Mağaza ve PHP deneme matrisleri | Mağaza denemesi önceki imajdan bugünküne günceller; sunulan her PHP sürümü beş sistemde ve iki işlemci türünde denenir. |
| 177 | Posta kurulumunda kolaylık | 25 numaralı portu sunucunun kendi posta programı tutuyorsa kurulum formu onu kapatmayı önerir ve onayla kapatır; posta kutusu parolası iki kez yazılır, uyuşmazsa kurulum başlamaz. |
| 178 | Teslim puanında açık yapılacaklar | Her eksik, puanına göre sıralı bir iş olarak görünür: nerede yapılacağı, nedeni, adım adım ne yapılacağı ve kopyalanacak değerler yazar. |
| 179 | Reddedilen postanın nedeni | Karşı sunucunun yanıtı tanınır; deneme postasında ve bekleyen postalarda neden ve yapılacaklar Türkçe yazar, ham yanıt altta kalır. |
| 180 | Posta sunucusuyla birlikte DNS kayıtları | Kaldırma penceresi bu sunucuyu gösteren DNS kayıtlarını listeler; onayla siler, başkasının kayıtlarına ve sitelerin adlarına dokunmaz. |
| 181 | Diğer sunucular penceresi | Menüdeki madde kalkar; sayfa, menünün üstündeki arama, terminal ve dosyalar sırasında dosyalardan sonra gelen bir simgeyle büyük pencerede açılır. |
| 182 | Tabloların sütun genişlikleri | Bütün tablolar tek tek incelenir: boş yer varken hücre daralmaz, metin ikiye bölünüp satırı yükseltmez. |
| 183 | Belge simgesinin yeri | Kullanım belgesi simgesi başlığın solunda durur. |
| 184 | Son yedeklemenin uyarıları | Genel bakışta "uyarıyla bitti" yazan yedeklemenin yanındaki simge, uyarıları ve ne yapılacağını bir pencerede gösterir. |
| 185 | Parolalar ve yalıtım | Anahtar-değer veritabanlarının ve mağaza önbelleklerinin parolası, şablon incelemesi, salt okunur hesabın gördükleri, sürüm imzasının onayı (faz 212 ile kaldırıldı). |
| 186 | Bellek koruması ve derlemeler | Bellek bitince büyüyen derleme görülür ve uygulamalardan önce sonlandırılır; tahminle kapatma sınırlıdır. |
| 187 | Yarım kalan işler ve uyarılar | Açılıştaki geri dönüş ajanı bekler, kesilen site dağıtımı doğru yazılır, bekleyen posta ve hesap değişiklikleri bildirilir. |
| 188 | İş türlerinin tek tanımı | Bir işin adı, yenilediği sayfa ve ağırlığı tek tablodadır. |
| 189 | Arayüzde görünmeyenler | Ana düğme hep görünür, ana sayfa barındırılanları özetler, unutulan parola ve kurulum anahtarı için komut yazar, eşzamanlı kayıt korunur. |
| 190 | Bakım ve hız | Geri yükleme konuların kendi klasöründe, Docker listesi paylaşılır, boşta daha az yazılır. |
| 191 | Parola tekrarı ve parolayı gösterme | Her parola iki kez sorulur, yazılırken gösterilebilir. |
| 192 | Docker temizliğinde Tümü | Docker temizliğinde Tümü, tekil seçeneklerin hepsini kapsar. |
| 193 | Docker temizliği ve derlenen imajlar | Temizlik yalnız gösterileni siler, bilinmeyeni korur; imaj kendi commit ve taban imajlarıyla yeniden derlenir, yarım dağıtım unutulmaz. |
| 194 | Posta DNS kayıtları, PHP ve mağaza parolaları | DNS kaldırma geri alınabilir ve yalnız bu sunucuya ait olanı siler; PHP her güncellenen kitaplıkta yeniden başlar. |
| 195 | Yedek sunucusu ve uygulama sınırları | Yedeğin parçaları birlikte silinir; uygulanamayan sınır bildirilir. |
| 196 | Docker imajı ve temizliği | İmaj yedeğe konabilir; taban imajlar sessizce değişmez; imajlar onaylanan listeyle silinir, birim okuması sürelidir. |
| 197 | Yedek saklama, posta DNS ve sınırlar | Her sunucunun son eksiksiz yedeği korunur; yöneticinin DNS değişikliği kalır; sınırlar ayrı ayrı denetlenir; PHP işçileri de izlenir. |
| 198 | Bekçi, yabancı WireGuard, kurucu ve dökümler | Bekçi kurulu sunucuda gerçekten denetler; yöneticinin WireGuard'ı ve güvenlik duvarı paketi korunur; `atc restore` sonrası dökümler silinmez. |
| 199 | Yedekler: eski kopya, ortak depo ve imaj denemesi | Eski kopyadan dönüşte yarım işler sürmez; ortak depoda her sunucunun yedeği kendinindir; imajlar da denenir. |
| 200 | Kararlılık: pm2 listesi, kapsayıcı değişimi, kuyruk | Kesinti ve dolu disk sonrası uygulamalar geri gelir; yeniden başlatma süren işi sorar. |
| 201 | Dağıtım ve Docker | Geri dönüş çalıştığı değişkenlerle olur; mağaza güncellemesi sayfayı da denetler; düzenleme imajı güncellemez. |
| 202 | Mağaza | İlk gelenin yönetici olduğu uygulamalar önce yalnız kurana açılır; mağaza testi veritabanı satırını da geri okur; Vikunja root olarak çalışmaz. |
| 203 | Güvenlik ve gizlilik | Bildirim aboneliği hesaba bağlıdır; terminal devralma sorulur ve kaydedilir; SFTP parmak izi onaylatılır; günlükler ve uyarılar gizli değer taşımaz. |
| 204 | Posta, DNS, görevler | DNS ya hep ya hiç yazılır; politika numarası yenilenir; geçerli her zaman ifadesi kaydedilir; eş zamanlı değişiklikler birbirini ezmez. |
| 205 | Hız, arayüz, belge | Docker listesi paylaşılır, 24 saatlik sorgu hedef sayısıyla uzamaz; arayüz parçalarında çevrilmemiş metin kalmaz. |
| 206 | Test ve kod | Tarayıcı testlerinin kapsamı ölçülür; işlev karmaşıklığı en çok 40; test kodu üretimde yüklenmez. |
| 207 | Terminal ve posta DNS'i | Devralma onaylanmadan terminale hiçbir ileti gitmez; DNS yazımı kesilirse eski kayıtlar kendiliğinden döner. |
| 208 | İmaj yedeği | Yedekteki imaj içeriğiyle tanınır, her katmanı denetlenir, provada Docker'a gerçekten yüklenir. |
| 209 | Yalnız kurana açılan site | Bağlantının süresi vardır ve yenilenir; sitenin yanından açık kalan portlar engellenir ya da gösterilir. |
| 210 | Eski yedekler ve Docker temizliği | Eski biçimdeki yedekler ayrı gösterilir ve birlikte silinir; temizlik etiketin hâlâ aynı imaj olduğuna bakar. |
| 211 | Mağaza denemesi ve sürüm koruması | Deneme raporu gerçek sürüm geçişini yazar; sürüm betiği GitHub ayarlarını denetler. |
| 212 | Sürüm imzasının kaldırılması | İmza anahtarları, betikleri, belgesi ve denetimi kalkar; paket SHA-256 özetiyle ve sürüm numarasıyla denetlenir. |
| 213 | Uzun testler, Caddy ve bağımlılıklar | Beş sistemin ve gece testlerinin bulduğu hatalar giderilir; Caddy derlemesinde bilinen açık kalmaz; ana sürümü geride kalan paketler yükselir; resimler yenilenir. |
| 214 | MongoDB replica set | Yeni MongoDB transaction ve change stream destekler; var olanda ayarla açılır. |
| 215 | Başka DNS sağlayıcıları | Cloudflare'in yanında DigitalOcean ve Hetzner ile de kayıtlar ve joker sertifikalar yönetilir. |
| 216 | Geçiş anahtarıyla giriş | Panele parola yazmadan, cihazın kilidiyle girilir. |
| 217 | Denetim günlüğünün dışarı aktarılması | Her satır, sunucunun dışındaki bir günlük sunucusuna da gönderilir. |
| 218 | Python ve Go uygulamaları | Dockerfile'ı olmayan Python ve Go depoları tanınır ve çalıştırılır. |
| 219 | Kararlı sürüm kanalı ve hazır paket | Panel yalnız kararlı sürümleri önerebilir; güncellemede sunucuda derleme yapılmaz. |
| 220 | 1.93.1 inceleme belgesi | Belgede doğrulanan hatalar düzeltilir. |
| 221 | Kayıt güvenilirliği | Geçiş denetimi satır satır bakar, eski kopuk kayıtlar bulunup bildirilir; denetim günlüğünün sayacı ve sınırı doğru çalışır; işin kaydı ve günlüğü veritabanı hatasında kaybolmaz. |
| 222 | Mağaza kaynakları | Dal ve etiket kesin okunur, denetimler yarışmaz, yönetici yalnız gördüğü güncellemeyi alır, yeni sorular sessizce kesilmez. |
| 223 | Yığınlar, VPN ve kuyruk | Eksik, duraklatılmış ya da henüz hazır olmayan servis görünür; VPN'e özel port varken güvenlik duvarı kapatılamaz; atılan kuyruk işi bildirilir. |
| 224 | Kalan iddialar | Güvenlik, API, yedek, sürüm ve arayüz maddeleri kodda tek tek doğrulanır, doğru çıkanlar düzeltilir. |
| 225 | Denemeler | Boş makineye geri kurma, hata denemeleri, 10/100/500 uygulama ölçümü, bozuk girdi, klavye ve büyütme. |
| 226 | 1.93.5 inceleme belgesi | Belgede doğrulanan hatalar düzeltilir: mağaza güncellemesi ve adresi, servis durumları, izleme, denetim günlüğü, kuyruk. |
| 227 | 1.93.6 inceleme belgesi | Modüller arası hatalar düzeltilir: sayfası taşınan uygulama, yarım kalan işlem, birlikte yazılması gereken kayıtlar, süreye göre izleme yüzdesi. |
| 228 | Yanıt vermeyen veritabanı ve pm2'nin paketleri | Donmuş bir veritabanı yedeği bekletmez; pm2'nin alt paketlerinde bilinen açık kalmaz. |
| 229 | Yedek ve güncellemede tahmin yerine kanıt | Takılan döküm yedeği bekletmez; aynı servisin her veritabanı kendi dökümünden döner; güncelleme sağlam olmayan yedekle başlamaz ve bütün adresleri denetler; izleme hesabı tek kurala dayanır. |
| 230 | Kod analizinin 15 hatası | 1.93.9 kod analizinde bulunan hatalar düzeltilir; her birinin regresyon testi vardır. |
| 231 | Ortak kurallar tek yerde | Birden çok yerde ayrı yazılmış kurallar (yığın çağrıları, form yanıtları, ajan yardımcıları) tek yere toplanır. |
| 232 | Yedek ve mağaza akışı | Yedek, geri yükleme ve mağaza güncellemesinin uzun işlevleri adımlarına ayrılır. |
| 233 | Hız | Zamanlama, kapsayıcı ölçümü, bellek gözcüsü ve uygulama grupları daha az iş yapar. |
| 234 | Dosya bölme | Birden çok konu taşıyan uzun dosyalar konusuna göre bölünür. |
| 235 | Kurulum ve güncellemenin geri dönüşü | `install.sh`, `update.sh` ve açılıştaki kurtarma aynı geri dönüş kodunu kullanır. |
| 236 | Temizlik | Kullanılmayan kod, tekrar eden küçük parçalar ve test araçları toparlanır. |
| 237 | Kullanılmayan kod ve eski belgeler | Bütün depo taranır; hiçbir yerde kullanılmayan kod kalkar, belgelerin koda uymayan yerleri düzelir. |
| 238 | Ertelenen küçük hatalar | Yedek için durdurulan uygulama kapalı sayılmaz; takılan geri yükleme sonlanır; sayfası taşınan uygulamanın sitesi güncellemede kapanmaz; PHP günlüğüne sorgu yazılmaz; zip arşivi dosyaları güvenle okur; geri dönüşte ayarların kopyası kaybolmaz. |
| 239 | İzleme hesabı ve grafik | Değişmeyen saatler yeniden toplanmaz; canlı grafik her örnekte bütün noktaları kopyalamaz. |
| 240 | Arayüz dosyaları | Pencere açılışındaki tekrar tek yardımcıya iner; sürüm geçmişi ve üç ayar sekmesi kartlarına bölünür. |
| 241 | Test araçları | Geçici klasör kurulumu tek yerden gelir; kaynak metnini sınayan testler davranışı sınar; uzun sistem denemesi betikleri konusuna göre bölünür. |
| 242 | Ölçümler | Yüzlerce uygulamayla mağaza, adres değişikliği ve yedek süresi ile 24 saatten uzun karma yük ölçülür. |
| 243 | İkonlar | Aynı kartta ya da satırda farklı iş yapan iki düğme aynı ikonu taşımaz; aynı iş her yerde aynı ikonla görünür. |
| 244 | Yedek hizmeti: sunucu tarafı | Bir panel öteki panellere yedek deposu verir. Her panelin ayrı hesabı, saklama süresi ve boyut sınırı olur; hepsi tek adresin altında çalışır. |
| 245 | Yedek hizmeti: sayfa ve bağlantı kodu | Yedekler sayfasında hizmet açılır, sunucu eklenir ve çıkarılır; öteki panel tek bir kodu yapıştırarak depoyu ekler. |
| 246 | Yedek hizmeti: izleme | Her sunucunun kapladığı yer ve son yedeği görünür; gelmeyen yedek ve dolan sınır bildirilir. |
| 247 | Yedek hizmeti: gerçek deneme ve belgeler | İki panel arasında yedek, geri yükleme, silme reddi ve sınır gerçekten denenir; Türkçe ve İngilizce belge yazılır. |
| 248 | Yedeğe eksiksiz girme | Bağlantı olan klasörler, siteye ait `node_modules`, uzantısız SQLite ve sunucu ayarları yedeğe girer; eklenen klasörler panelden geri yüklenir; yerine gelmeyen her şey işin sonunda adıyla yazar. |
| 249 | Veritabanı yedeğinin kapsamı | Dökümler veritabanının ve hesapların ayarlarını, sıralamayı ve uygulama kullanıcısının bütün haklarını taşır; başarısız sürüm değişikliği eski veriyi kendi imajıyla açar ve eski sürümün yanıt verdiğini doğrular. |
| 250 | Güvenlik duvarı, VPN ve sertifikalar | Yeni kural işlediği yere konur; deneme süresi yarıda kalan değişikliği, taşınan SSH portunu ve kapatılan duvarı doğru ele alır; kullanılmayan sertifika Caddy'ye verilmez; kapalı HTTPS sitesi 503 der. |
| 251 | Eski sürüme dönüş, komut satırından güncelleme, tam silme | Eski sürüm gerektiğinde veritabanı kopyasıyla birlikte geri gelir; `atc update` yeni sürümün kurucusunu ve paneldeki kaynağı kullanır; yarıda kalan geçiş çalışan sunucuda da güvenle geri alınır; silme komutları bütün klasörleri sayar. |
| 252 | Yarıda kesilen ve aynı anda yapılan işler | İptal edilen yeniden başlatma başlatmayla biter; görev eşitlemeleri sıraya girer; mağaza güncellemesi süren işi bekler; yarım veritabanı kopyası ve yarım WordPress kurulumu kalmaz; dosya izinleri korunur. |
| 253 | Bildirimler ve izleme | Disk doluluğu programların yazabileceği yere göre hesaplanır; biten olayın başlangıcı sonradan gönderilmez; süren parola denemesi tek uyarıdır; uzun posta kuyruğu okunur; saatin geri alınması hiçbir bakışı dondurmaz; okunamayan anahtarlar söylenir. |
| 254 | API ve hesap güvenliği | API kapsayıcıları bir kez okur ve anahtar kullanımını seyrek yazar; hesaba girişin her değişikliği bildirilir; adı değişen hesabın geçmişi onunla gider; uzak diskin adresi gizli bilgi taşımaz. |
| 255 | Mağaza uygulamaları ve uzak disk adresleri | Adres değişince uygulama yenisini öğrenir; Firefly III'ün günlük işleri çalışır; kayıt olmanın açık kaldığı sorulur ya da yazılır; IPv6 adresli S3 ve WebDAV diski doğru görünür. |
| 256 | Arayüz ve belgeler | Yedek hizmeti sekmesi, güncelleme penceresi ve yığın listesi doğruyu söyler; README postayı ve bellek koşulunu, bildirim belgesi webhook biçimini anlatır. |
| 257 | Testlerin göremediği yerler | Her bildirim kanalının gerçek gönderimi ve webhook imzası sınanır; yerel seçici sunucu ve kurucu testlerini de seçer; CI atlanan birim testini geçmiş saymaz. |
| 258 | Bağlantılar ve yedekten dönen kayıtlar | Başkasının yazabildiği klasörde root hiçbir bağlantıyı izlemez; yedekten gelen uygulama ve site yalnız kendi yerine yazılır; derleme ayarı olan site, panel ayarları ve yarım güncelleme doğru döner. |
| 259 | Adlar, sürüm geçişi ve Docker ağları | Türetilen her ad geçerlidir; yeni veritabanı uygulamanın girişiyle hazır sayılır; elle yapılan yükseltme veritabanını kopyalar; durmuş kapsayıcının ağı silinmez; `.env` düzenlemeleri güncellemede kalır. |
| 260 | Küçük hatalar | Çok süreçli uygulama, üretilen Dockerfile, uluslararası alan adları, bildirim kanalı, LXC’de bekçi ve ileri tarihli deneme kaydı doğru çalışır. |
| 261 | Kullanılmayan kod ve sürüm boyutu | Kimsenin okumadığı alanlar ve ayarlar silinir, iki kopya tek yere iner; sürümde yalnız Linux’un yüklediği modüller kalır; saklama kuralı rastgele geçmişlerle sınanır. |
| 262 | Uzun yük testinin ve canlı yedeğin bulguları | MySQL veritabanları yeniden yedeğe girer; donan sunucuda çalışan disk, yanıtı gelince yeniden kullanılır; testlerin sahte ajanı yedek isteklerini gerçek şemayla denetler; çok sayıda kalıcı yol dağıtımı durdurmaz. |
| 263 | Biten işten sonuca, güncellemede kesintisiz panel | İş penceresi ve iş listesi, biten işin yaptığı şeyin sayfasına götüren bir düğme gösterir; hedefler tek tabloda (`job-kinds.ts`) durur. |
| 264 | Uzun sistem testi, bölünmüş betiklerle | Konularına bölünen `scripts/os-test` betikleri beş işletim sisteminde ve iki işlemci türünde baştan sona çalışır; bulunan hatalar düzelir. |
| 265 | Birden çok DNS hesabı | Aynı ya da farklı sağlayıcılardan birden çok hesap eklenir; her alan adının kaydı, onu yöneten hesapta açılır. Hesaplardan biri yanıt vermezse öbürlerinin alan adları çalışmayı sürdürür. |
| 266 | Uygulama başına çıkış trafiği | Bir uygulamanın nereye bağlanabileceği sınırlanır: yalnız yazılan adresler. Kural Node, PHP ve Docker uygulamalarında, IPv4 ve IPv6'da, yeniden başlatmadan sonra da geçerlidir. |
| 267 | Kiracı ayrımı | Uygulamalar birbirinin süreçlerini, dosyalarını ve yerel portlarını göremez; bir uygulama yalnız kendisine açılan veritabanına ve servise ulaşır. Panel kullanıcılarının yetkileri bu fazın konusu değildir. |
| 268 | Veritabanını istenen ana döndürme | PostgreSQL, MySQL ve MariaDB'de değişiklikler sürekli saklanır; veritabanı seçilen dakikadaki hâliyle yeni bir veritabanında açılır ya da yerine konur. |
| 269 | Merkezi çoklu sunucu yönetimi | Öteki sunucular gruplanır; grupta toplu ve kademeli güncelleme yapılır, bir sunucu sağlam dönmezse sonrakine geçilmez. Uygulama ve servisleri buradan başlatılıp durdurulur. Öteki sunucu buna kendi verdiği anahtarla izin verir. |
| 270 | Veritabanı kümesi ve otomatik devralma | Bir veritabanının sürekli güncel kopyası başka bir sunucuda durur; asıl sunucu kaybolursa kopya elle ya da kendiliğinden devralır. İki sunucu aynı anda asıl olamaz. |
| 271 | Bağımsız tarama ve canlı deneme | 265–270 fazlarının değiştirdiği yerler bağımsız taranır, bulgular doğrulanıp düzeltilir; her özellik `atc-canli` üzerinde denenir. |
