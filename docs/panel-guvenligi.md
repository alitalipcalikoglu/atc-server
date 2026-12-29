# Panelin güvenliği

Panelin kendisini nasıl koruduğunu ve bu korumanın sınırlarını anlatır. Sunucunun güvenlik duvarı, SSH ve kullanıcıları: [Güvenlik](guvenlik.md). Parola, iki adımlı doğrulama ve oturum ayarları: [Ayarlar](ayarlar.md#giriş-güvenliği).

## Panelin yetkisi: panele giren root'tur

Panel bir sunucu yönetim aracıdır. **Panele yönetici olarak girebilen biri sunucuda root'un yapabildiği her şeyi yapabilir**: root olarak terminal açar, her dosyayı okur ve değiştirir, servisleri ve kapsayıcıları yönetir, kullanıcı ekler. Yönetici hesabınızı root parolası gibi koruyun. Yalnız durumları görmesi gereken kişiye [salt okunur hesap](ayarlar.md#kullanıcılar) verin; o hesap hiçbir şeyi değiştiremez.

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

### Barındırılan uygulamalar birbirinden nasıl ayrılır

Her uygulamanın kendi yetkisiz hesabı vardır; öteki uygulamaların dosyalarını okuyamaz. Ağda ise ayrılmazlar: sunucuda çalışan her program, sunucunun yalnız kendisine açık portlarına (`127.0.0.1`) ve kapsayıcıların iç adreslerine bağlanabilir. Bu yol Caddy'den geçmediği için sitenin parola ya da VPN koşulu orada geçerli değildir. Panelin kurduğu veritabanları ve mağaza uygulamalarının önbellekleri bu yüzden parola ister. Kendi yığınlarınızda da her servise parola verin.

### Sürümün derlenmesi

Yayınlanan sürüm GitHub'da derlenir ve derlenmiş olarak iner; SHA-256 özeti tutmayan paket kurulmaz. Sunucuda derlemek isterseniz kurulum komutuna `ATC_BUILD=1` ekleyin (`… | sudo ATC_BUILD=1 bash`). Sunucuda yapılan derleme ve paketlerin kurulumu, hiçbir dosyanın sahibi olmayan `atc-build` hesabıyla yapılır: panelin anahtarlarını, veritabanını ve sitelerinizi okuyamaz. Paketlerden yalnız C ile yazılmış parçası olan ikisi (`argon2`, `node-pty`) kurulurken kendi betiğini çalıştırabilir.

### API anahtarları

API anahtarı panelin oturumu değildir: terminale, dosyalara ve güvenlik ayarlarına ulaşamaz, yalnız verdiğiniz bölümlerde ve [listede yazan işlemleri](api.md#i̇zinler) yapar. Sunucuyu bir betiğe açmanız gerekiyorsa panel parolası yerine dar izinli bir anahtar kullanın.

### Ne yapmalısınız

- Paneli HTTPS ile açın ve [iki adımlı doğrulamayı](#giriş) etkinleştirin.
- Panel hesabını root yetkisi vermeyeceğiniz kimseyle paylaşmayın.
- Paneli herkesin görmesi gerekmiyorsa yalnız [VPN'den](vpn.md) erişilir yapın.
- Yapılanları [denetim günlüğünden](ayarlar.md#denetim-günlüğü) izleyin. Root yetkisi olan biri bu kaydı sunucuda değiştirebilir; kayıt, kötü niyetli bir root'a karşı kanıt değildir.

## Giriş

- Giriş kullanıcı adı ve parolayla yapılır. Parola en az 12 karakter olmalı, kullanıcı adını içermemeli ve çok yaygın bir parola olmamalı. Parolalar argon2id ile özetlenip saklanır.
- İsteyen hesap [geçiş anahtarıyla](ayarlar.md#geçiş-anahtarları) da girer. Panel anahtarın yalnız herkese açık yarısını saklar; cihazın kilidinin açılması her girişte şarttır. Anahtar panelin alan adına bağlıdır, bu yüzden sahte bir giriş sayfasında işe yaramaz.
- Oturum çerezi `HttpOnly` ve `SameSite=Lax`'tır. HTTPS'te `Secure` bayrağı taşır ve adı `__Host-` önekiyle verilir: tarayıcı onu yalnız panelin kendi adresine ve yalnız HTTPS üzerinden gönderir; başka bir alt alan adı ya da düz http sayfası onu yazamaz. Bu özellik gelmeden önce açılmış oturumlar eski adla bir kez kabul edilir ve yeni ada taşınır.
- Oturum açılarak görülen sayfalar tarayıcıda ve aradaki vekillerde saklanmaz (`Cache-Control: no-store`). Panel arama motorlarına kapalıdır (`robots.txt` ve `X-Robots-Tag: noindex`).
- Hesabı olmayan bir kullanıcı adıyla yapılan giriş denemelerinde yazılan ad saklanmaz (yanlış alana yazılmış bir parola kayıtta kalmasın diye); yerine sabit bir işaret yazılır.
- Panele yazan istekler (form gönderimleri dahil) yalnız panelin kendi adresinden kabul edilir; başka bir siteden gelen istek 403 alır.

## Hesaplar ve yetki

- Her hesabın bir rolü vardır: **yönetici** ya da **salt okunur** ([Ayarlar, Kullanıcılar](ayarlar.md#kullanıcılar)). Yönetici paneldeki her şeyi, dolayısıyla sunucuda root yetkisiyle her şeyi yapabilir.
- Salt okunur hesap yalnız kendisine açık yazılmış sayfa, sekme ve işlemlere ulaşır; geri kalan her şey sunucuda reddedilir (403). Düğmelerin gizlenmesi yalnız kolaylıktır, denetim değildir.
- Rol her istekte veritabanından okunur; değiştiği anda geçerlidir ve hesabın açık oturumları kapanır.
- Davet bağlantısının anahtarı adresin `#` işaretinden sonraki kısmındadır: tarayıcı bu kısmı sunucuya göndermez, bu yüzden erişim günlüklerine düşmez. Panel anahtarın yalnız özetini saklar.

## Kilitler

Yanlış parola denemeleri iki ayrı kilit kurar; ikisi de panelin belleğinde durur ve panel yeniden başlayınca kalkar.

| Kilit | Kural |
| --- | --- |
| Adres kilidi | Bir adresten 15 dakikada 10 hatalı deneme: adres 15 dakika kilitlenir. Herkese işler. |
| Hesap kilidi | Bir kullanıcı adına 15 dakikada 5 hatalı deneme: hesap 15 dakika kilitlenir. |

**Hesap kilidinin bir istisnası var**: o hesapla daha önce doğru parola girilmiş bir adresten gelen denemelere hesap kilidi işlemez. Böylece kullanıcı adını bilen biri, yönetici hesabını yanlış parolayla kilitleyip yöneticiyi dışarıda bırakamaz. Doğru girişlerin hatırlandığı süre, giriş denemelerinin saklandığı süredir (**Ayarlar › Bakım**, varsayılan 30 gün). Adres kilidi her zaman işler.

Aynı anda doğrulanan parola sayısı sınırlıdır; sıra uzarsa panel 503 döner ve bu yanlış deneme sayılmaz.

Oturumsuz isteklerin (yanlış parola, yanlış kod, yanlış kurulum anahtarı, bir sitenin yanlış parolası) denetim günlüğüne yazdığı satırlar sınırlıdır: bir adres 15 dakikada en çok 20 satır yazar, fazlası sayılır ve süre bitince "şu kadar deneme daha" diye tek satır olur. Kilitli bir adresten ya da kilitli bir hesaba gelen denemeler hiç bakılmadan reddedilir; onlar da yalnız sayılır. Böylece durmadan deneyen bir bot günlüğü ve diski dolduramaz.

Panele giremiyorsanız ama sunucuda root yetkiniz varsa parolayı sıfırlayan, iki adımlı girişi kapatan ve kilitleri kaldıran komutlar var: [Kurulum, Panele yeniden girme](KURULUM.md#12-panele-yeniden-girme). Komutlar parolayı komut satırında yazdırmaz.

## Hassas işlemler

Hesabınızı oturum açarken parola (ve açıksa ikinci adım) ile doğruladığınız için panel işlem sırasında ikinci bir kez parola sormaz. Açık bir oturum yeterlidir. Her yönetici işlemi denetim günlüğüne yazılır.

## Düz http ile çalışan panel

Alan adı verilmeden kurulan panel `http://<sunucu-ip>` adresinden açılır. Bu kipte parola ve oturum çerezi ağ üzerinden şifrelenmeden gider; aradaki herkes okuyabilir. Ayrıca tarayıcılar çerezleri porta göre ayırmaz: panelin oturum çerezi aynı adresin **bütün portlarına** gönderilir. Sunucuda barındırılan bir uygulamayı `http://<sunucu-ip>:PORT` adresinden açarsanız o uygulama panel oturumunuzun çerezini görür.

Panel bu yüzden düz http kipinde şunları yapar:

- **Oturum açıldığı adrese bağlıdır.** Çerez başka bir adresten sunulursa kabul edilmez (IPv4'te aynı adres, IPv6'da aynı /64 ağı aranır). Adresi değişen bir bağlantıda (telefon, taşınabilir bilgisayar) yeniden giriş istenir; giriş sayfası nedenini yazar. Oturum silinmez: eski adresinize dönerseniz açık kalır. Panelin adı hem IPv4 hem IPv6 adresine çıkıyorsa tarayıcı ikisi arasında gidip gelebilir: ikisinden de birer kez giriş yaptığınızda oturum her iki adreste geçerli olur.
- **Güvenlik › Genel bakış**'ta yüksek önemde "Panel düz http ile çalışıyor" bulgusu görünür; ana sayfadaki uyarı sayısına da girer.

Adrese bağlama, çerezi ele geçiren bir uygulamanın onu sunucunun içinden kullanmasını engeller; ağı dinleyen birini durdurmaz. Kalıcı çözüm HTTPS'tir:

- **Alan adı verin** (**Siteler › Panel adresi**): Caddy sertifikayı kendisi alır ve yeniler.
- **Alan adı olmadan HTTPS'i açın**: aynı sekmede alan adını boş bırakıp **Otomatik HTTPS**'i açın. Panel `https://<sunucu-ip>` adresine taşınır; düz http ile gelen her istek oraya yönlendirilir.

## Gizli değerler

- Yedek deposu parolaları, Git ve imaj deposu hesapları, uzak disk bilgileri, bildirim kanalı token'ları, mağaza uygulamalarının cevapları, VPN sunucu anahtarı gibi gizli değerler veritabanında `APP_KEY` ile şifreli durur. Panel parolaları argon2id özeti, API anahtarları SHA-256 özeti olarak saklanır; geri çevrilemez. `APP_KEY` panelin yapılandırmasında (`/etc/atc-server/`) bulunur.
- Gizli alanlar arayüzde yazma amaçlıdır: değer gösterilmez, yalnız "Ayarlı · Değiştir" ya da "Ayarlı değil" görünür.
- Gizli değerler günlüklere ve denetim kaydına yazılmaz. Cihaz ve API anahtarı gibi bir kez gösterilenler sunucuda düz hâliyle saklanmaz.
- Anahtarı değiştirmek için sunucuda `sudo atc recover new-key` komutu kullanılır; her gizli değeri yeni anahtarla yeniden şifreler.

## İstek sınırları

Panel, kim olduğu belli olmayan isteklere bellek ve zaman ayırmaz:

| İstek | Gövde sınırı | Gövdenin gelmesi için süre |
| --- | --- | --- |
| Giriş, ikinci adım, kurulum, davet ve tema formları (oturum açılmadan okunanlar) | 64 KB | 30 saniye |
| API çağrıları (`/api/v1`) | 64 KB | 120 saniye |
| Öteki formlar | 1 MB | 120 saniye |
| Dağıtım webhook'u | 2 MB; aynı anda en çok 8 gövde bellekte tutulur | 30 saniye |
| Yüklemeler (dosya, arşiv, veritabanı dökümü) | Kendi sınırları; gövde diske akar | Toplam süre yok; 120 saniye boyunca hiç bayt gelmezse kesilir |

- Sınırı aşan gövde 413, süresinde gelmeyen gövde 408 alır ve bağlantı kapanır. İstek başlıkları için süre 20 saniyedir.
- Dağıtım webhook'unda kilit ve kimlik gövde okunmadan önce denetlenir; kilitliyken ya da sıra doluyken 429 ve `Retry-After` döner.
- Aynı anda en çok 2048 bağlantı açık olabilir.
- Yüklenen dağıtım arşivleri yalnız root'un yazabildiği bir klasörde bekler ve oradan açılır; uygulamanın yazabildiği bir klasörden root yetkisiyle hiçbir şey okunmaz.
