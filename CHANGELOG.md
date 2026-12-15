# Değişiklikler

Biçim: [Keep a Changelog](https://keepachangelog.com/tr/1.1.0/); sürümler [SemVer](https://semver.org/lang/tr/).

## [Unreleased]

### Değişenler
- Yedekler › Plan sekmesi üç bölüme ayrıldı (yedekleme zamanı, kapsam, saklama kuralı), her biri kendi düğmesiyle kaydedilir; sıklık ve depo doğrulaması hazır seçeneklerle seçilir, cron yalnızca "Özel"de görünür; saklama için hazır kurallar eklendi.
- Depo parolası isteğe bağlı oldu: boş bırakılırsa depo şifrelenmez (restic `--insecure-no-password`) ve bu durum depo kartında "Parolasız" olarak görünür.
- Pencereler (dialog, yan panel, onay) dışına tek tıklama artık kapatmaz; çift tıklama veya Esc kapatır.
- Doğrulama kodu yalnızca girişte bir kez sorulur; hassas işlemler için 10 dakikalık "yeniden doğrulama" adımı ve uyarı kutusu kaldırıldı.

### Düzeltmeler
- Veritabanı listesinde port hücresi yalnızca numarayı gösterir, imaj hücresindeki ayrı "Sürüm" satırı kaldırıldı (satır hizası bozuluyordu).
- Servisler sayfasında işlemleri gönderen gizli form sayfa düzeninde boş bir aralık bırakıyordu; artık yer kaplamaz.
- Terminal: "Yeni oturum"a art arda basıldığında önceki kabuk bazen ayrılmıyor ve listede "başka yerde açık" kalıyordu; her basış artık önceki oturumu bekleyenlere düşürür.
- Güvenlik duvarı açılırken SSH'nin yanında panelin 80/443 web portları da otomatik izinli olur; önceki sürümde duvarı açmak tarayıcı erişimini kesiyordu.
- Satır içi sil/kaldır/sonlandır düğmeleri (güvenlik duvarı kuralları, SSH anahtarları, Docker imaj ve birimleri, Node sürümleri, tarayıcı abonelikleri, oturumlar, terminal listesi) simgeye dönüştü; menüdekiler aynı kaldı.
- Kenar çubuğundaki "Çıkış yap…" artık yalnızca simge (erişilebilir adı ve ipucu aynı), onay penceresi korunur.
- Satır işlem menüleri en uzun seçeneğe göre genişler; "Uygulamayı sil…" tek satırda kalır.
- Bir iletişim penceresi açılınca arkadaki sayfa yatayda kayıp daralmıyor.
- Sayfa içeriği artık ekran genişliğini kullanır; önceki sabit genişlik sınırı (1152 px) kaldırıldı, geniş ekranlarda sağ taraf boş kalmaz.
- Docker, uygulama ve veritabanı sayfalarında sekmelerin altında çıkan kaydırma çubuğu kaldırıldı; tüm sayfalar ortak sekme çubuğunu kullanır.
- Sayfanın dikey kaydırma çubuğu her zaman yerinde durur, ince ve tema renklerine uyumludur (açık/koyu).

### Eklenenler
- Sağ altta arka plan işleri göstergesi: çalışan iş varken döner, hata varsa kırmızı nokta taşır; tıklayınca işlerin listesi, durumları ve günlükleri açılır (`/api/jobs`).
- Terminal: açık oturumlar listesi bu sekmede açık olanı da ("Bu sekmede" rozetiyle) gösterir, her "Yeni oturum" bir satır ekler; "Tümünü kapat…" beklemedeki oturumları onayla kapatır, açık olanlar kalır.
- Üst kenarda ince bir genel yükleme çubuğu: sayfa geçişleri ve kullanıcı başlattığı istekler sürerken görünür, veriler tamamlanınca kaybolur.
- Terminal: sayfaya girince en son açık oturum kendiliğinden devam eder; "Yeni oturum" düğmesi her zaman görünür. Açık oturumlar listesinde "Kapat…" ile bir oturum içine girmeden kapatılabilir.
- Servis detayı: "Yeniden başlat…" düğmesi işlem menüsünün yanında ayrı durur; durum rozeti başlığın altında boşluklu hizalanır.
- Servisler → Süreçler: sütun başlıklarına tıklayarak sıralama (adres çubuğunda taşınır); komut hücresi 10 karakterle kısaltılır, tıklayınca tam komut satırı açılır; satır işlemleri "…" menüsünde.
- Uygulamalar: listenin üstünde ada, kimliğe veya porta göre arama kutusu.
- Servisler: gösterim süzgecine "Çalışmayanlar" seçeneği eklendi (Tümü / Çalışanlar / Çalışmayanlar).
- Ayarlar → Güncellemeler: kayıtlı GitHub erişim anahtarı onaylı "Anahtarı kaldır…" düğmesiyle silinebilir; depo ve diğer ayarlar korunur.

## [1.0.0] - 2026-12-14

İlk kararlı sürüm. Ubuntu 22.04 / 24.04 (amd64, arm64) için tek komutla kurulan, tarayıcıdan yönetilen sunucu paneli.

### Kurulum ve çekirdek
- `install.sh`: GitHub sürümünden (`--release`, özel depo için `--token-file`, sha256 doğrulamalı) veya yerel dizinden (`--from`) kurulum; Node çalışma zamanı izole, systemd servisleri, Caddy, `/etc/atc-server` yapılandırması, `atc doctor`.
- Root ajanı Unix soketi üzerinde NDJSON protokolüyle çalışır; panel yetkisiz kullanıcıyla koşar, her op zod ile doğrulanır, komutlar argv ile çalıştırılır.
- Kurulum sihirbazı, zorunlu 2FA (TOTP + kurtarma kodları), oturum sınırı, sudo kipi, denetim günlüğü, CSP ve güvenlik başlıkları, HTTPS yalnız dış adresler, SSRF korumalı sunucu tarafı istekler.
- Türkçe ve İngilizce arayüz, açık/koyu tema, PWA (manifest, service worker, web push).

### Sayfalar
- **Panel:** canlı CPU/bellek/disk/ağ, servis sağlığı, tek amber uyarı (güvenlik, yedek, açık uyarılar, yeni sürüm).
- **Sunucu:** donanım, diskler, ağ, işlemler, güncellemeler (apt).
- **Servisler:** systemd birimleri, journal akışı, başlat/durdur/yeniden başlat.
- **Terminal:** root web terminali (xterm, WebSocket köprüsü).
- **Dosyalar:** gezgin, düzenleyici, yükleme/indirme, arşiv çıkarma.
- **Siteler:** Caddy ile statik siteler, git ve arşivden dağıtım, sürümler ve geri alma, panel alan adı ve otomatik HTTPS.
- **Uygulamalar:** pm2 ile Node uygulamaları (kendi unix kullanıcısıyla) ve Docker uygulamaları, ortam değişkenleri, günlükler, dağıtım işleri.
- **Docker:** motor kurulumu, kapsayıcılar, imajlar, birimler, günlük akışı, temizlik.
- **Veritabanları:** PostgreSQL, MySQL, MariaDB, MongoDB, Redis/Valkey kapsayıcıları; kimlik bilgileri bir kez gösterilir; döküm alma, indirme ve geri yükleme.
- **Güvenlik:** bulgular, ufw güvenlik duvarı, sshd ayarları (kilitlenme koruması), kabuk kullanıcıları ve SSH anahtarları, fail2ban.
- **Yedekler:** restic ile yerel/SFTP/S3 depoları, zamanlama ve saklama kuralı, panel verisi + siteler + uygulamalar + veritabanı dökümleri, anlık görüntüler, ayrı klasöre geri yükleme, doğrulama.
- **Bildirimler:** e-posta, Telegram, webhook (HMAC imzalı), ntfy ve web push kanalları; eşik kuralları (histerezisli), olay geçmişi, test bildirimi.
- **Ayarlar:** genel, hesap, güvenlik, oturumlar, görünüm, güncellemeler (GitHub'dan denetle, tek tıkla güncelle, önceki sürüme dön, kaynak ve erişim anahtarı).

### Kendini güncelleme
- `install/update.sh` transient systemd birimi olarak çalışır: indir → sha256 → ayrı dizinde derle → takas → sağlık doğrulaması; başarısızlıkta önceki sürüme otomatik dönüş. Son 3 sürüm diskte tutulur.

[Unreleased]: https://github.com/alitalipcalikoglu/atc-server/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/alitalipcalikoglu/atc-server/releases/tag/v1.0.0
