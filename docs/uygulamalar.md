# Uygulamalar

**Uygulamalar** sayfası kendi kodunuzu çalıştırır: Node ya da PHP ile yazılmış uygulamalar, kendi komutuyla başlayan programlar ve derlenen siteler. WordPress ya da n8n gibi hazır uygulamalar için [Uygulama mağazası](magaza.md), kapsayıcılar, Python ve Go projeleri ve Dockerfile'ı olan depolar için [Docker](docker.md) sayfasına bakın.

## Uygulamalar

Listede bir uygulamaya basınca kendi sayfası açılır. Dosyaların nereden geldiği, nasıl başlatıldığı ve sınırları **Ayarlar** sekmesinde, dağıtımlar **Dağıtım** sekmesindedir.

### Kaynak

Dosyalar bağlı bir Git hesabından, bir Git adresinden ya da yüklediğiniz bir arşivden gelir.

### Kök klasör

Uygulama deponun bir alt klasöründeyse (ör. `apps/web`) Uygulama › Ayarlar › "Kök klasör" alanına yazın. Dağıtım adımları, kalıcı yollar ve başlatma o klasörde çalışır. Depo bir npm, pnpm, Yarn ya da Bun çalışma alanıysa (workspace) paketler deponun tepesinden kurulur.

### Alt modüller ve Git LFS

- Alt modüller (submodule) her dağıtımda indirilir. SSH adresiyle yazılmış herkese açık olanlar https ile okunur.
- Aynı hesaptaki **özel** alt modüller için "Özel alt modülleri de indir" anahtarını açın. Kapalı gelir: depoya yazabilen biri, hesabın okuyabildiği başka bir depoyu alt modül olarak ekleyip içeriğini görebilir.
- Git LFS'teki dosyalar deponun kendi sunucusundan indirilir. `git-lfs` yoksa ilk gerektiğinde kurulur. Dosyalar yerine yazıldıktan sonra sürüm klasöründeki `.git/lfs/objects` silinir; her sürümde büyük dosyaların tek kopyası durur.
- Biri indirilemezse dağıtım sürer; günlükte `!!` ile başlayan satır nedenini söyler.

### Dağıtım adımları

Bir adım tek komuttur ve doğrudan çalıştırılır. İçinde `&&`, `|`, `>`, `$DEGISKEN` ya da başta `AD=değer` geçen adım kabukta (`bash`) çalışır; `npm run build && npm run seed` ikisini de sırayla çalıştırır.

### Başlatma biçimi

| Seçenek | Ne yapar |
| --- | --- |
| Kendiliğinden bulunsun | Sırayla ecosystem dosyasına, `start` betiğine, çatının ürettiği sunucuya ve `dist`, `build`, `out` gibi klasörlere bakar |
| Bir dosya | Yazdığınız JavaScript dosyasını Node ile başlatır |
| Bir komut | Komutu kabukta, uygulamanın hesabıyla çalıştırır (ör. `python3 app.py`); uygulama `PORT` değişkenindeki bağlantı noktasını dinlemelidir |
| Klasörü statik site olarak yayınla | Derleme çıktısını küçük bir dosya sunucusuyla yayınlar |

### PHP uygulamaları

"Çalışma ortamı" alanında **PHP** seçin. "Depoyu incele" düğmesi `composer.json` ya da `index.php` bulursa bunu, PHP sürümünü ve yayınlanacak klasörü kendisi doldurur.

- **Yayınlanacak klasör** `index.php` dosyasının bulunduğu klasördür: Laravel ve Symfony için `public`, WordPress için boş. Yalnız bu klasör dışarıdan görünür.
- **Dağıtım** `composer install` ile başlar; `composer.json` yoksa bu adım atlanır. `package.json` varsa npm adımları da çalışır, derlenen CSS ve JavaScript dosyaları böyle oluşur.
- **Yalıtım:** Her uygulama kendi sunucu hesabıyla ve kendi PHP-FPM ile nginx süreçleriyle çalışır. Bir uygulama ötekinin dosyasını, oturumunu ve önbelleğini okuyamaz. İkisi de sunucuda ayrı bir hizmet olarak açılmaz; siteyi yine Caddy yayınlar.
- **Bellek:** Boşta duran uygulamada istek işleyen PHP süreci kalmaz, ilk istekte açılır. "İstek başına bellek" ile "Aynı anda işlenen istek" sayısının çarpımı, uygulamanın en çok ne kadar bellek isteyebileceğini gösterir.
- **Ortam değişkenleri** PHP koduna `getenv()` ve `$_SERVER` ile ulaşır. PHP hataları uygulamanın Günlükler sekmesine düşer, ziyaretçiye gösterilmez.
- **Adresler:** Klasörde karşılığı olmayan adres `index.php` dosyasına gider. Nokta ile başlayan dosyalar, `composer.json`, veritabanı dökümleri (`.sql`), günlükler ve yapılandırma dosyaları (`.yml`, `.ini`) dışarıya verilmez. PHP kodu yalnız `.php` uzantısıyla çalışır; `.PHP`, `.phtml`, `.phps` ve `.inc` dosyaları ne çalışır ne de gösterilir. `.htaccess` dosyaları okunmaz: oradaki yönlendirmeleri sitenin [yönlendirme ayarlarına](siteler.md) yazın.

#### WordPress

"Çalışma ortamı" alanında **WordPress (PHP)** seçin; ad, veritabanı ve yönetici bilgisi yeter. Panel son sürümü wordpress.org'dan indirir, sağlamasını denetler, istenirse yeni bir MariaDB veritabanı açar ve kurulum sihirbazını sizin yerinize tamamlar. Sihirbaz açık kalmaz: adresi ilk bulan kişi yönetici olamaz. Kurulum yarıda kalırsa oluşturulanlar geri alınır.

- Bitince **Siteler** sayfasından uygulama türünde bir site açın. Adres, ziyaretçinin kullandığı alan adıdır; alan adını sonradan değiştirmek WordPress'te ayar gerektirmez. Sabitlemek için `WORDPRESS_URL` değişkenini ekleyin.
- WordPress'in bütün dosyaları kalıcı yoldadır (`shared/wordpress`). Kendi güncellemeleri, temalar ve eklentiler dağıtımlardan etkilenmez.
- Veritabanı bilgisi Ortam değişkenleri sekmesindedir. Veritabanı parolasını yenilerseniz oradaki `WORDPRESS_DB_PASSWORD` değerini de değiştirin.
- Uygulamayı silmek veritabanını silmez; onu Veritabanları sayfasından silin.
- E-posta göndermesi için WordPress'e bir SMTP eklentisi kurun: sunucuda posta gönderen bir program yoktur.
- Uygulama mağazasındaki WordPress ise Docker'da çalışır. İkisi de olur; bu yol kapsayıcı kullanmaz, dosyalara Dosyalar sekmesinden ulaşılır.

#### Laravel ve Symfony

- Laravel deposunda "Depoyu incele" `APP_KEY` için doğru biçimde bir anahtar üretir, `APP_ENV` ve `APP_DEBUG` değerlerini canlı ortama göre yazar, `storage` klasörünü kalıcı yol yapar.
- Veritabanı değişikliklerini dağıtımda uygulamak için Dağıtım adımlarına `php artisan migrate --force` (Symfony'de `php bin/console doctrine:migrations:migrate --no-interaction`) ekleyin.
- Laravel'in zamanlayıcısı için Sunucu › Zamanlanmış görevler sayfasında bu uygulamaya her dakika çalışan `php artisan schedule:run` görevini ekleyin. Görev, uygulamanın PHP sürümü ve değişkenleriyle çalışır.

### Ortam değişkenleri

Uygulamanın ortam değişkenleri sekmesinde her satıra bir `ANAHTAR=değer` yazılır; `#` ile başlayan satırlar yorumdur. Değerler sunucuda şifreli saklanır ve kurulum, derleme ve çalışan süreç aynı değerleri görür.

- `PORT` panel tarafından verilir ve buraya yazılamaz; uygulama bu portu dinlemelidir.
- `NODE_ENV` çalışma modundan gelir, o da buraya yazılamaz.
- Derlemeye giren değerler (ör. `VITE_…`, `NEXT_PUBLIC_…`) ancak bir sonraki dağıtımda değişir.

- **Silinen değişken** bir sonraki "Şimdi yeniden başlat" ile gider: panel, sürümün içine yazdığı `.env` dosyasını da yeniler. Sizin yazdığınız `.env` dosyasına dokunulmaz.

### Kalıcı yollar

Her dağıtım yeni bir sürüm klasörü açar. Uygulamanın sürüm klasörüne yazdığı dosyalar (yüklemeler, SQLite veritabanı) yeni sürümde yoktur; eski sürümler silinirken de onlarla birlikte gider. Dağıtımlar arasında kalması gereken her klasör ya da dosya kalıcı yol yapılır: `shared/` altında durur ve her sürüme bağlantı olarak eklenir.

- **Uygulama o yola henüz yazmadıysa** yolu Uygulama › Ayarlar › "Kalıcı yollar" alanına yazın; sonraki dağıtımda bağlanır. Depoda o klasör varsa içeriği ilk kopya olur, yoksa boş klasör açılır. `.db`, `.sqlite` ve `.sqlite3` dosyalarını uygulama ilk açılışta kendisi oluşturur.
- **Çalışan sürümde o yolda dosya varsa** ad yazmak yetmez, dosyaların taşınması gerekir. Ayarlar böyle bir yolu kaydetmez ve "Kalıcı yap…" düğmesini gösterir; aynı düğme Genel bakış sekmesindeki "Bu dosyalar sonraki dağıtımda kaybolur" uyarısında da vardır. Düğme uygulamayı kısa süre durdurur, dosyaları `shared/` altına taşır, yerine bağlantı koyar, uygulamayı yeniden başlatır ve yolu listeye ekler.
- Kalıcı bir yolun dosyaları hâlâ çalışan sürümün içindeyse yeni dağıtım `shared` adımında durur ve hangi yol olduğunu söyler. Hiçbir şey değişmez, çalışan sürüm çalışmaya devam eder. Yolu kalıcı yapıp yeniden dağıtın.
- **Hiçbir dosya silinmez.** Bir yolun hem sürümde hem `shared/` altında dolu bir kopyası varsa yol veren kopya `shared/.replaced/<sürüm>/<yol>` altına alınır ve dağıtım günlüğüne `!!` ile başlayan bir satır düşer. Önceki bir sürüme dönüldüğünde `shared/` altında yalnızca deponun boş klasör dosyaları (`.gitkeep`, `.gitignore`, `.keep`) varsa, dönülen sürümün tuttuğu dosyalar kalıcı kopya olur. Silinen eski bir sürüm kalıcı bir yolda hâlâ kendi dosyalarını tutuyorsa onlar da silinmeden önce aynı klasöre alınır.
- `shared/.replaced` kendiliğinden temizlenmez. Gerekeni yerine koyduktan sonra kalanı silebilirsiniz.
- Bir klasör kalıcıysa içindeki her şey onunla birlikte kalıcıdır; içindeki bir yolu ayrıca yazmanız gerekmez (yazarsanız kaydederken listeden çıkar).
- Kaydederken dosyayı yeni bir dosyayla değiştiren uygulamalar (JSON dosyasına yazan küçük veri kitaplıkları böyle çalışır) bağlantının yerine gerçek bir dosya koyar; panel bunu sonraki dağıtımda "dosyalar hâlâ çalışan sürümde" diye bildirir. Böyle uygulamalarda dosyayı değil, içinde durduğu klasörü kalıcı yapın.
- `.ssh`, `.replaced` ve `.before-deploy` adları `shared/` altında panele ayrılmıştır; kalıcı yol olarak kullanılamaz.

### Süreç ayarları

Örnek sayısı, çalışma kipi ve bellek sınırı uygulamanın nasıl başlatıldığına göre uygulanır:

| Başlatma | Örnek sayısı ve kip | Bellek sınırı |
| --- | --- | --- |
| Ayarlardaki başlatma dosyası, `node …` ile başlayan `start` betiği, çatının ürettiği sunucu | uygulanır | uygulanır |
| npm ile çalışan `start` betiği (`next start`, `tsx …`), kendi komutunuz | uygulanmaz; dağıtım günlüğü bunu söyler | uygulanır |
| Tek süreçli ecosystem dosyası | dosyada yazmıyorsa uygulanır | dosyada yazmıyorsa uygulanır |
| Birden çok süreçli ecosystem dosyası | dosyadaki geçerlidir | dosyada yazmayan süreçlere uygulanır |

Her uygulama işlemciden eşit pay alır ve en çok 2048 süreç (iş parçacıkları dahil) çalıştırabilir. Durmadan süreç açan ya da işlemciyi sonuna kadar kullanan bir uygulama böylece kendi sınırına takılır; öbür uygulamalar, siteler ve panel çalışmayı sürdürür. İşlemci boşken bir uygulama hepsini kullanabilir: pay yalnız sıkışıklıkta uygulanır.

Bellek, sürecin başlattığı alt süreçlerle birlikte ölçülür. Sınır iki kademelidir:

- Sınırı aşan süreç yarım dakika içinde yeniden başlatılır.
- Sınırın bir buçuk katında çekirdek uygulamanın bir sürecini hemen sonlandırır, pm2 uygulamayı yeniden başlatır ve panel size bildirir. Çok hızlı büyüyen bir uygulama böylece öbürlerinin belleğine dokunamaz.

Sınır yazmadığınız bir uygulama sunucu belleğinin en çok %80'ini kullanabilir. PHP uygulamasında sınır yazmadıysanız istek başına bellek ile aynı anda yanıtlanan istek sayısının çarpımı, artı 256 MB geçerlidir. Dağıtım sırasında eski ve yeni sürüm bir süre birlikte çalışır; ikisinin payı toplanır.

Ecosystem dosyasındaki her süreç kendi günlük dosyasına yazar (`logs/<süreç>.out.log`, `logs/<süreç>.err.log`).

### Çöken uygulama

Çöken süreç giderek uzayan aralıklarla yeniden başlatılır: ilk bekleme 100 ms'dir, her çöküşte uzar ve 15 saniyede durur; süreç 30 saniye ayakta kalınca bekleme sıfırlanır. Ecosystem dosyasında `exp_backoff_restart_delay`, `restart_delay`, `max_restarts` ya da `min_uptime` yazıyorsa dosyadaki geçerlidir; dağıtım günlüğü hangisinin uygulandığını söyler.

### Birden çok örnek

Örnek sayısı 1'den büyükse uygulamayı panelin küçük bir çalıştırıcısı yönetir; o da, bütün örnekler de uygulamanın kendi hesabıyla çalışır.

- Yeniden yüklemede örnekler sırayla değişir: yenisi hazır olmadan eskisi kapanmaz. Eski örneğe yanıtını bitirmesi için 5 saniye verilir.
- Kapanma anında açılan bir bağlantı nadiren sıfırlanabilir.
- 1.33.1 öncesinde başlatılmış çok örnekli uygulamalar bu düzene, panelden ilk yeniden başlatmada ya da dağıtımda geçer.

### Günlükler ve çekirdek dökümleri

- Uygulama günlükleri (`logs/*.log`), kapsayıcı günlükleri ve pm2'nin kendi günlüğü beş dakikada bir denetlenir. Sınırı (Ayarlar › Bakım) aşan dosyanın son bölümü kopya olarak saklanır ve dosya boşaltılır; diskte kopyaya yer yoksa kopya alınmadan boşaltılır.
- Barındırılan uygulamalar çekirdek dökümü bırakmaz (`LimitCORE=0`). Güncellemeden önce başlamış pm2, yeniden başlatılana kadar eski sınırla çalışır.
- Sunucu açılışında uygulamalar Docker ve veritabanı servislerinden sonra başlar.

### Uygulama klasörünün sahipliği

`/srv/apps/<uygulama>` klasörünün kendisi root'a aittir; uygulama içine yazabilir ama klasörün yapısını (`logs`, `releases`) değiştiremez. `logs` klasörüne yalnızca panel yazar. Kendi günlük dosyasını tutan bir uygulama bunun için `shared` klasörünü kullanmalıdır.

### Çıkış trafiği

Bir uygulama normalde internette ve ağınızda her yere bağlanabilir. Uygulamanın **Ayarlar** sekmesindeki **Çıkış trafiği** kartında **Yalnız yazdığım adreslere bağlansın** anahtarı bunu sınırlar; ele geçirilmiş bir uygulama verinizi başka bir sunucuya gönderemez. Aynı ayar Docker yığınlarında satırın menüsündeki **Ağ erişimi…** penceresinde, depodan kurulan uygulamalarda **Ayarlar** sekmesindedir.

- **Adresler**: her satıra bir ad (`api.example.com`), bir IP adresi ya da bir aralık (`10.0.0.0/8`). Sonuna `:443` eklenirse yalnız o port açılır. Joker ad (`*.example.com`) yazılamaz. IPv4 ve IPv6 birlikte sınırlanır.
- **Etkilenmeyenler**: ziyaretçilere verilen yanıtlar, ad çözümleme (DNS), bu sunucudaki veritabanları ve servisler, aynı yığının kapsayıcıları ve dağıtım adımları (`npm install` gibi). Uygulamanın kendi başlattığı komutlar ve zamanlanmış görevleri sınırın içindedir. Compose dosyasında kendi DNS sunucusunu (`dns:`) yazan bir kapsayıcı için o adresi listeye ekleyin.
- **Adresi değişen adlar**: sunucu adları düzenli olarak yeniden sorar ve bulduğu adresleri bir hafta açık tutar. Adresi her soruda değişen büyük servislerde ilk bağlantı reddedilebilir; böyle bir servisin adres aralığını yazın.
- **Aynı adresi paylaşan siteler**: sınır adrese bakar, ada değil. İzin verdiğiniz bir adla aynı IP adresini kullanan başka siteler de (bir CDN'in arkasındakiler gibi) açılmış olur.
- **Reddedilen bağlantılar**: son bir günde reddedilenler kartta yazar; tıklayınca listeye eklenir.
- **Kapsanmayanlar**: sunucunun kendi ağını ya da başka bir yığının ağını kullanan kapsayıcılar sınırlanamaz; kart bunların adını yazar. Yığın olmadan tek başına açılan kapsayıcıda bu ayar yoktur; onu yığın olarak açın.

Kurallar sunucu yeniden başlayınca uygulamalardan önce kurulur. Panel kaldırılırsa sınırlar da kalkar. İlk sınırda `nftables` paketi kurulur.

### Sunucudaki servisler

Her uygulamanın kendi sunucu hesabı vardır; klasörünü, süreçlerini ve geçici dosyalarını öbür uygulamalar göremez. **Ayarlar** sekmesindeki **Sunucudaki servisler** kartı da öbür uygulamaların ve veritabanlarının portlarını kapatır. Yeni eklenen uygulamada ve yığında **Yalnız seçtiğim servislere bağlansın** açık gelir; daha önce eklenmiş olanlar eskisi gibi her şeye ulaşır, sınırı siz açarsınız.

- **Kendiliğinden açık olanlar**: uygulamanın kendi portları, bu sunucudaki siteler (80 ve 443), ad çözümleme ve ortam değişkenlerinde adı geçen veritabanları ile `localhost:6379` gibi yazılmış portlar. Yığında, compose dosyası ya da `.env` bir veritabanının adını taşıyorsa kaydedince o veritabanı listeye eklenir.
- **Öbür servisler**: listeden seçin. Panelin tanımadığı bir programın portunu **Öbür portlar** alanına yazın. Son bir günde reddedilenler kartta yazar; tıklayınca eklenir.
- **Dağıtım adımları** da (`npm install` gibi) aynı sınırın içindedir.
- **Geçici dosyalar**: uygulama `TMPDIR` değişkeniyle kendi klasöründeki `tmp` klasörünü alır. On gün kullanılmayan dosya silinir. Bu değişkene bakmadan doğrudan `/tmp` klasörüne yazan bir programın dosyalarını öbür hesaplar okuyabilir.
- **Süreçler**: eski bir sürümden güncellediyseniz süreçler, **Sunucu › Güncellemeler** sayfasında pm2 yenilenince gizlenir. Sunucu bir LXC kapsayıcısıysa systemd bu ayarı kapatmış olabilir; o zaman yalnız dağıtım adımları için geçerlidir.
- **Kapsanmayanlar**: yığın olmadan açılan kapsayıcılar ve sunucuya elle kurulan programlar sınırlanmaz. Bunlar başkalarına ulaşabilir; sınırlı uygulamalar onlara yalnız izinle ulaşır. Yığınsız bir kapsayıcı listede ilk reddedilen denemeden sonra adıyla görünür. Bir veritabanı sınırlı bir yığına kendisi bağlanıyorsa (çoğaltma ya da `postgres_fdw`), o veritabanını yığının listesinde de seçin.

### Zamanlanmış komutlar

Uygulamanın klasöründe ve ortam değişkenleriyle belirli saatlerde çalışacak komutlar **Sunucu › Zamanlanmış görevler** sekmesinde açılır: [Uygulama görevleri](sunucu.md#uygulama-görevleri).

## Dağıtım

Dağıtım yeni bir sürüm klasörü hazırlar, uygulamayı o sürüme geçirir ve sağlıklı açılıp açılmadığına bakar. Bu bölüm neyin denetlendiğini, ne zaman önceki sürüme dönüldüğünü ve neyin geri alınamadığını anlatır.

### Sağlık denetimi

Süreç başladıktan sonra panel, uygulamanın kendi portuna (`127.0.0.1`) sağlık denetimi yolundan istek atar. İlk 5 saniyede saniyede beş kez, sonra süre dolana kadar saniyede bir dener.

- Uygulama yalnızca **sağlıklı sayılan yanıt kodlarından** biriyle yanıt verirse sağlıklıdır.
  - Ayar: Uygulama › Ayarlar › Sağlık denetimi › "Sağlıklı sayılan yanıt kodları".
  - Biçim: `200-399` ya da `200,204,301-302`.
- Yeni uygulamalarda varsayılan `200-399`'dur. 404, 403 ya da 500 dönen bir uygulama sağlıksız sayılır.
- Bu ayar gelmeden önce oluşturulmuş uygulamalar `200-499` ile başlar: o zaman 500'ün altındaki her yanıt sağlıklı sayılıyordu. Bu uygulamalar listede "Sağlık denetimi gevşek" etiketiyle görünür. Uygulamanın genel bakışı son dağıtımda dönen kodu yazar; kod uygunsa aralık tek tıkla `200-399` olur.
- Sağlık denetimi yolu boşsa denetim yapılmaz. O zaman yalnızca sürecin ayakta kaldığına bakılır.

### Kesintisiz dağıtım

Dağıtım, uygulamayı kendi portunda yeniden başlatır; uygulama açılana kadar gelen istekler bekler, 5 saniyeden uzun süren açılışta ziyaretçiler hata sayfası görür. Uygulama › Dağıtım sekmesindeki **"Kesintisiz dağıtım"** anahtarı bu boşluğu kaldırır. Uygulama başınadır ve kapalı gelir. Açıkken sıra şöyledir:

1. Yeni sürüm hazırlanır, geçici bir portta çalışan sürümün **yanında** açılır ve sağlık denetiminden geçirilir.
2. Denetim geçmezse yeni kopya kaldırılır ve dağıtım başarısız olur. Çalışan sürüme hiç dokunulmaz.
3. Geçerse web sunucusu ziyaretçileri yeni kopyaya yönlendirir. Yarım kalan isteklerin bitmesi için 5 saniye beklenir.
4. Uygulamanın asıl süreci kendi portunda yeni sürümle açılır ve aynı denetimden geçer. Geçmezse önceki sürüm geri açılır; o sırada ziyaretçiler yeni kopyadadır.
5. Ziyaretçiler uygulamanın kendi portuna döner, geçici kopya kaldırılır.

Hem yeni hem önceki sürüm uygulamanın kendi portunda açılamazsa dağıtım başarısız olur, ama ziyaretçiler denetimden geçmiş geçici kopyada kalır. Panel yarım dakikada bir uygulamanın kendi portuna bakar; yaklaşık yarım dakika arayla iki kez yanıt alınca ziyaretçileri oraya döndürür ve geçici kopyayı kaldırır. Panel yeniden başlasa da bu sürer. Uygulamayı yeniden başlatmak ya da yeni bir dağıtım da aynı denetimden geçer.

Aynı yol önceki bir sürüme dönerken de izlenir.

Bilinmesi gerekenler:

- Sağlık denetimi yolu yazılı olmalıdır. Yoksa dağıtım uygulamayı yerinde yeniden başlatır ve bunu günlüğe yazar.
- Uygulama `PORT` değişkenindeki portu dinlemelidir. Portu komutunda sabit yazan bir uygulamada geçici kopya açılamaz ve dağıtım başarısız olur; böyle bir uygulamada ayarı kapatın.
- Kısa bir süre **iki kopya birlikte çalışır**: bellek iki katına çıkar, ikisi de aynı veritabanına bağlanır. Aynı anda tek kopyası çalışabilen uygulamalarda (sohbet botu, kendi zamanlanmış işleri olan uygulama) açmayın.
- Yalnız VPN'den açılan bir uygulamanın geçici portu da kopya açılmadan önce aynı kuralla kapatılır. Kapatılamazsa (güvenlik duvarı kapalıysa) uygulama yerinde yeniden başlatılır. Port, geçici kopyanın süreci gerçekten kapanana kadar kapalı kalır; panel bu arada yeniden başlasa da değişmez.
- Geçici kopya kapatılamazsa ziyaretçiler yine uygulamanın kendi portundadır; panel kopyayı kapatmayı yarım dakikada bir yeniden dener.
- Birden çok süreç ya da zamanlanmış süreç başlatan uygulamalar (`ecosystem.config.cjs`) yerinde yeniden başlatılır.
- Veritabanını değiştiren adımlar yeni kopya açılmadan önce çalışır; o sırada eski sürüm hâlâ hizmet verir. Değişiklik eski sürümü bozmamalıdır (önce sütun ekleyin, eskisini sonraki dağıtımda kaldırın).
- Açık WebSocket bağlantıları geçişte kopabilir; istemci yeniden bağlanmalıdır.
- Uygulamaya site üzerinden değil doğrudan kendi portundan bağlananlar için boşluk sürer.

### Önceki sürüme dönüş

Dağıtım **geçişten önce** başarısız olursa (indirme, kurulum, derleme, migration) çalışan sürüme hiç dokunulmaz: uygulama yeniden başlamaz, durmuşsa durmuş kalır.

Yeni sürüm geçişten sonra başlamazsa, hemen çökerse ya da sağlık denetimini geçemezse panel `current` bağlantısını önceki sürüme çevirir ve onu başlatır.

- Geri dönülen sürüm de **aynı denetimlerden** geçer: süreç ayakta kalmalı ve sağlık denetimi geçmeli.
  - İkisi de geçerse dağıtımın sonucu "Geri alındı" olur.
  - Önceki sürüm de sağlıklı açılmazsa sonuç "Başarısız" olur ve hata ayrıntısında "the previous release did not come back healthy either" yazar. Bu durumda uygulama büyük olasılıkla yanıt vermiyordur; günlüğe bakın.
- Önceki sürüm, dağıtımdan önce çalıştığı ayarlarla ve **ortam değişkenleriyle** başlar. Sonradan kaydettiğiniz değişkenler silinmez; günlükte adları yazar ve bir sonraki dağıtımda ya da yeniden başlatmada kullanılırlar. Hatalı olan onlardan biriyse önce onu düzeltin.
- **Geri al…** ile eski bir sürüme kendiniz dönerseniz ortam değişkenleri bugünküler kalır, çünkü eskilerin içinde sonradan yenilenmiş bir parola olabilir.
- Uygulama dağıtımdan önce durmuşsa geri dönüşten sonra da durur.
- İlk dağıtım başarısız olursa dönülecek sürüm yoktur: çalışmayan süreç ve `current` bağlantısı kaldırılır.
- Başarısız bir dağıtımın klasörü silinir.

### Dağıtımı durdurmak

İş penceresindeki "Durdur" düğmesi dağıtımı keser. Geçişten önce durdurulursa çalışan sürüme dokunulmaz, sonra durdurulursa önceki sürüme dönülür. Sonuç "Durduruldu" olur ve bildirim gönderilmez.

### Panel ya da sunucu dağıtımın ortasında kapanırsa

Panel açılırken yarıda kalmış dağıtımları bulur ve yapılacak işi veritabanına yazar. Bu kayıt, iş gerçekten bitene kadar durur; panel bu sırada yeniden kapanırsa kaldığı yerden sürer.

- **Geçiş yapılmışsa** panel önceki sürüme döner. Bu dönüş de başlatma ve sağlık denetiminden geçer. Uygulama dağıtımdan önce durmuşsa durmuş kalır.
- **Kapanış geçişten önceyse** çalışan sürüm değişmemiştir. Panel yalnızca yarım hazırlanmış klasörü siler.
- **İlk dağıtım geçişten sonra kesildiyse** panel o sürümü başlatıp denetleyerek dağıtımı tamamlar.
- Ajan geç açılırsa panel bekler ve giderek seyrelen aralıklarla (en çok 5 dakika) yeniden dener.
- **Panel açıkken ajan yeniden başlarsa** ve dağıtım bu yüzden önceki sürüme dönemezse aynı kayıt o anda yazılır; ajan yanıt verince dönüş yapılır.
- Sürüm klasörü silinirken kayda değil diskteki `current` bağlantısına bakılır: bağlantının gösterdiği klasör silinmez, bağlantı okunamıyorsa hiçbir klasör silinmez.
- Sonuç bildirilir. Uygulama çalışır hale getirilemezse sayfasında kırmızı bir uyarı çıkar ve bir sonraki başarılı dağıtımda kalkar.
- Statik sitelerde geçiş dağıtımın son adımıdır: `current` neyi gösteriyorsa site odur. Geçiş adımı hata verirse bağlantı okunur: yeni sürümü gösteriyorsa dağıtım tamamlanmış sayılır; okunamıyorsa yeni klasör yerinde bırakılır.

### Veritabanı değişiklikleri (migration) geri alınmaz

Önceki sürüme dönmek yalnızca **dosyaları** geri getirir: kodu, derleme çıktısını ve `node_modules`'u.

- Yeni sürümün dağıtım adımlarında çalışan veritabanı değişiklikleri (örneğin `prisma migrate deploy`, `knex migrate:latest`) geri alınmaz. Paylaşılan klasörlerde (`shared/`) duran SQLite dosyaları da yeni şemada kalır.
- Eski sürüm, yeni şemayla çalışabiliyorsa sorunsuz açılır. Çalışamıyorsa geri dönüş de sağlık denetimini geçemez ve dağıtım "başarısız" olarak biter.
- Güvenli yol: migration'ları **geriye uyumlu** yazın. Önce yeni sütunu ya da tabloyu ekleyin, eskisini ancak hiçbir sürüm kullanmadığında sonraki bir dağıtımda kaldırın.
- Panel, veritabanını değiştiren adımları tanır (Prisma, Drizzle, Knex, Sequelize, TypeORM ve benzerleri; `package.json` betiklerinin içindekiler de). Geri alma penceresi o sürümden sonra veritabanını değiştiren dağıtımları gösterir.

#### Dağıtımdan önce yedek

Uygulama › Dağıtım sekmesindeki **"Dağıtımdan önce veritabanını yedekle"** anahtarı uygulama başınadır ve kapalı gelir. Açıkken, adımlar çalışmadan önce şunlar saklanır:

- Uygulamanın ortam değişkenlerinde adresi geçen panel veritabanları. Yedek, veritabanının kendi sayfasında görünür ve oradan geri yüklenir.
- `shared/` klasöründeki SQLite dosyaları (`.db`, `.db3`, `.sqlite`, `.sqlite3`, `.s3db`). Kopyalar `shared/.before-deploy/<sürüm>` klasörüne konur; son 5 kopya saklanır. Kopyalama SQLite'ın kendi yedekleme işleviyle yapılır, uygulama çalışırken de bütün bir kopya çıkar.

Şunlar bu yedeğe girmez:

- Başka bir sunucudaki ya da panelin yönetmediği bir veritabanı. Onu kendi aracıyla yedekleyin; isterseniz dağıtımın ilk adımı olarak.
- `shared/` dışındaki, altı klasörden derindeki ya da uzantısı listede olmayan SQLite dosyaları. Hangi dosyaların kopyalandığı dağıtımın günlüğünde yazar.

Yedek alınamazsa dağıtım hiçbir şeyi değiştirmeden durur. Panel veritabanını kendiliğinden geri yüklemez; bunu yapıp yapmamak sizin kararınızdır.

Dağıtımdan önce alınan veritabanı yedeklerinden veritabanı başına son 5 tanesi saklanır, daha eskileri panel kendisi siler. Dosya adları `deploy-` ile başlar. Kendi aldığınız ve yüklediğiniz yedeklere dokunulmaz.

### Derlemenin yeniden denenmesi

Başarısız derleme en çok üç kez çalışır, ama yalnızca yeniden denemenin sonucu değiştirebileceği durumda: çıktıda ağ hatası izi varsa (`ETIMEDOUT`, `ECONNRESET`, `EAI_AGAIN`, 5xx) ya da neden tanınmıyorsa. Tür hatası, sözdizimi hatası, eksik modül, eksik ortam değişkeni, kilit dosyası uyuşmazlığı, bellek ya da disk yetersizliğinde derleme bir kez çalışır.

### Paket yöneticisi önbelleği

Dağıtım derlenirken uygulamanın klasörü hesabın ev klasörüdür; npm, pnpm, yarn ve bun indirdikleri paketleri orada tutar (`.npm`, `.cache`, `.local/share/pnpm`, `.bun`, `.yarn`). Önbellek sonraki dağıtımları hızlandırır, ama eski paket sürümleri kendiliğinden silinmez ve yer uygulamanın disk sınırından düşer.

- Uygulama › Sürümler sekmesi önbelleğin boyutunu gösterir; **"Önbelleği temizle…"** onu siler. Sürümlere, uygulamanın dosyalarına ve ayarlarına dokunulmaz; uygulama yeniden başlatılmaz.
- Ayarlar › Bakım'daki **"Paket önbelleği sınırı"** (varsayılan 1024 MB) aşılınca gece bakımı o uygulamanın önbelleğini boşaltır. Dağıtımı süren uygulama bir sonraki geceye kalır.
- Temizlik uygulamanın kendi hesabıyla ve yalnızca bilinen önbellek klasörlerinde yapılır.

Temizlikten sonraki ilk dağıtım paketleri yeniden indirdiği için daha uzun sürer.

### Otomatik dağıtımı kurmak

**Dağıtım** sekmesindeki **Push gelince dağıt** anahtarı bir webhook adresi ve bir gizli değer üretir. Gizli değer yalnız bir kez gösterilir. Bağlı bir GitHub hesabının yetkisi yetiyorsa panel webhook'u depoya kendisi ekleyebilir; yoksa elle girin:

| Depo | Nereye |
| --- | --- |
| GitHub | Depo › Settings › Webhooks › Add webhook. Content type `application/json`, olay "Just the push event". |
| GitLab | Proje › Settings › Webhooks. Gizli değer "Secret token" alanına, tetikleyici Push events. |
| Gitea, Forgejo | Depo › Ayarlar › Webhook'lar › Gitea. Tetikleyici Push. |

Depo sunucusu panele dışarıdan ulaşabilmelidir. Dağıtım başlamıyorsa önce depodaki webhook sayfasında son gönderimin yanıtına bakın: 401 gizli değerin tutmadığını, zaman aşımı panele ulaşılamadığını gösterir.

### Otomatik dağıtım (push) kuyruğu

Depodan gelen her push önce veritabanındaki kuyruğa yazılır. Kayıt, başlattığı dağıtım bitene kadar kuyrukta kalır.

- Dağıtım sürerken aynı hedefe yeni bir push gelirse, dağıtım bitince **bir kez daha** dağıtım yapılır ve en yeni commit alınır. Yeni push, kendisinden önce commit'i okumuş olan çalışan dağıtıma katılmaz.
- Dağıtım sırasında panel kapanırsa kuyruktaki kayıt kalır ve panel açılınca dağıtım yeniden başlar.
- Kuyruk **en az bir kez** çalışır: kapanışa denk gelen bir dağıtım ikinci kez yapılabilir. Push dağıtımı her seferinde en yeni commit'i dağıttığı için tekrarı zararsızdır.
- Elle başlatılan dağıtımlar kuyruğa girmez. Kapanışta yarıda kalırlarsa "yarıda kaldı" olarak işaretlenir ve kendiliğinden yeniden başlamaz.
- Bir kanca dakikada en çok 30 dağıtım başlatır. Ping'ler, başka olaylar ve başka dallara yapılan gönderimler sayılmaz. Sınırı aşan gönderim kaybolmaz: kuyruğa yazılır ve sınır açılınca dağıtılır.
- Webhook çağrısının gövdesi en çok 2 MB olabilir ve 30 saniye içinde gelmelidir; aynı anda en çok 8 çağrının gövdesi bellekte tutulur. İmzası yanlış çağrılar yüzünden kilitlenen bir adres ve sırası dolu bir çağrı 429 ve `Retry-After` alır.
- Depo sunucularının çoğu ulaşamadığı ya da 429 aldığı bir çağrıyı yeniden göndermez. Bu yüzden panel saatte bir (kapalı kaldıysa açılınca) dalın son commit'ine kendisi bakar; son bakışından beri gelen ve hiç dağıtılmamış bir commit bulursa onu dağıtır. Başlangıç, otomatik dağıtımı açtığınız anda dalda duran commit'tir; o an depo sunucusu yanıt vermezse çalışan sürümün commit'idir, o da yoksa ilk bakışta görülen commit dağıtılır.

## Git hesapları

Uygulamalar › Git hesapları sekmesinden bir erişim anahtarıyla eklenir. Anahtar şifreli saklanır, uygulamalar onu göremez.

| Sunucu | Okumak için yeten izin | Webhook'u panelin kurması için |
| --- | --- | --- |
| GitHub | Metadata: read, Contents: read (klasik anahtarda `repo`) | Webhooks: read/write |
| GitLab | `read_api`, `read_repository` | `api` |
| Gitea, Forgejo, Codeberg | `user` ve `repository`: okuma | `repository`: yazma |

Kendi sunucunuzdaki GitLab ya da Gitea için sunucu adresini `https://` ile yazın. Sertifikası sunucunun tanıdığı bir kurumdan olmalıdır.

## Sürümler

Uygulamaların seçebildiği Node ve PHP sürümleri bu sekmede kurulur ve kaldırılır.

### Node sürümleri

Üretim için uzun süreli destek (LTS) sürümlerini tercih edin. Kurulum çalışan uygulamaları etkilemez; sürüm, uygulamanın ayarlarından seçilir.

- Sürüm seçilmemiş uygulama ilk dağıtımında panelin o andaki Node sürümüne **sabitlenir** ve `/opt/atc-server/runtimes` altındaki kendi kopyasıyla çalışır. Panel güncellemeleri bu sürümü değiştirmez; değiştirmek için Ayarlar'dan başka bir sürüm seçin.
- Sürüm indirilemezse (dışarıya çıkışı olmayan sunucu) hiçbir şey yazılmaz; dağıtım panelin kendi Node'uyla sürer ve günlük bunu söyler.
- Bir Node sürümü, onu seçmiş uygulama varken ya da bir süreç hâlâ onunla çalışırken kaldırılamaz. Uygulamanın sürümünü değiştirdiyseniz eski sürümü kaldırmadan önce uygulamayı yeniden başlatın.
- Node sürümleri tablosundaki “Yeni yama” sütunu aynı ana sürümün daha yeni yamasını gösterir; gecede bir kez bakılır.

### İndirilen sürümün denetlenmesi

Bir uygulama için seçilen Node sürümü nodejs.org'dan indirilir. Panel önce o sürümün sağlama listesini (`SHASUMS256.txt`) ve imzasını alır. İmza, panelle birlikte gelen Node yayın ekibi anahtarlarından biriyle atılmamışsa hiçbir şey indirilmez. İmza tutarsa arşivin SHA-256 özeti listedekiyle karşılaştırılır; tutmayan arşiv kurulmaz. İmzayı `gpgv` programı denetler; kurulumla birlikte gelir, sunucuda yoksa panel kurar.

- Anahtar listesi panelin her sürümüyle birlikte gelir. Node ekibine yeni katılan birinin imzaladığı sürüm, o anahtarı tanımayan eski bir panelde kurulmaz; iş günlüğü anahtarı yazar. Paneli güncelleyin ya da başka bir Node sürümü seçin.
- Süresi sonradan dolmuş bir anahtarla imzalanmış eski sürümler kurulur. İptal edilmiş bir anahtarla imzalanmış sürümler kurulmaz.

### PHP sürümleri

Birden çok PHP sürümü yan yana kurulur; her uygulama ayarlarında seçtiği sürümle çalışır. Uygulamanın sürümü kurulu değilse ilk dağıtım onu kurar.

- Paketler, sistemin kendi deposunda bütün sürümler bulunmadığı için packages.sury.org deposundan gelir. Deponun imza anahtarı panelin içinde yazılı parmak iziyle karşılaştırılır; tutmazsa hiçbir şey kurulmaz. Bu depo sunucudaki başka paketlerin yerine geçmez: yalnız PHP ve onun gerektirdiği birkaç kitaplık oradan alınır.
- Sürümle birlikte yaygın eklentiler (`gd`, `intl`, `mbstring`, `mysql`, `pgsql`, `redis`, `zip`…) ve [Composer](https://getcomposer.org) kurulur. Başka bir eklentiyi `sudo apt install php8.4-imagick` gibi bir komutla ekleyip uygulamayı yeniden başlatın.
- Güvenlik yamaları sunucunun günlük otomatik yamalarıyla kurulur; hepsi **Sunucu › Servisler › Paket güncellemeleri** sekmesinde görünür. PHP, bir eklentisi, nginx ya da kullandıkları bir sistem kitaplığı güncellenince uygulama yarım saat içinde kendiliğinden yeniden başlar.
- "Desteği bitti" yazan sürüme güvenlik yaması çıkmaz. Yalnız eski bir proje için kurun ve projeyi yenisine geçirmeyi planlayın.
- Bir uygulamanın seçtiği ya da bir sürecin hâlâ çalıştığı sürüm kaldırılamaz. Son sürüm kaldırılınca depo kaydı ve nginx paketi de kaldırılır. Panelden önce kurduğunuz PHP paketlerine ve nginx'e dokunulmaz.
