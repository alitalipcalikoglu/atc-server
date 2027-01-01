# Uygulama mağazası

**Uygulama mağazası** (menüde aynı adla) WordPress, Nextcloud, n8n, Grafana gibi uygulamaları birkaç soruyla Docker Compose yığını olarak kurar. Her uygulama bir **şablondur**: panel sorularını sorar, parolaları üretir, yığını kurar ve isterseniz alan adıyla HTTPS sitesini açar. Veriler adlandırılmış birimlerde durur ve Docker yedeğine girer.

## Uygulamalar

### Yerleşik şablonlar

Panelle birlikte 51 şablon gelir: Actual Budget, Audiobookshelf, Beszel, BookStack, changedetection.io, code-server, Directus, Docmost, draw.io, Etherpad, Firefly III, Forgejo, FreshRSS, Ghost, Gitea, GlitchTip, Gotify, Grafana, HedgeDoc, Immich, Jellyfin, Joomla, Kavita, Keycloak, Kimai, linkding, Linkwarden, listmonk, Matomo, Mealie, Memos, Metabase, Miniflux, n8n, Navidrome, Nextcloud, NocoDB, Node-RED, ntfy, Paperless-ngx, PLANKA, Pocket ID, Restic Server, Roundcube, Stirling-PDF, Umami, Uptime Kuma, Vaultwarden, Vikunja, Wiki.js ve WordPress. Kategoriye göre süzülür, adla aranır.

### Kurulum

**Kur…** ile açılan pencerede:

- **Yığın adı**: küçük harf, rakam, tire ve alt çizgi; kapsayıcı ve birim adlarının başına gelir.
- **Alan adı**: isteğe bağlı. Verirseniz bu adla bir site açılır; alan adı bu sunucuyu göstermeli, HTTPS işaretliyse sertifika otomatik alınır. Bazı uygulamalar yalnız kendi alan adında çalışır; onlarda alan adı zorunludur. Sonradan da eklenebilir (bkz. **Web erişimi**).
- **Site önce yalnızca bana açılsın**: yönetimi ilk gelene, hazır bir parolayla ya da herkese açık olan uygulamalarda görünür ve açık gelir. Site siz hazır olana kadar başkasına kapalı kalır (bkz. **Site önce size açılır**).
- Şablonun soruları. Boş bıraktığınız parola alanları için güçlü bir parola üretilir. Bir bağlantı adresinin içinde geçen veritabanı ve önbellek parolalarında yalnız İngilizce harf, rakam ve `. _ ~ -` kullanılabilir.

Üretilen parolalar kurulumdan sonra **bir kez** gösterilir; pencereyi kapatmadan kopyalayın. Yığın **Docker › Yığınlar** altında görünür.

### Cevaplar nerede durur

Bir cevap en çok 500 karakterdir ve tek satırdır; tırnak ve `$` işareti kullanılabilir (yukarıda anlatılan, bağlantı adresine giren parolalar dışında). Cevaplar yığının `.env` dosyasında, Compose'un yorumlamayacağı biçimde durur. Dosyayı yalnız sunucuda root okuyabilir. Panelin veritabanında cevaplar `APP_KEY` ile şifreli saklanır.

### Web erişimi

Uygulamaya web erişimi yalnız bir **site** üzerinden verilir: site kapsayıcıya bağlanır ve HTTPS ile açılır. Şablonlar web portunu sunucunun portlarına yayımlamaz. Şablonun kendine ait ek ortam değişkenleri `ATC_DOMAIN`, `ATC_URL`, `ATC_HTTPS` (`true` ya da `false`) ve `ATC_STACK` panel tarafından verilir.

Alan adını kurulumdan sonra vermek için **Kurulu** sekmesinde uygulamanın menüsünden **Alan adı bağla…** seçilir. Panel siteyi açar (o uygulama için elle açtığınız bir site varsa onu bağlar), adresi `.env` dosyasına yazar ve uygulamayı yeniden başlatır. Sitenin alan adını ya da HTTPS ayarını sonradan değiştirirseniz satırda **Uygulama yeni adresi bilmiyor** yazar; aynı menüdeki **Adresi uygulamaya yaz…** uygulamayı yeni adresle yeniden başlatır. Uygulama yeni adresle açılmazsa eski ayarı geri gelir. Alan adının DNS kaydı ancak uygulama yeni adresle açıldıktan sonra eklenir.

Adresini kendi veritabanında tutan uygulamalarda (Nextcloud, WordPress, BookStack, Matomo) yeni adres uygulamanın içine de yazılır. Uygulamanın kendi ayarından elle verdiğiniz farklı bir adres olduğu gibi kalır.

Bazı uygulamalarda ilk hesaptan sonra da adresi bilen herkes hesap açabilir. Kurulum penceresi bunu **Kayıt olma** sorusuyla sorar; sorulamayan uygulamada notta nasıl kapatılacağı yazar. Yalnız kendiniz kullanacaksanız kaydı kapalı seçin ya da siteyi [bir parolayla koruyun](siteler.md).

### Site önce size açılır

Bazı uygulamalarda ilk gelen kişi yönetici olur, bazıları herkesin bildiği bir parolayla gelir, bazıları hiç parola sormaz. Alan adı verdiğiniz anda site internete açıldığı için başkası sizden önce davranabilir. Bu uygulamalarda site önce yalnız size açılır:

1. Kurulumdan sonra çıkan pencereden ya da sitenin sayfasından siteyi açın. Tarayıcınız içeri alınır; başkaları sitenin henüz açılmadığını söyleyen bir sayfa görür (403).
2. Yönetici hesabınızı kurun ya da hazır parolayı değiştirin. Uygulama hiç parola sormuyorsa sitenin **Erişim** sekmesinden bir site parolası koyun.
3. Sitenin sayfasında **Siteyi herkese aç…** deyin.

- **Bağlantı bir anahtar gibidir:** onu açan herkes içeri girer, bu yüzden paylaşmayın. Yedi gün sonra süresi dolar ve site herkese kapanır. Sitenin sayfasındaki **Bağlantıyı yenile…** yeni bir bağlantı verir; eskisi ve onunla girmiş tarayıcılar o anda geçersiz olur. Site herkese açılınca bağlantı da biter.
- **HTTPS olmadan güvenli değildir:** bağlantı, çerez ve kuracağınız parola ağdan şifresiz geçer. Panel uyarır; önce HTTPS'i açın, sonra bağlantıyı yenileyin.
- **Yalnız siteyi kapatır:** kendi şablonunuz bir portu sunucunun dışına açıyorsa (`ports:`, `network_mode: host`) uygulama oradan da görünür. Panel böyle bir şablonu bu seçenekle kurmaz ve portun adını söyler; portu `127.0.0.1` adresine bağlayın. Sonradan açılan bir port sitenin sayfasında yazar. Hazır şablonların hiçbiri port açmaz.

Telefon uygulaması ya da başka bir program siteye ancak herkese açıldıktan sonra bağlanır.

## Kurulu

### Güncelleme

- Panel her gün 04:41'de kurulu uygulamaların imajlarına ve kaynaklı şablonların kaynağına bakar. Etiketler için imaj depolarına yalnız HEAD isteği gider. Bir kurulumun imajlarından biri yeniyse satırda **Yeni imaj var** etiketi çıkar ve kurulum ilk kez yeni imaj bulduğunda bir kez **Mağaza uygulamasına yeni imaj** bildirimi gönderilir (bkz. [Bildirimler](bildirimler.md)). **Kaynağı şimdi denetle** ile elle de bakılır.
- Kaynakta yeni sürüm bulunca şablon kendiliğinden değişmez. **Yeni sürümü incele…** compose dosyasındaki **farkı** gösterir; yeni değişkenler soru olarak eklenir, dosyada kuralı ya da varsayılanı değişen sorular dosyaya uyar; pencere ikisini de yazar. Sizin değiştirdiğiniz sorular olduğu gibi kalır. **Yeni sürümü al** der ve onaylarsanız şablon yeni sürüme geçer. Kurulu uygulamalara güncelleme önerilir, siz güncelleyene kadar değişmezler.
- **Kurulu › Güncelle…**: yeni sürümün imajları uygulama çalışırken çekilir; ardından yığının dosyası şablonun yeni sürümüyle yazılır ve değişen kapsayıcılar yeniden oluşturulur; kısa bir kesinti olur. Cevaplarınız ve verileriniz korunur. Yeni sürüm, varsayılanı olmayan yeni bir bilgi istiyorsa ya da eski cevabınız artık geçerli değilse pencere yalnız o alanları sorar; doldurmadan güncelleme başlamaz. İmajlar çekilirken iş **Durdur** ile bırakılabilir; o ana kadar hiçbir şey değişmemiştir.
- Yığının dosyasını kurulumdan sonra elle düzenlediyseniz pencere bunu söyler ve farkı gösterir; onaylarsanız şimdiki dosya ve `.env`, yığının klasöründe `.previous` uzantısıyla saklanır. `.env` dosyasında elle değiştirdiğiniz değerler yeni sürümde de kalır; panel yalnız kendi yazdığı adres satırlarını, pencerede sorulan cevapları ve dosyada bulunmayan yeni satırları yazar. Aynı sürümün yalnızca imajlarını yenileyen güncelleme dosyaya dokunmaz.
- **Önce yedek al (bütün depolara)** seçeneği işaretliyse güncellemeden önce yedek alınır. Yedek eksik ya da başarısız biterse güncelleme başlamaz. Hiç yedek deposu yoksa güncelleme yedeksiz yapılır ve pencere bunu söyler. Siz yedek istediyseniz ama depo o arada silindiyse güncelleme başlamaz.
- Şablonlardaki etiket (`postgres:17` gibi) imaj deposunda yenilenebilir; aynı şablon farklı günlerde farklı imaj kurabilir. Panel kurulan imajların özetini (`sha256`) kaydeder; geri alma ve yedekten dönme bu özetle yapılır.
- Güncelleme başarısız olursa (yeni sürüm açılır açılmaz kapanıyorsa ya da güncellemeden önce yanıt veren sayfası 10 dakika içinde yanıt vermiyorsa da) ya da panel güncellemenin ortasında kapanırsa önceki compose dosyası ve ayarlar, önceki imajların özetiyle geri yazılır ve uygulama yeniden başlatılır. Veriler geri alınmaz: yeni sürüm kapanmadan önce veritabanını değiştirdiyse eski sürüm açılmayabilir. O zaman yığının güncelleme öncesi yedeğini geri yükleyin ([Yedekleme](yedekleme.md)).
- Yeni sürümün web sayfası başka bir serviste ya da portta açılıyorsa uygulamanın siteleri de oraya geçer; sürüm geri alınırsa siteler de eski yerine döner. Kendiniz başka bir porta yönelttiğiniz site değişmez. Yeni sürümün web sayfası hiç yoksa ve ona giden bir site varsa güncelleme başlamaz, adresleri söyler.
- Güncellemeden önce açılan her adres, sonra da aynı biçimde açılmalıdır; biri açılmazsa ya da "bulunamadı" derse eski sürüme dönülür.
- Çalışan imajlar okunamıyorsa güncelleme başlamaz: tam olarak bugünkü sürüme dönülebileceği bilinmeden hiçbir şey değiştirilmez.
- Bir güncelleme ya da adres değişikliği bitmez ve geri de alınamazsa satırda **Yarım kaldı** yazar. Panel her açılışında yeniden dener; beklemeden denemek için menüden **Yarım kalanı geri al…** seçin.
- **Durumunu gör…** kapsayıcıları, sağlık denetimini, uygulamanın kendi sayfasını ve yayındaki her adresi ayrı ayrı sorar; her adresin sertifikasını ve DNS kaydını da yazar. Adres bir vekil (örneğin Cloudflare) arkasındaysa DNS kaydı "başka bir adrese gidiyor" görünür; bu olağandır. Panel adresleri sunucunun içinden dener; dışarıdaki bir güvenlik duvarını göremez. Kapsayıcıları çalıştığı halde açılmayan bir uygulamada sorunun nerede olduğunu buradan görürsünüz.
- Şablonu kaynağında ya da panelde silinmiş bir uygulama çalışmaya devam eder ama güncelleme almaz ("Şablon kaynağında yok").

### Uygulamayı kaldırma

**Kaldır…** yığının kapsayıcılarını durdurup siler, dosyalarını (ve varsa sitesini) kaldırır. **Verileri de sil** işaretli değilse birimler ve uygulamanın kendi klasörüne yazdığı veriler kalır; parolaları panelde saklanır ve aynı şablonu aynı adla yeniden kurarsanız uygulama o parolalarla kurulup kaldığı yerden devam eder. Panelin parolalarını bilmediği eski bir veri varsa kurulum bunu söyler: parolaları yazın, başka bir ad seçin ya da önce birimleri silin. İşaretliyse veritabanları ve yüklenen dosyalar kalıcı olarak silinir; yedekteki kopyalar kalır.

## Şablonlarım

### Kendi şablonlarınız

**Şablonlarım** sekmesinde **Şablon ekle…** ile kendi şablonunuzu yazarsınız; en çok 100 şablon olabilir. Şablon iki parçadan oluşur:

- `app.json`: JSON; alanlar `id`, `name`, `description`, `category`, `version`, `color`, `website`, `fields` (sorular), `web` (web servisi ve portu), `notes`. Uygulamanın yönetimi ilk gelene ya da hazır bir parolayla açıksa `web` içine `"unclaimed": "first"`, hiç parola sormuyorsa `"unclaimed": "always"` yazın; site önce yalnız kurana açılır.
- `compose.yaml`: cevapları, soru anahtarıyla aynı adlı değişkenlerden okur.

Kaydederken önizleme sorulacakları gösterir. Verileri adlandırılmış birimlerde tutun; ayrıcalıklı ayarlar ve proje klasörü dışına bağlama reddedilir. Sürümü artırırsanız o şablondan kurulan uygulamalara güncelleme önerilir. Şablonu silerseniz ondan kurulan uygulamalar çalışmaya devam eder ama güncelleme almaz.

### Kaynaktan ekle

**Şablonlarım › Kaynaktan ekle…** bir adresten şablon hazırlar. Tek kutuya şunlardan birini yazın:

| Kaynak | Ne olur |
| --- | --- |
| Docker Hub sayfası ya da imaj adı (`ghcr.io/kurum/uygulama:1` gibi) | İmaj deposundan okunur; tek servisli bir şablon çıkar. Açığa çıkan TCP portu web portu olur, UDP portları yayımlanır, imajın tanımladığı birimler adlandırılmış birim olur. İmajın bu sunucunun işlemci mimarisi için sürümü yoksa reddedilir. |
| Herkese açık bir Git deposu (GitHub, GitLab, Gitea, Codeberg…) | Depodaki compose dosyası okunur. Dosya deponun en üstünde değilse dosyanın ya da içinde durduğu klasörün adresini verin. |
| `https://` ile başlayan bir compose dosyası adresi | Dosya doğrudan okunur. |

Panel şablonu hazırlar ve **düzenleyicide** açar; sorulara, açıklamaya ve kategoriye bakıp kaydedersiniz. Kaynak şablonla birlikte saklanır. Compose dosyası en çok 64 KB olabilir ve en çok 30 değişken okuyabilir.

#### Neler dönüştürülür

- `./data` gibi klasör bağlamaları ve `${UPLOAD_LOCATION}` gibi klasör değişkenleri **adlandırılmış birime** çevrilir; böylece Docker yedeğine girer ve soru sorulmaz.
- `container_name:` satırı kaldırılır (iki kurulum çakışmasın).
- Web portu sunucuda yayımlanmaz; `expose:` altına alınır ve site üzerinden sunulur. Dosya port yayımlamıyorsa web portu imajın `EXPOSE` bilgisinden alınır.
- Dosyadaki `${DEĞİŞKEN}` ifadeleri kurulum sorusuna dönüşür. Yorumlar, sıra ve alıntılar yazıldığı gibi kalır.

#### Neler reddedilir

- `build:` ile kaynak koddan derlenen servis (yalnız imaj deposundan çekilen imajlar kurulur).
- İmajı olmayan servis.
- Compose dosyasının yanındaki bir dosyayı bağlayan **dosya bağlamaları** (`./nginx.conf` gibi). Şablon yalnız compose dosyasını taşır.
- Yığının kendi `.env` dosyası dışında bir `env_file:`.
- Servisi olmayan dosya.
- Kaynağa ulaşılamaması, deponun herkese açık olmaması ya da adresin bir Git deposu olmaması.

Başkasının yazdığı şablon kurulmadan önce bir **güvenlik incelemesi** gösterilir: root kullanıcısı, `privileged`, ana makine ağı, `pid`/`ipc: host`, ek yetkiler, aygıtlar, güvenlik seçenekleri, Docker soketi ve sunucudaki klasör bağlamaları listelenir. Bunların bir kısmı **Reddedilir** olarak işaretlenir (kapsayıcıya sunucuda root yetkisi verenler); panel o dosyayı çalıştırmaz. Diğerleri **Dikkat** olarak gösterilir: başka bir uygulamanın birimini ya da ağını kullanmak ve özetle (digest) sabitlenmemiş imajlar da bunlardandır. İnceleme, dosyanın Compose tarafından çözülmüş hâli üzerinden ve kurulumda uygulanan kurallarla yapılır; kurulumdan önce okunamayan bir bölüm **okunamadı** diye belirtilir ve kurulum sırasında yeniden denetlenir. Panelin tanımadığı ayarlar ile kendi klasörü dışından dosya alan (`include`, `extends`) dosyalar reddedilir.
