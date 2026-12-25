# Güvenlik

Bu sayfa panelin girişini, kilitlerini, denetim günlüğünü ve sunucunun güvenlik ayarlarını anlatır. Sürüm paketlerinin imzası ayrı bir sayfada: [Sürüm imzası](surum-imzasi.md).

## Giriş

- Giriş kullanıcı adı ve parolayla yapılır. Parola en az 12 karakter olmalı, kullanıcı adını içermemeli ve çok yaygın bir parola olmamalı. Parolalar argon2id ile özetlenip saklanır.
- **İki adımlı doğrulama** isteğe bağlıdır: **Ayarlar › Giriş güvenliği** sekmesinde kimlik doğrulayıcı uygulamayı (TOTP) etkinleştirirsin. Etkinleştirince 10 kurtarma kodu gösterilir; her kod bir kez kullanılır ve bir daha gösterilmez. Kodları yenileyince kalanlar geçersiz olur. İkinci adımda 5 dakika içinde 5 hatalı kod girilirse bir süre beklenir. Bir günde 20 hatalı kod girilirse kod girişi 12 saat kilitlenir; panel yeniden başlasa da kilit sürer. Parola ya da iki adımlı doğrulama değişince yarım kalmış girişler geçersiz olur.
- Oturum çerezi `HttpOnly` ve `SameSite=Lax`'tır. HTTPS'te `Secure` bayrağı taşır ve adı `__Host-` önekiyle verilir: tarayıcı onu yalnız panelin kendi adresine ve yalnız HTTPS üzerinden gönderir; başka bir alt alan adı ya da düz http sayfası onu yazamaz. Bu özellik gelmeden önce açılmış oturumlar eski adla bir kez kabul edilir ve yeni ada taşınır.
- Oturum açılarak görülen sayfalar tarayıcıda ve aradaki vekillerde saklanmaz (`Cache-Control: no-store`). Panel arama motorlarına kapalıdır (`robots.txt` ve `X-Robots-Tag: noindex`).
- Hesabı olmayan bir kullanıcı adıyla yapılan giriş denemelerinde yazılan ad saklanmaz (yanlış alana yazılmış bir parola kayıtta kalmasın diye); yerine sabit bir işaret yazılır.
- Panele yazan istekler (form gönderimleri dahil) yalnız panelin kendi adresinden kabul edilir; başka bir siteden gelen istek 403 alır.

## Oturumlar

**Ayarlar › Giriş güvenliği** sekmesinde açık oturumlar cihaz, adres ve son etkinlikle listelenir; tek tek ya da hepsi (bu oturum hariç) sonlandırılır.

- **Oturum süresi**: panel bu süre boyunca hiç kullanılmazsa yeniden giriş istenir. Seçenekler 1, 7, 30, 120 gün ya da süresiz; varsayılan 30 gün. Seçim açık oturumlara da uygulanır.
- **Açık oturum sınırı**: kullanıcı başına 1 ile 50 arası, varsayılan 5. Sınır aşılınca en eski oturum kapanır. Sınırı düşürmek açık oturumları hemen kapatmaz; sonraki girişte uygulanır.

## Düz http ile çalışan panel

Alan adı verilmeden kurulan panel `http://<sunucu-ip>` adresinden açılır. Bu kipte parola ve oturum çerezi ağ üzerinden şifrelenmeden gider; aradaki herkes okuyabilir. Ayrıca tarayıcılar çerezleri porta göre ayırmaz: panelin oturum çerezi aynı adresin **bütün portlarına** gönderilir. Sunucuda barındırılan bir uygulamayı `http://<sunucu-ip>:PORT` adresinden açarsanız o uygulama panel oturumunuzun çerezini görür.

Panel bu yüzden düz http kipinde şunları yapar:

- **Oturum açıldığı adrese bağlıdır.** Çerez başka bir adresten sunulursa kabul edilmez (IPv4'te aynı adres, IPv6'da aynı /64 ağı aranır). Adresi değişen bir bağlantıda (telefon, taşınabilir bilgisayar) yeniden giriş istenir; giriş sayfası nedenini yazar. Oturum silinmez: eski adresinize dönerseniz açık kalır. Panelin adı hem IPv4 hem IPv6 adresine çıkıyorsa tarayıcı ikisi arasında gidip gelebilir: ikisinden de birer kez giriş yaptığınızda oturum her iki adreste geçerli olur.
- **Güvenlik › Genel bakış**'ta yüksek önemde "Panel düz http ile çalışıyor" bulgusu görünür; ana sayfadaki uyarı sayısına da girer.

Adrese bağlama, çerezi ele geçiren bir uygulamanın onu sunucunun içinden kullanmasını engeller; ağı dinleyen birini durdurmaz. Kalıcı çözüm HTTPS'tir:

- **Alan adı verin** (**Siteler › Panel adresi**): Caddy sertifikayı kendisi alır ve yeniler.
- **Alan adı olmadan HTTPS'i açın**: aynı sekmede alan adını boş bırakıp **Otomatik HTTPS**'i açın. Panel `https://<sunucu-ip>` adresine taşınır; düz http ile gelen her istek oraya yönlendirilir.

### Alan adı olmadan HTTPS

Hiçbir sertifika yetkilisi bir IP adresi için herkesin tanıdığı sertifika vermez; bu yüzden sertifikayı Caddy'nin sunucudaki kendi yetkilisi imzalar.

- **Tarayıcı uyarır.** Yetkiliyi tanımadığı için ilk açılışta "bağlantınız gizli değil" der; devam etmeyi seçersiniz. Bağlantı yine şifrelidir, ama uyarı varken karşıdaki sunucunun gerçekten sizinki olduğunu tarayıcı doğrulayamaz.
- **Uyarıyı kaldırmak için kök sertifikayı cihazınıza ekleyin.** **Siteler › Panel adresi › Kök sertifika › İndir** dosyayı (`atc-server-root.crt`) verir; işletim sisteminizin ya da tarayıcınızın güvenilir kök sertifikalarına eklersiniz. Kök sertifikanın anahtarı sunucudan çıkmaz. Paneli uygulama olarak kurmak ve tarayıcı bildirimleri de güvenilen bir sertifika ister.
- **Sertifika tek bir adres içindir**: seçeneği açarken paneli açtığınız adres (bulut sunucularında dışarıdan görünen adres). Sunucunun adresi değişirse ya da paneli başka bir adresinden açarsanız sekme bunu söyler; **Kaydet…** paneli o adrese taşır ve sertifikayı yeniden yazdırır.
- Sertifika birkaç saatliktir ve Caddy onu kendiliğinden yeniler; **Sertifikalar** sekmesinde görünmez, bitiş uyarısı da üretmez.
- **443 numaralı port dışarıdan erişilebilir olmalıdır** (sağlayıcının güvenlik duvarı dahil); kapalıysa panel açılmaz.
- Seçenek açıldığında **düz http üzerinden açılmış bütün oturumlar kapanır**: ağdan şifresiz geçmiş bir çerez HTTPS'te geçerli kalmaz.
- Sunucu yedekten başka bir makineye kurulursa Caddy'nin yetkilisi yeniden oluşur; kök sertifikayı yeniden indirip eklemeniz gerekir.

Panele ulaşamaz olursanız (443 kapalı, adres değişti) sunucuda şu komut paneli düz http'ye geri alır; siteler ve ayarlar yerinde kalır:

```bash
cd /opt/atc-server/current
sudo atc setup --no-ssl --yes
```

## Kilitler

Yanlış parola denemeleri iki ayrı kilit kurar; ikisi de panelin belleğinde durur ve panel yeniden başlayınca kalkar.

| Kilit | Kural |
| --- | --- |
| Adres kilidi | Bir adresten 15 dakikada 10 hatalı deneme: adres 15 dakika kilitlenir. Herkese işler. |
| Hesap kilidi | Bir kullanıcı adına 15 dakikada 5 hatalı deneme: hesap 15 dakika kilitlenir. |

**Hesap kilidinin bir istisnası var**: o hesapla daha önce doğru parola girilmiş bir adresten gelen denemelere hesap kilidi işlemez. Böylece kullanıcı adını bilen biri, yönetici hesabını yanlış parolayla kilitleyip yöneticiyi dışarıda bırakamaz. Doğru girişlerin hatırlandığı süre, giriş denemelerinin saklandığı süredir (**Ayarlar › Bakım**, varsayılan 30 gün). Adres kilidi her zaman işler.

Aynı anda doğrulanan parola sayısı sınırlıdır; sıra uzarsa panel 503 döner ve bu yanlış deneme sayılmaz.

Oturumsuz isteklerin (yanlış parola, yanlış kod, yanlış kurulum anahtarı, bir sitenin yanlış parolası) denetim günlüğüne yazdığı satırlar sınırlıdır: bir adres 15 dakikada en çok 20 satır yazar, fazlası sayılır ve süre bitince "şu kadar deneme daha" diye tek satır olur. Kilitli bir adresten ya da kilitli bir hesaba gelen denemeler hiç bakılmadan reddedilir; onlar da yalnız sayılır. Böylece durmadan deneyen bir bot günlüğü ve diski dolduramaz.

Panele giremiyorsan ama sunucuda root yetkin varsa parolayı sıfırlayan, iki adımlı girişi kapatan ve kilitleri kaldıran komutlar var: [Kurulum, Panele yeniden girme](KURULUM.md#12-panele-yeniden-girme). Komutlar parolayı komut satırında yazdırmaz.

## Hassas işlemler

Hesabını oturum açarken parola (ve açıksa ikinci adım) ile doğruladığın için panel işlem sırasında ikinci bir kez parola sormaz. Açık bir oturum yeterlidir. Her yönetici işlemi denetim günlüğüne yazılır.

## Panelin yetkisi: panele giren root'tur

Panel bir sunucu yönetim aracıdır. **Panele oturum açabilen biri sunucuda root'un yapabildiği her şeyi yapabilir**: root olarak terminal açar, her dosyayı okur ve değiştirir, servisleri ve kapsayıcıları yönetir, kullanıcı ekler. Panelde kısıtlı kullanıcı ya da salt okunur oturum yoktur. Panel hesabınızı root parolası gibi koruyun.

### Nasıl çalışır

Panel iki parçadır:

| Parça | Hesap | Ne yapar |
| --- | --- | --- |
| `atc-panel` | `atc-panel` (yetkisiz) | İnternetten gelen istekleri karşılar. Dosya sisteminde yalnız `/var/lib/atc-server`'a yazabilir, ev klasörlerini göremez, `sudo` ile yetki alamaz. |
| `atc-agent` | `root` | Sunucudaki işlemleri yapar. Ağdan erişilemez; yalnız `/run/atc-server/agent.sock` soketini dinler ve bu sokete yalnız root ile `atc-panel` grubu bağlanabilir. |

Ajan her isteğin biçimini denetler, bazı işlemleri de hiç yapmaz (sistemin temel klasörlerini silmek gibi). Bu denetimler yanlışlıkla verilen zararı önler, kötü niyetli birini durdurmaz: terminal zaten root kabuğu açar.

### Bu ayrım neyi korur, neyi korumaz

- **Korur:** web tarafındaki bir hatanın doğrudan root dosyalarına yazması ya da sunucudaki başka bir hesabın ajana bağlanması engellenir.
- **Korumaz:** `atc-panel` hesabında kod çalıştırabilen biri ajana da istek gönderebilir. Yani panelin ele geçirilmesi sunucunun ele geçirilmesidir. Panel oturumunun ya da parolasının çalınması için de aynısı geçerlidir.
- `/etc/atc-server/` klasörünü ve panelin veritabanını birlikte okuyabilen biri, panelde saklanan bütün gizli değerleri çözebilir. Yedek arşivleri ikisini de içerir; yedek deposunun parolasını buna göre saklayın.

### API anahtarları

API anahtarı panelin oturumu değildir: terminale, dosyalara ve güvenlik ayarlarına ulaşamaz, yalnız verdiğiniz bölümlerde ve [listede yazan işlemleri](api.md#izinler) yapar. Sunucuyu bir betiğe açmanız gerekiyorsa panel parolası yerine dar izinli bir anahtar kullanın.

### Ne yapmalısınız

- Paneli HTTPS ile açın ve [iki adımlı doğrulamayı](#giriş) etkinleştirin.
- Panel hesabını root yetkisi vermeyeceğiniz kimseyle paylaşmayın.
- Paneli herkesin görmesi gerekmiyorsa yalnız [VPN'den](vpn.md) erişilir yapın.
- Yapılanları [denetim günlüğünden](#denetim-günlüğü) izleyin. Root yetkisi olan biri bu kaydı sunucuda değiştirebilir; kayıt, kötü niyetli bir root'a karşı kanıt değildir.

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

- Panel düz http ile çalışıyor (yukarıda **Düz http ile çalışan panel**); **Siteler › Panel adresi** sekmesinde düzeltilir.
- Güvenlik duvarı kapalı ya da kurulu değil.
- Docker portları güvenlik duvarını atlıyor (kapsayıcı portları tüm adreslere açık; Docker bunları kurallardan önce geçirir). Panelin kurduğu yığınlarda adres yazılmamış port (`8080:80`) kendiliğinden yalnız `127.0.0.1` üzerinde açılır; bulgu, `0.0.0.0:8080:80` gibi bilerek her adrese açılan ya da panel dışından başlatılan kapsayıcılar içindir. Kapatmak için compose dosyasında portun başına `127.0.0.1:` yazın ve yığını yeniden dağıtın.
- Docker'ın açık portları okunamadı (Docker yanıt vermiyor): dışarı açık kapsayıcı olup olmadığı bilinmiyor; bulgu, Docker yeniden yanıt verince kendiliğinden kalkar.
- Yalnız VPN'den açılan portların koruması eksik (kural etkin değil ya da güvenlik duvarı kapalı; portlar **Sunucu › VPN** sekmesinde yazar).
- Yalnız VPN'den açılan portların koruması denetlenemedi (güvenlik duvarının ya da Docker'ın çalışan kuralları okunamadı).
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

## Siteler

- **Noktayla başlayan dosyalar yayınlanmaz.** Statik sitelerde ve statik uygulamalarda adı noktayla başlayan her dosya ve klasör (`.env`, `.env.production`, `.npmrc`, `.git`, `.htpasswd`…) hangi derinlikte olursa olsun 404 döner. Tek istisna en üstteki `.well-known` klasörüdür (sertifika doğrulaması, `security.txt`, uygulama bağlantıları); onun altında da noktalı adlar gizlidir.
- **Bir site panelin kendi portuna yönlendirilemez.** Hedefi bu sunucunun yerel adreslerinden biri ile panelin portu olan site, yol ve kapsayıcı yönlendirmeleri kaydedilmez (`127.0.0.1`, `localhost`, sunucunun kendi adresleri ve bunların `127.1`, `0x7f.0.0.1` gibi yazımları dahil). Yoksa panelin giriş sayfası o sitenin adıyla herkese açılır, panelin "Yalnız VPN" kısıtı aşılırdı.
- **Okunamayan site kuralı siteyi kapatır.** Bir sitenin kayıtlı erişim kuralları (parola, adres kısıtı, yönlendirmeler) okunamıyorsa site korumasız açılmaz: 503 döner, **Siteler** listesi ve sitenin sayfası bunu yazar. Kuralları yeniden kaydetmek siteyi açar.

### Site parolası

Bir sitenin **Erişim ve yönlendirme** sekmesinde verilen parola tarayıcının kendi kullanıcı adı ve parola penceresiyle (HTTP Basic) sorulur. Parola argon2id özeti olarak saklanır ve **panel tarafından denetlenir**: Caddy siteden bir şey sunmadan önce panele sorar.

- Aynı anda tek parola özeti hesaplanır; 8 istek en çok 5 saniye sırada bekler, fazlası 503 ve `Retry-After` alır. Doğru parolayı göndermiş bir tarayıcının sonraki istekleri yeniden hesap gerektirmez.
- Bir adres bir sitede 15 dakikada 10 yanlış parola gönderirse o sitede 15 dakika hiç bakılmadan reddedilir (429); doğru parola kilidi kaldırmaz, süre dolunca açılır. IPv6'da adres yerine /64 ağı sayılır (giriş, API anahtarı ve kurulum anahtarı sınırlarında da); aynı anda gelen aynı yanlış parola tek deneme sayılır.
- Bir siteye 15 dakikada gelen yanlış parola sayısı **Bildirimler › Kurallar**'daki hatalı giriş eşiğine ulaşırsa "Site parolası denemeleri" bildirimi gönderilir; en çok deneyen adresleri yazar.
- Parola korumalı siteler **panel çalışmıyorken açılmaz** (502): parola sorulamadığı için içerik de sunulmaz. Panelin güncellenmesi sırasında birkaç saniye böyledir.
- Panel kaldırılırken siteler bırakılırsa parolalar korunur: kaldırma betiği Caddy'nin yapılandırmasını, parolaları Caddy'nin kendisi denetleyecek biçimde çevirir. Panelin tuttuğu sınırlar (sıra, kilit, bildirim) panelle birlikte gider.

## Ön vekil

Ziyaretçiler Cloudflare ya da bir yük dengeleyici üzerinden geliyorsa **Siteler › Ön vekil** sekmesinde bunu belirtin. Böylece siteler, izin listeleri ve panelin giriş sınırları vekilin değil ziyaretçinin adresini görür. Güvenilen bir vekilin bildirdiği adres sorgusuz kabul edilir; bu yüzden yalnız gerçekten önünüzde duran vekile güvenin.

### Cloudflare

**Cloudflare'e güven** üç seçeneklidir:

| Seçenek | Ne yapar |
| --- | --- |
| Otomatik (varsayılan) | Panelin ve sitelerin alan adları yarım saatte bir ve her site değişikliğinde çözülür. Biri Cloudflare'in adresine çıkıyorsa Cloudflare'e güvenilir; hiçbiri çıkmıyorsa güvenilmez. |
| Her zaman | Cloudflare'in yayımladığı adreslere her durumda güvenilir. |
| Hiçbir zaman | Cloudflare'in bildirdiği adrese güvenilmez; siteler Cloudflare arkasındaysa bütün ziyaretçiler Cloudflare'in adresiyle görünür. |

- Cloudflare'in adres listesi haftada bir yenilenir.
- Önceki sürümlerde Cloudflare'e her kurulumda güvenilirdi. Güncellemeden sonra seçenek **Otomatik** olur; kullanılmakta olan bir sunucu, alan adları ilk kez çözülene kadar eskisi gibi güvenmeye devam eder. Ad sunucuları yanıt vermezse durum değişmez: bilinmeyen bir şey yüzünden güven ne verilir ne alınır.
- Sunucu Cloudflare arkasında değilken güvenilmemesinin nedeni: Cloudflare üzerinden istek gönderebilen herkes (kendi Cloudflare hesabı ya da Workers ile) sunucunuza Cloudflare'in adresinden ulaşır ve ziyaretçi adresini istediği gibi yazabilir.

**Cloudflare arkasındaki sunucuda da aynı açık vardır**: Cloudflare'in adresinden gelen istek sizin hesabınızdan mı geldi, başkasının hesabından mı, adresten anlaşılmaz. Sekme bu durumda "Cloudflare'in bildirdiği adres doğrulanmıyor" uyarısını gösterir. Kapatmak için:

1. Cloudflare'de SSL/TLS kipini **Full (strict)** yapın ve **Authenticated Origin Pulls**'u açın.
2. **Cloudflare istemci sertifikası › Zorunlu kıl…** ile yetkili sertifikasını (PEM) yapıştırın: Cloudflare'in Authenticated Origin Pulls belgesindeki yetkili ya da Cloudflare'e kendi istemci sertifikanızı yüklediyseniz onu imzalayan yetkili.

Bundan sonra Cloudflare'in adreslerinden gelen ve o yetkilinin imzaladığı sertifikayı göstermeyen bağlantılar TLS kurulurken reddedilir, aynı adreslerden gelen düz HTTP istekleri HTTPS'e yönlendirilir (bu yüzden **Flexible** kipi çalışmaz). Başka adreslerden gelen bağlantılar etkilenmez. Cloudflare'in ortak yetkilisi bütün Cloudflare müşterileri için aynıdır: yalnız sizin hesabınızı kabul etmek için Cloudflare'e kendi istemci sertifikanızı yükleyin ve burada onu imzalayan yetkiliyi verin. Yetkilinin süresi dolarsa sertifika istenmez ve sekme bunu yazar.

### Diğer vekiller ve okunan başlık

- **Diğer vekiller**: her satıra bir adres ya da ağ (`203.0.113.7`, `10.0.0.0/24`). Yalnız kendi yönettiğiniz vekilleri yazın; bu adreslerden gelen istekler ziyaretçinin adresini kendileri bildirir. `/8`'den geniş ağ kabul edilmez. Boşsa hiçbirine güvenilmez.
- **Yalnız `X-Forwarded-For` okunur**: başlık sondan başa doğru okunur, güvenilen vekiller atlanır. `CF-Connecting-IP` kullanılmaz; çünkü Cloudflare olmayan bir vekil bu başlığı ziyaretçiden geldiği gibi geçirebilir ve herkes adresini sahteleyebilirdi.
- Siteye ve panele zincir değil, yalnız ziyaretçinin adresi gider. Panele giden istekte Caddy, `APP_KEY`'den türetilen bir imzayı `x-atc-proxy` başlığında gönderir; bu imza yoksa `X-Forwarded-For` yok sayılır ve bağlantının kendi adresi kullanılır.
- VPN kısıtı her zaman bağlantının kendi adresine bakar ([VPN](vpn.md)).
- `/api/health` adresinin ayrıntılı yanıtı (`?deep=1`, `?usage=1`) yalnız sunucunun kendisinden ve panelin kendi portundan sorulduğunda verilir; bir vekilin "ziyaretçi 127.0.0.1" demesi yetmez.

## İstek sınırları

Panel, kim olduğu belli olmayan isteklere bellek ve zaman ayırmaz:

| İstek | Gövde sınırı | Gövdenin gelmesi için süre |
| --- | --- | --- |
| Giriş, ikinci adım, kurulum ve tema formları (oturum açılmadan okunanlar) | 64 KB | 30 saniye |
| Öteki formlar ve API çağrıları | 1 MB | 120 saniye |
| Dağıtım webhook'u | 2 MB; aynı anda en çok 8 gövde bellekte tutulur | 30 saniye |
| Yüklemeler (dosya, arşiv, veritabanı dökümü) | Kendi sınırları; gövde diske akar | Toplam süre yok; 120 saniye boyunca hiç bayt gelmezse kesilir |

- Sınırı aşan gövde 413, süresinde gelmeyen gövde 408 alır ve bağlantı kapanır. İstek başlıkları için süre 20 saniyedir.
- Dağıtım webhook'unda kilit ve kimlik gövde okunmadan önce denetlenir; kilitliyken ya da sıra doluyken 429 ve `Retry-After` döner.
- Aynı anda en çok 2048 bağlantı açık olabilir.
- Yüklenen dağıtım arşivleri yalnız root'un yazabildiği bir klasörde bekler ve oradan açılır; uygulamanın yazabildiği bir klasörden root yetkisiyle hiçbir şey okunmaz.
