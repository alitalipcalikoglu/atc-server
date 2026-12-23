# Güvenlik

Bu sayfa panelin girişini, kilitlerini, denetim günlüğünü ve sunucunun güvenlik ayarlarını anlatır. Sürüm paketlerinin imzası ayrı bir sayfada: [Sürüm imzası](surum-imzasi.md).

## Giriş

- Giriş kullanıcı adı ve parolayla yapılır. Parola en az 12 karakter olmalı, kullanıcı adını içermemeli ve çok yaygın bir parola olmamalı. Parolalar argon2id ile özetlenip saklanır.
- **İki adımlı doğrulama** isteğe bağlıdır: **Ayarlar › Giriş güvenliği** sekmesinde kimlik doğrulayıcı uygulamayı (TOTP) etkinleştirirsin. Etkinleştirince 10 kurtarma kodu gösterilir; her kod bir kez kullanılır ve bir daha gösterilmez. Kodları yenileyince kalanlar geçersiz olur. İkinci adımda 5 dakika içinde 5 hatalı kod girilirse bir süre beklenir. Bir günde 20 hatalı kod girilirse kod girişi 12 saat kilitlenir; panel yeniden başlasa da kilit sürer. Parola ya da iki adımlı doğrulama değişince yarım kalmış girişler geçersiz olur.
- Çerez `HttpOnly` ve `SameSite=Lax`'tır; `Secure` bayrağı `SESSION_SECURE` ayarını izler (HTTPS'te açık).
- Panele yazan istekler (form gönderimleri dahil) yalnız panelin kendi adresinden kabul edilir; başka bir siteden gelen istek 403 alır.

## Oturumlar

**Ayarlar › Giriş güvenliği** sekmesinde açık oturumlar cihaz, adres ve son etkinlikle listelenir; tek tek ya da hepsi (bu oturum hariç) sonlandırılır.

- **Oturum süresi**: panel bu süre boyunca hiç kullanılmazsa yeniden giriş istenir. Seçenekler 1, 7, 30, 120 gün ya da süresiz; varsayılan 30 gün. Seçim açık oturumlara da uygulanır.
- **Açık oturum sınırı**: kullanıcı başına 1 ile 50 arası, varsayılan 5. Sınır aşılınca en eski oturum kapanır. Sınırı düşürmek açık oturumları hemen kapatmaz; sonraki girişte uygulanır.

## Kilitler

Yanlış parola denemeleri iki ayrı kilit kurar; ikisi de panelin belleğinde durur ve panel yeniden başlayınca kalkar.

| Kilit | Kural |
| --- | --- |
| Adres kilidi | Bir adresten 15 dakikada 10 hatalı deneme: adres 15 dakika kilitlenir. Herkese işler. |
| Hesap kilidi | Bir kullanıcı adına 15 dakikada 5 hatalı deneme: hesap 15 dakika kilitlenir. |

**Hesap kilidinin bir istisnası var**: o hesapla daha önce doğru parola girilmiş bir adresten gelen denemelere hesap kilidi işlemez. Böylece kullanıcı adını bilen biri, yönetici hesabını yanlış parolayla kilitleyip yöneticiyi dışarıda bırakamaz. Doğru girişlerin hatırlandığı süre, giriş denemelerinin saklandığı süredir (**Ayarlar › Bakım**, varsayılan 30 gün). Adres kilidi her zaman işler.

Aynı anda doğrulanan parola sayısı sınırlıdır; sıra uzarsa panel 503 döner ve bu yanlış deneme sayılmaz.

Panele giremiyorsan ama sunucuda root yetkin varsa parolayı sıfırlayan, iki adımlı girişi kapatan ve kilitleri kaldıran komutlar var: [Kurulum, Panele yeniden girme](KURULUM.md#12-panele-yeniden-girme). Komutlar parolayı komut satırında yazdırmaz.

## Hassas işlemler

Hesabını oturum açarken parola (ve açıksa ikinci adım) ile doğruladığın için panel işlem sırasında ikinci bir kez parola sormaz. Açık bir oturum yeterlidir. Her yönetici işlemi denetim günlüğüne yazılır.

## Denetim günlüğü

**Ayarlar › Denetim günlüğü** panelden yapılan her değişikliği gösterir: kim, ne zaman, hangi bölümde, hangi işlemi, hangi hedefe ve hangi adresten. API anahtarıyla yapılanlar "API: anahtar adı" olarak yazılır ([API](api.md)).

- Kayıtlar düzenlenemez. **Ayarlar › Bakım**'daki saklama süresi dolunca silinir (varsayılan 365 gün, 30 ile 3650 arası).
- Bölüm, kim, sonuç, tarih aralığı ve arama metniyle süzülür.
- **CSV indir** süzgeçteki kayıtları en yeni önce indirir; en çok 100.000 kayıt. Daha büyük bir günlük için süzgeci daralt.
- Anahtarlar, parolalar ve gizli değerler günlüğe yazılmaz. Sayfada satır içi gösterilen dosyalar yazılmaz, indirilenler yazılır.

## Güvenlik sayfası

**Güvenlik** menüsü beş sekmeden oluşur: **Genel bakış**, **Güvenlik duvarı**, **SSH**, **Kullanıcılar**, **fail2ban**.

### Genel bakış

**Bulgular** kartı sunucunun şu an açık bıraktığı riskleri önem derecesiyle (Yüksek, Orta, Düşük) listeler; her biri ilgili sekmede düzeltilir:

- Güvenlik duvarı kapalı ya da kurulu değil.
- Docker portları güvenlik duvarını atlıyor (kapsayıcı portları tüm adreslere açık; Docker bunları kurallardan önce geçirir). Panelin kurduğu yığınlarda adres yazılmamış port (`8080:80`) kendiliğinden yalnız `127.0.0.1` üzerinde açılır; bulgu, `0.0.0.0:8080:80` gibi bilerek her adrese açılan ya da panel dışından başlatılan kapsayıcılar içindir. Kapatmak için compose dosyasında portun başına `127.0.0.1:` yazın ve yığını yeniden dağıtın.
- Yalnız VPN'den açılan portların Docker koruması eksik (kural henüz kurulamadı; portlar **Sunucu › VPN** sekmesinde yazar, sunucu kurmayı yeniden dener).
- SSH parola girişi açık; root parolayla girebiliyor.
- SSH ayarlarında ya da güvenlik duvarında bir değişiklik deneme süresinde, onay bekliyor (aşağıda **Deneme süresi**).
- fail2ban kurulu değil ya da çalışmıyor.

Bulgu yoksa "Her şey yolunda" yazar. Bulgu sayısı panelin ana sayfasında da görünür.

### Deneme süresi

Sizi sunucunun dışında bırakabilecek bir değişiklik hemen uygulanır ama kalıcı olmaz: sayfanın üstünde kalan süreyi gösteren bir uyarı çıkar. Yeni ayarlarla sunucuya ve panele ulaşabildiğinizi gördükten sonra **Değişikliği koru** ile onaylarsınız. Süre dolana kadar onaylanmazsa sunucu, değişiklikten önceki ayarlara kendiliğinden döner; böylece sağlayıcının güvenlik duvarında açık olmayan bir SSH portu ya da panele giden yolu kapatan bir kural, sunucuya erişimi kalıcı olarak kesemez.

| Değişiklik | Süre |
| --- | --- |
| SSH portu, parola ile girişin kapatılması, root girişinin daraltılması | 10 dakika |
| Güvenlik duvarının açılması, Engelle kuralı eklenmesi, İzin ver ya da Sınırla kuralının silinmesi | 5 dakika |

- Erişimi genişleten değişiklikler (parola girişini açmak, izin kuralı eklemek, güvenlik duvarını kapatmak) deneme süresine girmez.
- Deneme süresindeyken yapılan yeni değişiklikler süreyi yeniden başlatır; onaylanmazlarsa hepsi birlikte geri alınır ve en son onaylanan duruma dönülür.
- **Önceki ayarlara dön…** süreyi beklemeden geri alır.
- Geri dönüşü sunucunun kendi zamanlayıcısı yapar (`systemctl list-timers 'atc-undo-*'`): panel ya da sunucu servisi o sırada çalışmıyor olsa da gerçekleşir; sunucu bu sırada yeniden başlarsa açılışta tamamlanır. Geri dönüş olduğunda panel bir bildirim gönderir (**Bildirimler** sayfasında "Geri alınan güvenlik değişikliği") ve ilgili sekmede bir gün boyunca yazar.
- SSH yalnız VPN'den açıksa geri dönüşte VPN koruması da eski porta döner.
- Yedekten geri yüklenen SSH ve güvenlik duvarı ayarları da deneme süresine girer; iş günlüğü bunu yazar.
- Panel kaldırılırken bekleyen bir deneme süresi varsa sonlandırılır: o andaki ayarlar kalır, sonradan geri dönülmez ([Kaldırma](KURULUM.md)).
- Geri alınan yalnız SSH'nin panelin yazdığı ayarları ile güvenlik duvarının kuralları ve açık ya da kapalı durumudur; kullanıcılar, anahtarlar ve fail2ban ayarları deneme süresine girmez (onlar için kaydetmeden önceki kilitlenme denetimleri geçerlidir).

### Güvenlik duvarı (ufw)

- Açıkken gelen bağlantılar varsayılan olarak reddedilir; yalnız kurallar geçer. Açarken SSH portuna ve panelin 80/443 portlarına otomatik izin verilir; mevcut SSH oturumları kopmaz.
- Kural: port (tek, liste ya da aralık), protokol, işlem (İzin ver, Engelle, Sınırla), isteğe bağlı kaynak adresi ve not. **Sınırla** aynı adresten 30 saniyede 6'dan fazla bağlantıyı engeller.
- **Kilitlenme denetimleri**: SSH portları okunamıyorsa güvenlik duvarı açılmaz. Elle eklenmiş bir kural SSH'yi herkese kapatıyorsa güvenlik duvarı açılmaz ve silinecek kural gösterilir. SSH portuna izin veren kuralı silerken uyarı çıkar.
- Güvenlik duvarını açmak, engelleyen bir kural eklemek ve izin veren bir kuralı silmek **deneme süresine** girer (yukarıda): onaylanmazsa güvenlik duvarı önceki kurallarına ve durumuna döner.
- Güvenlik duvarı kapatılırsa bütün portlar açık kalır; kurallar saklanır ama uygulanmaz. Yalnız VPN'e açılan hedefler için ([VPN](vpn.md)) güvenlik duvarının açık olması gerekir.

### SSH

SSH portu, root girişi (Açık, Yalnızca anahtar, Kapalı) ve parola ile giriş ayarlanır. Kaydedince sshd yeniden yüklenir; açık oturumlar kopmaz.

- Portu değiştirmek, parola ile girişi kapatmak ve root girişini daraltmak **deneme süresine** girer (yukarıda). Açık SSH oturumunuzu kapatmadan yeni ayarlarla ikinci bir oturum açın; açılıyorsa değişikliği koruyun. Onaylanmazsa SSH önceki ayarlarıyla yeniden yüklenir.
- Port değişince güvenlik duvarına yeni port için izin kuralı eklenir. sshd başka portları da dinliyorsa (başka ayar dosyalarından) liste gösterilir; buradaki değişiklik onları kapatmaz.
- Reddedilen kaydetmeler: "Yalnızca anahtar" için root'un anahtarı yoksa; parola girişini kapatmak için anahtarı olan bir sudo kullanıcısı yoksa; değişiklikten sonra SSH ile girebilen yönetici kalmayacaksa; başka bir sshd ayar dosyası bu ayarın önüne geçiyorsa.
- sshd yeni ayarlarla başlamazsa önceki ayarlar geri yüklenir ve SSH onlarla açılır. Onlarla da açılmazsa sayfa bunu söyler: o anda sunucuya SSH ile girilemez. Oturumu kapatmadan Terminal sayfasında `systemctl status ssh` ile nedenine bakın; düzelttikten sonra `systemctl reset-failed ssh ssh.socket` ve `systemctl restart ssh` SSH'yi geri getirir.
- Ayarlar art arda kaydedilebilir: systemd'nin "on saniyede beş başlatma" sınırı panelin kendi yeniden başlatmalarında sayılmaz.

### Kullanıcılar

Sunucuya oturum açabilen kabuk kullanıcıları listelenir: sudo yetkisi ve SSH anahtar sayısı. Buradan kullanıcı eklenir, parolası değiştirilir, sudo verilir ya da alınır, SSH açık anahtarı eklenir ve silinir (panelin "Anahtar ekle…" penceresi anahtar üretme adımlarını da gösterir). Bu kullanıcı olmadan SSH ile girebilen yönetici kalmayacaksa sudo alma, anahtar silme ve kullanıcı silme reddedilir.

### fail2ban

fail2ban kurulu değilse buradan kurulur. Kurulunca SSH için etkinleşir; hata sayısı, süre, yasak süresi ve yok sayılan adresler (en çok 50) ayarlanır. Yasaklı adresler listelenir; elle yasaklanır ve yasak kaldırılır. Yasak süresi `-1` ise kalıcıdır. Kendi adresini yasaklama.

## Gizli değerler

- Yedek deposu parolaları, Git ve imaj deposu hesapları, uzak disk bilgileri, bildirim kanalı token'ları, mağaza uygulamalarının cevapları, VPN sunucu anahtarı gibi gizli değerler veritabanında `APP_KEY` ile şifreli durur. Panel parolaları argon2id özeti, API anahtarları SHA-256 özeti olarak saklanır; geri çevrilemez. `APP_KEY` panelin yapılandırmasında (`/etc/atc-server/`) bulunur.
- Gizli alanlar arayüzde yazma amaçlıdır: değer gösterilmez, yalnız "Ayarlı · Değiştir" ya da "Ayarlı değil" görünür.
- Gizli değerler günlüklere ve denetim kaydına yazılmaz. Cihaz ve API anahtarı gibi bir kez gösterilenler sunucuda düz hâliyle saklanmaz.
- Anahtarı değiştirmek için root olarak `recover.mjs new-key` komutu kullanılır; her gizli değeri yeni anahtarla yeniden şifreler.

## Sürüm imzası

Paketler OpenSSH imzasıyla yayımlanır; kurulum betiği ve panelin kendi güncellemesi imzayı doğrular, tutmazsa paket kurulmaz. Ayrıntı: [Sürüm imzası](surum-imzasi.md).

## Uygulamalar için indirilen Node sürümleri

Bir uygulama için seçilen Node sürümü nodejs.org'dan indirilir. Panel önce o sürümün sağlama listesini (`SHASUMS256.txt`) ve imzasını alır. İmza, panelle birlikte gelen Node yayın ekibi anahtarlarından biriyle atılmamışsa hiçbir şey indirilmez. İmza tutarsa arşivin SHA-256 özeti listedekiyle karşılaştırılır; tutmayan arşiv kurulmaz. İmzayı `gpgv` programı denetler; kurulumla birlikte gelir, sunucuda yoksa panel kurar.

- Anahtar listesi panelin her sürümüyle birlikte gelir. Node ekibine yeni katılan birinin imzaladığı sürüm, o anahtarı tanımayan eski bir panelde kurulmaz; iş günlüğü anahtarı yazar. Paneli güncelleyin ya da başka bir Node sürümü seçin.
- Süresi sonradan dolmuş bir anahtarla imzalanmış eski sürümler kurulur. İptal edilmiş bir anahtarla imzalanmış sürümler kurulmaz.

## Ön vekil

Panel Cloudflare ya da bir yük dengeleyicinin arkasındaysa **Siteler › Ön vekil** sekmesinde bunu belirt. Böylece siteler, izin listeleri ve panelin giriş sınırları vekilin değil ziyaretçinin adresini görür.

- **Cloudflare arkasında**: Cloudflare'in yayımladığı adreslere güvenilir; liste haftada bir yenilenir. Cloudflare'de SSL/TLS kipini Full (strict) yap.
- **Diğer vekiller**: her satıra bir adres ya da ağ (`203.0.113.7`, `10.0.0.0/24`). Yalnız kendi yönettiğin vekilleri yaz; bu adreslerden gelen istekler ziyaretçinin adresini kendileri bildirir. `/8`'den geniş ağ kabul edilmez. Boşsa hiçbirine güvenilmez.
- **Yalnız `X-Forwarded-For` okunur**: başlık sondan başa doğru okunur, güvenilen vekiller atlanır. `CF-Connecting-IP` kullanılmaz; çünkü Cloudflare olmayan bir vekil bu başlığı ziyaretçiden geldiği gibi geçirebilir ve herkes adresini sahteleyebilirdi.
- Siteye ve panele zincir değil, yalnız ziyaretçinin adresi gider. Panele giden istekte Caddy, `APP_KEY`'den türetilen bir imzayı `x-atc-proxy` başlığında gönderir; bu imza yoksa `X-Forwarded-For` yok sayılır ve bağlantının kendi adresi kullanılır.
- VPN kısıtı her zaman bağlantının kendi adresine bakar ([VPN](vpn.md)).
