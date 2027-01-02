# Değişiklikler

Biçim: [Keep a Changelog](https://keepachangelog.com/tr/1.1.0/); sürümler [SemVer](https://semver.org/lang/tr/).

## [Yayımlanmadı]

## [1.96.1] - 2027-01-02

### Düzeltmeler

- **Verisi duran bir sunucuya yeniden kurulum.** Kurulum yarıda kalmışsa ya da panel verisi saklanarak kaldırılmışsa, yeni kurulum olmayan bir önceki sürümü arıyor ve "ön denemede açılmadı" diyerek duruyordu. Artık eldeki veriyle kurulur.
- Sunucuda Caddy'nin yalnız programı varsa ve servisi yoksa kurulum artık resmi paketi kurar; önceden sonda "Unit caddy.service not found" hatasıyla bitiyordu.
- Öteki sunucunun paneli kapalıyken "kabul etmedi: HTTP 502" yazan işler artık panelin çalışmadığını ve ne yapılacağını söyler.
- Yedek sunucu belgesi, öteki sunucuda oluşturulacak anahtarın **Uyarılar** bölümünü okuma iznini saymıyordu.
- DNS hesabı eklerken reddedilen anahtarda yalnız sağlayıcının İngilizce sözü ("Invalid access token") çıkıyordu; artık hangi sağlayıcının kabul etmediği yazılır. Anahtarın izni eksikken çıkan iki uyarı da Türkçe oldu.
- **Kendiliğinden devralmayı aç…** penceresi, listede tanık olabilecek bir sunucu yokken boş bir seçim kutusu gösteriyordu; artık ne yapılacağını yazar.
- **İstenen ana dönme, MariaDB.** Disk dolunca MariaDB günlüğünü kapatır. Panel bu boşluğu geç görürse içindeki anlar dönülebilir sanılıyordu ve eksik veri gelebilirdi; artık boşluğun başı son günlük kaydından okunur.
- **İstenen ana dönme.** Günlük iki kopya arasında diski doldurmaya yaklaşırsa eski günler hemen silinir. Zaten kapalıyken yeniden kapatmak veritabanını boşuna yeniden başlatmaz. Kapatma yarıda kesilirse kalan dosyalar sonra silinir. Uzun süren bir kopyadan sonra sıradaki veritabanı için yanlış uyarı çıkmaz.
- **Çıkış trafiği.** Reddedilen bağlantılar listesi, sınırlı bir uygulama eklenip silindiğinde başka uygulamanın kartında görünebiliyordu; ayrıca her güncellemede boşalıyordu. Aynı adres artık bir kez yazılır.
- Ad çözümleme çalışmazken izin verilen adların sorulması ajanı yavaşlatmaz. Kurallar diske yazılamazsa bir dakika sonra yeniden denenir.
- Sunucuları sırayla güncelleme süresi dolunca, öteki sunucunun sıraya aldığı güncellemeyi sonra kendiliğinden yapabileceği yazılır.

## [1.96.0] - 2027-01-02

### Eklenenler

- **Birden çok DNS hesabı.** **Ayarlar › DNS** sekmesine aynı ya da farklı sağlayıcılardan 20 hesaba kadar eklenir. Her alan adının kaydı ve joker sertifikası, alan adının bulunduğu hesapta açılır. Hesaplardan biri yanıt vermezse öbürlerinin alan adları etkilenmez. Bugünkü bağlantınız ilk hesap olarak durur.
- **Uygulama başına çıkış trafiği.** Bir uygulamanın ya da Docker yığınının nereye bağlanabileceği artık sınırlanabilir: yalnız yazdığınız adlar, IP adresleri ve aralıklar. Listede olmayan bütün bağlantılar reddedilir ve son bir günde reddedilenler kartta görünür; tıklayınca listeye eklenir. Ziyaretçilere verilen yanıtlar, bu sunucudaki veritabanları ve dağıtım adımları etkilenmez. Node ve PHP uygulamalarında **Ayarlar** sekmesinde, yığınlarda satırın menüsündeki **Ağ erişimi…** penceresindedir.
- **Uygulamalar birbirinden ayrıldı.** Yeni eklenen bir uygulama ya da yığın, bu sunucudaki veritabanlarından ve öbür uygulamalardan yalnız seçtiklerinize bağlanır. Ortam değişkenlerinde adı geçen veritabanları ve `localhost:6379` gibi yazılmış portlar kendiliğinden açıktır. Uygulamalar birbirinin süreçlerini görmez ve geçici dosyaları kendi klasörlerinde durur. Daha önce eklediğiniz uygulamaların erişimi değişmez; sınırı **Ayarlar** sekmesindeki **Sunucudaki servisler** kartından açarsınız. Süreçlerin gizlenmesi için güncellemeden sonra pm2'yi bir kez yenileyin.
- **Veritabanını istenen ana döndürme.** PostgreSQL, MySQL ve MariaDB'de her değişiklik saklanabilir: yanlışlıkla silinen bir tablo ya da hatalı bir güncelleme, saniyesi seçilerek geri alınır. Veriler yeni bir veritabanına gelebilir ya da bu veritabanının yerine geçebilir; yerine geçtiğinde şimdiki veriler ayrı bir veritabanı olarak saklanır. Veritabanının **Yedekler** sekmesindeki **İstenen ana dönme** kartından, 1–30 gün için açılır. Kayıtlar aynı diskte durur ve yedeğin yerini tutmaz.
- **Öteki sunucuları buradan yönetme.** Öteki sunucuların panelleri tek düğmeyle sırayla güncellenir: önce biri güncellenip bir dakika izlenir, biri sağlam dönmezse ötekilere dokunulmaz. Uygulamaları, kapsayıcıları ve servisleri buradan başlatılıp durdurulur, sunucular gruplanır. Öteki sunucu buna kendi oluşturduğu anahtarla izin verir; bugünkü anahtarlarınız yalnız izlemeyi sürdürür.
- **Yedek sunucu ve devralma (PostgreSQL).** Öteki sunucudaki bir PostgreSQL veritabanının bir iki dakika geriden izleyen kopyası burada tutulabilir. Siz devraldığınızda öteki sunucu önce durur ve hiçbir değişiklik kaybolmaz; öteki sunucu kapalıysa kopya olduğu yerden başlar. Üçüncü bir sunucunun tanıklığıyla kendiliğinden de devralır; iki sunucunun aynı anda çalışmaması için asıl veritabanı, ona kimse ulaşamadığında durur. Uygulamaların yeni adrese geçmesi size kalır. MySQL ve MariaDB'de yoktur. **Veritabanları** sayfasındaki **Yedek veritabanları** kartındadır; iki sunucu da bu sürümde olmalıdır.
- **API'de güncelleme ve servisler.** `server` bölümüne yazma izni (paneli güncelleme) ve yeni `services` (sistem servisleri) ve `databases` (yedek veritabanları) bölümleri eklendi.

### Düzeltmeler

- **Ubuntu 26.04'te kaynaktan kurulum.** Sürüm sunucuda derlendiğinde (hazır derlenmiş paket kullanılamadığında ya da `--from` ile) panel açılmıyor, kurulum geri dönüyordu. Ubuntu 26.04'ün `systemd-run` aracı derleme betiğinin bir parçasını değiştiriyor, panelin veritabanı modülü de bu yüzden siliniyordu.

## [1.95.4] - 2027-01-02

### Düzeltmeler

- **Panelin yeniden başlaması.** Panel durdurulduğu anda bir sayfanın yanıtı sürüyorsa kapanış on saniye uzuyor, açık sayfalar o kadar bekliyordu. Panel artık o yanıt bitince hemen kapanır. Yavaş bağlantıda bitmek üzere olan bir indirmenin sonu da kesilebiliyordu; kapanan panel artık onu on saniyeye kadar bekler. Düzeltme bu sürüm kurulduktan sonraki yeniden başlatmalarda görülür.

## [1.95.3] - 2027-01-02

### Eklenenler

- **İş bitince sonuca git.** Bir işin penceresi, iş bitince "Kapat"ın yanında sonucun sayfasına götüren bir düğme gösterir: depodan alınan veritabanı yedeği, açılan yedeğin içeriği, geri yüklenen uygulama, site, veritabanı ya da klasör, yeni kapsayıcı ve veritabanı, dağıtılan uygulama. Sağ alttaki iş listesinde de vardır; orada kopyalanan, taşınan ve arşivden çıkarılan dosyaların klasörüne de götürür. Zaten o sayfadaysanız ya da pencere kapanınca size bir parola gösterilecekse düğme çıkmaz. Veritabanı yedeği alınırken çıkan ve "Kapat"ın üstünü örten bildirim kalktı.
- **Yedek hizmetinde kısa saklama.** Bir sunucunun yedekleri 7 ya da 15 gün de saklanabilir.

### Düzeltmeler

- **Güncelleme sırasında panel.** Güncelleme paneli yeniden başlatırken başka bir sayfaya geçen, "Sunucuya ulaşılamıyor" ekranına düşüyordu. İstekler artık panel açılana kadar en çok 15 saniye bekler. Panele ya da bir uygulamaya ulaşmış istek, bağlantısı kopsa da ikinci kez gönderilmez. Düzeltme bu sürüm kurulduktan sonraki güncellemelerde görülür.
- **Kısa donma.** Sunucu üç saniye kadar donduğunda ağ diskleri bir dakikaya kadar "yanıt vermiyor" sayılabiliyordu. Uyuyan bir disk de günde bir sorulduğunda her gün daha uzun süre beklemeye alınıyordu.
- **Yedek penceresi.** "Şimdi yedekle" penceresi yalnız panelden açılan kapsayıcıların yedeklendiğini açıkça yazar.

## [1.95.2] - 2027-01-02

### Düzeltmeler

- **MySQL yedekleri.** 1.95.0 ve 1.95.1'de, panelde oluşturulan MySQL veritabanları yedeğe girmiyor, yedek "Too big" hatasıyla başarısız görünüyordu. Yeniden yedekleniyorlar. Bu sürümlerden birini kullandıysanız güncelledikten sonra bir yedek başlatın. MariaDB, PostgreSQL ve uygulamaların kendi MySQL'i etkilenmedi.
- **Kısa donmadan sonra dosyalar.** Sunucu birkaç saniye donduğunda panel çalışan diski yarım dakika boyunca "yanıt vermiyor" sayıyor, dosya indirme ve listeleme bu sürede hata veriyordu. Diskin yanıtı gelince artık hemen sürer.
- **Çok sayıda kalıcı yol.** Kalıcı yolları uzun ve çok olan bir uygulama dağıtılamıyordu. Formun kabul ettiği kadar yol artık çalışır.
- **Dolan yedek yeri.** Yedek sunucusunda bu sunucuya ayrılan yer dolduğunda yedeğin hatası bunu yazar.
- **Depo boyutu.** Yedekler sayfası, deponun diskte kapladığı yeri gösterir. Önce bütün anlık görüntülerin geri yüklenmiş boyutu yazıyordu; 873 MB'lık bir depo 28 GB görünüyordu. Ölçüm de daha kısa sürer.
- **Yedek penceresi.** "Şimdi yedekle" penceresi, Docker uygulamalarının verisinin de yedeklendiğini söyler.

## [1.95.1] - 2027-01-01

### Güvenlik

- **Uygulama klasöründeki bağlantılar.** Dağıtım arşivi açılırken ve posta sunucusunun dosyaları yazılır ya da silinirken, uygulamanın kendi klasörüne koyduğu bir bağlantı izlenebiliyordu: kendi sunucusunda kod çalıştırabilen bir uygulama, sonraki dağıtımda başka bir klasöre root olarak dosya yazdırabilirdi. Artık bu yollardaki bağlantılar izlenmez. Güncelleyin.
- **Değiştirilmiş yedek.** Kaydı kendi klasörü ya da hesabı dışında bir yer gösteren uygulama ve site geri yüklenmez. Güncelleyin.

### Düzeltmeler

- **Başka sunucudan gelen site.** Derleme ayarları olan bir site, başka bir sunucunun yedeğinden geri yüklenince dağıtım sekmesi açılmıyor ve yeni dağıtım yapılamıyordu.
- **Yedekten gelmeyen ayarlar.** Web sunucusunun e-posta adresi ile geçirdiği başlıklar, denetim günlüğünün gönderildiği yer ve oturum süresi de panel verileriyle geri gelir.
- **Yarım kalmış mağaza güncellemesi.** Güncelleme sürerken alınmış bir yedek geri yüklenince panel açılışta eski sürümü yeni verinin üstüne koymaz.
- **Veritabanı adları.** Rakamla başlayan, çok uzun ya da sunucunun kendine ayırdığı bir addan (“2024 Arşiv”, “PG Test”) türetilen veritabanı ve kullanıcı adları her motorda geçerlidir. Daha önce MySQL'de kullanılamayan bir veritabanı “hazır” görünebiliyor, ayar formu kendi verdiği adı reddedebiliyordu. Yeni veritabanının kurulumu, uygulamanın kullanıcısı giriş yapabilince biter; yapamazsa iş nedenini ve ne yapılacağını yazar.
- **Uzun adlar.** Aynı uzun adı taşıyan ikinci site ya da veritabanı, panelin sonradan kabul etmediği bir kimlik alıyordu.
- **Yeni sürüme elle geçiş.** `update.sh --switch` veritabanını değiştirecek bir sürüme geçerken önce kopyasını alır. Yeni sürüm açılmazsa veritabanı da geri döner; daha önce eski sürüm onu okuyamaz hâlde kalabiliyordu.
- **Durmuş kapsayıcının ağı.** Yalnız durmuş kapsayıcıların kullandığı ağ boş görünüyor ve silinebiliyordu; o kapsayıcı bir daha başlamıyordu. Artık kullanan kapsayıcılar yazar, ağ silinmez ve değiştirilmez.
- **Birden çok süreçli uygulama.** Süreçlerinden biri bozukken **Kalıcı yap…** çalışan süreci de durduruyor ve yeniden başlatmıyordu. Böyle bir uygulamanın işlemci ve bellek kullanımı da kaydedilmiyordu.
- **Dockerfile'ı olmayan Python projesi.** `gunicorn` ya da `uvicorn` yalnız isteğe bağlı bir grupta yazıyorsa da kurulur. Kilit dosyası olmayan `Pipfile` projesinin paketleri kurulur.
- **Mağaza uygulamasının `.env` dosyası.** Elle değiştirdiğiniz değerler yeni sürüme geçerken kurulum günündeki cevaplara dönmez; kapattığınız bir kayıt yeniden açılmaz.
- **Uluslararası alan adları.** Mağaza, posta ve yedek hizmeti formları da `çiçek.com` ya da `.рф` gibi adları kabul eder. Posta adresinin içinde alan adı yine `xn--…` biçiminde yazılır.
- **Bildirim kanalı.** Olayların çoğu seçilince kanal kaydedilebilir.
- **LXC'de bekçi.** Kapsayıcı, makineden çok sonra açılmışsa donan panel ya da ajan uzun süre yeniden başlatılmıyordu. Servislerin başlama saati de orada doğru görünür.
- **Saati ileri kalmış sunucu.** SSH ya da güvenlik duvarı ayarı, ileri tarihli bir kayıt yüzünden saatlerce “meşgul” diye reddedilmez.
- **Büyük klasörler.** Çok dosyalı bir klasörün sahibi değiştirilirken ya da klasör silinirken iş 15 saniyede bırakılmaz.
- **Kurulum boyutu.** Terminal ve SQLite modüllerinin başka işletim sistemlerine ait dosyaları ile `deps` ve `third_party` klasörleri sürümde durmaz.

## [1.95.0] - 2027-01-01

### Eklenenler

- **Klasörlerin geri yüklenmesi.** Yedek planına eklediğiniz klasörler açılmış yedekte **Klasörler** sekmesinde durur ve panelden geri yüklenir; **Hepsini geri yükle** de onları getirir. Daha önce yalnız dosyalarını elle kopyalayabiliyordunuz.
- **Eksik biten geri yükleme.** Yerine gelmeyen bir şey varsa iş **Bitti, eksik var** diye biter ve adlarıyla sayar: posta yönlendirmesi, görev, VPN cihazı ve kuralı, tarayıcı bildirimi, SQLite veritabanı, klasör. Daha önce bunlar hiç yazılmıyor ya da yalnız günlükte kalıyordu.

### Güvenlik

- **Uzak diskin adresi.** WebDAV ya da S3 adresinin içine yazılmış parola ve anahtar, salt okunur hesaplara da görünüyordu. Artık gösterilmez ve forma böyle bir adres yazılamaz. Güncelleyin; adresinde parola olan bir diskiniz ve salt okunur hesabınız varsa o parolayı değiştirin.
- **Hesap bildirimleri.** İki adımlı doğrulamanın açılması, kurtarma kodlarının yenilenmesi ve kullanıcı adının değişmesi de bildirilir; bildirimler geçiş anahtarlarını denetlemenizi söyler. Adı değişen hesaba yeni bir yerden girilince uyarı artık gelir. Güncelleyin.
- **Dışarıya giden istekler.** Sonunda yerel bir IPv4 adresi taşıyan eski biçimli IPv6 adresleri de özel adres sayılır. Güncelleyin.

### Düzeltmeler

- **Bağlantı olan klasörler yedeğe giriyor.** Uygulamaların ya da eklediğiniz bir klasörün yerinde başka bir diske giden bir bağlantı varsa yedekte yalnız bağlantı duruyor, dosyalar durmuyordu. Böyle bir kurulumunuz varsa güncelledikten sonra hemen yeni bir yedek alın.
- **`node_modules`, `.cache` ve `.npm`.** Bu adı taşıyan klasörler sitelerin, yığınların ve eklediğiniz klasörlerin içindeyken de yedek dışında kalıyordu. Artık yalnız uygulamanın yeniden kurduğu klasörler atlanır.
- **SQLite veritabanları.** Alışılmadık uzantılı bir veritabanı da bulunur ve tutarlı kopyalanır. İçine bakılamayan klasör yedeğin uyarılarında yazar.
- **Sunucu ayarları.** "Panel verileri" kapalıyken de bütün yedeğe girer.
- **Veritabanı yedeklerinin kapsamı.** PostgreSQL'de veritabanına ve kullanıcıya verilen ayarlar (`search_path` gibi), MySQL ve MariaDB'de veritabanının sıralaması ile uygulama kullanıcısının öbür veritabanlarındaki hakları da yedekle taşınır. Daha önce sürüm değiştirince ya da geri yükleyince bunlar kayboluyordu.
- **Silinmiş tablodaki haklar.** MySQL ve MariaDB'de silinmiş bir tabloya verilmiş hak, yedeğin yüklenmesini durdurmaz.
- **Başarısız sürüm değişikliği.** Eski veri, veritabanının çalıştırdığı imajla açılır; etiketin sonradan indirilen yenisi dosyaları değiştirip eski sürümün açılmasını engelleyemez. Eski sürüm yanıt vermiyorsa iş bunu yazar. Redis ve Valkey dosyası yüklenirken de aynı imaj kullanılır.
- **Başarısız yedek.** Hiçbir parçası alınamayan bir yedek, yanında bir uyarı varsa "kısmen alındı" sayılıyor ve eski yedekler seyreltiliyordu.
- **Güvenlik duvarında kuralın yeri.** Yeni kural, aynı portu kapsayıp tersini söyleyen kuralın önüne konur. Daha önce arkasına ekleniyor, hiç işlemiyor ve panel "eklendi" diyordu: `8000:9000` açıkken eklenen `8080` engeli ya da açık SSH'ye konan hız sınırı gibi. Böyle bir kuralınız varsa silip yeniden ekleyin.
- **Güvenlik duvarında deneme süresi.** Yarıda kalan değişiklik hemen geri alınır. Süre dolunca SSH'nin o sırada taşındığı port açık kalır ve değişiklikle birlikte kalkan kurallar bildirimde yazar. Deneme sürerken kapatılan duvar sonradan kendiliğinden açılmaz.
- **Yalnız VPN kuralları.** SSH'nin portu, 80 ve 443 **Port** türüyle kapatılamaz; bu yol kilitlenme denetiminden geçmiyor ve bütün siteleri kapatabiliyordu.
- **Kullanılmayan sertifika.** VPN kuralı kaldırılan ya da joker adı silinen bir sitenin eski sertifikası artık Caddy'ye verilmez. Daha önce Caddy bu adlar için yeni sertifika almıyor, eskisini süresi dolduktan sonra da gösteriyordu.
- **Kapatılan HTTPS sitesi.** Geçerli sertifikası olan kapalı site 503 yanıtını HTTPS üzerinden de verir; ziyaretçi bağlantı hatası görmez.
- **fail2ban.** Kapalı duran hizmet, yalnız ayarı kaydedilince çalışmaya başlamaz.
- **Açılmış yedek.** Okunamayan Docker kayıtlarının sayısı sayfada yazar. Elle yapılacaklar listesi yedek hizmetini, öteki sunucuları ve kaldırılmış uygulamaların parolalarını da sayar.
- **Eski sürüme dönüş.** Yeni sürüm veritabanından bir şey sildiyse önceki sürüme dönmenin yolu yoktu: kopya geri yüklenince çalışan sürüm onu yeniden değiştiriyordu. Ret iletisi artık sürümü ve kopyayı birlikte geri getiren komutu yazar.
- **`--release` ile eski sürüm.** Veritabanını okuyamayacak bir sürüm artık derlemeden önce reddedilir. Daha önce kuruluyor, "sağlıklı" görünüyor ve ilk sorguda hata veriyordu.
- **Tam silme komutları.** Belgedeki komutlar parolasız yedek deposunu ve sertifikaların özel anahtarlarını bırakıyordu. Sunucuyu bu komutlarla silip başkasına verdiyseniz parolalarınızı ve anahtarlarınızı değiştirin.
- **Yarıda kalan güncelleme.** Geri dönüş sunucu çalışırken yapılırsa panel önce durdurulur, sonra yeniden başlatılır; o andan sonra yazılanlar kaybolmaz. Geri dönüş ikinci bir Ctrl-C ile yarıda kesilmez.
- **`atc update`.** Yeni sürüm kendi kurucusuyla, kendi Node'uyla kurulur ve paneldeki depo, belirteç ve "yalnız oturmuş sürümler" ayarı kullanılır.
- **Dolu diskte güncelleme.** Sağlıklı açılan yeni sürüm, kaydı yazılamadı diye geri alınmaz.
- **Yarıda kesilen yeniden başlatma.** Bir kapsayıcı ya da yığın yeniden başlatılırken panelin bağlantısı koparsa ya da ajan kapanırsa, durdurulan yine başlatılır. Daha önce durmuş kalıyor, sunucu açılışında da başlamıyordu.
- **Zamanlanmış görev.** Uygulama ayarları kaydedilirken eklenen görevin zamanlayıcısı silinebiliyor, görev açık görünüp hiç çalışmıyordu. Eski sürüme dönülünce görevler de o sürümün Node'uyla çalışır.
- **Dosya izinleri.** Dosya düzenleyicisi grubun ve diğerlerinin yazma iznini kaldırıyordu; artık izinler olduğu gibi kalır. Çok uzun adlı dosyalar da kaydedilir.
- **Büyük ev klasörü.** Hesapla birlikte silinen klasör iki dakika sonra yarım bırakılmaz.
- **Mağaza güncellemesi.** Uygulama üzerinde Docker sayfasından başlatılan bir iş sürerken güncelleme başlamaz. Daha önce dosyayı yazıp yarım kalıyordu.
- **Dağıtım öncesi veritabanı kopyası.** Yarım kalan kopya silinir. Daha önce diskte birikiyor ve sağlam kopyaların yerini alabiliyordu.
- **Yarım kalan WordPress kurulumu.** Kurulum sürerken panel kapanırsa kalanlar açılışta silinir ve bildirim gelir. Silinemeyen bir şey kalırsa bir kez bildirilir ve silmek size kalır.
- **İptal edilen işlemler.** SSH portu, güvenlik filtreli Caddy, sertifika yenileme ve yedekten imaj yükleme iptal edilince geri alma adımları da çalışır.
- **Dolu disk uyarısı.** Doluluk `df` komutundaki gibi hesaplanır. Uygulamaların artık yazamadığı disk daha önce "%95 dolu" görünüyor, kritik sayılmıyor ve yüksek bir eşikle hiç bildirilmiyordu.
- **Geciken bildirimler.** Kapalı kalan bir kanal düzelince bekleyenler hemen gider. Bitmiş bir kesintinin "site kapandı" iletisi saatler sonra, yeni bir kesinti gibi gelmez. Telegram iletisinde olayın saati yazar.
- **Sessiz saatler.** Kritik bir uyarının bittiği haberi de hemen gider; daha önce sabahı bekliyordu.
- **Site parolası denemeleri.** Durmadan süren denemeler tek uyarı açar. Daha önce bir saldırı günde onlarca kez "bitti" ve "yeniden başladı" diye bildiriliyordu.
- **Duran kapsayıcı.** Panel güncellenirken ya da sunucu açılırken hata koduyla duran kapsayıcı da bildirilir. Çökme bildirimleri kapalıyken duran biri, bildirimler yeniden açılınca yeni çökmüş sayılmaz.
- **Uzun posta kuyruğu.** Yirmi binden çok posta bekleyince kuyruk okunamıyor, "kuyruk birikti" uyarısı açılmıyor ve boşaltma düğmesi kayboluyordu.
- **Geri alınan sunucu saati.** Saat düzeltilince önbellekler, giriş kilitleri, bellek koruması ve yük uyarıları aradaki süre boyunca donmaz.
- **Tarayıcı bildirimlerinin anahtarları.** Okunamayan anahtarlar sessizce yenilenmez. Daha önce hiçbir tarayıcıya bildirim gitmiyor ve panel bunu söylemiyordu.
- **API.** Kapsayıcı listesi aynı anda soran herkes için bir kez okunur. İki adresten sırayla kullanılan anahtar her istekte veritabanına yazmaz.
- **Adresi değişen mağaza uygulaması.** Nextcloud yeni adresi "güvenilmeyen alan adı" diye reddediyor, WordPress ziyaretçiyi eski adrese gönderiyor, BookStack sayfalarında eski bağlantılar kalıyor, Matomo uyarı veriyordu. Yeni adres artık uygulamanın içine de yazılır. Adresi bu güncellemeden önce değişmiş WordPress ve BookStack kendiliğinden düzelmez; adresi uygulamanın kendi ayarından değiştirin.
- **Firefly III.** Yinelenen işlemler, otomatik bütçeler ve abonelik uyarıları hiç çalışmıyordu; günde bir kez çalışır.
- **Kayıt olma.** GlitchTip, NocoDB, HedgeDoc ve Vikunja kurulurken kaydın herkese açık olup olmayacağı sorulur. Memos ve Linkwarden'da kaydın açık kaldığı ve nasıl kapatılacağı uygulamanın notunda yazar.
- **IPv6 adresli uzak disk.** S3 ve WebDAV sunucusu IPv6 adresiyle yazıldığında disk çalıştığı hâlde "ulaşılamıyor" görünüyordu. SMB, NFS ve SFTP için IPv4 adresi ya da alan adı istendiği alanda yazar.
- **Güncelleme penceresi.** Panel beş dakika yanıt vermezse ne yapılacağı yazar.
- **Yedek hizmeti sekmesi.** Yedeklerin gerçek klasörü, ölçülmemiş sunucunun da yer sınırı ve telefonda değerlerin adları görünür. Sunucu eklenemiyorsa nedeni yazar. Erken kapatılan iş penceresinden sonra ilgisiz bir bağlantı kodu açılmaz. Depolar sekmesinden buraya bağlantı vardır.
- **Docker yığınları.** Docker yanıt vermediğinde bütün yığınlar "Durduruldu" görünmez.
- **VPN kuralları ve geri yükleme.** SSH'nin ya da web'in portunu kapatan eski bir kural yedekten geri gelmez; gelmediği sonunda söylenir.
- **Eski sürüme dönüş.** Kurucu, `--database` ile seçtiğiniz kopyayı ya da öteki kopyaları silmez.
- **Kendini silen kapsayıcı.** `--rm` ile açılmış kapsayıcı yeniden başlatılmaz ve yedek için durdurulmaz; dururken Docker onu siler. Panel bunu söyler.
- **Mağaza güncellemesindeki yeni seçimler.** Yeni sürümün getirdiği seçim, örneğin kayıt olmanın açık kalıp kalmayacağı, varsayılanla geçilmez, güncelleme penceresinde sorulur.
- **Elektrik kesintisi.** İndirilen Node, Caddy, restic, rclone ve Composer adını almadan önce diske yazılır. Çalışmayan bir Node sürümü yeniden kurulur.

## [1.94.0] - 2027-01-01

### Eklenenler

- **Yedek hizmeti.** Bir panel öteki panellerin yedeklerini saklayabilir. **Yedekler › Yedek hizmeti** sekmesinde klasörü ve alan adını seçip hizmeti kurun, her sunucuyu ekleyin ve verilen bağlantı kodunu öteki panelde **Depo ekle** penceresine yapıştırın. Her sunucunun hesabı, saklama süresi ve isteğe bağlı boyut sınırı ayrıdır. Sunucular birbirinin yedeğini göremez, buradaki yedeklerini de silemez.
- **Yedek hizmetinin bildirimleri.** Hizmet durursa, bir sunucudan yedek gelmezse ya da yedek yeri dolmaya yaklaşırsa haber verilir.

### Düzeltmeler

- **Kapatılan posta sunucusu.** Çalışmayan posta sunucusu kapatılınca bildirim artık "yeniden çalışıyor" demez, kapatıldığını yazar.

## [1.93.11] - 2026-12-31

### Güvenlik

- **PHP uygulamalarının günlüğü.** Geri çevrilen bir isteğin adresi, sorgu bölümü olmadan yazılır. Sorguda anahtarlar ve adlar olabilir. Güncelleyin; çalışan uygulama yeniden başlatılınca geçerli olur.
- **Zip arşivi.** Dosyalar arşive klasör klasör ilerlenerek okunur. Daha önce, arşiv hazırlanırken bağlantıya çevrilen bir klasör, seçilmeyen dosyaların da arşive girmesine yol açabiliyordu. Güncelleyin.
- **Web sunucusunun günlüğü.** Yanıtı yarıda kesilen bir istek sunucu günlüğüne başlıkları olmadan, adresi de sorgu bölümü olmadan yazılır. Daha önce panelin iç imzası, PHP uygulamalarının gizli başlığı ve webhook çağrılarının anahtarları oraya düşüyordu. Günlüğü root, `adm` ve `systemd-journal` gruplarındaki hesaplar ve panelin yöneticisi okuyabilir. Eski satırlar günlükte ve varsa `/var/log/syslog` dosyalarında kendi süreleri dolana kadar durur; bu gruplarda başkaları varsa webhook anahtarlarını yenileyin. Güncelleme sırasında açık olan bağlantılar bitene kadar eski kurala göre yazılabilir; Caddy'yi bir kez yeniden başlatmak bunu hemen bitirir. Güncelleyin.

### Düzeltmeler

- **Açık uyarılar.** "Güncellemeler için sunucuyu yeniden başlatın" uyarısı, sunucu yeniden başlayınca bir iki dakika içinde kendiliğinden kapanır. Daha önce bir saate kadar açık kalıyordu. Sertifika, bekleyen güncelleme, geciken yedek ve saat uyarıları da açıkken on dakikada bir yeniden denetlenir.
- **Docker, çok sayıda uygulama.** Yaklaşık otuzuncu uygulamadan sonra yenisi "address pools have been fully subnetted" hatasıyla kurulamıyordu, çünkü Docker kendi ayarıyla daha çok ağa yer vermez. Panelin kurduğu Docker'da artık beş yüzden çok ağa yer vardır; kurulu sunucularda Docker'ın bir sonraki yeniden başlatılmasıyla geçerli olur. Hata yine çıkarsa iş penceresi ne yapılacağını yazar.
- **Kapanmayan uyarılar.** Yedek için durdurulanların uyarısı, panel yeniden başlasa da her şey çalışınca kapanır. Bellek sınırı kaldırılan uygulamanın ve kapatılan güncelleme bildiriminin açık uyarıları da kapanır.
- **İzleme sayfası, hız.** Yüzdeler hesaplanırken biten saatler yeniden toplanmaz.
- **İzleme, yedek sırasında.** Yedek için durdurulan uygulama ve ona giden site kapalı sayılmaz, bildirim gönderilmez. Deneme "Yedek için durduruldu, ölçülmedi" diye yazılır.
- **Geri yükleme, takılan yükleme.** Bir saat boyunca ne dosyadan yeni veri alan ne de çalışan veritabanının yüklemesi kesilir ve nedeni yazılır. Yavaş ama süren yüklemenin süre sınırı yoktur.
- **Mağaza güncellemesi.** Sayfası başka servise ya da porta taşınan uygulamanın sitesi, yeni kapsayıcı açılır açılmaz oraya gider. Daha önce güncelleme oturana kadar 503 yanıtı veriyordu.
- **Güncellemeden dönüş.** Disk tamamen doluyken de önceki ayarların kopyası saklanır.

### Değişiklikler

- **İkonlar.** Aynı kartta farklı iş yapan iki düğme artık aynı ikonu taşımaz. **Paket güncellemeleri** kartında yenileme okları yalnız listeyi yeniden okur; paket depolarına soran düğmenin ikonu ve adı (**Güncellemeleri denetle**) ayrıdır. Yeniden başlatma, güncelleme, yeniden deneme ve şimdi denetleme her sayfada kendi ikonuyla görünür.
- **Bağımlılıklar.** `zip` paketi artık kurulmaz; zip arşivini panel kendisi yazar.
- **Belgeler.** Kullanım belgeleri panelin bugünkü davranışıyla karşılaştırıldı ve yanlış kalan yerler düzeltildi: mağaza cevapları, Python uygulamalarının başlangıcı, içinde disk bağlı klasörler, uzak diske yedeğin bekleme süresi, posta ve sunucu bildirimleri. Ctrl+K araması ile terminal ve dosya pencerelerinin adresleri de yazıldı.
- **Uygulama mağazası.** Kurulu uygulamanın durum penceresi, panelin geri kalanı gibi "kapsayıcı" der.
- **Temizlik.** Hiçbir yerde kullanılmayan kod ve `mode-watcher` paketi kaldırıldı. Panelin davranışı değişmedi.

## [1.93.10] - 2026-12-31

### Düzeltmeler

- **Kurulum durumu kartı.** Yüklenen güncellemeler için sunucunun yeniden başlatılması gerekiyorsa kart bunu yazar. Daha önce "sistem güncel" diyordu.
- **Sunucuyu yeniden başlatma ve kapatma.** Hiçbir iş çalışmıyorken "süren işler var" denmez. Panel, yeniden başlatma isteğinin kendisini süren iş sayıyordu.
- **Docker, işlemci yüzdesi.** Kapsayıcının işlemci kullanımı son ölçümden bu yana harcadığı süreden hesaplanır. Daha önce açılışından bu yana ortalaması gösteriliyordu; tam yükte çalışan bir kapsayıcı yüzde 0,1 görünebiliyordu.
- **Güncelleme sürerken.** Panel güncellenirken hiçbir değişiklik kabul edilmez ve form nedenini yazar. Daha önce bir iş başlatmayan formlar kabul ediliyor, yeniden başlatma onları yarıda kesebiliyordu. API'den istenen dağıtım bu sırada 400 yerine 503 yanıtı alır.
- **Mağaza güncellemesini durdurma.** Dosyalar değişmeye başlarken gelen durdurma isteği artık "hiçbir şey değişmedi" sayılmaz; güncelleme başarısız olursa önceki sürüme dönülür.
- **Dağıtım sürerken kapsayıcı.** İmajdan çalışan bir uygulama dağıtılırken onun kapsayıcısı durdurulamaz ve silinemez.
- **Yedek uyarıları.** Kaydedilemeyen imaj, eksik olabilecek döküm, içine bakılamayan birim ve yazılamayan parça listesi kendi açıklamasıyla görünür. Daha önce bunlar "bazı dosyalar okunamadı" diye yazıyordu.
- **Geri yükleme, büyük imajlar.** Yığının imajları yarım saatten uzun sürede inse de geri yükleme kesilmez; yalnız uzun süre hiç ses çıkmazsa durur.
- **Zamanlanmış görevler.** 29 Şubat'a yazılan görevin sonraki tarihi görünür.
- **Saatin geri alınması.** Sunucunun saati geri alınırsa ölçümler ve denetim günlüğü yazılmayı sürdürür.
- **Canlı günlük.** Uygulama, kapsayıcı ve servis günlüğü izlenemezse nedeni sayfada yazılır ve bağlanma yeniden denenir. Daha önce günlük canlı görünmeye devam ediyordu.
- **Site adresleri.** Bir kapsayıcı durmadan yeniden başlasa da öteki kapsayıcılara giden sitelerin adresi yenilenir.
- **Denetim günlüğü.** Siteye kaynak bağlama, otomatik dağıtım ayarları ve görev çalıştırma başarısız olursa bu da nedeniyle yazılır. Paket güncellemesi ile Caddy hazırlığı kayıtlarında hedef artık işlemin numarası değil, neyin değiştiğidir (`apt`, `caddy`, `packages`).
- **Kurulum ve güncelleme.** Başarısız kurulumdan dönüşte Caddy, ayarı değişmediyse yeniden başlatılmaz. Güncelleme hataları panelin dilinde yazılır. Panelin anahtarlarını tutan dosya ve güvenlik duvarı dosyaları elektrik kesilse de yarım kalmaz. systemd'nin okuyamadığı birim dosyası bir sonraki açılışta yeniden okutulur.
- **Başarısız kurulumdan dönüş.** Önceki ayarlar geri konamazsa bu yazılır, bir kopyası saklanır ve Caddy'nin ayarı yine de geri döner. Dönülen sürümün giriş sayfası açılmıyorsa sürüm sağlıklı sayılmaz.

## [1.93.9] - 2026-12-31

### Düzeltmeler

- **Yedekler, takılan döküm.** Başladıktan sonra bir saat boyunca hiç yeni veri getirmeyen döküm kesilir, veritabanının içindeki işi de sonlandırılır ve yedek geri kalanıyla sürer. Daha önce yedek elle durdurulana kadar bekliyordu.
- **Yedekler, okunamayan yer.** Bir birimin içi okunamaz ya da taranamayacak kadar geniş olursa "veritabanı yok" sayılmaz; **Yedekte olmayanlar** sekmesinde uyarı olarak görünür ve oradan kapatılabilir. Nelerin yedekte olmadığı öğrenilemezse yedek "başarılı" bitmez.
- **Yedekler, aynı servisin birden çok veritabanı.** Her kapsayıcının dökümü kendi adıyla saklanır ve geldiği kapsayıcıya yüklenir. Daha önce hepsi aynı adı taşıyordu ve geri yükleme yanlış dökümü yükleyebiliyordu.
- **Yedekler, adsız birimler.** Adsız bir Docker biriminde duran veri **Yedekte olmayanlar** sekmesinde görünür ve yedeği uyarılı bitirir.
- **Yedekler, dökümü için başlatılan veritabanı.** Döküm için geçici olarak başlatılan veritabanı durdurulamazsa kaydı silinmez; birkaç kez daha ve sonraki yedekten önce yeniden denenir.
- **Geri yükleme.** Kendi soketinde de parola isteyen PostgreSQL'in dökümü geri yüklenir. Geri yüklenen yığının bütün servisleri ve kopyaları denetlenir; eksik olan varsa işlem başarılı sayılmaz. Compose dosyasının istediğinden çok döküm varsa geri yükleme şimdiki yığına dokunmadan durur.
- **Mağaza, güncelleme öncesi yedek.** Tutarsız olabilecek bir kopya artık yeterli sayılmaz. Dökümü alınamayan servisler kopyalama süresince durdurulur. Okunurken silinen bir önbellek dosyası güncellemeyi engellemez.
- **Mağaza, güncelleme denetimi.** Uygulamaya giden bütün adreslere bakılır; önceden açılan sayfanın "bulunamadı" demesi başarı sayılmaz. Web sayfası kalmayan bir sürüm, ona giden site varken kurulmaz.
- **Mağaza, geri dönüş.** İnternetten gelmeyen imajlar kimliğiyle saklanır. Kesin bilinmeyen imajın hangi servise ait olduğu hem işlem günlüğünde hem geri dönüş bildiriminde yazar.
- **Mağaza, adres.** Yeni sürüm beklerken eklenen adres, yeni değil çalışan sürümün servisine ve portuna gider. Yeni kurulan uygulamanın DNS kaydı ancak uygulama açılınca eklenir.
- **Mağaza, Durumunu gör.** Uygulamanın bütün adreslerini, sertifikalarını ve DNS kayıtlarını ayrı ayrı gösterir.
- **Yığınlar.** Yeniden başlatma kuralı `on-failure` olan servis tek seferlik iş sayılmaz; kapanırsa adı yazılır.
- **İzleme.** Sitenin alan adı değişince yüzde yeniden başlar. Ölçülmeyen süre iki kez sayılmaz, grafik ile yüzde aynı hesabı gösterir. Yükseltmeden kalan yaklaşık dönem grafiğin altında yazar. Durum ile bildirimi her işlemde birlikte kaydedilir.
- **Denetim günlüğü.** Bekleyen satırlar panel kapansa da kaybolmaz. Dışarı gönderim denenirken kaydedilip kaldırılan hedef yeniden açılmaz.
- **Mağaza, hız.** Kurulu uygulamalar listesi her uygulama için ayrı soru sormaz. Adres değiştirmek ve web posta ayarı yalnız ilgili uygulamaya bakar.

## [1.93.8] - 2026-12-31

### Güvenlik

- Uygulamaları çalıştıran pm2'nin kullandığı iki pakette (`ws`, `js-yaml`) yeni duyurulan üç açık kapatıldı; üçü de hizmeti durdurmaya yönelikti. Güncelleyin.

### Düzeltmeler

- **Yedekler, yanıt vermeyen veritabanı.** Bağlantıyı kabul edip hiç yanıt vermeyen bir veritabanı, yedeği elle iptal edilene kadar bekletiyordu. Artık dökümden önce küçük bir soru sorulur: bir dakikada yanıt gelmezse o veritabanı alınamadı sayılır, yedek geri kalanıyla sürer. Elle ya da dağıtımdan önce alınan döküm de aynı biçimde beklemez.

## [1.93.7] - 2026-12-31

### Düzeltmeler

- **Mağaza, yer değiştiren uygulama.** Yeni sürümün web sayfası başka bir serviste ya da portta açılıyorsa uygulamanın siteleri de oraya geçer; sürüm geri alınırsa siteler de döner. Daha önce güncelleme başarılı görünüyor, site eski porta gittiği için açılmıyordu.
- **Mağaza, güncelleme denetimi.** Güncellemeden sonra yalnız uygulamanın iç sayfasına değil, ziyaretçinin geldiği yoldan sitesine de bakılır; önceden açılıp şimdi açılmıyorsa eski sürüme dönülür. Çalışan imajlar okunamıyorsa güncelleme hiç başlamaz.
- **Mağaza, yarım kalan işlem.** Bitmemiş bir güncelleme ya da adres değişikliği satırda **Yarım kaldı** yazar ve menüden geri alınabilir; daha önce panelin yeniden başlaması gerekiyordu. Adres değişikliği yarım kalmışken başlatılan güncelleme onun geri dönüş kaydını silmez.
- **Mağaza, sorular.** Yeni sürümün istediği parola gizlice üretilmez, sizden istenir. Bir değeri ilk kez bağlantı adresinin içine yazan sürüm, orada geçersiz karakter varsa o değeri yeniden sorar. Boş bıraktığınız bir cevap, dosyadaki varsayılanın yerine geçmez.
- **Mağaza, şablonlar.** Kaynaktaki dosyada kuralı ya da varsayılanı değişen sorular da izlenir ve almadan önce gösterilir. Bulunan sürüm ile bildirimi birlikte kaydedilir.
- **Mağaza, adres.** Alan adının DNS kaydı ancak uygulama yeni adresle açılınca eklenir; başarısız değişiklikten geriye kayıt kalmaz.
- **Yığınlar.** 256 KB'tan büyük çözülmüş Compose dosyası ortadan kesilmez. Hiç kapsayıcı istemeyen yığının başlatılması hata sayılmaz. Sağlık denetimi olan servis kapanırsa başlatma başarısız sayılır; hatasız kapanan başka servisin adı günlüğe yazılır.
- **Siteler.** Birden çok kopyası olan servise giden site, duraklatılmış ya da sağlıksız kopya yerine sağlıklı olanı seçer.
- **İzleme.** Her deneme temsil ettiği süre kadar sayılır; sıklığı değiştirmek yüzdeyi bozmaz. Panelin kapalı olduğu saatler kesinti sayılmaz. Adres ya da beklenen yanıt değişince yüzde yeniden başlar.
- **Sunucular.** Son yanıtı eski ya da başarısız olan sunucu "Yanıt veriyor" değil **Şu an doğrulanamıyor** yazar. Durum değişikliği ile bildirimi birlikte kaydedilir.
- **Denetim günlüğü.** Veritabanının kabul etmediği satırlar bekletilir, sonra sırayla yazılır ve sayısı sekmede görünür. Dışarı gönderimdeki token, gönderim durdurulmadan kaldırılabilir.
- **Arka plan işleri.** Bütün denemeleri biten iş bir saat sonra yeniden denenir; daha önce panelin yeniden başlamasını bekliyordu. Vazgeçilen iş, bildirimi yazılamadıysa kaybolmaz.
- **Yedekler.** Docker birimlerinin içinde ne olduğu okunamazsa yedek "başarılı" değil **Eksik** biter.

### Yeni

- **Kurulu › Durumunu gör…**: bir mağaza uygulamasının konteynerlerini, sağlık denetimini, iç sayfasını ve yayındaki adresini ayrı ayrı sorar.

## [1.93.6] - 2026-12-30

### Güvenlik

- Dosyadan ya da adresten alınan bir şablonun varsayılan değerindeki tırnak, yığının `.env` dosyasına istenmeyen satır ekleyebiliyordu. Artık her değer tek bir değer olarak yazılır. Kendi şablonlarınızı dışarıdan alıyorsanız Güncelleyin.

### Düzeltmeler

- **Mağaza, güncelleme.** Yeni sürüm yeni bir bilgi istiyorsa ya da eski cevabınız artık geçersizse güncelleme penceresi o alanları sorar; doldurmadan güncelleme başlamaz. Yedek isteyip deposunu o arada sildiyseniz güncelleme yedeksiz yapılmaz, durur.
- **Mağaza, adres.** Kurulu bir uygulamaya adres verme yarıda kalırsa ya da başarısız olursa açılan site, ayarlar ve kayıt tümüyle geri alınır; panel o sırada kapanırsa açılınca geri alır.
- **Mağaza, durum.** Docker yanıt vermeyince uygulamalar "Durdu" değil **Durumu okunamadı** görünür. Sağlık denetimi başarısız olan uygulama **Çalışıyor, sağlıksız**, denetimi süren **Açılıyor** yazar; kapsayıcısı silinmiş bir servis fark edilir.
- **Mağaza, şablonlar.** Compose dosyasındaki küçük harfli değişkenler de sorulur ve bir değişkenin bütün kullanımlarına bakılır. Dış servislerin verdiği anahtarlar (API anahtarı, posta parolası gibi) rastgele üretilmez, sizden istenir. Kaynağa ulaşılamadığında bekleyen sürümün eski olabileceği yazar.
- **Yığınlar.** Sürekli çalışması gereken bir servis hata kodu vermeden kapansa da başlatma başarısız sayılır. Compose dosyası okunamazsa yeniden denenir; hiç okunamazsa "çalışıyor" denmez.
- **İzleme.** Yanıt vermeyen hedefin seyrek denenmesi "ölçülmedi" sayılmaz; aradaki denemeler yüzdeye başarısız olarak girer. Adres ya da ölçüt değişince eski sonuçlar gösterilmez. Durum ile bildirimi birlikte yazılır, bildirim kaybolmaz.
- **Denetim günlüğü.** Satır yazılamazsa tamamlanmış işlem başarısız görünmez. Dışarı gönderimin ayarı aynı hedef için yenilenince bekleyen satırlar korunur; denenirken durdurulan gönderim geri gelmez.
- **Arka plan işleri.** Sırada bekleyen iş en son istenen değerlerle çalışır ve iki kez başlamaz. Uzun süren iş bittiği anda listeden düşmez. Sıradan çıkarılan her iş bildirilir.
- VPN'de izinli bir cihaza kapalı kalmış port yarım saat içinde kendiliğinden düzeltilir.
- 2000'den çok birimi olan sunucuda da her birimin veri türü yedek için okunur.

## [1.93.5] - 2026-12-30

### Güvenlik

- Yalnız VPN'e açılan bir port, güvenlik duvarında aynı porta herkesi alan bir kural varsa herkese açık kalıyordu. Panelin koyduğu SSH kuralı da böyle bir kuraldı: SSH **yalnız VPN** seçilse bile internetten erişilebiliyordu. Panel portun kapanmadığını yazıyor, ama kapatamıyordu. Artık kapanır; sizin kuralınız silinmez, kısıtı kaldırınca yeniden geçerli olur. VPN'e özel port kullanıyorsanız Güncelleyin; açık kalmış port güncellemeden sonra en geç yarım saatte kapanır. SSH'yi VPN'e özel yaptıysanız önce VPN üzerinden girebildiğinizi deneyin.

## [1.93.4] - 2026-12-30

### Düzeltmeler

- Hiç yığını olmamış yeni bir sunucuya yedekten Docker yığını geri yüklenemiyordu (`/var/lib/atc-server/stacks: not found`). Artık yüklenir. Boş bir sunucuya geri kurma baştan sona denendi.
- Panel yeni uygulamalara 4045 ve 4190 portlarını vermez. Tarayıcılar ve panelin sağlık denetimi bu portlara bağlanmaz; sunucudaki 46. uygulama bu yüzden dağıtılamıyordu. Bu portu almış bir uygulamanız varsa silip yeniden ekleyin.
- Panelin sunucudaki yardımcı servisi (ajan) yeniden başlarken istenen işlem artık "Önce restic kurulmalı" ya da "Docker çalışmıyor" demez, durumun okunamadığını yazar.

## [1.93.3] - 2026-12-30

### Düzeltmeler

- Yalnız VPN'e açık bir port varken güvenlik duvarı panelden kapatılamaz; panel o portları yazar. Daha önce kapatınca bu portlar herkese açılıyordu.
- Sağlık denetimi iki dakikada sonuçlanmayan bir yığın **Bitti, hazır değil** olarak görünür ve bekleyen servislerin adını yazar. Compose dosyasındaki bir servisin kapsayıcısı eksikse, duraklatılmışsa ya da hiç başlamadıysa başlatma işi hatayla biter.
- Veritabanı bir an yazılamazsa arka plan işinin kaydı ve günlüğü kaybolmaz, sonra yazılır. Çok uzun süren bir işin kaydı da bittiği anda silinmez.
- Denetim günlüğünden gönderilmeden silinen satırların sayısı doğru tutulur; gönderilmiş satır kayıp sayılmaz. Günlük, sınırına ulaşmadan kısaltılmaz.
- Veritabanı değişikliği denetimi, onarılan bir kayıt yüzünden yeni kopan bir kaydı gözden kaçırabiliyordu. Silinmiş izleme denetimlerinden kalan ölçümler temizlenir; başka sahipsiz kayıt varsa haftalık denetim bildirir.
- Kaynaktan izlenen şablonlarda: Türkçe harfli dal, klasör ve dosya adları okunur; aynı adlı dal ile etiket karışmaz; kaynakta geri çekilen sürüm beklemede kalmaz; denetim sürerken düzenlenen şablonun üzerine yazılmaz; siz incelerken başka sürüm bulunursa o sürüm sorulmadan alınmaz; dosyada değişen web portu izlenir; 30 soruyu aşan güncelleme sessizce kesilmez, bildirilir.
- Panelin okuyamadığı için sıradan çıkardığı iş artık bildirilir.
- Uzun süre kapalı kalan bir sunucu, kaçırdığı gecelik ve haftalık işleri (yedek, bakım, denetimler) açılınca bir kez yapar. Daha önce altı saatten eski olanlar atlanıyordu.
- Yalnız VPN'e açık portların güvenlik duvarı kurallarını başka bir program silerse panel onları yarım saat içinde yeniden koyar.
- Dışarı gönderilen denetim günlüğü satırları sunucunun kimliğini (`serverId`) ve kendi işaretini (`uid`) taşır; eski bir yedek geri yüklenince satırlar karışmaz.
- API'de `GET /jobs/{id}`, hazır olmayan servisleri `notReady` alanında söyler.
- Docker'ı hiç kurulmamış bir sunucuda yedekler artık **Eksik** değil, **Başarılı** biter.
- Panel sunucuda derlenirken Node'un başlık dosyaları nodejs.org'dan ikinci kez indirilmez; o indirme kesilince kurulum ya da güncelleme yarıda kalıyordu.

## [1.93.2] - 2026-12-30

### Düzeltmeler

- Saatler süren bir işin (büyük bir yedek gibi) kaydı ve günlüğü, o sırada iki yüzden çok kısa iş bittiyse iş sürerken siliniyordu. Süren işler artık hiç silinmez.
- Dışarıdaki günlük sunucusuna gönderilmeyi bekleyen denetim satırları, saklama süresi dolunca gönderilmeden siliniyordu. Artık beklerler. Günlük üst sınırına ulaştığı için silinen satır olursa sayısı **Ayarlar › Denetim günlüğü** sekmesinde yazar ve bildirim gelir.
- Panel güncellemesinde veritabanı değişikliği birbirine bağlı kayıtları koparırsa değişiklik artık bütünüyle geri alınır ve panel önceki sürümde kalır. Daha önce bu yalnız günlüğe yazılıyordu.
- Bir yığın başlatıldıktan sonra hiç kapsayıcısı yoksa iş artık başarılı görünmez, hatayla biter.
- Mağazaya kaynaktan şablon eklerken adında `/` olan dallar (`feature/giris` gibi) doğru okunur; depodaki bir klasörün adresi de verilebilir. Adında Türkçe harf olan bir dal, kendinden sonraki dalların bulunmasını engelliyordu. Bozuk yazılmış bir adres hata sayfası yerine uyarı verir.

### Değişenler

- Güvenlik duvarını kapatma penceresi, yalnız VPN'den açılan portların da internete açılacağını söyler.
- Her sürümle birlikte, içindeki paketlerin listesi (SBOM, CycloneDX) yayınlanır.

## [1.93.1] - 2026-12-30

### Güvenlik

- İstek sınırı ve WAF için kullanılan Caddy derlemesinde, OpenTelemetry izleme kitaplıklarında yeni duyurulan üç açık kapatıldı. Panel izlemeyi kullanmaz; açıklar yalnız Caddy'de izlemeyi kendisi açanları etkiler. Güncelleyin; bu korumalar açıksa ardından **Ayarlar › Bağımlılıklar** sekmesinde Caddy koruma derlemesini de güncelleyin.

## [1.93.0] - 2026-12-30

### Eklenenler

- DNS sağlayıcısı olarak Cloudflare'in yanında DigitalOcean ve Hetzner de bağlanabilir (**Ayarlar › DNS**). Site ve posta kayıtları ile joker sertifikalar üçünde de aynı şekilde çalışır; önbellek temizleme yalnız Cloudflare'dedir.
- Panele geçiş anahtarıyla (parmak izi, yüz ya da cihaz PIN'i) girilebilir. **Ayarlar › Giriş güvenliği** sekmesinden eklenir; panelin alan adıyla ve HTTPS üzerinden açılmış olması gerekir. `sudo atc recover password` hesabın geçiş anahtarlarını da siler.
- Denetim günlüğünün her satırı dışarıdaki bir günlük sunucusuna da gönderilebilir: syslog (TLS) ya da HTTPS ile JSON. **Ayarlar › Denetim günlüğü** sekmesinden ayarlanır; sunucuya ulaşılamazsa satırlar bekler ve sırayla gider.
- Dockerfile'ı olmayan Python ve Go projeleri de kurulabilir (**Docker › Yığınlar › Depodan oluştur…**): Dockerfile'ı panel yazar. Django, FastAPI, Flask ve benzerleri kendiliğinden tanınır; başka bir başlatma komutu `Procfile` ile verilir.
- **Yalnız oturmuş sürümleri öner** (**Ayarlar › Güncellemeler**): bir sürüm, yayınlanmasının üstünden yedi gün geçince önerilir; güvenlik düzeltmesi içerenler hemen önerilir.

### Değişenler

- Sürümler artık amd64 ve arm64 için derlenmiş olarak yayınlanır; kurulum ve güncelleme sunucuda derleme yapmaz, bunun için bellek ve takas alanı istemez. 1.92.0'dan 1.93.0'a geçerken son kez sunucuda derlenir. Sunucuda derlemek isteyen `ATC_BUILD=1` kullanabilir.

### Düzeltilenler

- **Ayarlar › Bağımlılıklar** sekmesindeki sistem paketleri (PHP, nginx, curl ve benzerleri) **Güncelle…** ile güncellenemiyordu; panel "Bağımlılık geçersiz." diyordu.

## [1.92.0] - 2026-12-30

### Güvenlik

- İstek sınırı ve WAF için kullanılan Caddy derlemesinin kitaplıklarında bilinen dört açık kapatıldı. Güncelleyin; bu korumalar açıksa ardından **Ayarlar › Bağımlılıklar** sekmesinde Caddy'yi de güncelleyin.
- E-posta bildirimlerini gönderen kitaplık, kötü niyetli bir posta sunucusunun paneli uzun süre meşgul edebildiği bir açığı gideren sürüme yükseltildi. Güncelleyin.

### Eklenenler

- MongoDB artık tek üyeli bir replica set olarak kurulur: transaction ve change stream isteyen uygulamalar (Prisma gibi) çalışır. Daha önce kurulan veritabanlarında **Ayarlar › Replica set** ile açılır; açmadan önce uygulamaların bağlantı dizesine `&directConnection=true` ekleyin.

### Düzeltilenler

- Diski katmanlı dosya sistemi (overlay) olan bir sunucuda Docker Compose yığını oluşturulamıyordu (`mknod exited with 1`).
- `atc recover` komutları art arda çalıştırılınca systemd paneli yeniden başlatmayı reddedebiliyor, panel kapalı kalıyordu.
- Sertifika listesindeki geçerlilik tarihleri telefonda tirelerden bölünüyordu.

## [1.91.1] - 2026-12-29

### Kaldırılanlar

- Sürüm paketleri artık imzasız yayınlanır; `.sig` dosyası yoktur. 1.91.0 panelden her zamanki gibi güncellenir. 1.90.0 ve öncesinde kurulum komutunu bir kez çalıştırın: `curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh | sudo bash`. Ayarlar ve veriler korunur.

## [1.91.0] - 2026-12-29

### Değişenler

- Kurulum betiği ve panelin güncellemesi artık sürüm imzası aramaz. Paketin SHA-256 özetini ve istenen sürüm olduğunu denetler; özeti olmayan ya da tutmayan paket kurulmaz.
- **Bu, imzalı yayınlanan son sürümdür.** Panelinizi bu sürüme şimdi, her zamanki gibi panelden güncelleyin. 1.90.0 ve öncesi, bundan sonraki sürümlere panelden geçemez.

### Kaldırılanlar

- Anahtar değiştirme betiği, ara sürümlerden geçerek güncelleme ve “Sürüm imzası” belgesi.

## [1.90.0] - 2026-12-29

### Güvenlik

- Başka bir yöneticinin terminal oturumunu devralmak isteyen tarayıcı, izin yanıtı gelmeden o oturuma yazabiliyordu; bu, denetim günlüğüne de geçmiyordu. Artık onay ve kayıt tamamlanmadan hiçbir şey ulaşmaz. Güncelleyin.
- Yalnız size açılan mağaza sitesinin bağlantısı artık yedi gün sonra gerçekten biter ve **Bağlantıyı yenile…** ile değiştirilebilir. Var olan bağlantıların süresi güncellemeyle başlar. HTTPS yoksa panel uyarır. Güncelleyin.
- Kendi şablonunuz bir portu dışarı açıyorsa uygulama kapalı sitenin yanından görünüyordu. Panel böyle bir şablonu “yalnızca bana” seçeneğiyle kurmaz; sonradan açılan portu sitenin sayfasında gösterir. Güncelleyin.

### Eklenenler

- Yedekteki uygulama imajı haftalık provada gerçekten Docker'a yüklenir. “Dosya sağlam” ile “Docker'a yüklendi” ayrı yazılır.
- Yedeğin içeriği sayfası, depodan kurulan her uygulama için imajın aynısının mı geleceğini yoksa yeniden mi derleneceğini yazar.
- 1.87.0'dan önce alınmış yedek parçaları **Eski biçim** etiketini taşır.
- Sürüm betiği, imza anahtarını koruyan GitHub ayarlarını her etiketten önce denetler.

### Değişenler

- Posta alan adının DNS kayıtları yazılırken yapılacaklar önce diske kaydedilir: sağlayıcı ya da panel yarıda durursa eski kayıtlar kendiliğinden geri konur. Bu arada başkasının değiştirdiği kayda dokunulmaz.
- Parça listesi olmayan eski yedekler tek tek seyreltilmez; hepsi süresini doldurunca birlikte silinir.
- Mağazadaki Restic Server 1.4.0 eski biçimdeki yedekleri birlikte tutar. Mağazadan güncelleyin.

### Düzeltilenler

- Geri yükleme, aynı adı taşıyan başka bir imajı yedekteki imaj sayabiliyordu. Artık içeriğine bakılır; sunucudaki imajın üzerine yazılmaz.
- Yedekteki imajın bozuk bir katmanı provada fark edilmiyordu.
- Docker temizliği, listelendikten sonra başka bir imaja verilen etiketi silebiliyordu.

## [1.89.0] - 2026-12-29

### Güvenlik

- Yönetimi ilk gelene, herkesin bildiği bir parolayla ya da herkese açık olan mağaza uygulamaları kurulunca site önce yalnız size açılır; hazır olunca **Siteyi herkese aç…** dersiniz. Kurulu uygulamalar değişmez: hazır parolasını değiştirmediğiniz ya da yönetici hesabını kurmadığınız uygulamaya hemen bakın. Güncelleyin.
- Silinen ya da salt okunura düşürülen bir hesabın tarayıcısı bildirim almayı sürdürüyordu. Artık abonelik hesapla birlikte gider. Güncelleyin.
- Başka bir yöneticinin açık bıraktığı terminal oturumu sorulmadan ve kaydedilmeden devralınabiliyordu. Artık açanın adı yazar, onay istenir ve denetim günlüğüne geçer. Güncelleyin.
- Salt okunur hesap, öteki sunucuların uyarı başlıklarında gizlenmesi gereken bir adresi görebiliyordu. Güncelleyin.
- Uptime denetiminin yolu, isteği başka bir adrese yöneltebiliyordu. Güncelleyin.
- Erişim günlüğünde daha çok gizli değer adı maskelenir; **Adres sorgusunu da yaz** kapatılırsa sorgu hiç yazılmaz. Güncelleyin.
- SFTP diski eklenirken sunucunun parmak izi gösterilir ve onaylatılır. Güncelleyin.
- Dağıtım webhook'unun yanlış imza sınırı IPv6'da tek adresi değil ağı sayar. Güncelleyin.

### Eklenenler

- Posta sertifikasıyla birlikte değişen MTA-STS politikasının DNS'teki numarası kendiliğinden yenilenir; yenilenemezse kritik bildirim gelir.
- Kendi mağaza şablonlarınızda `web` içindeki `unclaimed` alanı, sitenin önce yalnız kurana açılmasını sağlar.

### Değişenler

- Posta alan adının DNS kayıtları ya bütün olarak yazılır ya hiç: biri reddedilirse yazılanlar geri alınır, geri alınamayanın adı söylenir.
- Güvenlik ve Posta sayfaları Docker listesini paylaşır ve daha çabuk açılır; 24 saatlik kullanım grafiği uygulama sayısı arttıkça yavaşlamaz.
- Mağazadaki Vikunja 1.0.1 artık root olarak çalışmaz. Mağazadan güncelleyin.

### Düzeltilenler

- Haftanın günü pazarla başlayan ya da yedi günü birden sayan bazı zamanlar (`0 3 * * 0-2`) kaydedilemiyordu.
- İki yönetici aynı görevi değiştirdiğinde, reddedilen değişiklik ötekinin kaydettiğini geri alabiliyordu.
- Aynı anda verilen iki panel güncellemesinden ikincisi artık baştan reddedilir.
- Cloudflare'de çok sayıda alan adı ya da kayıt varsa hepsi okunur; hız sınırında istek yeniden denenir.
- Bir süreci sonlandırırken ya da dosya okurken, seçtiğinizin yerine geçmiş başka bir sürece ya da dosyaya dokunulmaz.
- Telefonda **Benim IP'mi ekle** düğmesi uzun IPv6 adreslerinde taşmıyor.
- Ekran okuyucu menüyü ve kapatma düğmesini Türkçe arayüzde İngilizce okumuyor.

## [1.88.2] - 2026-12-29

### Değişenler

- Sunucuyu yeniden başlatırken ya da kapatırken bir yedek, geri yükleme, paket yükseltmesi veya dağıtım sürüyorsa pencere onu adıyla söyler ve yarıda kesmek için ayrıca onay ister.
- Bir kapsayıcının belleğini, portunu ya da başka bir ayarını düzenlemek imajını artık güncellemez; imaj deposuna erişilemese de ayar kaydedilir. Yeni imaj için **Güncellemeleri indir ve uygula…** kullanılır.
- **Tümünü sil…** ile bir öğenin yedekleri silinirken yalnız bu sunucunun aldığı yedekler gider. Aynı depoyu kullanan öteki sunucuların yedekleri kalır ve pencere onların sayısını yazar.
- Haftalık yedek denemesi, yedeğe konmuş imajları da açıp denetler.
- Mağaza güncellemesi, daha önce yanıt veren sayfa 10 dakika içinde yanıt vermezse önceki sürüme döner.

### Düzeltilenler

- Başarısız bir dağıtımdan sonra önceki sürüm, hatalı ortam değişkenleriyle başlatılıyordu. Artık çalıştığı değişkenlerle başlar; sonradan kaydettikleriniz silinmez ve günlükte adları yazar.
- `package.json` dosyasının yerine bir boru (FIFO) koyan uygulama bütün uygulamaları yöneten pm2'yi durdurabiliyordu.
- pm2'nin uygulama listesi elektrik kesintisinde yarım kalabiliyordu ve uygulamalar açılışta gelmiyordu. Artık bütün olarak yazılır; okunamayan liste boş sayılmaz.
- Bir kapsayıcı değiştirilirken Docker yanıt vermez olursa eski kapsayıcı ancak panel yeniden başlayınca geliyordu. Artık artan aralıklarla yeniden denenir ve bildirilir.
- Yığın başlatıldıktan sonra servislerin durumu okunamazsa iş başarılı sayılıyordu.
- Geri alınan bir güvenlik duvarı ya da SSH ayarının kaydı dolu diskte kalabiliyor ve sonraki bir ayarın üzerine yazılabiliyordu.
- Kuyruktaki bir dağıtım, veritabanı bir an yazmayı reddederse panel yeniden başlayana kadar bekliyordu.
- Yüklenen dosya, "tamam" denmeden önce diske yazılır.
- `atc restore` ile dönülen eski kopyadaki yarım işler (dağıtım, güncelleme, taşıma) yeni durumun üzerinde sürdürülmez.
- Aynı depoya yedekleyen birkaç sunucuda `atc restore` başka sunucunun panel kopyasını seçebiliyordu. Artık hangi sunucunun olduğu gösterilir.
- Tarihi ileride olan bir yedek, güncel yedeklerin saklama süresinden önce silinmesine yol açmıyor.
- Yedek deposunun onarımı önce dizini onarır; eksik dizin yüzünden sağlam yedekler silinmez.
- Başarısız ilk Dockerfile dağıtımları diskte imaj bırakmaz.
- Yavaş hatta 30 dakikadan uzun süren imaj indirmeleri, ilerleme sürdükçe kesilmez.

## [1.88.1] - 2026-12-29

### Düzeltilenler

- Takılan paneli ya da ajanı yeniden başlatan bekçi, kurulu sunucularda hiç denetim yapmıyordu. Artık her dakika denetler; bağlantı kuyruğu dolmuş bir süreci de takılmış sayar. `atc doctor` bekçinin gerçekten çalıştığına bakar.
- Sunucuda panelin kurmadığı bir `wg0` WireGuard bağlantısı varsa panel açılırken onu durdurup dosyasını siliyordu. Artık ona dokunmaz, VPN sekmesinde söyler. **Kendi WireGuard'ınız olan bir sunucuda güncellemeden önce `/etc/wireguard` klasörünün bir kopyasını alın.**
- Kurucu, güvenlik duvarı kurallarını `iptables-persistent` ile yöneten bir sunucuda bu paketi ufw için kaldırıyordu. Artık hiçbir şeyi değiştirmeden durur ve ne yapılacağını yazar; kurulum sunucudaki hiçbir paketi kaldırmaz.
- `atc restore` ile eski bir panel kopyasına dönüldüğünde, o kopyadan sonra alınmış veritabanı dökümleri panelin açılışında siliniyordu. Artık listeye yeniden eklenirler. Yazılması süren bir döküm, tamamlanana kadar asıl adını taşımaz.

## [1.88.0] - 2026-12-29

### Eklenenler

- Depodan derlenen uygulamalarda **İmajı da yedeğe koy** seçeneği var. Açıksa geri yükleme o gün çalışan imajın aynısını getirir; depo, paketler ya da taban imajlar değişmiş olsa bile.

### Değişenler

- Eksik imaj, kayıtlı taban imajlarıyla derlenemezse bugünkülerle eski adı altında sessizce derlenmez. Geri yükleme durur ve nedenini yazar; izin verirseniz yeni bir sürüm adıyla derlenir ve bildirilir.
- Docker temizliği imajları tek tek, pencerede sayılan listeye göre siler. Derleme önbelleğinin tümünün gideceğini ayrıca yazar.
- Docker temizliği penceresi hemen açılır; birimlerin içine en çok 45 saniye bakılır ve pencereyi kapatmak okumayı durdurur.
- Barındırılan uygulamaların bellek, işlemci ve işlem sayısı sınırları ayrı ayrı denetlenir. Bildirim hangisinin uygulanamadığını yazar; biri eksikse ötekiler yine uygulanır.
- Mağazadaki Restic Server 1.3.0: süre, her sunucunun ve her yedek türünün en yeni eksiksiz yedeğine göre sayılır. Yarım kalan yedekler ya da başka bir sunucu, son sağlam yedeği sildirmez. Mağazadan güncelleyin.

### Düzeltilenler

- Olağan bir Docker dağıtımında önceki sürüm geri getirilemezse yarım kalan iş unutuluyordu. Artık yeniden deneme sırasına girer.
- Docker temizliği, Docker'ın listesinde bulamadığı bir birimi boş sayabiliyordu. Artık bilinmiyor sayılır ve silinmez.
- Posta sunucusu kaldırılamadığında geri yazılacak DNS kayıtları, alan adına o an erişilemezse unutuluyordu; o arada elle değiştirdiğiniz bir kaydın da üzerine yazılıyordu. Artık yeniden denenir, sizin değişikliğiniz kalır ve bildirilir.
- Posta sunucusu kaldırılırken, panelin yazdığı sanılan DMARC kuralı silinebiliyordu. Artık yalnız panelin yazdığı kesin olan kural silinir.
- PHP uygulamaları, yalnız işçi süreçlerinin kullandığı bir kitaplık güncellendiğinde yeniden başlamıyordu.

## [1.87.1] - 2026-12-29

### Düzeltilenler

- Docker temizliği, uzantısı alışılmadık bir SQLite, Redis ya da DuckDB dosyası tutan adsız birimi siliyordu. Artık dosyaların adıyla birlikte başlangıcına da bakılır; dosyaları okunamayan ya da 20.000'den çok dosya tutan birim de korunur.

## [1.87.0] - 2026-12-29

### Güvenlik

- PHP uygulamaları, bir PHP eklentisinin, nginx'in ya da kullandıkları bir sistem kitaplığının güvenlik düzeltmesini uygulama yeniden başlatılana kadar kullanmıyordu; yalnız PHP programının değişmesine bakılıyordu. Güncelleyin, ardından çalışan PHP uygulamalarını bir kez yeniden başlatın. Bundan sonra yarım saat içinde kendileri yeniden başlar.

### Eklenenler

- Barındırılan uygulamaların bellek ve işlemci sınırları uygulanamadığında panel bildirim gönderir ve denemeyi sürdürür. Daha önce beş başarısız denemeden sonra vazgeçiyor, bunu yalnız günlüğe yazıyordu.

### Değişenler

- Docker temizliği yalnız pencerede gösterilenleri siler. Pencere açıkken liste değişirse hiçbir şey silinmez ve güncel liste gösterilir.
- Docker temizliği, imajların ortak katmanlarını ayırıp kesin boşalacak yeri de yazar. Okunamayan önbellek boyutu 0 değil, okunamadı olarak görünür. Silinemeyen öğeler nedenleriyle listelenir.
- Mağaza uygulaması kurarken, bağlantı adresinin içinde geçen parolalarda adresi bozan karakterler kabul edilmez. Böyle bir parola kurulumu bitiriyor, uygulama veritabanına bağlanamıyordu.
- Mağazadaki Restic Server 1.2.0: bir yedeğin bütün parçaları birlikte silinir ve sunuculardan birinin yanlış saati yedek sildirmez. Mağazadan güncelleyin.

### Düzeltilenler

- Docker temizliği, içinde SQLite, Redis ya da başka bir veritabanının verisi olan adsız birimleri ve içeriği okunamayan birimleri silebiliyordu. Artık bunlar korunur ve sayıları yazılır.
- Depodan derlenen bir uygulamanın eksik imajı, bugünkü Dockerfile yolu ve bugünkü taban imajlarla yeniden derleniyordu. Artık o sürümün kendi yolu ve taban imajları kullanılır.
- Yedekteki commit depoda kalmadığı için yeni kod derlendiğinde, imaj eski sürümün adını taşıyor ve kayıt eski commit'i gösteriyordu.
- Yarım kalan bir Docker dağıtımının toparlanması bir kez başarısız olunca unutuluyordu. İlk dağıtım compose dosyası yazılmadan kesilirse toparlama hiç bitmiyordu.
- Posta sunucusu kaldırılırken alan adının başka posta sunucuları varsa SPF kaydındaki `mx` siliniyordu; DMARC ve TLS raporu kayıtları, başka rapor adresleri olsa da tümüyle siliniyordu.
- Posta sunucusunun DNS kayıtları silinirken sağlayıcı yarıda hata verirse ya da sunucu kaldırılamazsa silinen kayıtlar geri yazılır.
- Son PHP sürümü kaldırılırken, sizin kurup kapalı tuttuğunuz nginx de kaldırılabiliyordu. Önceden kurulu paketlerin listesi okunamazsa artık hiçbir paket silinmez.

## [1.86.1] - 2026-12-28

### Düzeltilenler

- Docker temizliği, silmediklerini de silinecek diye sayıyordu: adı daha yeni bir imaja geçmiş ama bir kapsayıcının hâlâ çalıştırdığı imajlar ve içinde veritabanı verisi olan adsız birimler. Pencere artık yalnızca silinecekleri sayar, korunan adsız birimleri ayrıca yazar.
- Derleme önbelleğini temizlemek, imajlarla paylaşılan kayıtları ve derleyici imajlarını bırakıyordu. Artık kullanılmayan önbelleğin tamamı silinir.

## [1.86.0] - 2026-12-28

### Eklenenler

- Parola yazılan her alanda, yazılanı gösterip gizleyen bir düğme var.

### Değişenler

- Yeni parola belirleyen her form parolayı iki kez ister. WordPress yöneticisi, mağaza uygulamaları, site parolası ve yedek deposu bir kez soruyordu. Mağazada boş bırakılan parola yine kendiliğinden üretilir.

### Düzeltilenler

- Docker temizliğindeki **Tümü**, etiketi olan kullanılmayan imajları bırakıyordu. Artık durmuş kapsayıcıları, kullanılmayan bütün imajları, derleme önbelleğini ve kullanılmayan birimleri birlikte siler; pencere silinecek sayıyı buna göre yazar. Panelin derlediği uygulama sürümlerinin imajları korunur.

## [1.85.0] - 2026-12-28

### Güvenlik

- Redis ve Valkey veritabanlarının parolası, sunucuda çalışan başka programların görebildiği süreç listesinde duruyordu. 1.63.1 yalnız sağlık denetimini düzeltmişti. Güncelleyin, ardından var olan Redis ve Valkey veritabanlarında **Ayarlar** sekmesinden parolayı yenileyin; panel hangisinde gerektiğini veritabanının sayfasında söyler.
- Nextcloud, GlitchTip, Immich, Docmost ve Paperless-ngx önbelleklerini parolasız başlatıyordu; aynı sunucudaki başka bir uygulama onlara bağlanabiliyordu. Artık her birinin parolası vardır. Güncelleyin, ardından bu uygulamaları mağazadan güncelleyin; parola kendiliğinden üretilir.
- Başkasının şablonu, başka bir uygulamanın birimini ya da ağını adını yazarak isteyebiliyor, kurulum öncesi inceleme bunu göstermiyordu. Artık gösterir. Güncelleyin.
- Salt okunur hesaplar, olaylarda yöneticilerin adresini ve cihazını görüyordu. Güncelleyin.
- Davet formu, giriş formunun boyut ve süre sınırının dışındaydı. Güncelleyin.
- Sertifika işlerinde kullanılan `node-forge` paketi, bilinen bir açığı kapatan 1.5.0 sürümüne yükseltildi. Güncelleyin.
- Sürüm paketi artık ikinci bir onaydan sonra imzalanır: depoya yazabilen çalınmış bir anahtar tek başına imzalı sürüm çıkaramaz. Güncelleyin.

### Eklenenler

- Panelin açılış sayfasındaki **Barındırılanlar** kartı uygulamaların, izlenen adreslerin ve son yedeğin durumunu gösterir.
- Posta sunucusunda dört saatten uzun süredir bekleyen posta olunca uyarı açılır.
- Bir hesabın rolü değişince ya da hesap silinince bildirim gider.
- Giriş sayfasındaki **Parolamı unuttum** satırı yeni parolanın nasıl belirleneceğini gösterir.

### Değişenler

- Uzun pencerelerde ana düğme en baştan görünür; aşağı kaydırmak gerekmez.
- Bir uygulamanın ya da sitenin ayarı siz düzenlerken başkası tarafından değiştirildiyse kaydınız onu silmez; panel bunu söyler ve sayfayı yenilemenizi ister.
- Panel boştayken diske daha az yazar. Aynı anda birçok sayfa açıldığında Docker'a tek istek gider.
- Güncellemeden önce alınan panel kopyalarının son altısı saklanır; önceden üçtü.

### Düzeltilenler

- **Bellek bitince koruma** büyüyen derlemeyi görmüyor, onun yerine çalışan uygulamaları sonlandırıyordu. Artık önce derleme sonlandırılır. Belleği alan bulunamazsa 10 dakikada en çok iki uygulama sonlandırılır ve bu bildirilir. İmaj derlemesi, boş bellek yetmiyorsa başlamaz.
- Mağaza uygulaması güncellenirken sunucu kapanırsa açılıştaki geri dönüş ajan hazır değilken deneniyor ve yarım kalabiliyordu; artık ajan beklenir ve yeniden denenir. Geri dönüş kaydının diske yazılması da beklenir.
- Yeni sürümü yayına aldıktan sonra kesilen site dağıtımı başarısız görünüyordu ve o sürüm yedeğe girmiyordu.
- Yedek gecikmişken yedek planı kapatılınca "yedek yeniden güncel" bildirimi gidiyordu.
- Site dağıtımı ve veritabanı işi bitince açık sayfa kendiliğinden yenilenmiyordu. Bazı işler listede ham adıyla görünüyordu.
- Kurulum ekranı anahtarın günlükte olduğunu söylüyordu. Artık anahtarı gösteren komutu yazar.
- Panelin tümüyle kaldırılmasını anlatan komutlar, sunucuda derlenen sitelerin klasörünü ve hesaplarını unutuyordu.
- [Panelin güvenliği](docs/panel-guvenligi.md) belgesi, salt okunur hesap olmadığını söylüyordu. Barındırılan uygulamaların ağda birbirinden ayrılmadığı da artık yazıyor.

## [1.84.2] - 2026-12-28

### Güvenlik

- 1.84.1'deki koruma bileşeni kurulduktan sonra, Caddy yeniden başlatılana kadar sitenin güvenlik duvarı takılan isteğin içeriğini günlüğüne yazmayı sürdürüyordu. Güncelleyin; bu arada yazılanlar da silinir.
- Salt okunur hesaplar, **Sunucu › Servisler** sekmesindeki süreç listesinde programların komut satırını görüyordu; orada bir veritabanı parolası da durabilir. Artık yalnız programın adını görürler. Güncelleyin; salt okunur hesap verdiyseniz Redis ve Valkey veritabanlarının parolasını yenileyin.

### Düzeltilenler

- Yeni sürümü ilk açılışta birkaç kez kapanıp sonra çalışan mağaza uygulaması güncellenemiyordu: panel her seferinde eski sürüme dönüyordu. Jellyfin 10.10'dan 10.11'e böyle geçemiyordu. Artık servisin 10 saniye kesintisiz ayakta kalması beklenir; 45 saniyede bunu başaramazsa eski sürüme dönülür.

## [1.84.1] - 2026-12-28

### Güvenlik

- PHP uygulamasının klasöründeki `.PHP`, `.phtml`, `.phps` ve `.inc` gibi dosyalar kaynak kodu olarak dışarıya veriliyordu; artık verilmez. Güncelleyin ve PHP uygulamalarınızı yeniden dağıtın.
- WordPress'in yükleme klasörüne konmuş bir PHP dosyası, adresinin sonuna yol eklenince çalıştırılabiliyordu. Güncelleyin ve PHP uygulamalarınızı yeniden dağıtın.
- Aynı sunucudaki başka bir program, PHP uygulamasına ziyaretçi adresini ve HTTPS bilgisini uydurabiliyordu; uygulama artık yalnız Caddy'nin bildirdiğine inanır. Güncelleyin ve PHP uygulamalarınızı yeniden dağıtın.
- PHP paketlerinin güvenlik yamaları sunucunun günlük otomatik yamalarına dahil değildi; artık dahildir ve yamadan sonra uygulama kendiliğinden yeniden başlar. Güncelleyin.
- Sitenin güvenlik duvarı, takılan isteğin içeriğini sunucudaki günlüğüne olduğu gibi yazıyordu; bu bir parola da olabilir. Artık yalnız kuralın numarası ve adı yazılır, eski kayıtlardaki içerik silinir. Güncelleyin; koruma bileşeni o gece kendiliğinden yenilenir, beklemek istemezseniz **Sunucu › Bağımlılıklar** sekmesinden yenileyin.
- Salt okunur hesaplar, bazı sayfalarda komut çıktısı içerebilen ham hata metinlerini, **İzleme** sayfasının verisinde de uygulamaların sağlık adresini soru işaretinden sonrasıyla birlikte alabiliyordu. Güncelleyin.

### Eklenenler

- **Sunucu › Ayarlar** sayfasındaki otomatik yamalar kartı, yamaların kapsamadığı depoları yazar.
- Bellek sınırında ikinci kademe: sınırın bir buçuk katına çıkan uygulamanın süreci hemen sonlandırılır, uygulama yeniden başlar ve panel bildirir. Sınır yazılmamış uygulama sunucu belleğinin en çok %80'ini, PHP uygulaması istek başına bellek ile eşzamanlı istek sayısının çarpımından 256 MB fazlasını kullanabilir.
- Yedek sunucusu uygulaması (1.1.0), üç gün temizlik yapamazsa ya da diski %95 dolarsa sağlıksız görünür; o makinedeki panel bunu bildirir.
- Posta sunucusunu kurarken, 25 numaralı portu tutan Postfix ya da benzeri bir program varsa sayfa onu kapatmayı önerir ve onayınızla kapatır.
- Posta sunucusu kaldırılırken, onu gösteren DNS kayıtları listelenir ve onayınızla Cloudflare'den silinir.
- Karşı sunucu postayı almadığında panel yanıtı okur: nedeni ve yapılacakları adım adım, gerekli metinlerle birlikte yazar. Deneme postasında ve bekleyen postalarda görünür.

- **Yedekler › Genel bakış**: son yedek uyarıyla ya da hatayla bittiyse yanındaki simge, hangi parçada ne olduğunu ve ne yapmanız gerektiğini bir pencerede gösterir. Aynı açıklama geçmişteki her yedeğin ayrıntısında da vardır.

### Değişenler

- **Öteki sunucular** menüden kalktı; menünün üstünde, Dosyalar'dan sonraki simgeyle her sayfanın üzerinde açılır.
- Kullanım belgesinin simgesi sayfa başlığının solundadır.
- **Posta › Teslim puanı** sekmesinde her eksik, puanına göre sıralanmış bir iştir; nerede yapılacağı, adımları ve kopyalanacak değerler yazar.
- Posta kutusu parolası, kurulumda ve kutu ekler ya da parola değiştirirken iki kez yazılır.
- Dockerfile'dan kurulan uygulamada **Geri al…**, imajı o sürümün çalıştığı ayarlarla başlatır; önceden bugünün ayarlarıyla başlatıyordu.
- Silinemeyen depo denetimi yalnız bir veri dosyasıyla değil, yedeği oluşturan her türden bir dosyayla ve depo kaydıyla yapılır.

### Düzeltilenler

- Dockerfile'dan kurulan uygulama, imajı olmayan bir sunucuya geri yüklenirken deponun son hâlinden derleniyordu. Artık yedekteki commit derlenir; o commit bulunamazsa onayınız olmadan başka sürüm kurulmaz.
- Panel ya da sunucu kapandığı için yarım kalan ilk Dockerfile dağıtımı temizlenmiyordu.
- Başarısız dağıtımdan sonra geri getirilen önceki sürümün yanıt verip vermediği denetlenmiyordu.
- Bir sürecin hâlâ kullandığı PHP sürümü kaldırılabiliyordu.
- PHP sürümü kaldırılırken, panelden önce sizin kurduğunuz PHP paketleri de silinebiliyordu.
- Yedek sunucusu uygulamasının saklama süresi, bir yedeğin dosyalarını ve veritabanlarını aynı gün silmediği anlarda yedeği eksik bırakabiliyordu; ileri tarihli bir yedek de eskilerin erken silinmesine yol açabiliyordu.
- Bir uygulama geri yüklenirken ona bağlı veritabanında aynı anda başka bir iş başlatılabiliyordu.
- Tablolarda ikinci sütun, yanında boş yer varken daralıyor ve içindeki metin bölünüyordu.
- BuildKit bulunmayan sunucuda başarısız her Dockerfile derlemesi arkasında durmuş bir kapsayıcı bırakıyordu.

## [1.84.0] - 2026-12-28

### Eklenenler

- Uygulama mağazasına 27 uygulama: Actual Budget, Audiobookshelf, Beszel, BookStack, changedetection.io, Docmost, draw.io, Etherpad, Firefly III, Forgejo, GlitchTip, Gotify, HedgeDoc, Immich, Joomla, Kavita, Keycloak, Kimai, linkding, Linkwarden, Memos, Miniflux, Navidrome, Node-RED, Planka, Pocket ID ve Vikunja. Hepsi sabit sürümle gelir, x86_64 ve ARM sunucuda çalışır.
- İngilizce belgeler: README ve bütün belgeler İngilizcedir de ([English](README.en.md)); paneldeki kitap düğmesi, panelin dilindeki belgeyi açar.
- İngilizce kurulum: `install.sh --lang en` ile kurucu, sonra da `atc` komutları (`doctor`, `update`, `backup`, `restore` ve ötekiler) İngilizce konuşur. Sonradan `sudo atc setup --lang en --yes` ile de değişir; varsayılan Türkçedir.

### Değişenler

- Panel, dili adreste yazmayan bir bağlantıyı en son kullandığınız dilde, ilk girişte tarayıcınızın dilinde açar. Bildirimlerin dili, kurulum sihirbazını tamamladığınız dille başlar.

### Düzeltilenler

- Sertifikasını sistemin tanıdığı özel bir kurumun verdiği yedek sunucusuna bağlanılamıyordu (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`); ajan da artık sistemin güvendiği kurumlara güvenir.
- Mağazadan kurulan Ghost, listmonk ve Umami, veritabanı hazır olmadan başladığı için yavaş bir sunucuda kurulum hatayla bitebiliyordu. Veritabanı kullanan on uygulama artık veritabanı yanıt verince başlar; kurulu olanlara güncelleme olarak sunulur.
- Telefonda mağazanın **Kurulu** listesinde uygulama adları harf harf bölünüyordu.
- "Depoyu incele" artık `Thumbs.db` dosyasını ve Laravel'in `public/storage` bağlantısını kalıcı yol olarak önermez; ikincisi `php artisan storage:link` komutunu durduruyordu.

## [1.83.0] - 2026-12-28

### Eklenenler

- Silinemeyen yedek deposu: **Yedekler › Depolar › Depo ekle** penceresinde **Yedek sunucusu** seçilebilir. Bu sunucuyu ele geçiren biri oradaki eski yedekleri silemez ve değiştiremez; süresi dolanları yedek sunucusu siler.
- Panel, yedek sunucusunun silmeyi reddettiğini bağlanırken ve her yedekten önce deneyerek denetler; artık reddetmiyorsa ana sayfada uyarır.
- Uygulama mağazasında **Restic Server**: başka bir sunucunun yedeklerini saklar, saklama süresini kendisi uygular.

## [1.82.0] - 2026-12-28

### Eklenenler

- PHP uygulamaları: yeni uygulama formunda **Çalışma ortamı › PHP** seçilir. Git deposundan ya da arşivden dağıtım, Composer, push ile yayına alma, önceki sürüme dönme, kalıcı yollar, ortam değişkenleri, günlükler, yedek ve site bağlama Node uygulamalarındaki gibidir. "Depoyu incele" PHP projesini, istediği sürümü ve yayınlanacak klasörü kendisi bulur.
- WordPress kurma: **Çalışma ortamı › WordPress (PHP)**. Son sürüm indirilir, veritabanı açılır, kurulum sihirbazı tamamlanır; geriye site açmak kalır.
- Laravel deposunda `APP_KEY` doğru biçimde üretilir, `storage` kalıcı yol olur, hata ayıklama kapalı gelir.
- Her PHP uygulaması kendi sunucu hesabıyla ve kendi PHP-FPM ile nginx süreçleriyle çalışır; bir uygulama ötekinin dosyasını okuyamaz. İstek başına bellek, en büyük dosya, en uzun istek süresi ve aynı anda işlenen istek sayısı uygulamanın ayarlarındadır.
- **Uygulamalar › Sürümler** sekmesinden PHP 7.4–8.6 kurulur ve kaldırılır; sürümler yan yana durur. Eksik sürümü ilk dağıtım kendisi kurar.

### Değişenler

- **Node sürümleri** sekmesinin adı **Sürümler** oldu.

## [1.81.0] - 2026-12-28

### Eklenenler

- Birden çok kullanıcı: **Ayarlar › Kullanıcılar** sekmesinden bir kişiyi davet edersiniz; kişi bağlantıyı açıp kendi parolasını belirler. Bağlantı 72 saat geçerlidir ve bir kez kullanılır.
- **Salt okunur** rolü: durumları, grafikleri ve listeleri görür, hiçbir şeyi değiştiremez. Terminale, dosyalara, günlüklere, parolalara ve ayarlara ulaşamaz. Bugünkü hesaplar yönetici olarak kalır.
- Yönetici bir hesabın rolünü değiştirir, oturumlarını kapatır ya da hesabı siler. Denetim kaydı işi yapanın adını taşır.

## [1.80.0] - 2026-12-28

### Eklenenler

- Dockerfile'ı olan bir Git deposundan uygulama kurma: **Docker › Yığınlar › Depodan oluştur…** Panel depoyu indirir, imajı sunucuda derler ve kapsayıcıyı başlatır. Push ile dağıtım, sağlık denetimi, başarısız dağıtımda önceki imaja dönme, önceki sürümü geri alma, kalıcı klasörler, bellek sınırı ve site bağlama aynı sayfadadır.
- Yedekten geri yüklenen böyle bir uygulamanın imajı sunucuda yoksa deposundan yeniden derlenir.

### Değişenler

- **Kullanılmayan imajları sil** temizliği, depodan derlenen uygulamaların geri dönülebilecek imajlarına dokunmaz.

## [1.79.7] - 2026-12-28

### Güvenlik

- Caddy ile Docker'ın paket depolarının imza anahtarı artık bilinen parmak iziyle karşılaştırılır; başka bir anahtar gelirse kurulum durur. Yeni kurulumları etkiler. Güncelleyin.
- Mağazadaki Mealie, NocoDB, code-server, Stirling PDF ve Metabase artık belirli bir sürümle kurulur; üreticinin o gün yayınladığı denenmemiş sürüm gelmez. Kuruluysa Uygulama mağazası › Kurulu sekmesinden güncelleyin.
- Panelin servisi ayrıcalık tutmaz, aygıt açamaz ve çekirdek ayarlarına yazamaz. Güncelleyin.
- Güvenlik duvarı kapalıyken uygulamaların kendi portlarının da dışarıdan açıldığı artık kurulumun sonunda, `sudo atc doctor` çıktısında ve Güvenlik sayfasında yazar. Duvarınız kapalıysa açın. Güncelleyin.
- Alan adı olmadan kurulan panelin ilk açılışında bağlantının şifresiz olduğu ve SSH tüneliyle nasıl şifreli açılacağı söylenir. Güncelleyin.

### Eklenenler

- `sudo atc doctor`, güvenlik duvarında 80 ya da 443 kapalıysa uyarır.
- Kurulum belgesine **Kurulum betiği durduysa** ve **Tam silme** bölümleri eklendi. `install.sh --help` bütün seçenekleri yazar.
- Katkı kuralları: `CONTRIBUTING.md`.

### Değişenler

- **Sunucular** sayfasının adı **Öteki sunucular** oldu; **Sunucu** sayfasıyla karışıyordu. İngilizce arayüzde **Panel** yerine **Dashboard**, **Uptime** yerine **Monitoring** yazar.
- Uzun listeler 25'erli sayfalara bölünür; siteler ve kapsayıcılar sayfası büyük sunucuda daha çabuk açılır.
- Bir şeyi eksik kalan yedeğin durumu **Uyarılı** yerine **Uyarıyla bitti** diye yazılır.
- Güvenlik, Siteler, Yedekler ve Posta sayfaları her açılışta sunucuda daha az program başlatır.
- Veritabanına her geri yüklemeden önce mevcut verinin yedeği alınır; PostgreSQL ve Redis'te bu yalnızca öneriliyordu.
- Mağaza güncellemesi geri alınınca verilerin geri alınmadığı ve hangi yedeğin gerektiği yazılır.

### Düzeltilenler

- Çok eski bir sürüm, arada yüzden fazla sürüm varsa panelden güncellenemiyordu. 1.43.1 ve öncesi yine de en yeni `install.sh` ile elle güncellenmelidir.
- Silinmiş bir uygulamanın, sitenin, kapsayıcının ya da veritabanının bağlantısı açıklama yapmadan listeye götürüyordu; artık kaydın olmadığı söylenir.
- Arama, Dosyalar ve Terminal pencereleri kapanınca klavye odağı sayfanın başına düşüyordu; açıldığı yere döner.
- Ekran okuyucular ana menüyü gezinme bölümü olarak bulur. Sağ alttaki iş düğmesi kaç işin başarısız olduğunu söyler.
- Kuyruktaki okunamayan tek bir bildirim, kanalının arkasındaki bütün bildirimleri durduruyordu.
- Kaydı bozuk tek bir uygulama, Git hesapları sekmesini kapatıyordu.
- Tanınmayan bir programın oturumu "browser · os" diye görünüyordu; **Bilinmeyen cihaz** yazar.
- AWS, Oracle ve Google Cloud gibi yerlerde kurulum, dışarıdan açılmayan iç adresi gösteriyordu. Varsa genel adres gösterilir, yoksa ne yazılacağı söylenir.
- systemd olmayan bir sistemde ya da panelin portu doluyken kurulum dakikalar sonra duruyordu; artık hiçbir şeyi değiştirmeden durur.
- Kurulumu yarıda kalan sunucuda `atc doctor` komutu yoktu.
- Panelin veritabanı güncellenirken yeniden kurulan bir tablo, ona bağlı kayıtları silebilirdi.
- İki belge kurtarma komutunu yanlış yazıyordu; doğrusu `sudo atc recover …`.
- Panelin bekçisi sunucunun günlüğüne dakikada iki satır yazıyordu.
- Lisans bildirimi pm2'nin nasıl kullanıldığını eksik anlatıyor, koruma bileşeninin parçalarını saymıyordu.

## [1.79.6] - 2026-12-28

### Güvenlik

- Veritabanı parolaları, panel bir veritabanına bağlanırken sunucudaki her hesabın görebildiği komut satırında duruyordu. Artık orada yazmazlar. Sunucunuzda başkasının uygulaması çalışıyorsa veritabanı parolalarını yenileyin. Güncelleyin.
- Panel yeniden başlarken iç portunu (3900) sunucudaki başka bir program alabiliyor, Caddy de panelin ziyaretçilerini ona gönderiyordu. Caddy panele artık yalnız panelin açabildiği bir soketten ulaşır. Güncelleyin.
- Tek bir uygulama, kendi sürecinden gönderdiği bir mesajla pm2'yi ve onunla bütün uygulamaları durdurabiliyor ya da pm2'deki adını değiştirip panelden saklanabiliyordu. pm2 artık uygulamalardan mesaj almaz. Koruma pm2 yeniden başlayınca etkinleşir: Güncelleyin, sonra uygun bir zamanda Ayarlar › Güncelleme sayfasından pm2'yi yenileyin.
- Tar arşivindeki bir aygıt dosyası açılıp uygulamanın hesabına veriliyordu; uygulama bununla sunucunun diskine erişebilirdi. Dosya, klasör ve bağ dışında bir şey içeren arşiv artık açılmaz. Güncelleyin.
- Bir uygulama `releases` klasörünün yerine bağ koyarsa, kayıtsız sürüm klasörlerini silmek başka bir uygulamanın klasörlerini silebiliyordu. Güncelleyin.
- Genel erişim günlüğüne istek başlıkları da yazılıyordu; GitLab'ın webhook sırrı bunların içindedir. Artık yazılmaz. GitLab ile otomatik dağıtım kullanıyorsanız sırrı yenileyin. Güncelleyin.

### Eklenenler

- Caddy ve Docker'ın yeni sürümü çıkınca bildirim gelir. Her gün kurulan güvenlik yamaları bu ikisini kapsamaz; ayar sayfası da artık bunu söyler.
- Açık bir uyarı susturulabilir: açık kalır ama hatırlatılmaz. Durum ağırlaşırsa ya da düzelip yeniden bozulursa yine bildirilir.
- Panelin adresi değiştirilirken yeni adın bu sunucuya yönlendiği denetlenir. Yönlenmiyorsa panel eski adresinde kalır; isterseniz yine de değiştirirsiniz.

### Düzeltilenler

- **Bellek azalınca, belleği tüketmeyen bir veritabanı durdurulabiliyordu.** Bellek koruması artık mağaza uygulamalarının ve yığınların veritabanlarını da tanır ve onları en sona bırakır; yeni başlayan bir kapsayıcıyı hızla büyüyor saymaz.
- `node` ile başlayan ama birden çok komut içeren `start` betikleri (`node a.js && node b.js`) ve `node -r dotenv/config server.js` çalışmıyordu. `prestart` ve `poststart` betikleri de sessizce atlanıyordu.
- Geçerli bazı Compose dosyaları "servis yok" diye geri çevriliyordu: dört boşluklu girinti, satır sonu yorumu, tırnaklı servis adı, JSON biçimi. Mağaza kaynağında da YAML çapaları artık okunur.
- MySQL veri düzenleyicisi `utf8mb4_unicode_ci` kullanan tablolarda süzerken ve satır kaydederken hata veriyordu.
- Yıldızlı yönlendirme adresin `?` sonrasını düşürüyor, kodlanmış karakterleri de bozuyordu.
- Depoda `feature/main` gibi bir dal varken `main` için yanlış sürüm görünebiliyordu.
- Adı benzeyen iki site, kaydı engelleyebiliyordu. Kaydedilemeyen bir site artık boş klasör bırakmaz.
- Yapıştırılan `.env` metninde satır sonundaki yorum değere giriyordu; `export` ile başlayan satır da artık okunur.
- Veritabanında yeni satır açarken bir alana boş metin yazılamıyordu.
- Redis'te çok öğeli bir değerin yalnız ilk 1000 öğesi gösteriliyordu; ekran artık bunu söyler.
- Dosya düzenleyicisi Windows satır sonlarını değiştirmez.
- Zaten var olan ad, çok uzun ad, bulunamayan alan adı ve geciken yanıt için hata metinleri artık arayüzün dilindedir.
- Az ziyaret alan bir sitenin erişim günlüğü 14 günden çok daha uzun süre saklanıyordu. Eski kayıtlar artık her gece ayrılır ve süresi dolunca silinir.
- Erişim günlüğünde Türkçe harfli arama sonuç vermiyordu; adresler de harfleriyle görünür.
- Yıldızlı alan adı olan bir site ve bakıma alınan bir site "yanıt vermiyor" diye bildiriliyordu. Parola korumalı sitede de yalnız parola ekranına bakılıyordu; artık arkasındaki uygulamaya bakılır.
- Süresi dolan bir sertifika, dosyası okunamadığında düzelmiş sayılıyordu.
- Sürekli yeniden başlayan bir servis için art arda "düzeldi" ve "çalışmıyor" bildirimi geliyordu. Zamanlanmış görevler de ikinci kez servis olarak bildiriliyordu.
- Sunucu meşgulken gelen push, birkaç denemeden sonra sessizce sıradan düşüyordu. Meşguliyet artık deneme sayılmaz; hiç başlatılamayan dağıtım bildirilir.
- Bir işin tuttuğu veritabanı, iş bittikten sonra da tutulmuş görünebiliyordu.
- Sunucunun saati bir süre ileri gittiyse bekleyen işler ve bildirimler o tarihe kadar gönderilmiyordu.
- Başarısız dağıtımın nedeni arayüzün dilinde yazılır.
- Caddy durdurulurken açık bağlantılar yüzünden uzun süre beklenmez.

## [1.79.4] - 2026-12-28

### Düzeltilenler

- **Uyarıyla biten yeni yedekler alındığı anda silinebiliyordu.** Saklama kuralı eski ama uyarısız yedekleri yenilerin önüne koyuyordu. Kural artık önce yalnız tarihe bakar; uyarısız yedekler ayrıca saklanır. Yedekleriniz uyarılı bitiyorsa güncelleyin.
- MongoDB kurulu bir sunucuda her yedek uyarılı bitiyordu: dökümün olağan ilerleme satırları uyarı sayılıyordu.
- Bir yığındaki PostgreSQL geri yüklenirken, veritabanı UTF-8 değilse aksanlı ya da Türkçe harf içeren satırlar kayboluyordu.
- Dosya düzenleyicisi UTF-8 olmayan bir dosyayı kaydederken Türkçe harflerini geri dönüşsüz bozuyordu. Böyle bir dosya artık düzenlemeye açılmaz; pencere nedenini ve ne yapılacağını yazar.

## [1.79.3] - 2026-12-28

### Düzeltilenler

- Panel güncellenmeden önce açılmış bir yedeğin **İçindekiler** sayfası güncellemeden sonra "Yedeğin içi okunamadı" diyordu ve ondan geri yükleme yapılamıyordu. Kopya artık yeni sürüme göre yeniden hazırlanır.
- Koruma bileşeninin dosyası taşındığında ya da adı değiştiğinde, koruma çalışmayı sürdürdüğü halde siteler bileşen yeniden kurulana kadar kapatılıyordu.
- Geri yükleme provasının kaydında yığınların dökümleri aynı adla görünüyordu; artık yığının ve hizmetin adı yazar.

## [1.79.2] - 2026-12-28

### Güvenlik

- İstek sınırı olan ya da saldırıları engelleyen bir site, koruma bileşeni çalışmadığında korumasız yayımlanıyordu. Artık 503 yanıtı verir ve listede **Kapalı: koruma yok** yazar; panel bileşeni kendisi yeniden kurmayı dener. Güncelleyin.
- Başka sunucuya kurulum iptal edildikten sonra da sürebiliyor, o sunucuda anahtar bırakabiliyordu. İptal her adımda geçerlidir ve verilen anahtar geri alınır. Güncelleyin.

### Değişenler

- **Geri yükleme öncesi yedek eksiksiz olmak zorunda.** Okunamayan dosya, tutarsız olabilecek kopya ya da uzak diske henüz ulaşmamış yükleme varsa geri yükleme başlamaz ve neyin eksik olduğunu yazar.
- Bu yedek alınırken panel kayıtlarının ya da sunucu yapılandırmasının değişmesi de geri yüklemeyi durdurur. Yerine konan klasörlere, geri yükleme bitene kadar dosya yöneticisinden yazılamaz.

### Düzeltilenler

- Koruma bileşeninin kurulu olduğuna ayar dosyasına bakılarak karar veriliyordu; artık çalışan Caddy'nin kendisine bakılır.
- **Günlüğü temizle…** sitenin güvenlik duvarı bulgularını bırakıyor, silemediği dosyayı söylemiyordu. Günlüğün her açılışında bütün bulgular baştan okunmuyor.
- Otomatik dağıtım açıldıktan hemen sonra gelen ya da panelin o anda kapanmasıyla yarım kalan bir push kaçabiliyordu.
- Aynı sunucuya iki ayrı adresle aynı anda yapılan kurulum, birbirinin anahtarını geçersiz kılıyordu.
- Güncelleme iki dakikadan uzun sessiz kalırsa panel, iş sürerken yeni işlere açılıyordu.
- Haftalık geri yükleme provası, deneyemediği veritabanı dökümlerini sessizce atlıyordu; artık adlarını ve nedenini kayda yazar.

## [1.79.1] - 2026-12-28

### Güvenlik

- Erişim günlüğü adresteki `token`, `password` gibi değerleri gizliyordu ama aynı değerler "gelinen sayfa" alanına açık yazılıyordu; orada da gizlenir. 1.79.0 kurduysanız eski satırları **Günlüğü temizle…** ile silin. Güncelleyin.
- `/eski/* /*` gibi hedefi sitenin kökü olan bir yönlendirme, içinde sekme karakteri olan hazırlanmış bir bağlantıyla ziyaretçiyi başka bir siteye götürebiliyordu. Güncelleyin.

### Eklenenler

- Güvenlik duvarına **Denetlenmeyen yollar**. **Engelle** seçiliyken WordPress'te sıradan bir yazı bile kaydedilemiyordu; tek çare kuralı bütün sitede kapatmaktı. Artık yalnız düzenleyicinin yollarını (`/wp-admin/*`, `/wp-json/*`) dışarıda bırakırsınız.

### Düzeltilenler

- Koruma bileşeni kurulurken pencerenin başlığı "… dağıtımı" yazıyordu. Kesinti süresi metinlerde 1-2 saniye görünüyordu; açık bağlantı varken birkaç saniyedir.

## [1.79.0] - 2026-12-28

### Eklenenler

- **Site başına erişim günlüğü.** Sitenin **Erişim günlüğü** sekmesinde gelen istekler görünür; yanıt koduna göre süzülür, adreste, IP'de ve tarayıcıda aranır. Kayıtlar 14 gün, site başına en çok 110 MB tutulur. Çerezler ve parolalar yazılmaz. Günlük her sitede açıktır, sekmesinden kapatılır.
- **İstek sınırı.** Sitenin yeni **Koruma** sekmesinde bir ziyaretçinin bir yola ne sıklıkta istek gönderebileceğini yazarsınız: `/login 10/1m`. Sınırı aşan 429 yanıtını ve kısa bir açıklama sayfasını görür.
- **Web uygulama güvenlik duvarı (WAF).** Aynı sekmede OWASP kurallarıyla SQL enjeksiyonu ve XSS gibi saldırıları tanır. Önce yalnızca izleyebilir, sonra engelletebilirsiniz; takılan istekler ve kural numaraları erişim günlüğünde görünür. Her sitede kapalı gelir.
- İkisi de Caddy'nin bu özellikleri içeren bir derlemesiyle çalışır. Panel onu siz isteyince kurar (yaklaşık 60 MB indirme, 100 MB bellek); istemeyen sunucuda paketin Caddy'si kalır. Kurulu derleme **Ayarlar › Bağımlılıklar**'da görünür ve geceleri yenilenir.

### Değişenler

- Sitelerin istekleri artık ortak `/var/log/caddy/access.log` dosyasına değil, sitenin kendi dosyasına (`/var/log/caddy/site-<kimlik>.log`) yazılır. Ortak dosyayı okuyan bir aracınız varsa yeni dosyalara çevirin.

## [1.77.2] - 2026-12-28

### Güvenlik

- **Bir IP adresini engelleyen güvenlik duvarı kuralı işe yaramıyordu:** listenin sonuna eklendiği için, öndeki izin kuralı o adresi içeri almayı sürdürüyordu. Artık başa eklenir. Daha önce eklediğiniz engelleri silip yeniden ekleyin. Güncelleyin.
- SSH portu değişip onaylandıktan sonra eski port güvenlik duvarında açık kalıyordu; panelin açtığı kural artık silinir. Güncelleyin.
- İki adımlı doğrulama etkinleştirildiğinde, yalnız parolayla açılmış öteki oturumlar sürüyordu; artık kapanır. Güncelleyin.
- Mağazadaki Vaultwarden 1.38.0, Grafana 13.4.1 ve listmonk 6.2.0 sürümüne geçti. Kurulu olanları **Mağaza › Kurulu** sekmesinden ayrıca yükseltin. Güncelleyin.

### Eklenenler

- Statik sitelerde `/hakkimizda` adresi `hakkimizda.html` dosyasını açar; sitenin kendi `404.html` sayfası kullanılır.
- Yönlendirmede `/eski/* /yeni/*`: yolun geri kalanı hedefe taşınır. Hedefteki `*` şimdiye dek olduğu gibi gönderiliyordu.
- E-posta, webhook ve ntfy kanallarında **İç ağdaki adrese izin ver**.
- Ulaşmayan push'lar kaybolmaz: panel saatte bir dalın son commit'ine bakar ve hiç dağıtılmamış olanı dağıtır. Panel yalnız VPN'e açıkken de böyledir.

### Düzeltilenler

- **Yığını silmek, verileri silmeyi seçmeseniz de klasöründeki verileri siliyordu.** Artık veriler kalır; pencere hangi klasör ve birimlerin gideceğini yazar.
- **Önceki sürüme dönüş eski kodu yeni ayarlarla başlatıyordu.** Artık o sürümün Node sürümü ve başlatma ayarları da geri gelir. Dönüş, süren yedek ve derlemelerin bitmesini beklemez.
- Var olan bir dosyanın üzerine yükleme, dosyanın sahibini ve izinlerini değiştiriyordu.
- İzlenen bir sitenin adresi değişince eski adresin uyarısı açık kalıyordu.
- Diskte yer olmadığı için başlayamayan dağıtım geçmişe yazılmıyor, bildirilmiyordu.
- MySQL ve MariaDB'de süresi dolan bir değişiklik için "durduruldu" deniyor, sunucuda sürebiliyordu. Artık gerçekten durdurulur ve geri alınır.
- Kurulumu yarıda kalan bir veritabanı her gece yedeği "eksik" gösteriyordu.
- Kritik uyarıları alan kanal, uyarının bittiğini öğrenmiyordu. Sınırda gidip gelen disk her seferinde yeniden kritik uyarı vermiyor.
- Uzun bir Telegram özeti yarım kesildiği için hiç gönderilmiyordu.
- Bilerek durdurulan kapsayıcı ile panelin yedek provası için açtığı kapsayıcı "çöktü" diye bildirilmiyor.
- Bilinen adresten girişi kilitlemeyen kural IPv6'da çalışmıyordu.
- Yarıda kesilen uzak sunucu kurulumu yeniden denenebilir ve artık durdurulabilir.
- Dışa aktarma dört dakika yerine otuz saniyede kesiliyordu; çok satırlı JSON değerleri tek kayıt tek satır kuralını bozuyordu.
- Veri sekmesi: `c0` ya da `k0` adlı sütunlara göre sıralama yanlıştı; MySQL BIT sütunları sayı olarak düzenlenir; PostgreSQL'de miras alan tablolarda düzenleme yalnız seçilen satırı değiştirir.
- Yüklediğiniz bir Redis dosyası, veritabanının şimdiki hali yedeklenmeden yerine konuyordu. Redis yedeği alınırken istemciler bekletilmiyor.
- Derlenen sitelerin paket önbelleği hiç temizlenmiyordu.
- Yaz saatine geçilen gece atlanan saate denk gelen zamanlanmış görevler o gün çalışmıyordu.
- Denetim günlüğünün tarih süzgeci panelin saat dilimine göre çalışır. Ağ grafiği VPN trafiğini iki kez saymaz.

## [1.77.1] - 2026-12-27

### Güvenlik

- **Kurulum, derlerken artık dışarıdan kod indirmez.** Panelin metinlerini okuyan eklenti sürümü sabitlenmeden bir CDN'den alınıyordu; artık öteki paketler gibi sürümü ve özetiyle kilitlidir. CDN yanıt vermediğinde derleme başarılı görünüyor, ama sayfalar açılmıyordu; metinler eksikse derleme artık durur ve eski sürüm çalışmayı sürdürür. Güncelleyin.
- **Kurulum anahtarı yalnız kendi sunucusuna gider.** Listedeki bir adresin arkasına başka bir sunucu geçtiğinde panel bunu fark etmiyor, ilk hesabı açan anahtar o sunucuya gösterilebiliyordu. Artık her denetimde sunucunun kimliğine bakılır; değiştiyse liste **Başka bir sunucu** der, bildirim gelir ve anahtar verilmez. Anahtar gösterilmeden hemen önce de kimlik yeniden sorulur. Güncelleyin.
- Yarıda kalan bir sunucu ekleme, öteki sunucuda kullanılmayan bir API anahtarı bırakıyordu; artık o anahtar silinir. Güncelleyin.

### Değişenler

- **Geri yüklemeden önceki yedek yalnız yerine konacak olanı alır**, plan onu kapsamasa da. Uygulamada veritabanı, sitede içine bağlanan disk de gelir. Yedek ile geri yükleme tek iştir: araya başka yedek giremez, bu sırada panelden bir değişiklik yapılırsa geri yükleme durur ve bunu söyler.
- **Hangi sunucuda alındığı bilinmeyen eski yedekler kendiliğinden silinmez** (1.69.0 öncesi). Yer açılması için Yedekler › Anlık görüntüler sekmesinde **Bu sunucunun say…** ile onaylayın.
- Yedek provasında bir parça denenemediyse denetim artık başarılı değil **Eksik** görünür ve nedeni bildirilir.
- Panel güncellemesi, süren iş kalmadığını gördüğü anda yeni işi durdurur; güncelleme başlarken araya yeni bir iş giremez.
- Dışa aktarma en çok 2 GB yazar ve aynı anda en çok iki tane çalışır.

### Düzeltilenler

- Yedek planının dışında bıraktığınız bir site, uygulama ya da kapsayıcı, **Önce şimdiki halini yedekle** açıkken bile yedeği alınmadan değiştirilebiliyordu.
- Veri sekmesinde bir satırı düzenlerken aynı değeri başka biri değiştirdiyse onun değişikliği sessizce eziliyordu; artık kayıt reddedilir ve söylenir. Redis ve Valkey anahtarlarında tür ile eski değer de denetlenir.
- Redis ve Valkey'de değer ile süre tek adımda yazılır; arada kesilen kayıt anahtarı süresiz bırakmaz.
- MongoDB'de adında nokta ya da `$` olan bir alanı düzenlemek belgenin tamamını yeniden yazıyordu.
- Aynı anda iki dışa aktarma birbirinin dosyasını silebiliyordu. Veritabanı, dışa aktarma bitene kadar korunur.
- İki panel aynı sunucuyu izlemeye başlayınca ikincisi birincinin anahtarını geçersiz kılıyordu.
- Aynı anda gelen iki ekleme, sunucu sayısı sınırını aşabiliyor ya da bir sunucuyu iki kez ekleyebiliyordu.

## [1.77.0] - 2026-12-27

### Eklenenler

- **Birden çok sunucu.** Yeni **Sunucular** sayfası, öteki sunucularınızın durumunu, kullanımını ve açık uyarılarını tek listede gösterir ve panellerini açar. Yanıt vermeyen sunucu için bildirim gelir. Her sunucu kendi paneliyle çalışmayı sürdürür; bu panel ötekileri yalnızca okuyabilen bir anahtarla izler.
- **Yeni sunucuya paneli buradan kurma.** **Sunucu ekle…** penceresinde **Panel kurulu değil** seçeneğiyle adresi ve SSH girişini yazarsınız; panel sunucuya bağlanır, aynı sürümü kurar ve sunucuyu listeye ekler. Kurulumdan önce sunucunun parmak izini onaylarsınız. Parola ya da özel anahtar yalnızca o kurulumda kullanılır, saklanmaz.
- `atc pair <ad>` komutu, başka bir panelin bu sunucuyu izlemesi için yalnızca okuyan bir anahtar oluşturur.
- REST API: `GET /alerts` açık uyarıları verir (yeni `alerts` izni); `GET /server` yanıtına disk, çalışma süresi, çekirdek ve uyarı sayısı eklendi.

## [1.75.0] - 2026-12-27

### Eklenenler

- **Veritabanının içi panelde.** Her veritabanının sayfasındaki yeni **Veri** sekmesi tabloları, koleksiyonları ve anahtarları gösterir. Kayıtlar filtrelenir, sıralanır, eklenir, düzenlenir ve silinir; tablonun sütunları ve dizinleri görünür. Altı motorun tamamında çalışır.
- **Sorgu.** Aynı sekmede tek bir komut çalıştırabilirsiniz. Siz izin vermedikçe veri değiştirilemez; izin verdiğinizde panel çalıştırmadan önce onay ister.
- Bir tablonun kayıtları CSV ya da JSON satırları olarak indirilir.

## [1.74.0] - 2026-12-27

### Eklenenler

- **MySQL ve MongoDB.** Veritabanları sayfası artık bu iki motoru da kurar: sürüm seçme, bağlantı bilgisi, bellek sınırı, parola yenileme, kullanıcı adını değiştirme, yedek alma, geri yükleme ve başka sürüme geçme PostgreSQL ve MariaDB'deki gibi çalışır. Gece yedeği ve haftalık yedek provası da ikisini kapsar.
- Sunucunun işlemcisi MongoDB'yi çalıştıramıyorsa kurulum başlamadan söylenir.

### Değişenler

- Bellek sınırının alt değeri motora göre değişir: MySQL için 384 MB, MongoDB için 512 MB, öbürleri için 128 MB.

### Düzeltilenler

- Barındırılan MySQL sunucularından alınan dökümler, içlerindeki eşleme bilgisi (GTID) yüzünden MariaDB'ye yüklenemiyordu.

## [1.73.0] - 2026-12-27

### Eklenenler

- **Yeni site izlemesiyle birlikte eklenir.** Site ekleme penceresindeki **Erişilebilirliğini izle** anahtarını açarsanız site yanıt vermediğinde haber veren izleme de eklenir. İzleme sayfası, izlenmeyen siteleri adlarıyla söyler.
- Uygulamalar sayfası, hazır uygulamalar için mağazaya bağlantı verir.

### Değişenler

- Ekleme düğmeleri bilgisayar ekranında yalnız artı işareti değil, ne eklediğini de gösterir. Telefonda işaret olarak kalır.
- Form alanlarının ve kapalı anahtarların kenarı iki temada da daha belirgindir.
- Bir pencere açılınca imleç kapatma düğmesine değil, ilk alana gelir.
- Tarayıcı sekmesindeki başlık aynı adı iki kez yazmaz.

### Düzeltilenler

- Yavaş bağlantıda sayfa, tablosunun yarısı gelmişken çiziliyor ve sonra kayıyordu.
- Uzun imaj ve kayıt adları listelerde kesilmeden alt satıra geçer.
- Uygulama başına süreç sınırı, pm2 arka plan sürecinin kendi sınırı daha yüksek bir sayı olduğunda da uygulanır.

## [1.72.0] - 2026-12-27

### Güvenlik

- **Güncelleme sırasında paketlerin kodu root olarak çalışıyordu.** Derleme artık `atc-build` adlı yetkisiz bir hesapla yapılır; bu hesap panelin anahtarlarını, veritabanını ve sitelerinizi okuyamaz. Paketlerin kurulum betikleri de kapatıldı, yalnız gereken ikisi çalışır. Bu sürüme geçişten itibaren geçerlidir. Güncelleyin.
- **Arşiv yaparken araya konan bağlantı.** Bir uygulamanın klasöründe arşiv oluşturulurken aynı ada konan bir bağlantı, root'un yazdığı dosyayı başka bir yere götürebilirdi. Arşiv artık yalnız root'un girdiği bir klasörde hazırlanır ve tek adımda yerine konur. Güncelleyin.
- **Yedek imza anahtarı artık GitHub'da durmuyor.** Sürümlerin yedek anahtarı yenilendi ve özel yarısı yayıncının kendi elinde saklanıyor. Sunucunuzun yeni anahtarı tanıması için bu sürüme geçmesi gerekir. Güncelleyin.

### Eklenenler

- **Uygulama başına sınır.** Panelde barındırılan her uygulama işlemciden eşit pay alır ve en çok 2048 süreç çalıştırabilir. Önceden bütün uygulamalar tek bir sınırı paylaşıyordu: durmadan süreç açan biri öbürlerini durdurabiliyordu. Çalışan uygulamalar yeniden başlatılmadan sınıra girer.
- **Kurulum önce sunucuya bakar.** 80 ya da 443 portunu başka bir program kullanıyorsa ya da sunucuda kendi yapılandırması olan bir Caddy varsa kurulum hiçbir şeyi değiştirmeden durur ve ne yapılacağını söyler. Var olan Caddy'nin yerine geçmeyi `--replace-caddy` onaylar.
- **Güvenlik açığı bildirme.** `SECURITY.md` açığın gizli olarak nasıl bildirileceğini anlatır. Hata ve özellik önerisi için formlar eklendi.
- **Üçüncü taraf lisansları.** `THIRD-PARTY-NOTICES.md` kullanılan bütün yazılımları lisanslarıyla listeler ve sürüm paketinde gelir. pm2'nin AGPL-3.0 lisansı ayrıca anlatılır.
- **Hesap bildirimleri.** Hesabınıza daha önce hiç girilmemiş bir adresten girilince, parola değişince, iki adımlı doğrulama kapatılınca ve API anahtarı oluşturulunca bildirim gider.

### Değişenler

- Belgeler, kapalı olan uzun testleri çalışıyormuş gibi anlatmıyor.

### Düzeltilenler

- Açık oturum sınırı aşılınca en eski giriş değil, en uzun süredir kullanılmayan oturum kapanır.

## [1.70.0] - 2026-12-27

### Eklenenler

- **Geri yüklemeden önce yedek.** Sunucuda duran bir öğeyi yedekten geri yüklerken pencere, önce şimdiki halini yedeklemeyi önerir; seçenek açık gelir. Bu yedek alınamazsa hiçbir şey değiştirilmez. **Hepsini geri yükle** penceresinde de vardır.
- **Prova artık döküm yüklüyor.** Haftalık depo doğrulaması, veritabanı dökümlerinden birini (her hafta sıradakini) yalnız bu iş için açılan bir veritabanı sunucusuna gerçekten yükler, sonra sunucuyu siler. Yüklenmeyen döküm doğrulamayı başarısız bitirir. Çalışan veritabanlarına dokunulmaz.

### Düzeltilenler

- **Panel güncellemesi süren işleri yarıda kesiyordu.** Yedek, dağıtım ya da geri yükleme sürerken güncelleme veya sürüm değiştirme penceresi artık bu işleri gösterir ve bitmelerini bekler. İsterseniz beklemeden başlatabilirsiniz.
- Yedekte olmayanlar listesi, panelin site derlemeleri için tuttuğu önbellek klasörünü artık göstermez.

## [1.69.0] - 2026-12-27

### Eklenenler

- **Yedekte olmayanlar.** Yedekler sayfasının yeni sekmesi, sunucuda duran ama plana göre hiçbir yedeğe girmeyen verileri gösterir: yedeklenen klasörün içine bağlı diskler, yığınların dışarıdaki klasörleri, planda kapatılmış bölümler, panelin dışında kurulmuş kapsayıcılar, kullanılmayan birimler ve panelin dışındaki klasörler. Her biri tek dokunuşla plana eklenir ya da bilerek dışarıda bırakılır.

### Değişenler

- Yedeklenen bir uygulamanın ya da yığının parçası olup yedeğe girmeyen disk ve klasörler artık yedeği **uyarılı** bitirir. Önceden yedek başarılı görünüyordu. Plana eklediğinizde ya da bilerek dışarıda bıraktığınızda uyarı biter.
- Yedek planına en çok 50 yerine 200 klasör eklenebilir.

### Düzeltilenler

- **Aynı adı taşıyan iki sunucu** tek bir depoya yedek aldığında saklama kuralı birbirlerinin yedeklerini silebiliyordu. Artık her anlık görüntü sunucunun kendine özgü kimliğini taşır ve her sunucu yalnızca kendi yedeklerini seyreltir. Haftalık geri yükleme provası da yalnızca kendi yedeğini kullanır.

## [1.68.27] - 2026-12-27

### Güvenlik

- **İki adla anılan Compose dosyası.** Aynı dosyaya hem kendi adıyla hem bir bağlantıyla ulaşan yığında dosya iki kez okunuyordu. Arada değiştirilirse denetlenen içerikle Compose'a verilen içerik farklı olabiliyordu. Artık her dosya bulunduğu yere göre bir kez okunur. Güncelleyin.

## [1.68.26] - 2026-12-27

### Değişenler

- **Kullanım belgeleri menüye göre yeniden düzenlendi.** Her sayfanın bir belgesi, belgede her sekmenin aynı adla ve aynı sırada bir bölümü var. Zamanlanmış görevler artık Sunucu belgesinde, İzleme ise kendi belgesindedir. DNS sağlayıcısı, giriş, oturumlar ve denetim günlüğü Ayarlar'a; ön vekil, site parolası ve panel adresi Siteler'e taşındı.
- **Yeni belgeler**: [Docker](docs/docker.md), [Ayarlar](docs/ayarlar.md), [Dosyalar](docs/dosyalar.md), [Terminal](docs/terminal.md), [Panelin güvenliği](docs/panel-guvenligi.md) ve hepsinin [dizini](docs/README.md).
- **Kitap düğmesi** bulunduğunuz sekmenin bölümünü açar. Ana sayfa, Docker ve Ayarlar sayfalarına da eklendi.

### Düzeltilenler

- Belgelerdeki kırık bağlantılar düzeltildi; belgeler okuyucuya her yerde aynı biçimde seslenir.

## [1.68.25] - 2026-12-27

### Güvenlik

- **Compose yığınının bütün dosyaları birlikte sabitlenir.** Panel yalnızca ana dosyayı ve değişken dosyasını koruyordu. `include`, `extends`, `env_file` ve `label_file` ile alınan dosyalar denetimden sonra değiştirilebiliyordu. Artık hepsi bir kez okunur, denetlenen kopyalar Compose'a verilir; sonradan değişen ya da ortaya çıkan dosya görülmez. `include` bir `project_directory` seçiyorsa dosyalar o klasörde denetlenir; eskiden yanlış klasöre bakılıyordu. Güncelleyin.
- **Silme, yeniden adlandırma ve taşıma** denetlenen klasörün kendisinde yapılır. Bu sırada yoldaki bir klasör bağlantıyla değiştirilse de işlem başka yere gitmez. Klasör silinirken sonradan bağlanan diskin içeriğine dokunulmaz. Güncelleyin.
- **Yarım yüklenen dosya**, yalnızca root'un girebildiği geçici bir klasörde durur; yerine konmadan önce başkası değiştiremez. Ağ disklerinde de dosyanın aynı dosya olduğu denetlenir. Güncelleyin.
- **SSH'den herkesi dışarıda bırakmama denetimi**, gerçekten girebilen yöneticileri sayar. Süresi dolmuş, SSH ayarlarının dışarıda bıraktığı ya da anahtar dosyası kabul edilmeyen hesap artık "girebilir" sayılmaz. Güncelleyin.

### Düzeltilenler

- **Silinemeyen kullanıcı** kilitli kalıyordu. Silme yarıda kalırsa hesap önceki giriş durumuna döner; dönemezse hesabın kapalı kaldığı yazılır. Disk sınırı da ancak hesap silinince kalkar.
- **255 karaktere kadar uzun adlı dosyalar** yüklenebilir; eskiden geçici ad sınırı aştığı için yükleme başlamıyordu.

## [1.68.24] - 2026-12-27

### Güvenlik

- **Denetlenen Compose dosyası ile başlatılan dosya aynıdır.** Dosya denetimden hemen sonra değiştirilirse, değişmiş hâli denetlenmeden başlatılabiliyordu. Artık dosyanın yalnızca root'un eriştiği bir kopyası yeniden denetlenir ve o kopya başlatılır. Güncelleyin.
- **Son yönetici korunur.** İki yöneticinin yetkisi, anahtarı ya da hesabı aynı anda kaldırılırsa ikisi de "öteki kalıyor" diye geçebiliyor, sunucuya SSH ile girebilen kimse kalmayabiliyordu. Bu işlemler artık sırayla yapılır. Güncelleyin.
- **Ev dizini silme**, dizinin gerçek yerine bakar: `/home` başka bir diske bağlantıysa oradaki bağlı disk ve aynı dizini kullanan başka hesap da görülür. Denetlenen dizinin yerine başkası konmuşsa silinmez. Güncelleyin.
- **Dosya yükleme**, yarım dosyayı ve hedef klasörü baştan sona açık tutar. İkisinden biri yükleme sırasında değiştirilirse dosya yerine konmaz, başkasının dosyası da silinmez. Güncelleyin.

### Düzeltilenler

- **Silinen kullanıcının adı**, ev dizini silinirken yeniden kullanılamaz. Eskiden aynı adla hemen açılan hesabın dosyaları da silinebiliyordu.
- **Birden çok dosyayı silme.** Boş olmayan klasör ya da salt okunur disk gibi engeller ilk dosya silinmeden görülür. Yine de yarıda kalırsa silinenler ve silinemeyenler nedeniyle yazılır.
- **Yükleme parçaları** aynı anda gelse de bildirilen dosya boyutu aşılamaz.

## [1.68.23] - 2026-12-27

### Düzeltilenler

- **"Şimdi yedekle" penceresi** her zaman "Servisler çalışmaya devam eder" diyordu. Yedek sırasında durdurulacak öğe seçtiyseniz artık kaç öğenin kısa süre duracağını söyler.
- **Silinen veritabanının** boş yedek klasörü sunucuda kalmıyor.

## [1.68.22] - 2026-12-27

### Değişenler

- **Yığın menüsündeki "Başlat…" ve "Yeniden başlat…"**, onay penceresi açtıklarını adlarında gösterir.

### Düzeltilenler

- **Kabuk kullanıcısı silinince kapsayıcılar kapanıyordu.** Panel kullanıcının süreçlerini sonlandırırken, kapsayıcıların içinde aynı kullanıcı numarasıyla (çoğunlukla 1000) çalışan süreçleri de öldürüyordu; bazı kapsayıcılar kendiliğinden geri gelmiyordu. Artık yalnızca sunucunun kendi süreçlerine dokunur.
- **Telefonda sayfa başlığı** daha az yer kaplar: kullanım belgesine giden simge kendi satırına düşmüyor, başlığın yanında duruyor.

## [1.68.21] - 2026-12-27

### Değişenler

- **Veritabanı işleri daha hızlı biter.** Oluşturma, yeniden başlatma, sürüm değiştirme ve kopyaya yükleme, veritabanı ilk saniyede yanıt verse bile 10 saniye bekliyordu; artık yanıt verir vermez sürer. Var olan bir veritabanı, kabı yeniden kurulduğunda (sürüm ya da bellek sınırı değişince) bu hıza geçer.
- **Dağıtım**, uygulamanın açıldığını saniyede bir değil, ilk saniyelerde beşte bir saniyede bir denetler.
- **Testler.** Tarayıcı testleri her makinede ikişer, kendi sunucularıyla yan yana koşar; boşa bekleyen testler ve kod denetimi hızlandı. Hiçbir test çıkarılmadı.

### Düzeltilenler

- **PostgreSQL yedeği geri yüklenemiyordu**, yedekteki son tablonun birincil anahtarı, dizini ya da benzeri bir eki yoksa: iş neden göstermeden "başarısız" bitiyor, veriler olduğu gibi kalıyordu. Artık yüklenir. Yükleme sonuna varmazsa nedeni günlükte yazar.

## [1.68.20] - 2026-12-27

### Eklenenler

- **Arayüz turu** (`npm run tour`): kurulu bir paneldeki bütün sayfaları, sekmeleri ve pencereleri gezer; her adımın ve her API çağrısının süresini ölçer, anormal görünenleri ekran görüntüleriyle raporlar. Sunucuda bir şey değiştirmez, yalnız istendiğinde çalışır.

### Değişenler

- **Kod düzeni.** Klasörlerin birbirini hangi yönde yükleyeceği belirlendi ve denetleniyor; panelin açılışı, kayıt temizliği ve kod kuralları kendi dosyalarına ayrıldı. Geliştirme belgesine "hangi iş nerede" ve komut tabloları eklendi; kararlar `docs/decisions` klasörüne taşındı. Görünen davranış değişmedi.

### Düzeltilenler

- **Posta › DNS** sekmesi, ad sunucuları yanıt vermediğinde 4 ile 14 saniye açılmıyordu. Artık hemen açılır, kayıtlar gelince yerine konur.
- **Ayarlar › Bakım** sayfasındaki "silinecek kayıt" sayısı, temizliğin sildiği sayıyla artık aynıdır; eskiden saklanan geri yükleme kayıtlarını da silinecek sayıyordu.
- **Güncelleme geri alınınca ayarlar da geri döner.** Yeni sürüm kurulduktan sonraki son denetimi geçemezse panel eski sürüme dönüyordu, ama ayar dosyaları yeni sürümün yazdığı gibi kalıyordu.

## [1.68.19] - 2026-12-27

### Değişenler

- **Testler.** Tarayıcı testleri artık panelin kendi kodunu çalıştırıyor; yalnızca ajanın yanıtları taklit ediliyor. Eskiden Docker yığınları, veritabanları, posta, görevler ve dağıtımın bazı adımları testlerde atlanıyordu.

### Düzeltilenler

- **Posta › Sunucu sekmesi**, posta sunucusuna gerçek (Let's Encrypt gibi bir otoriteden) sertifika geldikten sonra açılmıyor, hata veriyordu. Artık açılıyor ve sertifikanın bitiş gününü gösteriyor.

## [1.68.18] - 2026-12-27

### Değişenler

- **Testler.** Uzun test dosyaları konularına göre bölündü. Tarayıcı testlerinin kullandığı sahte Docker ve sahte hesaplar artık gerçek sunucuyla aynı adımlardan geçirilip karşılaştırılıyor. Panelin çalışması değişmedi.

## [1.68.17] - 2026-12-27

### Değişenler

- **Kod düzeni.** Sayfaların uzun pencere dosyaları pencere başına bölündü; sayfanın panele sorduğu isteklerin yanıt türleri tek yerde tutulur. Görünen davranış değişmedi.

### Düzeltilenler

- **Geçersiz form iletisi.** İşlem kendi hata metnini vermediğinde bütün sayfalar aynı genel iletiyi gösterir; dosya yöneticisinin metni kullanılmaz.

## [1.68.16] - 2026-12-27

### Değişenler

- **Kod düzeni.** Panelin ve ajanın uzun dosyaları konularına göre bölündü, uzun işlevler adımlarına ayrıldı. Görünen davranış değişmedi.
- **Sunucuda çalışan bütün komutlar** aynı kurallarla durdurulur: önce kapanması istenir, kapanmazsa sonlandırılır, sonlanamayan beklenmez.

### Düzeltilenler

- **İptal edilen yedek işlemi** kendiliğinden kapanmayıp sonlandırılırsa artık "iptal edildi" der, hata göstermez.

## [1.68.15] - 2026-12-26

### Düzeltilenler

- **Yarım kalan dağıtım.** Panel açılırken iş sırası doluysa uygulama düzeltilemedi sayılıyordu; artık yeniden denenir.
- **Durmuş veritabanında yarım kalan parola ya da ad değişikliği**, veritabanı elle başlatılınca sonuca bağlanır. Eskiden panel yeniden başlayana kadar yedek ve bağlantı eski parolayla deneniyordu.
- **Sertifika alınamadığında ve mağaza uygulaması kaldırılırken** web sunucusuna ulaşılamazsa iş başarısız sayılmaz; ayar sonra yeniden yüklenir.
- **Okunamayan site kurallarını kaldırma**, aynı sitenin öbür kural kayıtlarıyla sıraya girer.
- **SSH anahtarı ekleme.** Her hata "geçersiz anahtar" diye gösteriliyordu; artık gerçek nedeni yazar, zaten ekli anahtarı ayrıca söyler.
- **Yeni sunucu kullanıcısı** parolası ya da yetkisi verilemezse geri alınır; aynı adla yeniden denenebilir.
- **Tek yığının yedeği** yarıda kalırsa plan sayfası öbür kaynakları silinmiş göstermez.
- **Süre sınırına takılan yedek işlemi** "iptal edildi" demez. Bağlantısı kopan diskte kapanmayan işlem 5 dakika sonra bırakılır, sıradaki işleri bekletmez.
- **Kopyalama ve taşıma**, yer yetmediğinde ne kadar yer gerektiğini söyler; iptal edilince iç hata göstermez.
- **SSH anahtarları okunurken** dosyanın yerine konmuş bir boru ya da sonsuz aygıt ajanı bekletmez.
- **VPN kapı kuralı** 65535'ten büyük kapıyı kabul etmez.
- **Kurulum betiği** açılamayan arşivde nedenini söyleyerek durur.

### Değişenler

- **Güncelleme sırasında** disk saniyede beş yerine bir kez denetlenir.

## [1.68.14] - 2026-12-26

### Güvenlik

- **Site ayarı kaydedilemediğinde.** Web sunucusunun yanıtı kaybolursa sayfa eski ayarı gösteriyor, sunucu yenisiyle çalışabiliyordu: parolalı görünen bir site açık kalabilirdi. Eski ayar artık yeniden yüklenir. Güncelleyin.
- **Mağazaya Compose dosyası aktarma.** Liste öğeleri anahtarla aynı hizada yazılmış dosyalarda portlar görülmüyor, uygulamanın portu dışarıya açık kalıyordu. Güncelleyin.

### Düzeltilenler

- **Yığını geri yükleme.** Hiçbir hizmetin kullanmadığı birim (kaldırılmış ya da kapalı bir hizmetinki) atlanıyor, sunucudaki kopyası da siliniyordu. Artık yedekten geri gelir. Yedekte olmayan birime dokunulmaz.
- **Otomatik dağıtım**, silinmiş bir uygulama ya da siteyle birlikte yedekten döner. Duran bir uygulamada kapatılmışsa kapalı kalır.
- **Hazırlanırken iptal edilen yedek işi** artık başlamaz. Sırasını beklerken iptal edilen öbür işlemler de başlamaz.
- **Uzak diskin ayarı kaydedilemezse** yüklenmeyi bekleyen dosyalar silinmez.
- **Dosya silme ve taşıma**, yolun üzerindeki bağlantıları izler: bağlantının arkasındaki bağlı disk ve korunan klasör silinmez. Birkaç dosyadan biri silinemiyorsa hiçbiri silinmez.
- **SSH ve fail2ban ayarları** denetimleri yarıda kalırsa geri alınır; denenmemiş ayar diskte kalmaz.
- **Dosya aramaları** beklerken öbür listeleri bekletmez.
- **Erişim denetimlerini geri yükleme** geçmişte sahte bir ölçülmemiş aralık oluşturmaz.
- **Çökme bildirimi** kapatılıp açılınca, kapalıyken olan yeniden başlatmalar için uyarı gelmez.
- **Depo onarımı** penceresi her açılışta ilk seçenekle gelir.
- **Güvenlik duvarı** `10.0.0.01` gibi başında sıfır olan adresi kabul etmez.

### Değişenler

- **Geliştirme belgesi** bir işlemin kilidinin ve sınırlarının nerede yazıldığını doğru anlatır.

## [1.68.13] - 2026-12-26

### Değişenler

- **Kodun düzeni.** Panelin sunucu kodu konu klasörlerine ayrıldı; dağıtım ve veritabanı modülleri daha küçük parçalara bölündü. Panelin davranışı değişmedi. Yeni düzen `docs/DEVELOPMENT.md` içindedir.

## [1.68.12] - 2026-12-26

### Güvenlik

- **Yığınların bağlama yolları.** Adı metin olarak okunamayan bir bağlantı, denetimde başka bir dosya sanılabiliyordu; artık reddedilir. Güncelleyin.

### Eklenenler

- **Geliştirme belgesi.** Kodun düzeni, yeni bir işlem ya da sayfa ekleme, lint kuralları, sürüm çıkarma ve bilerek tutulan bağımlılıklar `docs/DEVELOPMENT.md` içindedir.

## [1.68.11] - 2026-12-26

Bu sürüm ayrı yayımlanmadı; içindekiler 1.68.12 ile geldi.

### Güvenlik

- **Yığın klasöründeki bağlantılar.** Klasörü kapsayıcıya bağlı bir yığında, ele geçirilmiş bir kapsayıcı kendi dosyalarının yerine `/etc` gibi bir sunucu klasörüne giden bağlantı koyabiliyor, sonraki başlatma o klasörü ona veriyordu. Bağlama, gizli dosya ve derleme yolları artık bağlantıları izlenerek denetlenir; proje klasöründen çıkan yol reddedilir. Kendi koyduğunuz böyle bir bağlantı varsa yığın başlamaz, nedeni kayıtta yazar. Güncelleyin.
- **Mağaza uygulamalarının imaj güncellemeleri.** Aynı imajı kullanan uygulamalardan biri güncellenince ötekiler güncel sanılıyor, eski ve açıkları kapatılmamış imajla çalışmaya devam ediyordu. Panel artık her uygulamanın çalıştırdığı imaja bakar. Güncelleyin.
- **Yığını ve tek kapsayıcıyı yeniden başlatma.** Bağlama yolları ve klasöre bağlı birimler yeniden başlatmada da bağlantıları izlenerek denetlenir; yığın önce durdurulur, yeniden bakılır, sonra başlatılır. Reddedilecek bir kapsayıcı yedek için de durdurulmaz, çalışırken kopyalanır. Adında iki nokta olan bir yol artık adres sanılıp denetimden kaçamaz. Güncelleyin.
- **HTTPS isteyen mağaza uygulaması**, HTTPS'i kapalı bir siteye bağlanamaz.

### Eklenenler

- **Mağaza uygulamasına sonradan alan adı.** **Kurulu** sekmesindeki **Alan adı bağla…** siteyi açar, adresi uygulamanın ayarlarına yazar ve onu yeniden başlatır. Elle açtığınız site de bağlanabilir. Sitenin adresi değişirse satırda görünür ve **Adresi uygulamaya yaz…** ile uygulamaya bildirilir.
- **Uzun aralıklı grafikler.** Sunucu geçmişi 30 günden uzun saklanıyorsa 90 gün ve 1 yıl da seçilebilir. Uygulama ve kapsayıcı kullanımında 30 gün eklendi; bu örnekler en çok 30 gün saklanır.

### Düzeltilenler

- **Geri dönen mağaza güncellemesinden sonra** uygulama eski imajlara sabitli kalıyor, **Güncelle…** hiçbir şey getirmeden başarılı görünüyordu. Sonraki güncelleme artık sabitlemeyi kaldırır; satırda da "Eski imajlara sabitlendi" yazar. Elle değiştirdiğiniz dosya geri dönüşten sonra da değiştirilmiş sayılır.
- **Veritabanı silme.** Docker yanıt vermezse kayıt ve yedekler silinip kapsayıcı geride kalıyordu; artık veritabanı listede kalır ve neden yazılır. Kaydı yine de silmek isterseniz pencerede seçeneği vardır.
- **İmajı indirilemeyen yeni veritabanı** verisi kaybolmuş gibi gösteriliyordu; artık **Kurulumu yeniden dene…** ile sürdürülür. İmaj deposunun geçici hatasında indirme kendiliğinden yeniden denenir.
- **Var olan birim.** Yeni veritabanı, aynı adlı eski bir birimin üstüne kurulmaz.
- **"MySQL" adlı MariaDB** sunucunun kendi `mysql` şemasını kullanıyordu. Sunucuların kendine ayırdığı adlar artık reddedilir.
- **Docker sayfasından kapsayıcı oluştururken** panelin veritabanlarına ait birimler seçilemez.
- **Docker kapalıyken** silinmeyi bekleyen eski kapsayıcılar listeden düşmez.
- **Yığın dosyasını düzenleme.** İş sırası doluysa dosya değişmeden kalır.
- **REST API hata kodları.** Uygulama ve kapsayıcı uçları ajan kapalıyken, meşgulken ya da başka bir iş sürerken 400 dönüyordu; artık belgelendiği gibi 409, 502, 503 ve 504 ile `reason` döner.
- **Oturumu biten sayfa.** Düğmeye basınca "İstek gönderilemedi" yazıyordu; artık giriş sayfası açılır ve girişten sonra aynı sayfaya dönülür.
- **Yarım kalan yükleme.** "Yükleme başarısız: 0" yerine nedeni yazılır. Yükleme sürerken pencere iptal edilebilir; dışına tıklamak onu kapatmaz.
- **Sürüm denetimi** art arda başarısız olursa bildirim gelir.
- **Bitmeyen zamanlanmış iş** 12 saat sonra bildirilir.
- **Görev zamanlaması.** `0 0 */2 * 1` gibi satırlar crontab'dakinden daha sık çalışıyordu; artık iki gün alanı da aranır.
- **`atc doctor`** gözcü zamanlayıcısını da denetler.
- **Posta › Gönderim.** Silinen ya da sonradan eklenen hesap, deneme postasının gönderenine hemen yansır.
- **Uçbirim** bağlanamadığında ne yapılacağını yazar.
- **Dosya yöneticisinde arşiv açma.** `.tar.xz`, `.tar.bz2` ve `.tar.zst` dosyalarında da **Çıkart…** görünür; önceden açılabildikleri hâlde önerilmiyordu.
- **VPN'e kapatılan portun durumu.** IPv6'da hız sınırlı bir güvenlik duvarı kuralı portu açık bırakıyorsa panel artık bunu söyler.

## [1.68.10] - 2026-12-26

### Düzeltilenler

- **"Panel verileri" kapalı yedek planı.** Böyle alınan yedekten hiçbir şey geri yüklenemiyordu. Panel veritabanının kopyası ve yığın dosyaları artık her yedeğe girer; `*.db` gibi bir hariç tutma kuralı da onu çıkarmaz.
- **MySQL ve MariaDB'de ikinci veritabanı.** Kök parolası rastgele üretilmiş bir sunucuda yalnız uygulamanın veritabanı yedekleniyordu. Panel ötekileri adıyla söyler ve sunucunun dosyalarını da kopyalar.
- **Bozuk anlık görüntülerin onarımı.** Onarılan yedeğin parçaları birbirinden kopuyordu; artık birlikte kalır. Veri yitirmiş bir veritabanı dökümü geri yüklenmez.
- **Parça listesi kaybolan yedek.** İçindekiler sayfası boş görünüyordu; siteler, uygulamalar ve panel kayıtları geri yüklenebilir.
- **`atc restore --repo`.** Birkaç sunucunun paylaştığı depoda bu sunucunun yedeğini alır; başka sunucununkini kendiliğinden seçmez.
- **`BACKUP_KEEP`.** Boş, sıfır ya da sayı olmayan değer bütün arşivleri siliyordu; artık reddedilir.
- **Uzak disk.** Yüklenmeyi bekleyen dosyalar okunamıyorsa yedek uzak diske ulaşmış sayılmaz.
- **Yapılamayan geri yükleme provası** doğrulama kaydına uyarı olarak yazılır.
- **Tek yığın yedeği** yedek planındaki öteki kapsayıcıları silinmiş gibi göstermez.

## [1.68.9] - 2026-12-26

### Güvenlik

- **Kurulum betiği.** İndirilen arşivin içindeki sürüm, istenen sürümden farklıysa kurulmaz; imzası geçerli eski bir sürüm yenisi diye sunulamaz. “En son sürüm” kurulu olandan eskiyse de kurulmaz. Güncelleyin.
- **Başka sunucudan gelen veritabanı dökümü.** Dökümün içine yazılmış istemci komutları (kabuk komutu çalıştıranlar da) veritabanının kapsayıcısında çalıştırılabiliyordu; artık reddedilir. Güncelleyin.

### Düzeltilenler

- **Dağıtım adımında `&&`.** `npm run build && npm run seed` gibi bir adımın ikinci komutu sessizce atlanıyordu; artık kabukta çalışır.
- **Önceki sürüme dönünce** panel çalışan commit'i doğru gösterir. GitHub'dan yeniden gönderilen push "zaten yayında" diye atlanmaz.
- **Kalıcı yap.** Panel taşımanın ortasında kapanırsa iş açılışta tamamlanır; yüklenen dosyalar sonraki dağıtımda kaybolmuş görünmez.
- **Sunucu yeniden başladığında** yarım kalan push dağıtımı ajan hazır olana kadar bekler; önceden başarısız olup unutuluyordu.
- **Silinen ortam değişkeni** yeniden başlatmada `.env` dosyasından geri gelmez.
- **"Dağıtımdan sonra başlat" kapalıyken** çalışan sürümün klasörü eski sürüm diye silinmez.
- **Uygulama ayarları** kaydedilirken başka sekmede değiştirilen değişkenler, adımlar ve sabitlenen Node sürümü korunur.
- **Sürüm klasörlerini silme.** Hiçbir silme düğmesi yayındaki klasöre dokunmaz; kalan klasörün kaydı da kalır.
- **Dağıtım sırasında düzeltilen sağlık yolu** o dağıtımda geçerli olur. Kesintisiz dağıtım son anda durdurulur ve önceki sürüm açılmazsa ziyaretçiler çalışan kopyada kalır.
- **Veritabanı yedeğini yerine yükleme.** Yedekten sonra yeni tablo açılmışsa PostgreSQL yedeği yüklenmiyor, MariaDB'de yeni tablolar kalıyordu. Yedek artık veritabanının yerine geçer. Yarıda kesilmiş dosya yüklenmiş sayılmaz; başka sunucudan gelen döküm, farklı veritabanı adı ve kullanıcılarla da bu veritabanına yüklenir. Yüklediğiniz dosyalardan önce mevcut verinin yedeği alınır.
- **PostgreSQL bağlantı sınaması.** Yanlış parolayla da başarılı görünüyordu; artık parolayı gerçekten sınar. Durmuş bir veritabanının parolası değiştirilmez, önce başlatmanız istenir.
- **Joker sertifikaların yenilenmesi.** İlk iki sertifika aynı anda istenmişse sonraki yenilemeler sürekli reddedilebiliyordu; bu durumdaki sunucular güncellemeyle düzelir.
- **Posta sunucusunun sertifikası.** Cloudflare Origin gibi yalnız belirli yerlerin tanıdığı bir sertifika, herkesin tanıdığının yerine geçebiliyor ve posta programları bağlanamıyordu. Panel artık bu ad için gerçek bir sertifika alır.
- **Yedekler › Yedek sırasında durdurma.** “Ekle…” penceresi açıkken liste durmadan yeniden yükleniyordu.
- **Geri alma süresi.** SSH ya da güvenlik duvarı değişikliği geri alınırken ajan yeniden başlarsa geri alma yarım kalmaz.
- **Yedek ve geri yükleme aynı anda.** Geri yükleme sürerken başlayan yedek, yarı dolu bir veritabanını sağlam yedek sayabiliyordu. İkinci başlayan artık birincinin bitmesini bekler. Panelden yüklenen ya da parolası değiştirilen bir veritabanının yedeği de o iş bitince alınır.
- **Docker sayfasından durdurma.** Üzerinde iş süren bir veritabanının ya da güncellenen bir yığının kapsayıcısı Docker sayfasından da durdurulamaz; panel nedenini söyler.
- **VPN'i kaldırma.** Kaldırma, süren bir VPN uygulamasının bitmesini bekler; önceden güvenlik duvarı kuralları geride kalıp SSH'ı kapatabiliyordu.
- **HTTPS'i ayar formundan açma.** Panel artık bu yolda da sertifikayı bekler; gelmezse HTTPS'i yeniden kapatır. HTTPS'i kapatıp hemen yeniden açmak da hata vermez.
- **DNS sağlayıcısı.** Bağlandığında ya da kaldırıldığında bekleyen sertifikalar hemen istenir. Sağlayıcı yokken joker sertifika işi başarılı görünmez, uyarı verilir.
- **Posta sunucusunun sertifikaları.** "Kullanılmıyor" görünüp topluca silinebiliyordu; artık kullanımda sayılır.
- **VPN'in özel DNS'i.** Yalnız VPN'den açılan `ornek.com`, başka sunucudaki `magaza.ornek.com` adını da bu sunucuya yönlendiriyordu. Genel IPv6 kaydı olan adlar da VPN'in dışından açılıyordu.
- **Son VPN kuralı silindiğinde** kapısı ve özel DNS adı hemen açılır. Caddy o an yanıt vermezse VPN'in kaldırılması başarısız görünmez.
- **Posta sunucusu için önerilen ad** `com.tr` gibi uzantılarda doğru üretilir.
- **Aynı anda iki Git çekimi.** Uygulamanın bir betiği depoyu çekerken gelen push dağıtımı artık başarısız olmaz, sırasını bekler.
- **Ajan.** Verilen girdiyi okumadan biten bir komut ajanı kapatamaz; süren bir güncelleme varken yenisi başlatılmaz; iptal edilen izlemeler bellekte kalmaz.

## [1.68.8] - 2026-12-26

### Güvenlik

- **Güncelleme sırasında panelin gizli değerleri.** Yeni sürümün ön denemesi, panelin şifreleme anahtarını komut satırında taşıyordu; sunucudaki başka hesaplar deneme süresince süreç listesinden okuyabiliyordu. Değerler artık yalnız sürecin ortamında durur. Güncelleyin. Sunucuda güvenmediğiniz kişilerin hesabı ya da uygulaması varsa güncellemeden sonra anahtarı `sudo atc recover new-key` ile yenileyin.
- **Silinemeyen sitenin VPN kuralı.** Caddy silmeyi kabul etmezse site geri gelirdi ama “yalnız VPN'den” kuralı kaybolur, site herkese açılırdı. Artık ikisi birlikte geri gelir. Güncelleyin.

### Düzeltilenler

- **Docker temizliği.** “Kullanılmayan birimler” ve “Tümü”, durdurulmuş bir yığının, verisi saklanarak kaldırılmış bir mağaza uygulamasının ya da kapsayıcısı kaybolmuş bir veritabanının verisini de siliyordu. Bunlar artık korunur; pencere silinecek birimleri adlarıyla gösterir.
- **Eksik yedekten geri yükleme.** Yedekte bir veritabanının ne dökümü ne dosyaları varsa geri yükleme başlamaz ve eksik olanı adıyla söyler. Önceden yığının başka dosyaları varsa sürer, şimdiki veritabanının yerine boşu gelirdi.
- **İçine disk bağlı klasörler.** Uygulama, site ya da yığın klasörünün içine bağlı bir disk varsa geri yükleme hiçbir şeye dokunmadan durur; önceden disk eski klasörle birlikte taşınırdı. Dosyalar sayfası da böyle bir klasörün adını değiştirmez.
- **Kapanan siteler.** Caddy'nin bütün siteleri ilgilendiren bir nedenle reddettiği ayar, her siteyi tek tek hatalı gösterip kapatabiliyordu; neden ortadan kalkınca da kapalı kalıyorlardı.

## [1.68.7] - 2026-12-26

### Düzeltilenler

- **Uygulamayı durdurma, yenileme, kaldırma ve silme.** Bu işlemler artık dağıtımın son adımlarını ve süren yeniden başlatmayı bekler; önceden durdurulan ya da silinen uygulama arada yeniden açılabiliyordu. Yedek sırasındaki kısa durdurma, yedekten geri yükleme, klasörü kalıcı yapma ve betiklerin istediği yeniden başlatma da aynı sıraya girer. Silinmekte olan uygulama başlatılamaz.
- **Yarıda kalan dağıtım.** Derlemesi başarısız olan dağıtım, önceki dağıtımdan kalan geçici kopyaya artık yalnız sırası gelince dokunur.
- **Posta sunucusunu kaldırma.** Kaldırma sürerken sertifika yazılmaz ve kutu, alan adı ya da ayar değiştirilemez; süren bir kutu silme işi varsa önce onun bitmesi beklenir.
- **Web sunucusunun almadığı değişiklik.** Posta sunucusunun web adresleri ya da Cloudflare adresleri kaydedildikten sonra Caddy değişikliği almazsa panel başarana kadar yeniden dener; uzarsa bildirir. Önceden değişiklik, başka bir ayar kaydedilene kadar uygulanmayabiliyordu.

## [1.68.6] - 2026-12-26

### Düzeltilenler

- **Posta sunucusunun sertifikası ve geri yükleme.** Saatlik sertifika eşitlemesi sürerken başlatılan geri yükleme artık eşitlemenin bitmesini bekler; geri yükleme sürerken eşitleme yapılmaz. Önceden eski sertifika bilgisi geri yüklenen ayarlara yazılabiliyordu.
- **Posta DNS kayıtları.** Kayıtlar yazılırken posta ayarı değiştirilemez, geri yükleme de başlamaz; geri yükleme sürerken DNS'e kayıt yazılmaz. Önceden eski ayara ait MX ve DKIM kayıtları yazılabiliyordu.
- **Posta kuyruğu.** Geri yükleme sürerken kuyruktaki postalar silinemez ya da yeniden gönderilemez.
- **Geri yüklenen posta sunucusu.** Hatasız kapanmış bir posta sunucusu çalışıyor sayılabiliyordu; geri yükleme artık ancak sunucu çalışıp sağlık denetiminden geçince biter.
- **Kesintisiz dağıtımın geçici kopyası.** Ziyaretçiler uygulamaya ancak yaklaşık yarım dakika arayla alınan iki yanıttan sonra döner; önceden birlikte biten dağıtımlarda iki yanıt peş peşe sayılabiliyordu. Geçici kopyanın kaldırılması, yeni dağıtım ve yeniden başlatma aynı uygulamada artık birbirini bekler.
- **Alıcıların eski raporları.** 1.68.4'ten önce okunmuş raporlar posta numarasıyla değil içeriğiyle eşleştirilir; numarası başka postaya geçmiş bir kayıt yeni raporu gizlemez.

## [1.68.5] - 2026-12-26

### Düzeltilenler

- **Yedekler sayfasının belge bağlantısı.** Bağlantı, panelin değil restic'in sürümünü taşıdığı için olmayan bir sayfaya gidiyordu.

## [1.68.4] - 2026-12-26

### Güvenlik

- **Yalnız VPN'den açılan uygulamalar.** Kesintisiz dağıtım sırasında yeni sürümün denendiği geçici port, uygulamanın kendi portu gibi kapatılmıyordu; sunucunun güvenlik duvarında o port açıksa uygulama kısa süre dışarıdan görülebilirdi. Geçici port artık kopya açılmadan önce kapatılır. Panel dağıtımın ortasında kapanırsa da port, geçici kopya gerçekten kapanana kadar kapalı kalır. Kesintisiz dağıtımı VPN'e özel uygulamalarda kullanıyorsanız Güncelleyin.

### Düzeltilenler

- **Kesintisiz dağıtım, iki sürüm de açılmazsa.** Yeni ve önceki sürüm uygulamanın kendi portunda yanıt vermezse ziyaretçiler çalışan geçici kopyada kalır; uygulama düzelince kendiliğinden geri dönerler. Önceden yanıt vermeyen porta yönlendiriliyorlardı.
- **Aynı anda kesintisiz dağıtım.** Birlikte dağıtılan uygulamalar aynı geçici portu seçebiliyordu. Port artık seçildiği anda ayrılır ve orada yanıt verenin uygulamanın kendi süreci olduğu denetlenir; aynı hesapla çalışan başka bir program uygulama sayılmaz.
- **Kaldırılamayan geçici kopya.** Ziyaretçiler uygulamaya döndükten sonra geçici kopya kapatılamazsa panel bunu unutmaz, yarım dakikada bir yeniden dener; yeniden başlayan panel ziyaretçileri o kopyaya geri göndermez.
- **Silinen posta kutusu.** Postaları silinemeyen bir kutunun adresiyle yeni kutu açılabiliyor, yeni kutu eski postaları gösterebiliyordu. Silme artık yarıda kalmaz: panel saatte bir yeniden dener ve bitene kadar adresi vermez.
- **Posta sunucusu kurulumu.** Aynı anda başlatılan iki kurulumdan geri çevrileni ötekinin ayarlarını silebiliyordu. Başarısız bir kurulum, önceki posta sunucusundan saklanan alan adlarını ve imza anahtarlarını da silebiliyordu.
- **Posta ayarlarında geri alma.** Yazılamayan bir değişiklik geri alınırken aynı sırada yapılan başka değişiklikler de gidebiliyordu; artık yalnız o değişiklik geri alınır. İmza anahtarı aynı anda iki kez üretilemez.
- **Posta sunucusunun güncel dosyaları.** Panel güncellendikten sonra posta sunucusu yeniden başlatılamazsa panel bunu artık aralıklarla yeniden dener.
- **Posta sunucusunu yedekten geri yükleme.** Yedekten sonra açılan kutular listede kalıyordu; artık kutular, takma adlar ve alan adları yedekteki gibidir; yedek alındığında silinmeyi bekleyen kutular da silinmeye devam eder.
- **Geri yüklenirken posta sunucusu.** Posta sunucusu geri yüklenirken kutu, alan adı ya da ayar değiştirilemez ve kutu silme işi başlamaz; yeni gelen postaların silinmesi olasılığı kalktı. Geri yüklenen posta sunucusu açılamazsa geri yükleme artık başarılı sayılmaz, her şey önceki durumuna döner.
- **Sağlıksız posta sunucusu.** Çalışıyor görünüp sağlık kontrolünden geçmeyen posta sunucusu bildirilir; "yeniden çalışıyor" bildirimi ancak gerçekten çalışınca gelir.
- **Alıcıların raporları.** Yedekten geri yüklenen bir kutuya gelen yeni raporlar okunmuş sayılıp atlanabiliyordu.
- **Bellek koruması.** Kalıcı durdurulan kapsayıcının gerçekten durduğu denetlenir, durmadıysa bildirimde yazar. Uzun süren bellek darlığında bir dakikadan eski ölçümler artık seçimi etkilemez.

## [1.68.3] - 2026-12-26

### Düzeltilenler

- **Durdurulan güncelleme.** Sunucuda durdurulan bir güncelleme, kapanırken yazdığı neden beklenmeden başarısız sayılıyordu ve nedeni Türkçe panelde İngilizce görünüyordu.
- **Compose dosyaları.** Proje ve servis adı birleşince panelin veritabanlarının adını (`atc-db-…`) veren dosyalar da kabul edilmez.

## [1.68.2] - 2026-12-26

### Düzeltilenler

- **Panel yeniden başlarken parolalı siteler.** Açık bir panel sekmesi panelin kapanışını 10 saniye bekletiyordu; bu sırada parolayla korunan siteler 502 yanıtı verebiliyordu. Panel artık canlı akışları hemen kapatır ve güncellemede çok daha kısa süre erişilemez kalır.
- **Kaynak kaydedilince kayan sayfa.** İlk kaynak kaydedilince formun üstündeki not kalkıyor, sayfa kayıyordu; iPhone'da hemen ardından basılan düğme elden kaçabiliyordu. Not artık formun altında.
- **Compose dosyaları.** `cgroup_parent` ayarı ve `atc-db-` ile başlayan proje adı kabul edilmez: bellek koruması kapsayıcıyı ve panelin veritabanlarını bunlarla ayırt eder.
- **Bellek korumasında yanlış uygulama.** Kendi üst grubunu seçen (`cgroup_parent`) bir kapsayıcı görülmüyordu, yerine başka bir uygulama sonlandırılabiliyordu. Adı henüz bilinmeyen bir kapsayıcı da artık veritabanı olabilir diye en sona bırakılır.
- **Veritabanı adları.** Bir Compose dosyası kapsayıcısına panelin veritabanlarının adını (`atc-db-…`) veremez.

## [1.68.0] - 2026-12-26

### Eklenenler

- **Bellek bitince koruma.** Belleği bir anda dolduran bir uygulama artık sunucuyu dakikalarca kilitlemez. Boş bellek bitmek üzereyken belleği dolduran uygulama ya da kapsayıcı sonlandırılır, kendi kuralına göre yeniden başlar ve size bildirilir. Aynı kapsayıcı 10 dakikada üç kez aynı şeyi yaparsa durdurulur. Sunucu › Ayarlar › Bellek ve güç sayfasından kapatılabilir.
- **Panel için ayrılmış bellek.** Bellek daralınca da panel, SSH, web sunucusu ve Docker yanıt verebilsin diye kullandıkları bellek korunur.

### Düzeltilenler

- **Takas alanının boyutu.** Kapsayıcı içinde çalışan sunucuda üstünde durduğu makinenin takas alanı gösteriliyordu; disk bölümündeki takas alanı için de "yok" yazıyordu.

## [1.67.2] - 2026-12-26

### Düzeltilenler

- **Yığın listesinde eksik servis adları.** Sekizden çok Docker yığını olan sunucuda panel yeniden başladıktan sonra bazı yığınların servisleri boş görünüyordu.
- **Okunamayan compose dosyası.** Dosya okunamadığında düzenleme penceresi hiçbir uyarı vermeden boş açılıyordu; artık okunamadığını söyler.
- **Güncelleme günlüğü.** Pencerede renk kodları görünmez; satırların saati sunucunun saat dilimindedir.

## [1.67.1] - 2026-12-26

### Düzeltilenler

- **Günlüklerdeki renk kodları.** Astro gibi araçların renkli satırları iş penceresinde ve günlüklerde `[34m` benzeri kodlarla görünüyordu; artık yalnız metin görünür.
- **Posta sayfasının başlığı.** Tarayıcı sekmesi, diğer sayfalarda olduğu gibi açık olan bölümün adını da gösterir.

## [1.67.0] - 2026-12-26

### Eklenenler

- **Posta sunucusunun yedeği ve geri yüklenmesi.** Yedekten geri yüklenen posta sunucusu postalarıyla birlikte kutularını, takma adlarını, imza anahtarlarını ve ayarlarını da getirir. Kutular ve alan adları tek başına da geri yüklenebilir.
- **Posta bildirimleri.** Duran posta sunucusu, bitmek üzere olan sertifika, dolan kutu ve bir kutudan olağan dışı sayıda gönderim bildirilir.
- **Yanlış parola denemelerine engel.** Posta sunucusuna sürekli yanlış parola deneyen adres bir süre engellenir; yineledikçe süre uzar. Engellenenleri Posta › Sunucu sekmesinde görür, engeli kaldırabilirsiniz. Kurulu posta sunucusu güncellemeden sonraki bir saat içinde kendiliğinden bir kez yeniden başlar.
- **Kutuların doluluğu.** Posta › Kutular listesi her kutunun ne kadar yer tuttuğunu gösterir.

### Düzeltilenler

- **Kesintisiz dağıtımın onay metni.** Anahtar açıkken de "kısa bir kesinti olabilir" yazıyordu; artık gerçekte olanı söyler.
- **Durdurulan güncellemenin derlemesi.** Komut satırından durdurulan bir panel güncellemesi (`systemctl stop` ya da Ctrl-C) derlemeyi arkada çalışır bırakıyordu; işlemciyi ve belleği dakikalarca kullanıyordu. Artık derleme de biter ve etkin sürüm değişmez. Disk dolduğu için durdurulan güncellemede de aynı sorun giderildi.

## [1.66.0] - 2026-12-26

### Eklenenler

- **Web posta.** Posta › Sunucu sekmesinden Roundcube kurulur; kutular tarayıcıdan açılır. İsteğe bağlıdır, tek anahtarla kapatılıp açılır. Mağazada da hazır uygulama olarak bulunur.

## [1.65.0] - 2026-12-26

### Eklenenler

- **Posta teslim puanı.** Yeni **Teslim puanı** sekmesi, postanızın kabul görmesi için gereken ayarları 100 üzerinden puanlar: DNS kayıtları, ters DNS, sertifika, kara listeler ve giden 25 numaralı port. Her eksiğin nedenini ve çözümünü yazar; her gece yeniden ölçer.
- **DMARC raporlarının özeti.** Gmail gibi alıcıların gönderdiği raporlar posta kutusundan okunur; alan adınızla kimlerin posta gönderdiği ve kaçının doğrulandığı gösterilir.

## [1.64.0] - 2026-12-25

### Eklenenler

- **Posta sunucusu (ilk bölüm).** Yeni **Posta** sayfası, isteğe bağlı bir posta sunucusunu (docker-mailserver) kurar, açar, kapatır ve kaldırır. Kurulmayan sunucuda posta için hiçbir şey çalışmaz ve hiçbir port açılmaz. Sertifikayı panel alır ve yeniler; gerçek sertifika gelene kadar sunucu geçici bir sertifikayla çalışır. Kaldırırken posta kutularını saklayabilirsiniz. Teslim puanı ve web posta sonraki sürümlerde gelecek. Ayrıntı: `docs/posta.md`.
- **Posta alan adları, kutuları ve takma adları.** Birden çok alan adı ekleyebilir; kutu açabilir, parolasını ve boyut sınırını değiştirebilir, gelen postayı takma adlarla başka adreslere iletebilirsiniz. Değişiklikler birkaç saniyede, sunucu yeniden başlamadan uygulanır. Her alan adının postası kendi anahtarıyla imzalanır (DKIM). Her kutu için telefon ve bilgisayarın bağlantı bilgileri gösterilir.
- **Posta için DNS kayıtları.** **DNS** sekmesi her alan adının MX, SPF, DKIM, DMARC, MTA-STS, TLS-RPT ve otomatik ayar kayıtlarını, durumlarını ve değerlerini gösterir. Alan adınız Cloudflare'deyse panel yapılacak değişiklikleri önce gösterir, onaylayınca yazar; değilse değerleri kopyalarsınız. Var olan SPF izinleri ve DMARC kuralınız korunur.
- **Postanın gönderim yolu.** Posta doğrudan ya da bir aktarma hizmeti üzerinden gider. Deneme postası gönderip karşı sunucunun yanıtını görebilir, bekleyen postaları nedenleriyle izleyebilir, yeniden denetebilir ya da silebilirsiniz. Her kutu için uygulamalara yazılacak değerler gösterilir.

### Düzeltilenler

- **Güncelleme sırasında belleğin tükenmesi.** Panelin derlemesi yaklaşık 400 MB daha az bellek kullanır; süresi uzamaz. Takas alanı açılamayan bir sunucuda (LXC gibi) komut satırından başlatılan güncelleme, 1,5–1,75 GB boş bellekte denetimsiz başlıyor ve sunucuyu kilitleyebiliyordu. Artık başlamaz; başlayan derleme de belleğin sonunu alamaz, yetmezse yalnız derleme durur ve etkin sürüm değişmez.

## [1.63.2] - 2026-12-25

### Düzeltilenler

- **Belleği dolu sunucunun kilitlenmesi.** Bellek yetmeyecekken panel güncellemesi yine de başlıyor, sunucu dakikalarca yanıt vermeyebiliyordu. Artık panel güncellemesi, uygulama derlemesi ve yeni kapsayıcı, yeterli bellek yoksa hiç başlamaz; panel ne kadar boş yer olduğunu, ne kadar gerektiğini ve ne yapabileceğinizi söyler. Durdurma, silme ve geri dönme engellenmez.
- **Yanlış bellek göstergesi.** Bellek sınırı olan bir kapsayıcıda (LXC gibi) panel, sunucunun kendi sınırını değil ana makinenin belleğini gösteriyordu. Bu yüzden bellek uyarısı da zamanında gelmiyordu.
- **Nextcloud, HTTPS'siz sitede.** Mağazadan kurulan Nextcloud, sertifikası olmayan bir sitede de `https` adresine yönlendiriyor ve açılmıyordu. Yeni kurulumlar sitenin kendi adresini kullanır.
- **n8n ve Vaultwarden, HTTPS'siz sitede.** n8n giriş yerine çerez hatası gösteriyordu; yeni kurulumlar `http` sitede de açılır. Vaultwarden'ı tarayıcılar HTTPS olmadan çalıştırmaz; mağaza artık bunu kurulumdan önce söyler ve HTTPS ister.

## [1.63.1] - 2026-12-25

### Güvenlik

- **Redis ve Valkey parolası.** Sağlık denetimi parolayı komut satırında veriyordu; sunucudaki her hesap, barındırılan uygulamalar da, süreç listesinden okuyabiliyordu. Yeni veritabanlarında artık görünmez. Var olan bir Redis ya da Valkey veritabanında, veritabanının **Ayarlar** sekmesinden parolayı yenileyin: kapsayıcı yeni denetimle kurulur ve eski parola geçersiz olur.

Güncelleyin.

### Düzeltilenler

- **"database is locked" hatası.** Panelin zamanlanmış denetimleri (servisler, güncellemeler) ara sıra bu hatayla yarıda kalıyordu.
- **Gereksiz disk yazımı.** Panelin dolu disk için kendi veritabanında tuttuğu boş yer hedefine ulaşmıyor, her beş dakikada bir yeniden yazılıyordu.

## [1.63.0] - 2026-12-25

### Eklenenler

- **Kesintisiz dağıtım.** Uygulamanın **Dağıtım** sekmesinden açılır. Yeni sürüm geçici bir kapıda ayağa kalkar ve sağlık denetiminden geçer; ziyaretçiler ancak ondan sonra ona geçer. Bozuk bir sürüm çalışan uygulamaya hiç dokunmaz. Ayar uygulama başınadır, varsayılan olarak kapalıdır ve sağlık denetimi ister.
- **Derlenen statik siteler.** Astro ya da Vite gibi bir Node projesini panel artık kaynağından derleyip yayımlar. Komutlar siteye özel, yetkisiz bir hesapla çalışır; yalnızca çıktı klasörü sunulur ve geride çalışan bir süreç kalmaz.
- **Önbellek yönetimi.** Sitenin yeni **Önbellek** sekmesinde dosyaların tarayıcılarda ne kadar saklanacağı yola göre belirlenir. Cloudflare önbelleği yalnızca o sitenin adları için, elle ya da her dağıtımdan sonra kendiliğinden temizlenebilir (token'a **Cache Purge** izni gerekir).
- **Docker'ı mağazadan kurma.** Docker kurulu değilken uygulama mağazası artık kurulumu kendisi önerir ve yapar.
- **Panelin yetkisi belgelendi.** Panelin sunucuda root olarak neler yapabildiği ve bunun sınırı `docs/guvenlik.md` belgesinde anlatılır.

### Güvenlik

- **Yalnız VPN'e açık portların denetimi.** Kurallar artık paketin izlediği yolla ve her IP sürümü için ayrı okunur. Koşulu okunamayan bir izin kuralı açık sayılır, okunamayan bir zincir "bilinmiyor" olarak gösterilir.

Güncelleyin.

### Düzeltilenler

- **Giriş sayfasına geri dönme.** Panelin adı hem IPv4 hem IPv6 adresine çıkıyorsa ve panel düz http ile açılıyorsa, tarayıcı adres türünü değiştirdiğinde oturum hemen kapanıyor, giriş yapmak bile yetmeyebiliyordu. İkisinden de birer kez giriş yaptığınızda oturum artık her iki adreste geçerlidir.
- **Mağazada başarısız kurulum.** Kurulum başarısız olduğunda bile pencere "kuruldu" yazabiliyordu. Artık sonucu söyler.
- **İmaj indirme.** İmaj deposu geçici olarak meşgul olduğunda indirme hemen başarısız sayılıyordu; artık kısa aralarla yeniden denenir.
- **"Kaydırma duraklatıldı" yazısı.** Hızlı akan bir günlükte kimse kaydırmadan görünüyordu.
- **Sayfadan çıkarken hata.** Sayfa kapanırken yarım kalan bir istek hata gibi gösterilebiliyor ya da çıkılan sayfaya geri götürebiliyordu.
- **Güvenlik duvarı tablosu.** Kaynak ve arayüz adları artık Türkçe yazılır.

## [1.62.31] - 2026-12-25

### Güvenlik

- **Yalnız VPN'e açık portların denetimi.** Panel yalnızca Docker'ın IPv4 kuralına bakıyordu. Artık güvenlik duvarının ve Docker'ın çalışan kurallarını IPv4 ve IPv6 için, izin verilen cihazlarla birlikte denetler; eksik kalan portu VPN sekmesinde ve güvenlik bulgularında gösterir. VPN ayarları kaydedilirken güvenlik duvarında eksik ya da yanlış sırada kalmış kurallar yeniden kurulur.
- **Güvenlik duvarı kapalıyken VPN koruması.** Kurallar yalnızca dosyada dururken koruma kurulmuş sayılabiliyordu. Güvenlik duvarını kapatma seçiminiz korunur, ama portlar açık olarak gösterilir ve uyarı sürer.
- **Elektrik kesintisi.** Geri alınan bir güvenlik değişikliğinden sonra VPN kurallarını yeniden kurma kaydı artık önce diske yazılır; kesintide kaybolmaz.
- **Bekleyen bildirimler.** Bir kanalın olay seçimi değiştiğinde önceden sıraya girmiş bildirimler yine de gönderiliyordu. Artık her bildirim gönderilmeden hemen önce güncel seçime göre yeniden denetlenir. Seçim bozuksa bildirimler en çok bir gün bekletilir.

Güncelleyin.

### Düzeltilenler

- **Kaybolan tıklama.** Sayfa kendini yenilerken bir bağlantıya tıklandığında, açılan sayfanın yerine eski sayfa yeniden yüklenebiliyordu.
- **Başka diske giden bağlantılar.** Diskler yavaş yanıt verirken sembolik bağlantıyla ulaşılan bir diskin boş yeri, yanlış diskin adına ayrılabiliyordu.

## [1.62.30] - 2026-12-25

### Güvenlik

- **Geri alınan güvenlik değişikliğinden sonra VPN kuralları.** SSH ya da güvenlik duvarı değişikliği kendiliğinden geri alındığında VPN kuralları kurulamazsa bu yalnızca günlüğe yazılıyordu; yalnız VPN'e açık portlar dışarıya açık kalabilirdi. Panel artık kurallar yerine oturana kadar yeniden dener, yerinde olduklarını sunucudan doğrular ve bu sürede kritik uyarı gösterir.
- **Süresi dolmuş oturumlar.** Oturum süresi uzatıldığında, süresi dolmuş ama gece temizliğini bekleyen oturumlar yeniden açılabiliyordu. Artık kalıcı olarak kapanırlar.
- **HTTPS'ye geçiş.** Panel tam geçiş anında durursa HTTP üzerinden açılmış oturumlar açık kalabiliyordu. Geçişin kaydı ve oturumların kapatılması artık tek işlemdir.
- **Olay seçimi bozulan bildirim kanalı.** Böyle bir kanala bütün olaylar gönderiliyordu. Artık yalnızca bu sorunun uyarısı gider; kanal listesinde de olayları yeniden seçmeniz istenir.

Güncelleyin.

### Düzeltilenler

- **Dosya düğümü (inode) koruması.** Disk koruması, sunucunun kendi disklerinde dosya düğümlerinin bitmek üzere olduğunu görmüyordu; yalnızca boş alana bakıyordu. Panelin kendini güncellemesi de artık düğümleri denetler ve yer kalmamışsa başlamaz.
- **Uzak diske yükleme.** Dosya yöneticisinden uzak bir diske yüklenen dosya, gönderilene kadar sunucunun diskinde bekler. Bağlantı yavaşken bu disk dolabiliyordu; artık yükleme boyunca izlenir.
- **Okunamayan disk.** Bir disk hata verdiğinde boş yer, üst klasörün bulunduğu başka bir diske göre hesaplanabiliyordu.

### Değiştirilenler

- **Sürüm onayı.** Bir sürüm artık iPhone'un tarayıcı motoruyla (WebKit) koşan testlerden de geçmeden imzalanmaz. Sürüm notlarındaki uzun test satırı arm64 testlerini de kapsar; uzun testler çalıştırılmadıysa bunu söyler.

## [1.62.29] - 2026-12-25

### Eklenenler

- **Yeni belgeler.** [Veritabanları](docs/veritabanlari.md), [Sunucu](docs/sunucu.md) (uzak diskler, disk sınırları, DNS sağlayıcısı) ve [İzleme ve zamanlanmış görevler](docs/izleme.md). Siteler, Veritabanları, İzleme ve Sunucu sayfalarının başlığından kendi belgelerine gidilir.
- **Kurtarma adımları.** Kurulum belgesi önceki sürüme dönmeyi, açılmayan ajanı ve alınamayan sertifikayı; yedekleme belgesi tek bir öğeyi geri yüklemeyi ve yedeğe nelerin girmediğini adım adım anlatır. Bildirim kanallarının ve otomatik dağıtımın kurulumu da belgelendi.

### Düzeltilenler

- **Kaldırma.** `atc uninstall --stop-hosting` sonunda listelenen klasörlerde beş klasör eksikti; bunlardan `/root/.pm2` uygulamaların ortam değişkenlerini de tutar.
- **REST API tanımı.** `/api/v1/openapi.json` artık 405, 413 ve 500 yanıtlarını ve sayfalı listelerin `X-Total-Count` ile `Link` başlıklarını da bildirir.
- **Belgelerdeki yanlışlar.** Kurulum örneği, artık kurulamayan imzasız bir sürümü gösteriyordu. `curl … | sudo bash` ile kurulumun soru sorduğu yazıyordu; sormaz. API anahtarıyla yapılan işlemlerin denetim günlüğünde anahtarı oluşturan hesapla göründüğü yazıyordu; anahtarın adıyla görünür. Yedeğin "Uyarılı" sonucu belgede yoktu.

### Değiştirilenler

- **Kod düzeni.** Yedekleme ve dağıtım işlerinin yüzlerce satırlık iki işlevi parçalara ayrıldı; davranışları değişmedi.

## [1.62.28] - 2026-12-25

### Düzeltilenler

- **Bildirimler sayfası.** Veritabanında olay listesi bozulmuş tek bir kanal, sayfanın tamamının açılmasını engelliyordu. Böyle bir kanal artık "tüm olaylar" seçiliymiş gibi gösterilir; düzenlenebilir ve silinebilir.
- **Eski oturumlar.** Süresi dolan oturumların kayıtları veritabanında kalıyordu. Bunlarla giriş yapılamıyordu; artık her gece silinirler.
- **E-posta ve Telegram bildirimleri.** Panel adresinde tırnak işareti bulunması bildirimdeki bağlantıyı bozabiliyordu.

### Değiştirilenler

- **Kurulum boyutu.** Kod düzenleyicinin ve terminalin yalnızca tarayıcıda kullanılan paketleri, derlemeden sonra sunucuda tutulmaz.
- **Kod temizliği.** Kullanılmayan kod, bir bileşen ve 19 ileti kaldırıldı; birden çok yerde yinelenen parçalar tek yere alındı; testlerde ajanın yerine geçen kodun bir bölümü artık gerçek sunucuda belleğe yüklenmez. Kullanılmayan kodu ve `package.json` içinde bildirilmemiş paketleri otomatik denetim yakalar.

## [1.62.27] - 2026-12-25

### Düzeltilenler

- **Zamanlanmış görevler.** Root dışında bir kullanıcıyla çalışan her görev, uygulamaların görevleri de, daha ilk satırına gelmeden "Permission denied" (çıkış kodu 126) ile bitiyordu. Güncellemeden sonra görevler bir sonraki saatlerinde çalışır; yeniden kaydetmek gerekmez. Bu arada kaçan çalışmalar kendiliğinden tekrarlanmaz, gerekenleri "Şimdi çalıştır" ile başlatın.
- **Başarısız güncellemeden sonra yeniden deneme.** Geri dönen ya da başarısız olan bir güncellemenin hemen ardından başlatılan güncelleme, "başka bir güncelleme çalışıyor" diye reddedilebiliyordu.
- **Disk kotası.** `/etc/fstab` dosyasında kotayla ilgisiz tek bir hata bile (örneğin artık takılı olmayan bir disk) kotanın açılmasını engelliyordu. Artık yalnızca kota satırının getirdiği bir hata engeller.
- **Mağaza.** Kimliği kullanılan bir şablon kaydedilirken ya da şablonu kaldırılmış bir kurulum güncellenirken hata, alanında ve panelin dilinde değil, İngilizce ham metin olarak görünüyordu.
- **Arka plan işleri düğmesi.** Sağ alttaki yuvarlak düğme, sayfanın en sonundaki bir düğmenin üstünde kalabiliyor ve sayfa daha fazla kaymadığı için o düğmeye basılamıyordu. Düğme görünürken sayfanın sonuna boşluk eklenir.
- **Safari ve iPhone konsolu.** Verisi yüklenirken terk edilen her sayfa için tarayıcı konsoluna hata yazılıyordu; bu artık hata sayılmaz.

### Değiştirilenler

- **Testler.** iPhone tarayıcı motorundaki (WebKit) telefon testlerinin ikinci koşusunda 128 testten 116'sı geçti, 3'ü atlandı, 9'u kaldı. Kalanların dördü yukarıdaki son iki hatadan geliyordu, beşi teste özgüydü ve uyarlandı; sonucu bir sonraki koşu gösterecek. Canlı test açtığı kabuğu arkada bırakmaz. Uzak disk, zamanlanmış görev, takas alanı, disk kotası ve VPN işlemleri artık her değişiklikte gerçek bir sistemde de sınanır; zamanlanmış görev ve disk kotası hatalarını bu testler buldu. Dosya yöneticisinin ve mağazanın bütün eylemleri de artık testli; tarayıcı testlerinin sahte ajanı hesap, süreç ve disk işlemlerinde gerçeğinin reddettiğini reddeder. Gece koşusunun yük ve boşta kaynak ölçümü, sitesi ve uygulaması olan bir sunucuda yapılacak şekilde hazırlandı (gece koşusu kapalıyken çalışmaz).

## [1.62.26] - 2026-12-25

### Düzeltilenler

- **Kapatılan terminal.** Kapatma işaretini yok sayan ya da yük altında kaçıran bir kabuk, hiçbir listede görünmeden kök ajanının alt süreci olarak kalıyordu. Kapatılan kabuk birkaç saniye içinde bitmezse artık zorla sonlandırılır; içinde bilerek arka plana bırakılan işlere dokunulmaz.

### Değiştirilenler

- **Yük testi.** Terminal bağlantıları da denenir: kabuk açılır, komut çalıştırılır, bağlantı koparılıp yeniden bağlanılır, kapatılır.
- **Arayüz kuralları.** Kaydet düğmesinin yanında "kaldır" ya da "sıfırla" onay kutusu kullanılması artık otomatik denetimde yakalanır.

- **Güncelleme testleri.** Veritabanı geçişleri artık dolu veritabanı üzerinde de denenir: her geçiş, kendi dönemindeki her tabloda satır varken çalıştırılır ve satır taşıyan geçişlerin sonucu tek tek doğrulanır. Sürüm öncesi güncelleme testi boş kurulum yerine hesabı, sitesi, uygulaması, zamanlanmış görevi ve bildirim kanalı olan bir sunucuyu günceller; hepsinin yerinde durduğuna bakar.
- **Bellek testi.** 1 GB'lık bellek testi çekirdeğin geri verebildiği önbelleği tutulan bellek saymaz; paneli, kök ajanını ve Caddy'yi ayrı ayrı yargılar.
- **Kapsama ölçümü.** Hangi kodun hiçbir birim testinde çalışmadığı haftada bir ölçülür ve raporlanır.
- **Belgeler.** Yedekleme belgesine, yedeğin farklı işlemci mimarisine ya da işletim sistemi sürümüne geri yüklenmesinde neyin geldiği, neyin gelmediği eklendi.

## [1.62.25] - 2026-12-25

Bu sürüm ölçüm ve test ekler; panelin davranışı değişmez.

### Değiştirilenler

- **Boşta kaynak bütçesi.** Kök ajanının boştayken başlattığı komut sayısı ölçülür ve sınırlanır (dakikada en çok 30; beş uzak diskli sunucuda ölçülen 13).
- **Testler.** Telefon testleri iPhone'un tarayıcı motoru olan WebKit'te de koşar. Yük testi canlı olay akışını, uygulama ve kapsayıcı günlük akışlarını açar ve ajanın bıraktığı alt süreçleri izler.

## [1.62.24] - 2026-12-25

### Düzeltilenler

- **Bağımlılıklar listesinde pm2.** Üzerinde uygulama olmayan sunucuda panel pm2'yi bilerek durdurur ve ilk uygulama başlatıldığında yeniden açar. Liste bu durumu kırmızı "Durdu" olarak gösteriyordu; artık "Beklemede" yazar.
- **pm2'nin dinlenmeye alınması.** pm2 için kayıtlı uygulama varken, uygulamalar o an çalışmıyor görünse bile pm2 durdurulmaz.

### Değiştirilenler

- **Testler.** Kök ajanının pm2 işlemleri ve panelin Docker yığını eylemleri kendi testlerine kavuştu; kurtarma komutları sistem testine eklendi.

## [1.62.23] - 2026-12-25

Bu sürüm yalnızca test ekler; panelin davranışı değişmez.

### Değiştirilenler

- **Testler.** Site kuralları (başlık, parola, yönlendirme, www yönlendirmesi, bakım sayfası, yalnız VPN) gerçek bir Caddy'de gerçek isteklerle denenir; canlı akışın satır satır, 64 MB'lık yüklemenin de eksiksiz geçtiği sınanır. Kök ajanının kapsayıcı, imaj, birim ve ağ işlemleri ile panelin izleme ve dosya düzenleme eylemleri kendi testlerine kavuştu.

## [1.62.22] - 2026-12-25

Bu sürüm test boşluklarının ikinci bölümünü kapatır.

### Değiştirilenler

- **Kurulum ayarları.** `atc setup` yeniden çalıştığında veri klasörü ve veritabanı yolu dosyadaki değeriyle korunur; önceden varsayılan yola geri yazılıyordu.
- **Boşta kaynak bütçesi.** Panel ve ajan için boşta bellek sınırı ölçülen değere yaklaştırıldı (panel 90 MB, ajan 68 MB; ölçülen 67 ve 51 MB). Sürüm karşılaştırması, önceki sürüme göre yüzde onu aşan boşta bellek ya da işlemci artışını hata sayar.
- **Testler.** Tarayıcı, kurulu panelde gerçek kök ajanıyla denenir (servisler, kök terminal, dosyalar). Test için kullanılan sahte ajanlar gerçek ajanın kabul etmediği isteği artık kabul etmez. İkinci kurulumun hiçbir ayarı değiştirmediği sınanır. Gece bakımının bir yıllık kayıt üzerinde paneli en uzun tuttuğu süre ölçülür (92 ms). Denetim kaydı kapsam testi adları dosyasına göre çözer.

## [1.62.21] - 2026-12-25

Bu sürüm test boşluklarının ilk bölümünü kapatır; yeni taramanın bulduğu arayüz kusurlarını ve denetim kaydındaki üç eksiği de giderir.

### Düzeltilenler

- **Koyu temada onay düğmesi.** Silme, durdurma ve benzeri eylemlerin onay penceresindeki kırmızı düğmenin yazısı koyu temada açık kırmızı üstünde okunmuyordu; düğme iki temada da aynı koyu kırmızıdır.
- **Dokunma alanları.** Anahtarların ve onay kutularının dokunma alanı telefonda 40 piksele çıkarıldı (34 ve 32 pikseldi); pencerelerin kapatma düğmesi de artık en az 36 piksel yüksekliğindedir.
- **Kod düzenleyicinin renkleri.** Koyu temada kod düzenleyicideki anahtar ve değer renkleri okunmuyordu; renkler artık temanın kendi renkleridir.
- **Uyarı kutusundaki kırmızı düğme.** Paket güncellemeleri penceresinde sarı uyarının içindeki "yeniden başlat" düğmesi koyu temada zor okunuyordu; kırmızı çerçeveli düğmeler kendi zemininde durur.
- **Arama sonrası bağlantı.** Bir listede arama yazdıktan hemen sonra tıklanan bağlantı bazen açılmıyordu (1.62.20 ile gelen hata).
- **Denetim kaydı.** Cihaz koduyla bağlanan Git hesabı, hesabın eklendiği anda başlatan kullanıcının adıyla kayda geçer; önceden yalnızca bağlamanın başlatıldığı yazılıyordu. `atc recover unlock` ve `atc recover new-key` komutları da kayda geçer.
- **API anahtarı kapsamları.** Kapsamı olmayan bir API ucu tanımlanamaz; her uç bir kapsam ister.

### Değiştirilenler

- **Kök ajanı.** Panelin hiçbir yerden çağırmadığı altı işlem ajandan kaldırıldı.
- **Testler.** Her sayfa için JavaScript ve istek bütçesi ölçülür (açık bırakılan bir sayfa beş dakikada sunucuya en çok beş istek yapabilir; ölçülen sıfırdır). Yerleşim taraması pencereleri, dokunma hedeflerini, alan yazı boyutunu ve kart aralıklarını da ölçer. Ön koşulu eksik gerçek testler otomatik koşuda atlanmak yerine hata verir.

## [1.62.20] - 2026-12-24

Bu sürüm panelin tarayıcı tarafını hafifletir ve arayüz kurallarından kalan sapmaları giderir: sayfalar daha az veri ve istekle açılır, canlı yenileme bir üst sınıra bağlanır, canlı günlükler kendiliğinden kapanmaz, kaydedilmemiş metin sorulmadan kaybolmaz ve liste aramaları adres çubuğunda kalır.

### Eklenenler

- **Kaydedilmemiş değişiklik uyarısı.** Dosya düzenleyicide, ortam değişkenlerinde ya da bir kod alanında yazıp kaydetmediğiniz metin varken başka sayfaya ya da sekmeye geçmek, geri gitmek, sayfayı yenilemek ya da sekmeyi kapatmak önce sorar.
- **Listelerde sayfalar.** Uzun listeler (servisler, imajlar, birimler, uyarılar ve diğer bütün tablolar) 50 satırlık sayfalarla gösterilir; arama listenin tamamında yapılır.
- **Arama adres çubuğunda.** Listelerdeki arama kutusuna yazılan metin adrese yazılır; sayfa yenilendiğinde, geri dönüldüğünde ve bağlantı paylaşıldığında süzgeç korunur.
- **Grafik kartlarında "Yenile".** Sunucu, uygulama ve kapsayıcı grafik kartlarının başlığında yenileme düğmesi vardır; arka planda kalmış bir sekmeye dönüldüğünde grafikler bir kez yeniden okunur.

### Değiştirilenler

- **Canlı yenileme.** Sunucudaki bir değişiklik aynı sayfa verisini en çok birkaç saniyede bir yeniden yükletir; sürekli çöküp kalkan bir uygulama sayfaları saniyede bir yenilemez, aralık yarım dakikaya kadar büyür. Bir iş bittiğinde sayfa verisi iki-üç kez değil bir kez yenilenir.
- **Kopan canlı bağlantı.** Canlı bağlantı yeniden kurulduğunda açık sayfanın verisi bir kez yenilenir; arada kaçan değişiklikler görünür.
- **Ana sayfa.** Caddy, paket güncellemeleri ve panel sürümü pencerelerinin içeriği sayfayla birlikte değil, pencere açıldığında okunur; ana sayfa daha az veriyle açılır.
- **Daha küçük sayfalar.** Tarayıcının kullanmadığı kod (ajanın işlem tablosu ve şema kitaplığı) Sunucu, Yedekler, Dosyalar ve uygulama sayfalarına gönderilmez.
- **Uygulama › Sürümler.** Sekme, temizlik sayıları için uygulamanın bütün dağıtım kayıtlarını okumaz; yalnızca gösterdiği son 20 kaydı okur.
- **Kapsayıcı sayfası.** Ağ listesi her sekmede değil, düzenleme penceresi açılınca okunur.
- **Sunucu › Ayarlar.** Sekme üç görünüme ayrıldı: Genel (saat, kimlik, ağ), Güncellemeler (otomatik güvenlik yamaları ve yama geçmişi), Bellek ve güç (takas alanı, yeniden başlatma, kapatma).
- **Bildirimler.** Açık uyarılar ve abone tarayıcılar diğer listelerle aynı tabloda gösterilir.
- **Dokunma hedefleri.** Bütün düğmeler dokunmatik ekranda en az 40 piksel yüksekliğindedir; önceden yirmi kadar düğme daha küçük kalıyordu.
- **Yedekler.** Yavaş bir depo okunurken sayfa 3 saniyede bir değil, giderek seyrekleşen aralıklarla (en çok 30 saniye) yeniden sorar.

### Düzeltilenler

- **Canlı günlük kendiliğinden kapanmaz.** Uygulama, kapsayıcı ve servis günlüğünde canlı akış açıkken sunucudaki ilgisiz bir değişiklik akışı kapatmaz ve satırları eski hâline döndürmez.
- **Uygulama günlüğünde kayıp satır.** Canlı akış yeniden bağlandığında günlüğün son satırları yeniden gönderilir; bağlantı kopukken yazılan satırlar eksik kalmaz.
- **"Daha fazla göster".** Sonraki sayfa alınamazsa liste durmadan yeniden istemez ve her denemede hata bildirimi açmaz; hata listenin sonunda bir kez gösterilir ve "Yeniden dene" ile tekrarlanır.
- **Geç gelen yanıt.** Klasör seçici, depo ve dal listeleri, imaj araması, DNS kartı ve dosya yöneticisinde art arda yapılan seçimlerde önceki isteğin geç gelen yanıtı yeni seçimin üstüne yazmaz.
- **Başka kayda geçiş.** Aynı sayfada başka bir uygulamaya, kapsayıcıya, siteye ya da veritabanına geçildiğinde grafikler ve formlar önceki kaydın verisinde kalmaz.
- **Git hesabı bağlama.** Cihaz koduyla bağlama penceresi kapatıldığında arka plandaki yoklama da durur.
- **Güncelleme penceresi.** Oturum bittiğinde pencere süresiz "Panel yeniden başlıyor…" demez; giriş sayfasına dönülür.
- **Hata metinleri.** Docker, sürüm ve dosya listelerindeki hatalar ajanın ham İngilizce metni yerine panelin diliyle gösterilir.
- **Tarayıcı aboneliğini kaldırma.** Bildirimler › Tarayıcı'da bir aboneliği kaldırmak artık onay ister; önceden tek dokunuşla siliniyordu.
- **Grafik verisi alınamadığında.** Grafik boşalıp "veri yok" demez; ekrandaki ölçümler kalır ve verinin yüklenemediği ayrıca söylenir.
- **"Düzenle…" etiketi.** Uygulamanın yapılandırma dosyalarındaki düzenleme düğmesi, pencere açan diğer düğmeler gibi üç noktayla biter.
- **Terim.** Bir uyarı metnindeki "volume" sözcüğü "birim" olarak düzeltildi.

## [1.62.19] - 2026-12-24

Bu sürüm sessiz kalan arızaları yöneticiye söyler: alınamayan sertifika, eşitlenmeyen saat, başarısız güvenlik yaması, sağlıksız kapsayıcı, teslim edilemeyen bildirim ve geri alınan panel güncellemesi artık bildirim üretir.

### Eklenenler

- **Sertifika alınamadı uyarısı.** HTTPS ile yayınlanan bir alan adı bir saatten uzun süre sertifikasız kalırsa uyarı açılır; sertifika alındığında kapanır. Önceden yalnızca var olan sertifikanın süresi izleniyordu.
- **Saat eşitleme uyarısı.** Saat eşitleme açıkken sunucu saati iki saat boyunca zaman sunucusuyla eşitlenemezse uyarı açılır.
- **Güvenlik yaması uyarısı.** Otomatik güvenlik yamalarının son çalışması hatayla bittiyse uyarı açılır; sonraki başarılı çalışmada kapanır.
- **Sağlıksız kapsayıcı uyarısı.** Çalışan ama kendi sağlık denetimi beş dakikadır başarısız olan kapsayıcı bildirilir; yeniden sağlıklı olduğunda uyarı kapanır. Çökme bildirimleri kapalıysa bu uyarı da gönderilmez.
- **Teslim edilemeyen bildirimler.** Bir kanal yeniden denemelerin ardından bildirimi teslim edemezse diğer kanallara haber verilir. Kanal yeniden çalıştığında son 24 saatte kaçırdığı bildirimler tek özet olarak gönderilir.
- **Panel güncellemesi bildirimi.** Panel güncellemesi başarısız olur ya da geri alınırsa (sunucu yeniden başladıktan sonraki kurtarma dahil) nedeniyle birlikte bir kez bildirilir.
- **Hata kimliği.** Beklenmeyen bir hatada sayfada kısa bir hata kimliği gösterilir; aynı kimlik panel günlüğündeki satırda da bulunur.
- **`sudo atc update`.** Seçeneksiz çağrıldığında en yeni sürümü indirir, imzasını doğrular ve kurar; panele girilemediğinde de güncelleme yapılabilir.

### Değiştirilenler

- **Gözetim ve bakım görevleri.** Saatlik ve gecelik görevlerin adımları kendi hatalarını yutmaz: her adım yine çalışır, başarısız olanlar adlarıyla kaydedilir ve görev üç kez üst üste başarısız olursa "Zamanlanmış iş başarısız" uyarısı açılır. Önceden sürekli başarısız olan bir denetim yalnızca günlükte bir satırdı.
- **`atc doctor`.** Caddy'yi, kuruluysa Docker'ı, panelin başarısız birimlerini, disklerdeki boş yeri ve boş dosya girdisini (inode), yarım kalmış güncellemeyi ve Node sürümünün kurucunun sabitlediği sürümle aynı olduğunu da denetler; panel sağlığını ajan ve Caddy ile birlikte sorar.

### Düzeltilenler

- **Uzak disk uyarıları.** Bağlantısı kopan uzak diskin doluluk uyarısı "disk kaldırıldı" diye kapatılmaz; disk yeniden ölçülene ya da tanımı silinene kadar açık kalır.
- **Bildirim kaydı.** Bir uyarı ile kanallara gidecek gönderimleri birlikte yazılır; arada hata olursa uyarı kanallara hiç gitmeden listede kalmaz, sonraki denetimde yeniden açılır.

## [1.62.18] - 2026-12-24

Bu sürüm ajanın yaptığı işlemlerin ve REST API'nin doğruluğunu düzeltir: uzun süren işler başarısız görünmez, iptal edilen işler durur, API hataları nedenine göre ayrı durum kodlarıyla döner.

### Değiştirilenler

- **REST API hata kodları.** Aynı hedefte başka bir iş sürüyorsa 409, sunucu meşgulse 503 (`Retry-After` ile), ajana ulaşılamıyorsa 502, ajan zamanında yanıt vermediyse 504 döner; yanıtta `reason` alanı da bulunur. Önceden bu durumların çoğu 400 ya da 500 olarak dönüyordu. API kullanan betiklerinizde bu kodları ele alın.
- **REST API istek gövdesi.** Gövde almayan bir uca gönderilen her alan 400 ile reddedilir. `POST /backups/run` bilinmeyen bir depo adını sessizce atlamak yerine 400 ile reddeder ve adı söyler.
- **Paket güncellemeleri.** Sistem güncellemesi yeni bağımlılık gerektiren paketleri de kurar; yine de bekletilen paketler iş günlüğünde nedeniyle (sabitlenmiş, paket kaldırmayı gerektiriyor, aşamalı dağıtım) listelenir.
- **Otomatik güvenlik güncellemeleri.** Açma, kapama ve durum okuma panelin kendi ayar dosyası üzerinden yapılır; başka bir aracın aynı ayarı yazdığı sunucularda panelin gösterdiği durum gerçekte geçerli olanla aynıdır.
- **Kullanıcı silme.** Hesap önce kilitlenir ve süreçleri sonlandırılır, sonra silinir; ev klasörü ayrı ve iptal edilebilir bir adımda kaldırılır. Büyük ev klasörleri zaman aşımına uğramaz; klasör kaldırılamazsa hesap yine silinir ve neyin kaldığı söylenir.

### Düzeltilenler

- **Servis işlemleri.** Durması ya da başlaması uzun süren bir servis (verisini diske yazan bir veritabanı gibi) panelde "başarısız" görünmez: işlem sürüyorsa bu söylenir ve servis hazır olduğunda durumu kendiliğinden güncellenir. Başlatılamayan servis, nedeniyle birlikte hata olarak bildirilir.
- **Kapsayıcı terminali.** Terminal penceresi kapatıldığında kapsayıcının içindeki kabuk ve onda çalışan komutlar da sonlandırılır; önceden kapsayıcıda çalışmayı sürdürüyorlardı.
- **Docker sonradan kurulduğunda.** Docker panel açıkken kurulursa kapsayıcı değişiklikleri hemen canlı akışa girer; önceden yarım dakikaya kadar gecikebiliyordu.
- **Sunucu adı.** Sunucu adı değiştirildiğinde `/etc/hosts` içindeki eski ad da yenisiyle değiştirilir; `sudo` her komutta "ad çözülemiyor" uyarısı vermez. Dosya yazılamazsa ad yine değişir ve uyarı gösterilir.
- **İptal edilen işler.** İptal edilmiş bir yedekleme adımı yeni bir restic süreci başlatmaz. Kapsayıcıya dosya gönderme ve imaj dışa aktarma iptal edildiğinde "dosya bozuk" yerine iptal edildiği söylenir; kapsayıcı içinde çalıştırılan komut süresi dolduğunda sonlandırılır.
- **Dış bağlantı hataları.** İndirme, imaj etiketi ve çalışma ortamı sürümü sorgularında ağ hatası "fetch failed" yerine gerçek nedeniyle (ad çözülemedi, bağlantı reddedildi, zaman aşımı) bildirilir.
- **Türkçe ve diğer çok baytlı karakterler.** Komut çıktısı parçalar halinde geldiğinde iki parçaya bölünen harfler bozuk görünmez.
- **Kurulu sürümler listesi.** Yarım yazılmış bir sürüm klasörü (dolu disk, güç kesintisi) bütün listeyi ve güncelleme sayfasını bozmaz; "Okunamıyor" olarak listelenir, kaldırılabilir, ona dönülemez.
- **SQLite kopyaları.** Yedek öncesi kopya klasörü temizlenmeden önce gerçekten panelin kopya klasörü olduğu doğrulanır.
- **Denetim kaydı.** Dosya yükleme, döküm yükleme, birim oluşturma ve bildirim aboneliği başarısız olduğunda da denetim kaydına yazılır.

## [1.62.17] - 2026-12-24

Bu sürüm panelin ve ajanın boşta harcadığı işlemciyi, belleği ve diski azaltır: kimse bakmazken yapılan ölçümler seyrekleşir, sürekli çalışan yardımcı süreçler kalkar, hiçbir uygulama barındırmayan sunucuda pm2 çalışmaz.

### Değiştirilenler

- **pm2 yalnızca gerektiğinde çalışır.** Altında hiçbir süreç kalmayan pm2 durdurulur ve sunucu yeniden başlasa da kapalı kalır; ilk uygulama başlatıldığında kendiliğinden açılır. Uygulama barındıran sunucularda hiçbir şey değişmez. `doctor` çıktısı bu durumu “dinleniyor” diye gösterir.
- **Sunucu ölçümleri.** Sunucu sayfasına kimse bakmıyorken ölçüm 5 saniye yerine 15 saniyede bir alınır ve dakikada bir, tek seferde yazılır; sayfa açıldığında eskisi gibi 5 saniyeye döner. Geçmiş grafikleri aynı kalır.
- **Ziyaretçi günlükleri.** Sitelere gelen her istek artık yalnızca erişim günlüğü dosyasına yazılır; aynı satır ayrıca sistem günlüğüne düşmez. Sistem günlüğü yoğun sitelerde belirgin biçimde daha yavaş büyür.
- **Kapsayıcıya bağlı siteler.** Panel Docker'ın tam listesini 5 saniyede bir istemek yerine Docker'ın kendi olaylarını dinler; değişiklik yine birkaç saniye içinde siteye yansır, beş dakikada bir de tam liste karşılaştırılır.
- **Canlı sayfalar.** Canlı durum akışı için ajan artık `docker events` ve `tail -F` süreçleri başlatmaz; aynı bilgi süreç başlatmadan okunur. Kısa ömürlü geçici birimler akışı tetiklemez, VPN aygıtları dakikada bir okunur.
- **Günlük akışları.** Kapsayıcı durduğunda, uygulama kaldırıldığında ya da ajan yeniden başladığında açık günlük penceresi sessizce beklemez: akış kapanır ve tarayıcı yeniden bağlanır.
- **Yavaş okuyan bağlantılar.** Panelin okuyabildiğinden hızlı yazan bir canlı günlük akışı ajanın belleğini büyütmez: akış kesilip yeniden kurulur. Kopan bir indirme ajanda asılı kalmaz.
- **Oturum denetimi.** Açık canlı akışların oturumları tek sorguyla birlikte denetlenir; çıkış yapıldığında akışın en geç 3 saniyede kesilmesi aynen sürer. Sayfası kapatılmış terminaller 3 saniye yerine 30 saniyede bir denetlenir; açık terminal yokken denetim hiç çalışmaz.
- **Uyarı kuralları.** Dakikalık ve birkaç dakikalık kurallar sayfalar için yazılmış ağır okumaları kullanmaz: disk sınırı denetimi dosya sistemini diske boşaltmaz, servis denetimi açılışta başlayanların listesini istemez, VPN trafiği yalnızca aygıt sayaçlarını okur, paket güncellemeleri paket listeleri değişmedikçe yeniden hesaplanmaz. Çöken uygulama ve kapsayıcı denetimi öğe sayısıyla büyümeyen tek sorgu kullanır.
- **Uzak diskler.** Durum, disk başına ayrı süreç yerine tek komutla okunur ve kısa süre saklanır.
- **Docker örnekleyicisi.** Dakikalık kullanım örneği Docker'ın genel durumunu sormaz; yalnızca kapsayıcı listesini ister. Taşınmış etiketli imajların bilgisi saklanır ve aynı anda en fazla dört istekle okunur.
- **Arka plandaki sekmeler.** Yedekler sayfası, güncelleme ilerlemesi ve GitHub hesabı ekleme penceresi sekme gizliyken yoklama yapmaz. GitHub hesabı ekleme penceresi kapatıldığında sunucu da GitHub'ı yoklamayı bırakır. Canlı akışı üst üste üç kez kurulamayan sayfa, panele ulaşabildiğinde verisini kendiliğinden yeniler.
- **Seyrek kullanılan kütüphaneler.** E-posta, tarayıcı bildirimi ve joker sertifika kütüphaneleri panel açılırken değil ilk kullanıldıklarında yüklenir.
- **Listeler.** Denetim kaydında kişiye göre süzme, giriş denemeleri temizliği ve dağıtım geçmişi artık dizin kullanır.
- **İzleme sayfası.** Erişilebilirlik yüzdeleri 20 saniye saklanır; çok sayıda denetimi olan sunucularda sayfa her yenilemede yeniden hesap yapmaz.
- Olay döngüsü gecikmesi saniyede 50 yerine 10 kez ölçülür; panelin ve ajanın boştaki uyanma sayısı düşer.
- VPN uç noktası adı 3 saniye sınırıyla ve ortak ad çözümleme yoluyla denetlenir; yanıt vermeyen bir DNS kaydı kaydetmeyi bekletmez.
- Öldürülemeyen eski bir arka plan işi varken ajan artan aralıklarla (en çok dakikada bir) yeniden dener; önceden kesintisiz deniyordu.
- Kaynak bütçesi ölçümü pm2 ve Caddy'nin belleğini ve işlemcisini de gösterir.

## [1.62.16] - 2026-12-24

Bu sürüm ajanın sessizce yuttuğu hataları ele alır: ajanın “tamam” dediği işlem sunucuda gerçekten olmuştur; başarısız kalan adım işlemi başarısız kılar ya da uyarı olarak panele döner, geri alma adımının hatası ilk hatayı örtmez.

### Değiştirilenler

- **Yedek silme.** restic bazı yedekleri silemezse hepsi silinmiş sayılmaz: iş, depoda kalanların kimlikleriyle birlikte hata verir, panel kayıtları depodaki gerçek duruma göre düzeltir ve bir sonraki saklama kuralı çalışması kalanları yeniden dener.
- **Depo doğrulama.** Hiç çalışamayan bir doğrulama (kilit, dolu disk, kopan ağ) artık “depoda 1 hata var” diye değil, restic'in kendi nedeniyle ve “doğrulama tamamlanmadı” notuyla bildirilir.
- **Zamanlanmış görevler.** Kaydı yazılamayan bir çalışma geçmişte “Kayıt yazılamadı” satırıyla görünür (bildirim almayan görevlerde de). Kapatılan ya da silinen bir görevin zamanlayıcısı durmazsa işlem bunu söyleyerek başarısız olur ve görev panelde açık kalır; önceden görev kapalı görünüyor, zamanı gelince yine çalışıyordu.
- **SSH portu.** Port değişikliğinden sonra SSH'nin yeni portu gerçekten dinlediği denetlenir; dinlemiyorsa önceki ayarlara dönülür. Geri dönüşte yeni port için eklenen güvenlik duvarı izni de kaldırılır (önceden var olan izin durur). fail2ban yeni porta geçirilemezse kayıt sonucu bunu uyarı olarak gösterir ve ajan bir sonraki denemede yeniden uygular.
- **Kilitlenme denetimi.** SSH ayarları okunamadığında hesap silme, sudo yetkisi kaldırma ve son anahtarı silme işlemleri reddedilir; önceden denetim sessizce atlanıyordu. SSH sunucusu hiç kurulu olmayan sunucularda işlemler eskisi gibi çalışır.
- **fail2ban.** Kurulum, açma ve ayar kaydı, servis yanıt vermiyorsa servisin son günlük satırıyla birlikte hata verir. Yok sayma listesine eklenen ama yasağı kaldırılamayan adresler kayıt sonucunda adlarıyla gösterilir.
- **Geri alma.** Bir değişiklik başarısız olup geri alınırken geri alma adımı da başarısız olursa hata iletisi iki nedeni birlikte taşır ve eski hâline getirilemeyenleri adıyla sayar (Docker ağı, uzak disk ayarları, site sertifikası, DNS sunucuları, SSH ayarları). Uzak diskin önceki ayarlarının kopyası bu durumda silinmez.
- **Uzak diskler.** Birim açılışta başlayacak şekilde etkinleştirilemezse iş başarısız olur; önceden disk o an bağlanıyor, sunucu yeniden başlayınca bağlanmıyordu. Boş bağlama klasörü yazmaya kapatılamıyorsa bu, kayıt sonucunda uyarı olarak gösterilir.
- **SQLite geri yükleme.** Yerine konamayan veritabanı kopyaları geri yükleme günlüğünde nedeniyle yazılır; sahipliği verilemeyen dosya “geri kondu” sayılmaz (yalnızca sahiplik tutmayan dosya sistemleri hoş görülür).
- **Arka plan işlerinin bellek sınırı.** Sınır systemd'de gerçekten yürürlükte değilse panel “sınırlı” demez ve kurulum aralıklarla yeniden denenir.
- **Sistem günlüğü.** Günlük temizliği başarısız olursa “temizlendi” denmez, hata gösterilir. Boyut okunamadığında “0 B” yerine “ölçülemedi” yazar.
- **Boyutlar.** Bir bölümü okunamayan klasör ve depo boyutları “en az …” diye, hiç ölçülemeyenler “ölçülemedi” diye gösterilir; önceden ikisi de kesin sayı gibi (ölçülemeyen “0 B” olarak) görünüyordu.
- Disk dolduğu için kesilen işlem, sonucunun biçimi ne olursa olsun “disk dolu” nedeniyle biter.
- Uygulamaların bellek sınırı izleyicisi her uygulamayı ayrı ele alır: birinde oluşan hata diğerlerinin denetimini engellemez ve uygulamanın adıyla ajan günlüğüne yazılır.

## [1.62.15] - 2026-12-24

Bu sürüm panelin sessizce yuttuğu hataları ele alır: sunucudan yanıt alınamadığında sayfalar artık “yok”, “kurulu değil” ya da boş liste göstermez, neyin okunamadığını söyler; başarısız bir adımı olan iş “başarılı” diye bitmez.

### Değiştirilenler

- **Okunamayan durum “yok” diye gösterilmez.** Docker, yedek deposu, süreç yöneticisi ya da zamanlanmış görevler yanıt vermediğinde Veritabanları, Docker, Yedekler, Geri yükleme, Uygulamalar ve Sunucu sayfaları nedeni içeren bir “Okunamadı” uyarısı ve **Yeniden dene** düğmesi gösterir. Önceden çalışan bir veritabanı “kapsayıcısı silinmiş” diye, çalışan Docker “kurulu değil” diye (kurulum düğmesiyle birlikte), dolu listeler boş görünebiliyordu. Durumu bilinmeyen kayıtta başlat, durdur ve yeniden oluştur seçenekleri sunulmaz.
- Docker temizliği onayı, silinecek miktar okunamadığında “0 imaj, 0 B” yazmaz; etkinin okunamadığını söyler ve onay düğmesi kapalı kalır.
- Bir işlemin ön okuması başarısız olursa sonuç “bulunamadı” ya da “kurulu değil” olmaz: “durum okunamadı, hiçbir şey değiştirilmedi” iletisi nedeniyle birlikte gösterilir. Docker ve Güvenlik sayfalarındaki bütün işlemler için geçerlidir.
- Dağıtımdan sonra süreç durumu okunamazsa dağıtım denetlenmeden “başarılı” sayılmaz: soru kısa aralıklarla yinelenir, yanıt yine gelmezse ya da süreç listede yoksa dağıtım başarısız olur. Eski süreçler kaldırılamazsa da dağıtım bunu söyleyerek başarısız olur.
- Uygulama silinirken süreç kaldırılamazsa iş hata ile biter ve kayıt silinmez; Caddy ya da zamanlanmış görev eşitlemesi başarısız olursa iş, uygulamanın kaldırıldığını ama hangi adımın kaldığını söyleyerek hata ile biter.
- Geri yüklemede durdurulamayan ya da kaldırılamayan kapsayıcı, silinemeyen döküm ve birim iş günlüğüne nedeniyle yazılır ve iş orada durur. Önceden bu hatalar yutuluyor, bir sonraki adım “ad kullanımda” gibi yanıltıcı bir hatayla düşüyordu.
- Yedek deposuna ulaşılamadığında geri yükleme sayfası “veritabanı görüntüsü bulunamadı” demez; deponun okunamadığını nedeniyle söyler.
- Yedekteki sunucu ayarları kopyası: o an okunamayan güvenlik duvarı, SSH, fail2ban ya da kullanıcı bölümü boş yazılmaz; son okunan hâli okunma zamanıyla saklanır ve yedek “N bölüm şimdi okunamadı” uyarısıyla biter.
- Zamanlanmış görevin çıktısı bir kez okunamazsa çalışma boş çıktıyla kaydedilmez; birkaç kez yeniden denenir, yine okunamazsa kayıtta çıktının okunamadığı nedeniyle yazar.
- Bu sürümün okuyamadığı kayıtlı bir ayar artık iz bırakmadan varsayılana dönmez: panel açılışta günlüğe yazar, ana sayfadaki uyarılarda ve `npm run doctor` çıktısında ayarın adı görünür; ayar yeniden kaydedilirken eski değeri bir kenara alınır.
- Disk kotasının durumu okunamazken bir uygulamanın disk sınırı kaldırılmaz ya da değiştirilmez; önceden sınır panelde kalkmış görünüyor, sunucuda yürürlükte kalıyordu.
- Kaynak deposu değiştirildiğinde eski depodaki webhook silinemezse kayıt sonucu bunu depo adresiyle birlikte uyarı olarak gösterir; eski webhook numarası yeni depoya taşınmaz.
- Dağıtım ve yedek günlüğü pencereleri, günlük getirilemediğinde “günlük kaydı bırakmadı” demez ya da boş kalmaz: nedeni ve **Yeniden dene** düğmesini gösterir. Birden çok süreçli bir uygulamada günlüğü okunamayan süreç, kendi satırıyla belirtilir.
- İş kaydı veritabanına yazılamazsa günlüğe yazılır ve işin sonucu yazılana kadar yeniden denenir; iş sonu kancalarının hataları günlüğe yazılır.

### Düzeltilenler

- Mağaza güncellemesinin geri dönüşü, okunamayan `.env` dosyasını boş dosyayla değiştirebiliyordu; artık yalnızca gerçekten olmayan dosya boş sayılır, okunamayan dosyada güncelleme başlamadan durur.

### API

- `GET /api/v1/apps` ve `GET /api/v1/apps/{id}` yanıtlarına `processKnown` alanı eklendi. Süreç yöneticisi yanıt vermediğinde `false` olur; `process: null` o durumda “süreç yok” anlamına gelmez. Var olan alanlar değişmedi.

## [1.62.14] - 2026-12-24

Bu sürüm mağazayı, yığınları ve Compose dosyalarının denetimini ele alır: açılır açılmaz çöken bir sürüm artık başarılı sayılmaz, yarıda kalan güncelleme geri alınır, uzun süren imaj indirme durdurulabilir ve bir Compose dosyasının sunucudan isteyebilecekleri daha sıkı sınırlanır.

### Güvenlik

- Yığın ve mağaza şablonu dosyalarında izin verilen ayarlar artık tek tek sayılır; panelin tanımadığı bir ayar, adıyla reddedilir. Önceden yalnızca bilinen tehlikeli ayarlar reddediliyor, Compose'un yeni sürümleriyle gelen ayarlar denetlenmeden geçiyordu; bunların bir bölümü kapsayıcıya ya da derlemeye sunucuda root yetkisine denk izinler verebiliyordu. Derleme ayarları, başlangıç kancaları ve görevler de servislerle aynı kurallardan geçer.
- Bir yığın dosyası başka dosyaları (`include`, `extends`) yalnızca kendi klasöründen alabilir; uzak adresler, klasör dışındaki yollar ve klasör dışını gösteren bağlantılar reddedilir. Bir servisin değerlerini okuduğu dosyalar (`env_file`, `label_file`) için de aynı kural geçerlidir ve bu denetim sunucudaki Docker Compose'un sürümünden bağımsız çalışır. Yığın, denetlenen dosyanın kendisinden başlatılır; denetim ile başlatma arasında değişen bir dosya artık çalıştırılmaz.
- Sunucunun ağını bir ağ tanımı üzerinden isteyen, sunucudaki bir klasörü ya da diski birim tanımı üzerinden bağlayan ve panelin yönettiği bir veritabanının birimini kullanan dosyalar reddedilir.
- Mağazadaki güvenlik incelemesi artık ajanın kurulumda uyguladığı kurallarla ve dosyanın Compose tarafından çözülmüş hâli üzerinden yapılır. Önceden satır satır okunuyor, tek satırda ya da çapa ile yazılmış bir ayar hiç gösterilmiyordu. Okunamayan bölüm “okunamadı” diye belirtilir; başka bir uygulamanın birimini ya da ağını kullanan ve imajı özetle sabitlenmemiş şablonlar da listelenir.

Başkasının yazdığı şablonları ya da Compose dosyalarını kuran herkesin güncellemesi önerilir. Güncelleyin.

### Eklenenler

- **Yığın ve mağaza işleri durdurulabilir.** Yığın başlatma ve güncelleme, mağaza kurulumu ve güncellemesi, kapsayıcı oluşturma ve imaj indirme işleri sırada beklerken ve imajlar inerken **Durdur** ile bırakılabilir. Kapsayıcılar değişmeye başladıktan sonra iş durdurulamaz; böylece yığın yarı yeni yarı eski kalmaz.
- **Elle düzenlenmiş dosya uyarısı.** Mağazadan kurulan bir uygulamanın Compose dosyası sonradan düzenlenmişse, sürüm güncellemesi penceresi bunu söyler ve şimdiki dosya ile şablonun yeni dosyası arasındaki farkı gösterir. Güncellenen dosya ve `.env`, yığının klasöründe `.previous` uzantısıyla saklanır.

### Değiştirilenler

- Bir yığın başlatıldıktan sonra servisleri kısa süre izlenir: açılıp kapanan, hatayla çıkan ya da sağlık denetiminden geçemeyen servis işi başarısız yapar ve son satırları iş günlüğüne yazılır. Önceden kapsayıcılar başlatılır başlatılmaz iş “tamamlandı” oluyordu; birkaç saniye sonra çöken yeni sürüm başarılı görünüyor, mağaza güncellemesinin geri dönüşü de devreye girmiyordu. İşini bitirip kapanan servis başarılı sayılır.
- Mağaza güncellemesi yeni sürümün imajlarını uygulama çalışırken indirir; dosyalar ancak imajlar hazır olunca yazılır. Kesinti kısalır ve indirme sırasında vazgeçilirse hiçbir şey değişmemiş olur.
- Aynı sürümün yalnızca imajlarını yenileyen güncelleme, yığının dosyasına dokunmaz. Önceden dosya her güncellemede şablondan baştan yazılıyor, elle eklenen port, birim ya da sınırlar uyarısız siliniyordu.
- İmaj indirme ve derleme, başlatmadan önce ayrı adımlar olarak çalışır ve toplam süre yerine hareketsizlikle sınırlanır: çıktı geldikçe iş sürer, 15 dakika hiç çıktı gelmezse durdurulur. Önceden 30 dakikayı aşan indirme ya da derleme, yığını yarım bırakarak kesiliyordu.
- Verisi bırakılarak kaldırılan bir mağaza uygulamasının parolaları panelde saklanır; aynı şablon aynı adla yeniden kurulduğunda uygulama eski parolalarıyla kurulur ve verisine erişir. Önceden yeni parolalar üretiliyor, uygulama eski veritabanına bağlanamıyordu. Panelin parolalarını bilmediği eski bir veri varsa kurulum bunu söyler ve parolaları sorar.
- Docker › Yığınlar sekmesinden silinen bir mağaza uygulamasının sitesi ve mağaza kaydı da birlikte kaldırılır. Mağaza kurulumu ya da güncellemesi sürerken aynı yığına başka bir iş verilemez.

### Düzeltilenler

- Panel bir mağaza güncellemesinin ortasında kapanırsa yığın yarım kalıyor, sonraki denemede bu yarım hâl “önceki sürüm” sayılıyordu. Geri dönüş bilgisi artık hiçbir şey değişmeden önce kaydedilir; panel açılışta yarıda kalan güncellemeyi önceki sürüme ve önceki imajlara döndürür ve bunu bildirir.
- Ağır işler sırası doluyken başlatılan mağaza kurulumu ya da yığın oluşturma, çalışmayan bir yığın, boş bir site ve kimseye gösterilmemiş parolalar bırakıyordu. Sıra doluysa artık hiçbir şey oluşturulmaz; başlatılamayan işin oluşturdukları geri alınır.
- Aynı adla aynı anda gönderilen iki kurulumdan ikincisi, ilkinin parola dosyasını kendi parolalarıyla değiştirip hata veriyordu; kapsayıcılar panelin kaydetmediği parolalarla kuruluyordu. Ad artık dosyalar yazılmadan önce ayrılır ve var olan dosyanın üzerine yazılmaz.

## [1.62.13] - 2026-12-24

Bu sürüm Docker'ı, panelin yönettiği veritabanlarını ve ağ ayarlarını ele alır: yarıda kalan ya da iptal edilen bir işlemden sonra panel kaydı ile sunucu aynı kalır, aynı veritabanında iki iş birbirini bozmaz, veritabanlarına ve uzak disklere bellek sınırı gelir.

### Eklenenler

- **Veritabanı bellek sınırı.** Bir veritabanının **Ayarlar** sekmesinde isteğe bağlı bellek sınırı verilebilir; alan sunucunun belleğine göre bir öneri gösterir. Redis ve Valkey, sınırın dörtte üçüne ulaşınca yeni yazmaları reddeder ve kayıtlı veriyi silmez; önceden sınırı aşan kapsayıcı elindeki veriyle birlikte kapatılırdı. Var olan veritabanları değişmez: sınır yalnızca siz verince uygulanır.
- **Docker yeniden başlarken kapsayıcılar çalışmayı sürdürür.** Panelin kurduğu Docker'da bu ayar artık açık gelir: Docker paketinin güncellenmesi kapsayıcıları kapatıp açmaz. Panelden önce kurulmuş bir Docker'ın ayar dosyasına dokunulmaz; **Docker › Ayarlar** sekmesi durumu gösterir ve eklenecek satırı yazar.

### Değiştirilenler

- Bir veritabanında aynı anda tek iş çalışır: geri yükleme, ayar, parola, sürüm değişikliği ya da silme sürerken başlatılan ikincisi “bu veritabanında süren bir iş var” diyerek hemen reddedilir. Önceden geri yükleme sürerken parola yenilenebiliyor, süren işi olan veritabanı silinebiliyor ve iş, panelde kaydı olmayan bir kapsayıcı bırakabiliyordu.
- Port, ad ya da parola değişikliği veritabanı kapsayıcısını çalıştığı imajla yeniden kurar. Önceden etiketin o an gösterdiği imaj kullanılıyordu: etiket başka bir iş nedeniyle yenilenmişse veritabanı, yedeği alınmadan yeni sürümle açılabiliyordu. Sürüm değişikliği yalnızca **Güncelle** ve **Sürümü değiştir** eylemleriyle yapılır.
- Yeni bir veritabanının portu seçilirken sunucuda başka bir programın dinlediği portlar atlanır; port yine de doluysa sıradaki boş port denenir. Önceden yalnızca panelin kendi kayıtlarına bakılıyor, 5000 numaralı port doluysa ilk veritabanı hiç kurulamıyordu.
- S3, SFTP ve WebDAV disklerini bağlayan süreçlerin belleği sunucunun belleğine göre sınırlanır ve bellek biterse uygulamalardan önce bu süreçler kapatılır (kendiliğinden yeniden bağlanırlar). Ölçüm: 100.000 dosyalı bir klasör gezilip 1 GB yazılıp okunduğunda süreç sınırsızken 611 MB, sınırla 274 MB kullandı; hız değişmedi. Var olan diskler ajan açılışında güncellenir, sınır bağlantının bir sonraki başlangıcında geçerli olur.
- Bir yığın durdurulurken, yeniden başlatılırken ve kaldırılırken dosyası okunmaz. Önceden dosyası sonradan reddedilen (elle değiştirilmiş, bozulmuş ya da bir güncellemeyle kuralları sıkılaşmış) bir yığın panelden ne durdurulabiliyor ne kaldırılabiliyordu.
- Yığın başlatmadan önceki boş yer denetimi Docker'ın gerçek veri klasörüne bakar. Önceden veri klasörü başka bir diske taşınmış sunucularda yanlış disk denetleniyordu.

### Düzeltilenler

- **Kullanılmayanları temizle**, PostgreSQL 18 ve sonrasının veri birimini veritabanı olarak tanımıyor ve silebiliyordu. Veritabanı içeren birimler artık bütün sürümlerde korunur.
- Bir ağın adı ya da ayarı değiştirilince alt ağı, IPv6 ayarı, sürücüsü ve MTU değeri siliniyordu; artık hepsi korunur.
- İptal edilen bir ağ değişikliği ağı silinmiş, iptal edilen bir kapsayıcı oluşturma ise yarım bir kapsayıcı bırakabiliyordu. İptalden sonra ağ eski hâliyle geri gelir, yarım kapsayıcı kaldırılır.
- Veritabanı adı ya da kullanıcı adı değişikliği yarıda kalınca panel eski adları gösterirken veritabanı yenileriyle çalışıyor, bağlantı bilgileri tutmuyordu; yeniden deneme de “zaten var” hatasıyla duruyordu. İşlem artık baştan çalıştırılabilir ve panel her açılışta veritabanına sorup kaydı gerçek duruma getirir.
- Parola yenilenirken panel kapanırsa yeni parola hiçbir yerde kalmıyor, veritabanına panelden bağlanılamıyordu. Yeni parola artık işlemden önce kaydedilir; panel açılışta hangisinin geçerli olduğunu dener.
- Reddedilen bir yığın dosyası veri klasöründe boş bir klasör bırakıyordu. Mağaza güncellemelerinde yeni dosya eski ortam değişkenleriyle denetleniyordu: yeni bir değişken gerektiren doğru dosya reddedilebiliyor, yalnızca eski değerlerle geçen dosya çalışanın yerine yazılabiliyordu. Dosya artık alacağı değerlerle birlikte denetlenir.
- fail2ban'in reddettiği ayar dosyası diskte kalıyor, servis bir sonraki başlangıcında açılamayabiliyordu. Reddedilen dosyanın yerine önceki konur.
- Joker sertifika alınırken panel kapanırsa ya da sağlayıcı silmeyi reddederse DNS doğrulama kaydı sağlayıcıda kalıyor, her denemede bir yenisi ekleniyordu. Panel artık açtığı kayıtları not eder; açılışta ve her yeni denemeden önce kendi bıraktıklarını siler, başkasının kayıtlarına dokunmaz.

## [1.62.12] - 2026-12-24

Bu sürüm kurtarma betiklerini ve komut satırını ele alır: belgelerde yazan komutlar sunucuda gerçekten çalışır, yanlış yazılan bir seçenek hiçbir şeyi değiştirmez, şifreleme anahtarı değişikliği ve geri yükleme paneli okunamayan gizli değerlerle bırakmaz.

### Eklenenler

- **`atc` komutu.** Kurulum `/usr/local/sbin/atc` komutunu yerleştirir: `sudo atc doctor`, `logs`, `backup`, `restore`, `recover`, `setup`, `uninstall`. Kurulu sürümün betiklerini panelin kendi Node'uyla çalıştırır. Önceden belgeler `npm run doctor`, `npm run restore` gibi komutlar veriyordu; sunucuda Node da npm de yolda olmadığından bu komutlar tam gerektikleri anda çalışmıyordu. Belgeler ve betiklerin kendi iletileri artık `atc …` yazar.
- `atc restore --ignore-key`: gizli değerleri eldeki anahtarla açılmayan bir kopyayı bilerek geri yükler.
- `atc setup --new-key`: anahtarı gerçekten kaybolmuş bir kurulumda yeni anahtarla sürdürmeyi açıkça ister.
- `atc doctor`, yarıda kalmış bir şifreleme anahtarı değişikliğini gösterir.

### Değiştirilenler

- Komut satırı betikleri (`restore`, `recover`, `setup`, `backup`, `logs`) bilinmeyen, fazladan ya da iki kez yazılmış bir seçenekte hiçbir şey yapmadan durur ve doğru kullanımı yazar. Önceden tanınmayan seçenek sessizce atlanıyordu: `--verify` yerine `--verfy` yazan kişi denetim yerine gerçek geri yüklemeyi başlatıyordu.
- `atc recover` ve `atc setup`, kurulum, güncelleme ve geri yüklemeyle aynı kilidi kullanır; biri sürerken başlatılan ikincisi hemen durur. Önceden anahtar değişikliği süren bir güncellemeyle aynı anda çalışabiliyor, geri alınan güncelleme yeni anahtarın üzerine eski yapılandırmayı yazabiliyordu.
- `atc recover password`, panelin kendi parola kurallarını uygular (en az 12, en çok 128 karakter; yaygın bir parola ya da kullanıcı adını içeren bir parola olamaz). Önceden komut satırı panelin reddettiği parolaları kabul ediyordu.
- Kurulum, **Yedekler** sayfasında bir zamanlama kaydedildikten sonra yedek zamanını sormaz ve nereden değiştirileceğini yazar; sorduğunda da yanıtı doğrular. Önceden yanıt hiçbir şeyi değiştirmediği hâlde özet yeni zamanı gösteriyor, geçersiz bir zaman sessizce varsayılana dönüyordu.
- `restore-check` deneme betiği yalnızca açıkça deneme makinesi olarak işaretlenmiş bir sistemde çalışır; her sürümle gelen bu betik çalışan bir sunucuda yanlışlıkla başlatılırsa veritabanına yazıp üzerine geri yükleme yapıyordu.
- Sürüm imza anahtarının döndürülmesi, etkin olacak anahtar yayınlanmış son sürümün listesinde yoksa hiçbir şeyi değiştirmeden durur; her sürümün imzası yayınlanmadan önce bir önceki sürümün anahtar listesiyle de doğrulanır.

### Düzeltilenler

- Şifreleme anahtarı değiştirildikten sonra sunucudaki yalnızca veritabanı olan kopyalar (güncelleme öncesi kopyalar, gece yedeğinin kopyası) eski anahtarla kalıyordu; `restore --latest` bunların en yenisini seçiyor ve panel sağlıklı açıldığı hâlde kayıtlı hiçbir parola ve belirteç okunamıyordu. Bu kopyalar artık anahtarla birlikte yeniden yazılır; geri yükleme de bir kopyanın gizli değerlerinin geri yüklemeden sonra açılabileceğini denetler ve açılmayan kopyayı kendiliğinden seçmez.
- Anahtar değişikliği veritabanı yazıldıktan sonra, yapılandırma değişmeden kesilirse panel eski anahtarla açılıyor, hiçbir gizli değeri okuyamıyor ve yenilerini yanlış anahtarla yazıyordu. Panelin her açılışı artık önce yarım kalan değişikliği tamamlar.
- Yapılandırmasında `APP_KEY` kalmamış bir kurulumda `setup` sessizce yeni bir anahtar üretiyor, veritabanındaki bütün gizli değerler okunamaz oluyordu. Kurulum artık durur ve anahtarın yedekten nasıl geri alınacağını yazar.
- `atc recover open-access`, ajan çalışmıyorken kuralı veritabanından silip “kaldırıldı” diyor, panel ise kapalı kalmaya devam ediyordu. Komut artık panelin açıldığına Caddy üzerinden bakar, gerekirse ajanı başlatır ve panel hâlâ kapalıysa bunu söyler.
- Aynı komut, `sshd` ayarını okuyamadığında kuralı sildikten sonra yarıda kalıyor, ikinci çalıştırmada SSH portunu artık açmıyordu. SSH portları her çalıştırmada, kural silinmeden önce açılır; `sshd` yanıt vermezse portlar ayar dosyalarından okunur.
- `atc recover`, dolu diskte veritabanını açamıyordu; panelin ayırdığı yedek yer artık komut satırında da kullanılır.
- `--stop-hosting` ile kaldırılıp yeniden kurulan sunucuda uzak diskler geri gelmiyor, **Yeniden bağlan** da çalışmıyordu. Ajan artık açılışta eksik disk birimlerini yeniden yazar ve başlatır.
- `atc backup`, arşivi yeniden okuyup denetlemeden yerine koyuyordu; yarım yazılmış bir arşiv sağlam kopyalar arasında görünebiliyordu. Denetimi geçmeyen arşiv silinir.
- Yarıda kesilen (Ctrl+C, bağlantı kopması) geri yükleme geçici klasörünü yedek klasöründe bırakıyordu; klasör artık kesintide ve bir sonraki çalıştırmada silinir.
- `atc restore --undo`, geri dönülecek kopya silinmişse paneli durdurup veritabanını kaldırıyordu. Artık hiçbir şeye dokunmadan durur ve nedenini yazar.

## [1.62.11] - 2026-12-24

Bu sürüm kurulumu ve güncellemeyi ele alır: yarıda kalan, kilitle karşılaşan ya da küçük bir sunucuda çalışan kurucu kendini ve sunucudaki uygulamaları bozmaz, önceki sürüme dönüş her adımda aynı güvenceyle yapılır.

### Eklenenler

- Panelden verilen güncelleme, başka bir kurulum, güncelleme ya da geri yükleme sürerken **“Sunucuda başka bir kurulum, güncelleme ya da geri yükleme sürüyor”** yanıtını alır. Önceden ikinci güncelleme birincinin takibini bozuyordu. Sürmekte olan güncellemenin döneceği sürüm de bu sırada silinemez.
- GitHub'ın saatlik istek sınırı dolduğunda güncelleme denetimi sınırın ne zaman kalkacağını söyler; önceden yalnızca “reddedildi (403)” yazıyordu.
- Derleme süresi `ATC_BUILD_SECONDS` ile değiştirilebilir (varsayılan bir saat).

### Değiştirilenler

- Güncellemenin derlemesi düşük işlemci ve disk önceliğiyle çalışır; bellek daralırsa çekirdek uygulamaları değil derlemeyi sonlandırır. Önceden derleme sunucudaki uygulamalarla aynı öncelikte yarışıyordu.
- Belleği dar sunucuda kurucu derleme süresince geçici bir takas dosyası açar ve derleme bitince kaldırır. 1 GB bellekli, uygulama ve veritabanı çalıştıran bir sunucuda güncellemenin derlemesi belleğe sığmıyordu; ölçümde takas alanı olmadan saniyeler içinde sonlandırıldı, takas alanıyla 48 saniyede bitti. Bellek yine de yetmezse güncelleme nedenini söyleyerek durur; çalışan sürüm ve uygulamalar etkilenmez.
- Kurucu sistem paketlerine yalnızca eksik olan varsa dokunur, süren başka bir paket işlemini iki dakikaya kadar bekler. Önceden her güncellemede `apt` çalışıyor, günlük güvenlik yamalarıyla çakışan ya da tek bir deposu yanıt vermeyen sunucuda güncelleme duruyordu.
- Panelin Node'u sürümle birlikte değişir ve sürümle birlikte geri döner. Önceden Node bağlantısı derlemeden önce yeni sürüme çevriliyor, güncelleme başarısız olduğunda eski sürüm hiç denenmediği bir Node ile çalışmaya devam ediyordu.
- Önceki sürüme elle geçiş, güncellemeyle aynı kurtarma kaydını, ayar kopyasını ve sağlık denetimini kullanır; başarısız olursa ayarlar da geri konur.
- Belirteç tanımlı değilken panel sürüm dosyalarını herkese açık indirme adreslerinden alır; bu adresler GitHub'ın saatlik 60 istek sınırına girmez.
- Hiçbir sürümün kullanmadığı Node klasörleri ve yarıda kesilen kurulumların bıraktığı geçici klasörler güncellemede silinir. Geri dönüşten kalan veritabanı kopyalarından yalnızca en yenisi tutulur; bu kopyalar disk kullanımında **Panel** satırında sayılır.
- Panel kendi Node'unu 26.15.1 sürümüne yükseltir.
- Kurucunun bütün indirmeleri bağlanma süresi, en düşük hız ve yeniden deneme sınırı taşır.

### Düzeltilenler

- Geri dönüşte veritabanı önce kaldırılıp sonra kopyalanıyordu; kopya yazılamazsa (disk dolu) panel veritabanısız kalıyor ve boş bir veritabanıyla açılıyordu. Kopya artık önce yazılır, sonra yer değiştirir.
- Yarım açılmış bir Node klasörü sonraki kurulumlarda tamam sayılıyor ve her derlemeyi durduruyordu. Node artık ayrı bir klasörde açılır, çalıştırılarak denetlenir ve tek adımda yerine konur; bozuk klasör yeniden kurulur.
- Öldürülen ya da çöken bir güncelleme, sunucu yeniden başlayana kadar panelde “sürüyor” görünüyordu. Ajan artık çalışmayan güncellemeyi başarısız sayar ve kurtarmayı hemen başlatır.
- Elle çalıştırılan kurucu disk yerini denetlemiyordu; disk derlemenin ortasında dolabiliyordu.
- Bağlantısı kesilen `curl … | bash` kurulumu betiğin ilk yarısını çalıştırabiliyordu. Betik artık tamamı inmeden hiçbir şey yapmaz.
- Paket kaldırma da artık paket kilidini bekler.

### Güvenlik

- Güncelleyici, indirdiği sürüm arşivini istenen sürümle karşılaştırır ve çalışan sürümden eski bir arşivi kurmaz.
- Yarıda ölen kurucunun sunucuda bıraktığı geçici dosyalar artık kalmaz.
- Güncelleyin.

## [1.62.10] - 2026-12-24

Bu sürüm siteleri sunan Caddy'yi, alan adlarını ve sertifikaları ele alır: adlar doğru siteye gider, kapalı site ve bilinmeyen ad panele düşmez, sertifika dosyaları ile yapılandırma hiçbir anda birbirini tutmaz duruma gelmez ve tek bir sorunlu site öteki sitelerin kaydedilmesini engellemez.

### Eklenenler

- Siteler › Ön vekil sekmesine **“Caddy ayarları”** bölümü eklendi. **Sertifika e-postası** yazıldığında adres sertifika kuruluşlarına bildirilir ve Let's Encrypt sertifika veremediğinde ZeroSSL denenir; adres verilmediğinde yalnızca Let's Encrypt kullanılır. **Özel istek başlıkları** listesine yazılan, adında alt çizgi ya da nokta bulunan başlıklar (`x_api_key` gibi) uygulamalara iletilir; Caddy bunları listede yoksa sessizce atıyordu.
- `çiçek.com` ya da `пример.рф` gibi adlar yazıldığı biçimde girilebilir. Panel adı DNS'in kullandığı biçimde saklar, listede ve formda okunur biçimiyle gösterir. `.рф` gibi uluslararası uzantılar da artık kabul edilir.
- Hedef uygulama ya da sunucu yanıt vermediğinde ziyaretçi boş bir 502 yerine Türkçe ve İngilizce kısa bir sayfa görür.
- Panel açılışta Caddy yapılandırmasını yükleyemezse denemeyi sürdürür ve **“Caddy yapılandırması yüklenemiyor”** bildirimini verir; önceden beş denemeden sonra sessizce vazgeçiyordu.
- Kullanılmayan, panelin kendi aldığı sertifikalar Sertifikalar sekmesinden kaldırılabilir.
- Yeni belge: [Siteler ve sertifikalar](docs/siteler.md).

### Değiştirilenler

- Tam yazılmış alan adı her zaman joker addan önce gelir. Bir sitede `*.ornek.com`, ötekinde `api.ornek.com` varsa hangisinin yanıt vereceği sitelerin eklenme sırasına bağlıydı.
- Kapatılan site 503, hiçbir siteye ait olmayan ad 404 yanıtı alır. Önceden ikisi de panelin giriş sayfasını açabiliyordu. Kapalı site için sertifika da istenmez.
- Bir sitenin yanıt başlıkları uygulamanın gönderdiği aynı adlı başlığın yerine geçer; aynı ad birden çok satıra yazıldıysa değerler birleştirilir. Önceden son satır geçerli oluyor, ötekiler söylenmeden kayboluyordu. Tek değer alan başlıklar (`Content-Security-Policy` gibi) ikinci kez yazılamaz.
- Silinen ya da adı değişen bir sitenin, panelin aldığı sertifikası süresi dolana kadar saklanır. Önceden hemen siliniyor, ad geri geldiğinde yeniden isteniyordu.
- Siteler HTTP/1.1 ve HTTP/2 ile sunulur; HTTP/3 kapatıldı (güvenlik duvarında 443/udp hiç açılmıyordu, tarayıcılar boşuna deniyordu).
- Bir site kaydedildikten sonra eski bağlantılara 10 dakika tanınır. Önceden açık kalan tek bir bağlantı eski yapılandırmayı süresiz bellekte tutuyordu. 10 dakikadan uzun süren indirme ve bağlantılar, o sırada bir site kaydedilirse kesilir.
- Hedefi bu sunucudaki bir uygulama olan sitelerde Caddy yanıtı 5 saniyeye kadar bekler; uygulama yeniden başlarken istekler hata almaz.

### Düzeltilenler

- Yalnız VPN'den erişilen bir sitede HTTPS açıldığında iş iki dakika bekleyip HTTPS'i geri kapatıyordu; “Sertifikayı yenile” de aynı yanlış yola giriyordu. Bu adların sertifikasını panel DNS üzerinden alır.
- İki sitede art arda HTTPS açıldığında ikincisinin HTTPS'i, sertifika kuruluşu hiçbir şey reddetmediği hâlde geri kapanıyordu. İstekler artık sıraya girer.
- Bir sertifikanın yenilenmesi, adı o adı içeren başka bir alan adının hatası yüzünden başarısız sayılabiliyordu.
- Yenileme sırasında kaydedilen bir site değişikliği kaybolabiliyordu; yenileme ve kayıt artık aynı sırada bekler. Ajan yenilemenin ortasında yeniden başlarsa kenara alınan sertifika açılışta geri konur.
- Sertifika dosyaları yapılandırmadan önce siliniyordu; arada Caddy yeniden başlarsa olmayan dosyayı gösteren yapılandırma yüzünden hiç açılamıyordu. Dosyalar artık önce yazılır, yapılandırma yüklenir, kullanılmayanlar en son silinir.
- Caddy çalışmıyorken yapılan kayıt reddediliyordu. Yapılandırma artık doğrulanır, dosyaya yazılır ve Caddy başlatılır.
- Çok sayıda site ya da uzun kurallar yapılandırmayı 1 MiB'ın üzerine çıkardığında hiçbir site kaydedilemiyor, kapatılamıyor ve silinemiyordu. Yapılandırma ve sertifikalar artık parçalar hâlinde gönderilir.
- Caddy'nin daha önce kabul ettiği bir siteyi artık reddetmesi (Caddy güncellemesi ya da geri yükleme sonrası) bütün sitelerin kaydını engelliyor, hata da kaydedilen siteye aitmiş gibi görünüyordu. Panel sorunlu siteyi bulur, 503 yanıtına alır ve adını veren bir uyarı açar; öteki siteler kaydedilir.
- Bir sitenin iki kuralı art arda kaydedildiğinde, birincisi reddedilirse ikincinin değişikliği de siliniyordu.
- Site formu `127.0.0.1:0` ya da `:99999` gibi var olmayan kapıları kabul ediyordu.
- Statik site sunucusu, yarıda bırakılan her indirmede ve videoda her ileri sarmada bir dosyayı süreç kapanana dek açık bırakıyordu.
- Caddy hedefe olan boşta bağlantıları hedeften önce kapatır; hedefin tam o anda kapattığı bağlantıya giden istek 502 alıyordu.

## [1.62.9] - 2026-12-24

Bu sürüm barındırılan uygulamaların dağıtımını, zamanlanmış görevlerini ve günlüklerini ele alır: yarıda kalan dağıtım ve geri dönüş sağlam sürümü korur, görevler uygulamanın kendi Node sürümü ve değişkenleriyle çalışır, günlükler dolu diskte de sınırlanır.

### Eklenenler

- Sunucu › Zamanlanmış görevler'de çalışmakta olan görev **“Çalışıyor”** rozetiyle görünür ve satır menüsündeki **“Çalışmayı durdur…”** ile durdurulabilir. Durdurulan çalışma geçmişte “Yarıda kesildi” olarak yer alır. Silinen bir görevin süren çalışması da artık durdurulur; önceden arka planda sürüyordu.
- Uygulamalar › Node sürümleri tablosunda **“Yeni yama”** sütunu: kurulu sürümün aynı ana sürümde daha yeni bir yaması çıktıysa yazar. Bilgi gecede bir kez alınır.
- Sürekli çöken uygulama artık **giderek uzayan aralıklarla** yeniden başlatılır (100 ms'den başlar, en çok 15 saniye). Önceden ara vermeden yeniden başlatılıyor, işlemciyi ve günlükleri dolduruyordu. Ecosystem dosyasında yazan yeniden başlatma ayarları geçerliliğini korur; dağıtım günlüğü hangisinin uygulandığını söyler.
- Dağıtılmış bir uygulamanın süreci pm2 listesinden kaybolursa (elle `pm2 delete`, bozulan kayıt dosyası) panel bunu **“Uygulama süreci kayboldu”** bildirimiyle söyler. Önceden “elle durdurulmuş” sayılıyor ve açık uyarı kapatılıyordu.

### Değiştirilenler

- **Node sürümü seçilmemiş uygulama**, ilk dağıtımında panelin o andaki Node sürümüne sabitlenir ve o sürümün kendi kopyasıyla çalışır. Önceden panelin kendi Node dosyasını kullanıyordu; panel güncellemesi Node'u yükselttiğinde uygulama bir sonraki başlatmada haber verilmeden başka bir ana sürüme geçebiliyor, eski sürüme göre derlenmiş modüller açılmıyordu. Sürüm indirilemezse (dışarıya çıkışı olmayan sunucu) dağıtım eskisi gibi sürer.
- Uygulama, kapsayıcı ve pm2 günlüklerinin boyutu artık **beş dakikada bir** denetlenir (önceden gecede bir). Sınırı aşan dosyanın yalnızca son bölümü kopya olarak saklanır; disk doluysa kopya alınmadan dosya boşaltılır. pm2'nin kendi günlüğü (`/root/.pm2/pm2.log`) de sınırlanır. Saklanan kopya sayısı azaltıldığında eski kopyalar silinir.
- Başarısız derleme yalnızca çıktısında ağ hatası izi varsa ya da nedeni tanınmıyorsa yeniden denenir. Tür hatası, eksik modül, bellek yetersizliği gibi her seferinde aynı sonucu verecek hatalarda derleme artık **bir kez** çalışır; önceden üç kez çalışıp küçük sunucuyu üç kat uzun süre yüklüyordu.
- Sunucu açılışında barındırılan uygulamalar Docker ve veritabanı servislerinden (PostgreSQL, MariaDB/MySQL, Redis/Valkey, MongoDB) **sonra** başlar.
- Her zamanlanmış görevin kendi bellek tavanı vardır (belleğin yarısı, en az 512 MB) ve bellek dolduğunda yedekten önce o sonlandırılır.
- Barındırılan uygulamalar artık çekirdek dökümü (core dump) bırakmaz. Bu sınır pm2'nin bir sonraki yeniden başlatılışında (sunucu yeniden başlatması ya da güncelleme) geçerli olur.
- Otomatik dağıtım kancasının dakikada 30 sınırı yalnızca dağıtım başlatacak gönderimleri sayar. Önceden ping'ler ve başka dallara yapılan gönderimler de sayılıyor, yoğun bir depoda asıl dalın gönderimi 429 alıp kayboluyordu. Sınırı aşan gönderim de artık kuyruğa yazılır ve sınır açılınca dağıtılır.

### Düzeltilenler

- Uygulamanın zamanlanmış görevi uygulamanın Node sürümünü ve `node_modules/.bin` altındaki komutlarını bulamıyordu; kaydedilen ortam değişkenleri de görevlere ulaşmıyordu. Görevler artık uygulamanın Node sürümü, portu ve güncel değişkenleriyle çalışır; değişkenler ya da ayarlar kaydedildiğinde görevler de güncellenir.
- Tek bir görevin sorunu (silinmiş klasör, hatalı zaman) bütün görevlerin kaydedilmesini engelliyordu. Artık yalnızca o görev “Yazılamadı” rozeti ve nedeniyle işaretlenir. Görevlerin toplamı 1 MiB'ı aştığında hiçbiri kaydedilemiyordu; artık parçalar hâlinde gönderilir.
- Zamanı gelen görev çalışmadıysa ya da kaydı yazılamadıysa (disk tam doluyken) bu artık “görev başarısız” bildirimiyle söylenir.
- Sürüm budaması yalnızca klasör adına göre sıralıyor; saat geri alınmışsa ya da eski bir sürüme dönülmüşse **yayındaki sürümü** ya da ondan bir önceki sağlam sürümü silebiliyordu. Bu ikisi artık hiçbir koşulda budanmaz.
- Dağıtım, geçişten sonra uygulamayı başlatamadığında geri dönüşü de ajan yeniden başladığı için yapamazsa uygulama yarım kalıyordu: bağlantı yeni sürümü, kayıt eskisini gösteriyordu. Bu durum artık kayda geçer ve ajan yanıt verince önceki sürüme dönülür. Sürüm klasörü silme işlemleri de artık kayda değil diskteki `current` bağlantısına bakar; bağlantının gösterdiği klasör silinmez.
- Statik sitede geçiş yapılıp yanıtı bağlantı kopması yüzünden alınamadığında dağıtım başarısız sayılıyor ve **yayındaki klasör siliniyordu**. Artık önce bağlantı okunur: yeni sürümü gösteriyorsa dağıtım tamamlanmış sayılır, okunamıyorsa hiçbir şey silinmez.
- Klasörü artık diskte olmayan bir sürüme geri dönüş reddedilir; önceden uygulama boş bir klasöre geçiriliyordu.
- Dağıtım sırada beklerken kaydedilen ayarlar ve değişkenler artık o dağıtımda geçerli olur; önceden sıraya girdiği andaki değerler kullanılıyordu.
- “Kalıcı yap” işlemi uygulamayı durdurup klasörü taşırken panel kapanırsa uygulama kapalı kalıyordu; artık panel açılınca yeniden başlatılır. Önceden durmuş olan uygulama da bu işlemden sonra durmuş kalır; çalışan bir dağıtım varken işlem reddedilir.
- Durdurulan ya da yarıda kesilen site silme işi dosyaları kayıtsız bırakıyor, aynı adla açılan yeni site onları devralıyordu. Kalan dosyalar artık kayda geçer, ad yeniden kullanılmadan önce ve her gece silinir.
- Kaydı değiştirilip henüz yeniden başlatılmamış bir uygulamanın hâlâ çalıştığı Node sürümü kaldırılabiliyor, uygulama bir sonraki çökmede açılamıyordu. Kaldırma artık çalışan süreçlere de bakar.
- Silinen uygulamanın disk sınırı kullanıcı numarasında kalıyor, numara sonradan başka bir hesaba verildiğinde o hesap nedeni görünmeyen bir sınırla karşılaşıyordu. Sınır artık hesap silinirken kaldırılır, yeni hesap açılırken de sıfırlanır.
- Git LFS dosyaları her sürüm klasöründe iki kez duruyordu (bir kez `.git` altında, bir kez çalışma dosyası olarak). Dosyalar yerine yazıldıktan sonra `.git` altındaki kopya artık silinir.
- Ajan hazır değilken uygulama disk sınırı uyarıları “sınır kalktı” diye kapatılıyordu; ajan dönene kadar artık oldukları gibi kalır.

## [1.62.8] - 2026-12-24

Bu sürüm diski sessizce dolduran birikimleri ve yarıda kalan yazmaları ele alır: sınırsız büyüyen klasörler artık ölçülür ve temizlenir, bir dosya ya tam yazılır ya da eskisi yerinde kalır.

### Eklenenler

- Disk koruması ve disk uyarısı artık **dosya düğümlerini (inode)** de ölçer. Düğümleri biten diskte boş alan olsa da yeni dosya oluşturulamaz; panel bunu ayrı bir bildirimle söyler, Sunucu › Diskler tablosunda doluluk oranını gösterir ve düğümler bitmek üzereyken disk dolduran işleri başlatmaz.
- Uygulama › Sürümler'de **paket yöneticisi önbelleğinin** (npm, pnpm, yarn, bun) boyutu ve **“Önbelleği temizle…”** düğmesi. Ayarlar › Bakım'daki yeni **“Paket önbelleği sınırı”** (varsayılan 1024 MB) aşılınca gece bakımı o uygulamanın önbelleğini boşaltır.
- Docker › Ayarlar'daki temizlikte **“Derleme önbelleği”** seçeneği; “Tümü” de artık onu kapsar.
- Ana sayfadaki “Ne yer kaplıyor…” penceresinde iki yeni satır: **Panel** (sürümleri, Node sürümleri, güncelleme kopyaları) ve **Depo kopyaları**. Bunlar önceden “Sistem ve diğer dosyalar” içinde görünüyordu.
- Ayarlar › Bakım'da kayıt türlerinin üst sınırı yazar: en çok 200.000 olay, 200.000 gönderim, 500.000 denetim satırı ve 100.000 giriş denemesi tutulur; aşılırsa en eskiler silinir.

### Değiştirilenler

- Panelin kendiliğinden aldığı veritabanı yedeklerinden (her dağıtımdan önce ve geri alınamayan bir yüklemeden önce) veritabanı başına **son 5 tanesi** saklanır. Elle aldığınız, yüklediğiniz ve yedekten çıkardığınız dosyalara dokunulmaz.
- Her uygulama ve sitenin son 5 dağıtım günlüğü bütün, daha eskilerin yalnızca son 16 KB'ı saklanır.
- Başka diske taşınan ya da kopyalanan klasörde içi boş bölgeleri olan dosyalar (disk imajları) ve birden çok adı olan dosyalar artık kapladıkları kadar yer tutar; önceden tam boyutlarıyla yazılıyor, yeri yeten bir kopya “yer yok” diye reddedilebiliyordu.

### Düzeltilenler

- Başka diske taşınan bir klasöre taşıma sürerken yazılanlar kayboluyordu: kopya bittikten sonra kaynak yeniden denetlenmeden siliniyordu. Artık kaynak değiştiyse hiçbir şey taşınmaz ve neyin değiştiği söylenir; kopya diske (uzak diskte sunucusuna) ulaşmadan kaynak silinmez.
- Taşıma sırasında hedef disk hata verirse (G/Ç hatası) dosyanın sahibi ve izinleri “bu disk desteklemiyor” sayılıp geçiliyor, kaynak yine de siliniyordu. Artık taşıma durur. Sahip ve izinleri gerçekten taşıyamayan disklerde kaç dosyanın bunları yitirdiği iş günlüğüne yazılır.
- Açılmış yedeklerin klasörleri, çalıştırma kayıtları silindikçe listeden düşüyor ve onlarca GB hiçbir sayfada görünmeden diskte kalıyordu. Kayıtları artık silinmez; önceden sahipsiz kalmış klasörler panel açılışında yeniden listeye alınır, yarıda kalmış olanlar silinir.
- Uzak diske (SFTP, S3, WebDAV) yapılan kopya, bağlantı yavaşsa yüklenmeyi bekleyen dosyalarla sunucunun kendi diskini doldurabiliyordu. Artık kopya yükleme hızına göre bekler ve sunucunun diski de izlenir.
- Uzak diskin sunucusu ya da yolu değiştirilirken, deneme bağlantısı sürerken diske yazılıp henüz yüklenmemiş dosyalar önbellekle birlikte siliniyordu. Artık bekleyen dosya varsa ya da sayılamıyorsa değişiklik reddedilir ve önceki ayarlar geri gelir.
- Dağıtım arşivi, hedefte çalışan bir dağıtım olduğu ya da hedef artık olmadığı hâlde sonuna kadar yükleniyor, ancak ondan sonra reddediliyordu. Denetim artık yükleme başlamadan yapılır; sahipsiz kalan arşivler panel açılışında ve her gece silinir.
- Bir veritabanına yedek yüklenirken Docker'ın diski sıfıra kadar dolabiliyor, aynı diskteki bütün veritabanları yazamaz hâle geliyordu. Yükleme artık disk korumasındadır.
- Uygulama, site ya da veritabanı yedeği silinirken dosyalar silinemese de (disk hatası, salt okunur disk, zaman aşımı) kayıt siliniyor, dosyalar hiçbir sayfada görünmeden diskte kalıyordu. Artık kayıt yerinde kalır ve neden gösterilir; silme yeniden denenebilir.
- Silinen sitenin dağıtım kayıtları veritabanında kalıyor, aynı adla açılan yeni sitenin geçmişinde, artık olmayan bir sürüme dönme düğmesiyle görünüyordu.
- Takas alanı ya da disk kotası değiştirilirken `/etc/fstab` yerinde yazılıyordu; o anda disk dolarsa ya da elektrik kesilirse dosya boş kalıp sunucu açılmayabilirdi. Dosya artık ya tam yazılır ya da eskisi kalır; okunamayan bir dosyanın üzerine hiç yazılmaz.
- Panel ayarları, SSH ve VPN ayarları, sertifikalar ve Dosyalar sayfasından kaydedilen dosyalar artık diske işlenmeden yerine konmaz; elektrik kesintisinde boş kalmazlar.
- Yanıt vermeyen bir diskteki (kopmuş ağ diski, takılan bağlama) klasöre Dosyalar sayfasından birkaç kez tıklamak, ajan yeniden başlatılana kadar Docker listelerini, yedek listelerini ve diğer ağır okumaları durduruyordu. Artık böyle bir diskte okuma başlatılmaz, başlamış olan süre sınırında bırakılır ve hangi yolun yanıt vermediği söylenir. Günlük klasörü böyle bir diskte olan uygulama ajanın açılışını da engellemez.
- Ajan bir kopyanın, bir veritabanı geri koymasının ya da bir Node kurulumunun ortasında kapanırsa geride kalan yarım dosyalar bir sonraki açılışta silinir; yarım kopya artık tam klasör gibi görünmez.
- Disk dolmak üzereyken SQLite veritabanı geri konurken eksik yazılabiliyor, iş yine de “başarılı” bitiyordu. Artık yazılan boyut denetlenir; eksikse veritabanına dokunulmaz.
- Dosya yüklenirken “üzerine yazılsın mı?” sorusu yalnızca yükleme başında soruluyordu; yükleme sürerken aynı adla oluşan bir dosya sormadan eziliyordu. Denetim artık yüklemenin sonunda, adın verildiği anda yapılır.
- Veritabanı yedekleri listesinde ilk 200 kaydın dışında kalan bir yedek geri yüklenemiyor, indirilemiyor ve silinemiyordu.

## [1.62.7] - 2026-12-24

Bu sürüm geri yüklemenin ve yedeğin yarıda kaldığı durumları ele alır: kesilen bir işten sonra veritabanı, uygulama ve disk önceki hâlinde kalır, panel ne kaldığını söyler.

### Eklenenler

- Genel bakış'ta **“Yarım kalan bir geri yükleme geri alınamadı”** uyarısı ve **“Kalan adımları bırak…”** düğmesi. Geri alınamayan bir adım artık sonraki geri yüklemeleri süresiz engellemez.
- Veritabanları › Yedekler'de geri yükleme penceresine **“Mevcut verinin yedeğini almadan yükle”** seçeneği. Ya hep ya hiç yüklenemeyen yedeklerde (MariaDB, birden çok veritabanı içeren PostgreSQL yedeği) panel önce mevcut verinin yedeğini kendisi alır.
- Verisi dışarıdan bağlanan Docker birimleri (NFS, CIFS, başka klasöre ya da diske bağlanan birimler) yığın durmuşken de yedeğe girer: panel birimi kopya süresince bağlar.

### Düzeltilenler

- Yedekten veritabanı geri yüklenirken çalışan kapsayıcı, yeni imaj indirilmeden önce siliniyordu; imaj indirilemezse ne yeni ne eski veritabanı açılıyordu. Artık imaj önce indirilir, eski kapsayıcı kenara alınır ve bir şey ters giderse yerine konur.
- Redis ya da Valkey'e bozuk bir yedek dosyası yüklendiğinde veritabanı açılmıyor, eski verisi de dosyanın altında kalıyordu. Dosya artık önce bir kopyada denenir; açılmazsa veritabanına dokunulmaz.
- PostgreSQL yedeği yüklenirken bağlantı koparsa ya da disk dolarsa tabloların bir bölümü silinmiş, bir bölümü yüklenmiş kalıyordu. Yükleme artık tek işlemdir: yarıda kalırsa önceki veri aynen durur.
- 1.33.1 öncesinde kurulmuş PostgreSQL veritabanlarında başarısız bir geri yüklemenin geri alınması boş bir birim bağlıyordu, silme ise asıl veriyi diskte bırakıyordu. Panel artık verinin gerçekte durduğu birimi kapsayıcıdan okur ve kaydını düzeltir.
- Geri alınan bir uygulama başlamadığında geri alma duruyor, kalan adımlar hiç çalışmıyordu. Artık kalan adımlar tamamlanır, başlamayan uygulama nedeniyle bildirilir. Geri yüklemeden önce durdurulmuş uygulama geri alınırken başlatılmaz.
- Durdurulan ya da kesilen bir yedeğin depoya yazdığı parçalar hiçbir kayda geçmiyor, saklama kuralı bunları hiç silmiyordu. Artık “başarısız yedek” olarak kaydedilir ve sonraki tam yedekten sonra silinir.
- İki depolu planda diski dolan depo, çalıştırma kaydı ve bildirim olmadan atlanıyordu. Artık o depo için başarısız yedek kaydı ve bildirimi oluşur.
- Yedek gecikme uyarısı, tek bir Docker yığınının yedeğini ya da yarıda kalan yedeğin dosya parçasını tam yedek sayıyordu; tam yedek günlerce alınmasa da uyarı açılmayabiliyordu. Artık yalnızca tam biten yedek sayılır; yedekler eksik bitiyorsa uyarı bunu ayrıca söyler.
- Yedek için durdurulan uygulama ya da kapsayıcı sonradan silinirse panel onu saatte bir başlatmayı deniyor, uyarı hiç kapanmıyor ve sonraki yedekler “eksik” bitiyordu. Artık var olmayan uygulama listeden düşer.
- Verisi dışarıdan bağlanan bir Docker birimini panel yerine geri yüklemez ve bunu en başta söyler; önceden geri yükleme “tamamlandı” deyip eski veriyi yerinde bırakıyordu.
- Panel yedek sırasında kapanırsa geride kalan yarım dökümler ve SQLite kopyaları açılışta temizlenir; yedek için başlatılmış durdurulmuş veritabanı açık kalmaz, yeniden durdurulur.
- Aynı saniyede alınan iki veritabanı yedeği aynı dosyaya yazılmaz.
- Sorunsuz biten bir dağıtım ya da görev adımının günlüğüne, geride program kalmadığı hâlde bazen “programs the step left running were ended” satırı düşüyordu.

## [1.62.6] - 2026-12-24

Bu sürüm yedeklerin gerçekten alındığını, depoda durduğunu ve geri yüklenebildiğini doğrulayan yolları tamamlar: uzak diske ulaşmayan yedek, kilitli kalan depo, okunamayan döküm ve bozulan depo artık fark edilir ve panelden giderilir.

### Güvenlik

- Uzak disklerin parola ve anahtarlarının sunucudaki açık dosyaları (`/etc/atc-server/disks`) yedeğe giriyordu; yedek deposunu okuyabilen biri bu bilgileri de okuyabiliyordu. Artık bu klasör yedeğe girmez (panel bilgileri veritabanında şifreli tutar ve dosyaları kendisi yeniden yazar). Uzak disk kullanıyorsanız ve depoyu sizden başkası okuyabiliyorsa uzak disklerinizin parolalarını ve anahtarlarını değiştirin; eski yedeklerde bu dosyalar durmaktadır.
- Güncelleyin.

### Eklenenler

- **Geri yükleme provası.** Haftalık depo doğrulamasının sonunda sunucunun en yeni yedeği bir geri yüklemenin alacağı gibi alınır: parçalarının depoda durduğuna bakılır, panel veritabanının kopyası yedekten okunup açılır, boş kalmış veritabanı dökümü aranır. Bir şey bulunursa doğrulama başarısız kapanır ve neyin geri gelmeyeceğini yazar.
- **“Depoyu onar…”** (Yedekler › Depolar, deponun menüsü): dizini yeniden oluşturur, kullanılmayan veriyi temizler ya da bozuk anlık görüntüleri onarır. Doğrulama hata bulduğunda günlüğü hangisinin gerektiğini söyler.
- **“Bayat kilitleri kaldır”** (aynı menü). Yarıda öldürülen bir yedeğin depoda bıraktığı kilit, sonraki temizliği ve doğrulamayı durduruyordu; panel artık her işten önce sahibi kalmamış kilitleri kendisi kaldırır.
- **Uzak diske yükleme takibi.** SFTP, S3 ya da WebDAV diskindeki depoya alınan yedek, dosyaları karşıya ulaşınca tamamlanmış sayılır. Yükleme takılırsa yedek uyarıyla kapanır, o gece eski yedekler silinmez ve bir saat sonra “Uzak diske yükleme bekliyor” bildirimi gider. Eskiden yedek “Başarılı” görünürken dosyalar yalnızca sunucunun önbelleğinde durabiliyordu.
- Uzak disk formunda **En çok yükleme hızı** alanı: yedek, sunucunun bütün çıkış hattını kullanmaz.
- Genel bakış, sunucu dışındaki hiçbir depoda yakın tarihli başarılı yedek yoksa bunu söyler.
- Plan sekmesi, son yedekte çalışırken dosya olarak kopyalanan (dökümü alınamayan) veritabanlarını adlarıyla sayar.
- Tam sunucu yedeği artık sistem kullanıcılarını (SSH anahtarları, sudo, kota), saat dilimini, takas alanını ve otomatik güncelleme ayarını da taşır; geri yükleme yalnızca eksik olanı ekler.
- Sunucunun adı değiştiğinde eski adla alınmış yedekler saklama kuralının içinde kalır; başka adla alınmış yedekler Anlık görüntüler sekmesinde sayılır ve “Eski ad olarak kaydet…” ile kurala alınabilir.
- Ayarlar › Bakım'da restic önbelleğinin boyutu ve silme düğmesi; Disk kutusunda “Önbellekler” satırı.

### Düzeltilenler

- Başarısız bir yedekten sonra saklama kuralı çalışmıyor, depo dolu olduğu için başarısız olan yedekler depoyu hiç boşaltamıyordu. Artık kural, uyarılı ya da eksik biten yedekten sonra da çalışır; en yeni sağlam yedek her durumda korunur.
- Adı tanınmayan bir imajla çalışan veritabanı (`bitnami/postgresql`, kendi imajınız) ya da verisini başka yolda tutan bir kapsayıcı, döküm alınmadan çalışırken kopyalanıyordu. Veritabanı artık birimdeki dosyalarından da tanınır; MongoDB, Redis ve benzerleri için yedek ne yapıldığını açıkça yazar.
- Bir kapsayıcıdan alınan döküm yarıda kesildiğinde eksik dosya sağlam döküm olarak yedeğe girebiliyordu. Artık eksik döküm yedeğe girmez ve yedek bunu bildirir.
- Depo temizliği ve doğrulaması disk dolmak üzereyken de disk izlenmeden çalışıyor, temizlik kalan yeri de doldurabiliyordu. Artık ikisi de izlenir ve temizliğe boş yer kadar yeniden yazma izni verilir.
- restic'in bellek ve işlemci sınırı her komuta uygulanır; küçük sunucuda büyük bir deponun temizliği bellek sınırına takılıp öldürülmez. Yedekten dosya okuma (döküm) işi de aynı sınırların ve iptalin içindedir.
- Yarıda ölen bir doğrulamanın bıraktığı geçici önbellek ve bir haftadır kullanılmayan depo önbelleği ajan açılırken silinir; sunucunun kendi diskindeki depo için önbellek hiç tutulmaz.
- Saatin ileri alındığı gecede atlanan saate denk gelen yedek hiç çalışmıyordu; artık saat ileri alınır alınmaz çalışır. Saat dilimi panelden değiştirildiğinde zamanlamalar yeni dilimi yeniden başlatma beklemeden kullanır.
- `npm run backup` arşivini sunucunun geçici klasöründe hazırlıyor, yer bitince yarım arşiv bırakabiliyordu. Artık hedef klasörde hazırlar, yarım kalanı siler ve arşiv ancak tamamlanınca adını alır.
- `npm run restore`, daha yeni bir sürümün veritabanı kopyasını eski sürüme geri yüklemeyi reddeder ve nedenini yazar.
- Sürekli yazılan ve günlüğü WAL olmayan büyük bir SQLite veritabanının tek seferlik kopyası, uygulamanın yazmalarını kopya bitene kadar bekletiyordu. Artık süre ölçülür; iki saniyeyi aşacaksa kopya yapılmaz, yedek uyarıyla kapanır ve WAL önerilir.
- Depo boyutu hesabı depoyu iki kez aynı anda taramaz.

### Değişenler

- Başka bir sunucuya taşıma belgesi, Caddy'nin aldığı sertifikaların yedekte olmadığını ve yeni sunucuda yeniden alındığını açıkça söyler; tam geri yükleme sonrası yapılacaklar listesine eklendi.

## [1.62.5] - 2026-12-24

Bu sürüm tek bir hatanın paneli, ajanı ya da bütün uygulamaları durdurduğu ve süren işleri kestiği yolları kapatır; çöken ya da takılan panel ve ajan artık fark edilir, yeniden başlatılır ve bildirilir.

### Güvenlik

- Barındırılan bir uygulamanın günlüğündeki çok uzun satırlar ya da sistem günlüğündeki tek bir bozuk kayıt, panel ile ajan arasındaki bağlantıyı koparabiliyor; o sırada süren bütün yedekler ve dağıtımlar iptal oluyor, Sistem günlüğü sayfası hiç açılmıyordu. Artık sınırı aşan bir cevap yalnız kendi isteğini başarısız kılar; günlük cevapları sınıra sığan en yeni satırlarla, uzun satırlar kısaltılarak gelir ve bozuk kayıt sayfayı kapatmaz.
- Çekirdek, belleği yetmeyen tek bir uygulama sürecini sonlandırdığında systemd barındırılan uygulamaların tamamını durduruyordu; belleği dolduran bir uygulama sunucudaki bütün uygulamaları kapatabiliyordu. Artık yalnız o süreç sonlanır ve pm2 onu kendi kuralıyla yeniden başlatır.
- Güncelleyin.

### Eklenenler

- **Takılan panel ve ajan için bekçi.** Dakikada bir çalışan `atc-watchdog` zamanlayıcısı panele ve ajana küçük bir soru sorar; üç dakika üst üste yanıt alamazsa süreci sonlandırır ve systemd onu yeniden başlatır. Yeni başlamış, durdurulmuş ya da henüz dinlemeyen bir süreç sayılmaz. Bugüne dek yalnız kapanan süreç geri geliyordu; takılıp kalan panel ya da ajan biri fark edene kadar öyle kalıyordu.
- **“Panelin ya da ajanın beklenmedik yeniden başlaması” ve “Panelde ya da ajanda yakalanmayan hata” bildirimleri.** Panel ya da ajan kendiliğinden yeniden başladığında nedeni (bellek yetmedi, hata ile kapandı, yanıt vermedi…) ve o açılıştan beri kaçıncı kez olduğu bildirilir. Sunucu sayfasında panelin ve ajanın kendi kullanımını gösteren kart son beklenmedik yeniden başlamayı, nedenini ve yakalanmayan hataların sayısını da gösterir.
- **Belleğe göre tavan.** Panelin bellek tavanı sunucunun belleğine göre hesaplanır (1 GB'lık sunucuda 384 MB / 512 MB; eskiden sabit 512 MB / 1 GB idi ve küçük sunucuda hiç devreye girmiyordu). Ajan kendi belleğini izler: sınırını aşarsa iş yokken, çok aşarsa hemen yeniden başlar; böylece bir sızıntının bedelini başka bir süreç (çoğu kez bir veritabanı) ödemez.
- Bir terminal oturumu başka bir sekmede ya da pencerede açılınca eski sekme oturumun orada sürdüğünü yazar; kabuk çalışmaya devam eder.

### Düzeltilenler

- Ajan yeniden başladığında (her panel güncellemesinde) süren paket yükseltmesi yarıda kesiliyor, `dpkg` yarım kalabiliyordu. Artık yükseltme ajandan bağımsız çalışır; yeni ajan ona yeniden bağlanır ve çıktı kaldığı yerden sürer. Yükseltme sürerken panel güncellemesi başlatılamaz. Yarım kalmış bir `dpkg` kurulumu sonraki yükseltmenin başında tamamlanır.
- Ajan yeniden başladığında o sırada çalışan zamanlanmış görevler sonlandırılıyordu. Artık görevler kendi diliminde çalışır ve sürer.
- Ajan yeniden başladıktan sonra, alt süreçlerle çalışan uygulamaların bellek sınırı bir uygulama panelden yeniden başlatılana kadar işlemiyordu. Artık ajan açılışta sınırları yeniden izlemeye başlar.
- Aynı terminal ikinci bir sekmede açılıp ilk sekme kapatılınca yeni sekmenin bağlantısı kopuyor, kabuk on dakika sonra sonlanıyordu. Artık terminal son açıldığı yere geçer.
- Günlüğü sınırına ulaşmış bir işin sayfası saniyede bir yeniden bağlanıyor, günlük baştan akıyordu. Artık geçmiş satırlar tek seferde gelir ve bağlantı açık kalır; kısa ömürlü bağlantılarda yeniden deneme aralığı uzar.
- Hata veren bir zamanlanmış iş ya da yakalanmayan tek bir hata paneli ya da ajanı kapatabiliyor, hata sürdükçe her dakika yineleniyordu. Artık böyle hatalar günlüğe yazılır, sayılır ve süreç çalışmaya devam eder.
- Arka planda program bırakan bir dağıtım betiği (ör. `setsid … &`) adımın hiç bitmemesine yol açıyor, süre sınırı da iptal de işlemiyor, uygulama ajan yeniden başlayana kadar “bir iş zaten çalışıyor” diyordu. Artık adım kendi süreci bitince biter ve geride kalan programlar sonlandırılır.
- İptal edilen ya da süresi dolan bir veritabanı dökümü ve geri yüklemesi kapsayıcının içinde çalışmaya devam ediyordu; ardından başlatılan ikincisi onunla çakışabiliyordu. Artık kapsayıcıdaki komut da sonlandırılır ve iş ancak o bittikten sonra bitmiş sayılır.
- İptal edilen komutlar yalnız nazikçe uyarılıyordu; uyarıyı dinlemeyen komut çalışmayı sürdürürken iş bitmiş görünüyordu. Artık üç saniye sonra zorla sonlandırılır.
- Takas alanı, DNS, SSH, otomatik güncelleme ve uzak disk ayarları kaydedilirken iş iptal edilirse geri alma adımları çalışmıyor, ayar yarıda kalıyordu. Artık geri alma iptalden etkilenmez.
- Aynı uygulama için aynı anda gelen iki dağıtım isteği nadiren birlikte başlayabiliyordu; hazırlık sırasında gelen iptal kaçabiliyordu.
- Toplam işlemci süresi 104 günü geçen bir servisin ayrıntı sayfası açılmıyordu.
- Sunucunun saati bir süre ileri gidip düzeldiğinde ölçüm, kullanım ve erişilebilirlik özetleri o ileri tarihe kadar duruyor, ileri tarihli denetimler yeniden çalışmıyordu. Artık ileri tarihli kayıtlar atlanır.
- Gece yapılan olay temizliği çok bildirim birikmiş kurulumlarda paneli saniyelerce durdurabiliyordu (eksik dizin).

### Değişenler

- Paket yükseltmesi `atc-packages.service` adlı geçici birimde çalışır; çıktısı `journalctl -u atc-packages` ile de okunur.
- Zamanlanmış görevler `system-atctask.slice` diliminde çalışır; arka plan işlerinin bellek ve işlemci sınırları onlara da uygulanır.
- Kaldırma betiği bekçinin birimlerini ve panelin bellek ayarını da kaldırır.

## [1.62.4] - 2026-12-24

Bu sürüm panelin web yüzündeki, sitelerin önündeki vekildeki ve dışarıdan gelen girdilerdeki güvenlik açıklarını kapatır; alan adı olmayan paneller için HTTPS seçeneği getirir.

### Güvenlik

- Parola korumalı bir siteye art arda gönderilen yanlış parolalar sunucunun belleğini tüketip Caddy'yi, onunla birlikte bütün siteleri ve panele giden yolu durdurabiliyordu. Artık site parolasını panel denetliyor: aynı anda tek parola hesaplanıyor, bir adres 15 dakikada 10 yanlış denemeden sonra 15 dakika reddediliyor ve denemeler “Site parolası denemeleri” bildirimiyle haber veriliyor. Caddy beklenmedik biçimde durursa kendiliğinden yeniden başlıyor ve sunucu belleğinin yarısından fazlasını kullanamıyor.
- Statik sitelerde `.env.local`, `.env.production`, `.npmrc` gibi adı noktayla başlayan dosyalar yayınlanıyordu. Artık noktayla başlayan her dosya ve klasör gizli; yalnız en üstteki `.well-known` klasörü açık.
- Cloudflare'in adreslerine her kurulumda güveniliyordu: Cloudflare kullanmayan bir sunucuda bile, Cloudflare üzerinden istek gönderebilen biri ziyaretçi adresini dilediği gibi yazabiliyor; sitelerin izin listelerini, giriş sınırlarını ve API anahtarlarının adres kısıtını aşabiliyor, denetim günlüğüne sahte adres yazdırabiliyordu. Artık Cloudflare'e yalnız alan adlarınız gerçekten Cloudflare'in adresine çıkıyorsa güveniliyor. Cloudflare arkasındaki sunucular için Cloudflare'in istemci sertifikası (Authenticated Origin Pulls) zorunlu kılınabiliyor; kılınmadıysa Siteler › Ön vekil sekmesi uyarıyor.
- Alan adı olmadan (`http://IP`) çalışan panelde oturum çerezi aynı adresin bütün portlarına gidiyordu; sunucuda barındırılan bir uygulama, yönetici o uygulamayı açtığında panel oturumunu ele geçirebiliyordu. Artık düz http'de oturum açıldığı adrese bağlı, Güvenlik sayfası “Panel düz http ile çalışıyor” bulgusunu yüksek önemde gösteriyor ve alan adı olmadan HTTPS açılabiliyor (aşağıda). HTTPS'te oturum çerezi `__Host-` önekiyle veriliyor.
- Kilitli bir adresten gelen her giriş isteği denetim günlüğüne satır yazıyordu; durmadan deneyen biri günlüğü ve diski doldurabiliyordu. Artık oturumsuz isteklerin yazdığı satırlar adres başına sınırlı; fazlası sayılıp tek satırda özetleniyor. Bu satırların günlükte ayrı bir üst sınırı var: yöneticilerin kayıtlarını günlükten itemezler.
- Giriş, API anahtarı, kurulum anahtarı ve site parolası sınırları IPv6'da tek adrese göre sayılıyordu; tek bir cihazın elindeki adresleri değiştirerek deneyen biri hiç kilitlenmiyordu. Artık /64 ağına göre sayılıyor.
- Terminal bağlantısı, ziyaretçinin adresini Caddy'nin onayı aranmadan istekte yazdığı gibi kabul ediyordu; sunucudaki bir program denetim günlüğüne dilediği adresi yazdırabiliyordu. Artık adres yalnız Caddy bildirdiğinde kabul ediliyor.
- Yüklenen dağıtım arşivi, uygulamanın yazabildiği bir klasörde bekliyor ve oradan root yetkisiyle açılıyordu; uygulama bu yolla root'a başka bir dosyayı okutabiliyordu. Artık arşivler yalnız root'un yazabildiği bir klasörde bekliyor.
- Bir site panelin kendi portuna yönlendirilebiliyor; panelin giriş sayfası böylece “Yalnız VPN” kısıtını aşarak herkese açılabiliyordu. Artık böyle hedefler kaydedilmiyor.
- Kayıtlı erişim kuralı okunamayan bir site korumasız açılıyordu: parolası ve adres kısıtı sessizce kalkıyordu. Artık böyle bir site 503 ile kapanıyor; Siteler listesi ve sitenin sayfası bunu yazıyor.
- Oturum açmamış biri, büyük gövdeli çok sayıda isteği aynı anda göndererek panelin belleğini tüketebiliyordu. Artık oturum açılmadan okunan formlar 64 KB ile sınırlı, dağıtım webhook'unda kilit ve kimlik gövde okunmadan denetleniyor ve her gövdenin gelmesi için süre sınırı var.
- Barındırılan bir uygulamanın satır sonu içermeyen ya da çok hızlı akan çıktısı root ajanının belleğinde birikiyor, çok büyük bir arşivin dosya listesi ajanı kilitliyordu. Artık çıktı satır ve bayt sınırıyla aktarılıyor, arşiv listesi satır satır okunuyor.
- Ajan yarıda kesilirse, içinde parola dosyası bulunan geçici çalışma klasörleri silinmeden kalıyordu. Artık ajan açılışta bunları temizliyor.
- Dosya indirme adresine `inline=1` eklenince dosyalar denetim günlüğüne yazılmadan indirilebiliyordu. Artık yalnız gerçekten sayfada gösterilen dosyalar kayıt dışı.
- Güvenilen bir vekil ziyaretçiyi `127.0.0.1` diye bildirirse `/api/health` ayrıntılı yanıtını veriyordu. Artık ayrıntı yalnız sunucunun kendisinden ve panelin kendi portundan sorulduğunda veriliyor.
- Giriş denemeleri kaydı, hesabı olmayan kullanıcı adlarını yazıldığı gibi saklıyordu (yanlış alana yazılmış bir parola dahil). Artık böyle adlar saklanmıyor; var olan kayıtlar güncellemede temizlenir.
- Oturum açılarak görülen sayfalar tarayıcının önbelleğinde kalabiliyordu. Artık saklanmıyorlar (`Cache-Control: no-store`).
- Panel arama motorlarına kapalı değildi. Artık `robots.txt` ve `X-Robots-Tag` ile kapalı.
- Düz http panelde giriş ve kurulum sırasında yazılan geçici çerezler silinmiyordu. Artık siliniyor.
- Cloudflare adres listesi ve Git sunucularının yanıtları, iç ağ adreslerine gitmeyi engelleyen korumalı istemcinin dışında alınıyordu. Artık onun içinden alınıyor.
- Güncelleyin.

### Eklenenler

- **Alan adı olmadan HTTPS.** Siteler › Panel adresi sekmesinde alan adını boş bırakıp Otomatik HTTPS'i açınca panel `https://<sunucu-ip>` adresine taşınır. Sertifikayı Caddy'nin sunucudaki kendi yetkilisi imzalar; tarayıcı bu yetkiliyi tanımadığı için ilk açılışta uyarır. Aynı sekmedeki “Kök sertifika › İndir” ile sertifikayı cihazınıza güvenilir olarak eklerseniz uyarı kalkar. Düz http üzerinden açılmış bütün oturumlar kapanır (HTTPS'e komut satırından geçildiğinde de); 443 numaralı port dışarıdan erişilebilir olmalıdır. Panele ulaşamaz olursanız geri dönüş komutu belgede: `docs/guvenlik.md`.
- **Cloudflare'e güven: Otomatik, Her zaman, Hiçbir zaman** (Siteler › Ön vekil). Otomatik seçenekte panelin ve sitelerin alan adları yarım saatte bir çözülür; biri Cloudflare'e çıkıyorsa güvenilir.
- **Cloudflare istemci sertifikası.** Yetkili sertifikası yapıştırılınca Cloudflare'in adreslerinden gelen ve o yetkilinin imzaladığı sertifikayı göstermeyen bağlantılar reddedilir.
- Ana sayfadaki “Kurulum durumu” kartı alan adı olmadan açılan HTTPS'i de tanır.

### Düzeltilenler

- Beş dakikadan uzun süren dosya, arşiv ve döküm yüklemeleri kesiliyordu. Artık toplam süre sınırı yok; yalnız 120 saniye boyunca hiç veri gelmezse kesiliyor.
- Docker yanıt vermediğinde güvenlik özeti dışarı açık kapsayıcıları atlayıp “Her şey yolunda” diyordu. Artık “Docker'ın açık portları okunamadı” bulgusu çıkıyor.
- Panelin alan adı boşaltılınca panel IP adresine dönmüyor, eski alan adında düz http ile kalıyordu; alan adı bir kez verildikten sonra kaldırılamıyordu. Artık panel sunucunun adresine dönüyor.
- `SESSION_SECURE` değeri `1` yazılmış kurulumlarda ajan ve panelin sunucusu HTTPS'i kapalı sayıyordu. Artık her yerde aynı okunuyor.
- Adresinde `%25` geçen dosya ve API istekleri 500 döndürüyordu.
- API: olmayan bir uygulama ya da site kimliğine yapılan yazma isteği 404 yerine 403 `forbidden` döndürüyordu.
- SSH ayarları kaydedilirken, SSH tam o anda yeniden başlıyorsa “Missing privilege separation directory” hatası alınabiliyordu. Artık denetim yeniden yapılıyor.

### Değişenler

- Güncellemeden sonra Cloudflare güveni **Otomatik** olur. Kullanılmakta olan bir sunucu, alan adları ilk kez çözülene kadar eskisi gibi güvenmeye devam eder; Cloudflare arkasında olmayan sunucularda güven kalkar. Cloudflare'i yalnız IP adresiyle ya da panelin bilmediği bir alan adıyla kullanıyorsanız seçeneği “Her zaman” yapın.
- Düz http panelde oturum açıldığı adrese bağlıdır: bağlantınızın adresi değişince yeniden giriş istenir. Güncellemeden sonra, oturumu açtığınız adresten farklı bir adresteyseniz bir kez yeniden giriş yaparsınız.
- Parola korumalı siteler panel çalışmıyorken açılmaz (parolayı panel denetler); panel kaldırılırken siteler bırakılırsa parolaları Caddy'nin kendisi denetlemeye başlar.
- Güncellemede Caddy bir kez yeniden başlar (yeni bellek sınırı ve kendiliğinden yeniden başlama ayarı için); siteler bir iki saniye yanıt vermez.
- API: adresteki bilinmeyen sorgu alanları 400 alır; adresteki kimlik yalnız harf, rakam, `_`, `.`, `:`, `-` içerebilir. Mağaza kurulum formu şablonun alanlarına göre doğrulanır.
- Dağıtım webhook'u kilitliyken ya da sırası doluyken 429 ve `Retry-After` döndürür.
- Sertifikalar sekmesi ve bitiş uyarıları Caddy'nin kendi yetkilisinin imzaladığı kısa ömürlü sertifikaları saymaz.

## [1.62.3] - 2026-12-24

Bu sürüm sunucu, ajan ve ağ tarafındaki güvenlik açıklarını kapatır; sizi sunucunun dışında bırakabilecek SSH ve güvenlik duvarı değişikliklerine deneme süresi getirir.

### Güvenlik

- Barındırılan bir uygulama, kendi klasörlerine koyduğu bağlantılarla panelin root olarak yaptığı dosya işlemlerini (izin ve sahiplik değiştirme, dosya kaydetme, kopyalama, taşıma, arşiv açma) sistem dosyalarına yöneltebiliyordu; bu yolla sunucuda root yetkisi elde edilebiliyordu. Artık bu işlemler bağlantıları izlemiyor. Arşivler önce yalnız root'un girebildiği bir klasöre açılıp oradan yerine taşınıyor.
- Uygulamanın ortam değişkenleri, uygulamanın hesabına geçilmeden önce root olarak çalışan programlara da veriliyordu; uygulamanın değişkenlerini değiştirebilen biri bunlarla root yetkisi elde edebiliyordu. Artık değişkenler yalnız uygulamanın kendi hesabıyla çalışan sürece ulaşıyor. Kitaplık yükleten değişkenler (`LD_PRELOAD`, `LD_LIBRARY_PATH` gibi) yazıldığında Ortam sekmesi ayrıca uyarıyor.
- Docker yığınlarında adres yazılmadan yayımlanan portlar (`8080:80`) sunucunun bütün adreslerinde, güvenlik duvarı açık olsa da açılıyordu; panel ise yayımlanan portların dışarıya açılmadığını söylüyordu. Artık böyle portlar yalnız 127.0.0.1'e bağlanıyor. Var olan yığınlara bir sonraki başlatmada uygulanır ve iş günlüğüne yazılır. Bir portun internetten erişilmesini istiyorsanız compose dosyasında `0.0.0.0:8080:80` yazın.
- “Yalnız VPN” port kuralı, bir kapsayıcının yayımladığı portu kapatmıyordu: panel kapalı gösterdiği hâlde port internete açıktı. Artık böyle portlar Docker tarafında da kapatılıyor. Docker ya da sunucu yeniden başladığında bu kurallar kurulamazsa başarana dek yeniden deneniyor; korumasız kalan port Güvenlik sayfasında ve Sunucu › VPN sekmesinde uyarı olarak görünüyor.
- Panel kaldırıldıktan sonra sunucu yeniden başlayınca yalnız VPN'e açık kapsayıcı portları internete açılıyordu. Artık kaldırma betiği bu kuralları her açılışta yeniden kuran bir birim (`atc-vpn-guards`) bırakıyor ve koruduğu portları yazıyor.
- Silinemeyen bir “Yalnız VPN” güvenlik duvarı kuralı silinmiş sayılıyor, kural yerinde kaldığı hâlde panel kaldırıldığını gösteriyordu. Artık silme doğrulanıyor; kalan kural kayıtta tutuluyor ve işlem hata veriyor.
- Bir kullanıcının sudo yetkisi kaldırıldı dendiği hâlde hesap, başka bir yönetici grubu ya da ayrı bir sudo kuralı yüzünden root yetkisini koruyabiliyordu. Artık hesap bütün yönetici gruplarından çıkarılıyor; yetki sürüyorsa işlem nedenini söyleyerek hata veriyor.
- Uygulamalar için indirilen Node sürümleri yalnız indirildikleri yerdeki sağlama listesiyle doğrulanıyordu. Artık o listeyi Node yayın ekibinin imzaladığı, panelle gelen anahtarlarla denetleniyor; imzası tutmayan ya da tanınmayan bir anahtarla imzalanmış sürüm kurulmuyor.
- NFS diski eklendikten sonra `rpcbind` kapatılamazsa bütün adreslerde dinlemeyi sürdürüyor, bunu kimse öğrenmiyordu. Artık her NFS diski uygulanırken denetleniyor; kapanmadıysa iş günlüğü ve sonuç bunu söylüyor.
- Güvenli düzene getirilemeyen uygulama klasörleri yalnız sunucunun günlüğüne yazılıyordu. Artık “Korunamayan uygulama klasörü” bildirimi gönderiliyor; günlükleri bu yüzden sınırlanmayan uygulamalar Ayarlar › Bakım sekmesinde adlarıyla gösteriliyor.
- Sunucu kullanıcısı parolasında satır sonu kabul ediliyordu. Artık reddediliyor.
- Güncelleyin.

### Eklenenler

- **Deneme süresi.** SSH portunu değiştirmek, parola ile girişi kapatmak, root girişini daraltmak, güvenlik duvarını açmak, engelleyen bir kural eklemek ya da izin veren bir kuralı silmek sizi sunucunun dışında bırakabilir. Bu değişiklikler artık hemen uygulanıyor ama kalıcı olmuyor: Güvenlik sayfasında kalan süreyi gösteren bir uyarı çıkıyor (SSH için 10, güvenlik duvarı için 5 dakika). Yeni ayarlarla sunucuya ulaşabildiğinizi görüp **Değişikliği koru** ile onaylamazsanız sunucu önceki ayarlara kendiliğinden dönüyor ve bildirim gönderiyor. Geri dönüşü sunucunun kendi zamanlayıcısı yapıyor: panel ya da ajan o sırada çalışmasa da gerçekleşiyor, sunucu yeniden başlarsa açılışta tamamlanıyor. Ayrıntı: `docs/guvenlik.md`.
- Yedekten geri yüklenen SSH ve güvenlik duvarı ayarları da deneme süresine giriyor; iş günlüğü bunu yazıyor.

### Düzeltilenler

- SSH portu değiştirilirken güvenlik duvarı yeni portu açamazsa hata görmezden geliniyor, SSH yine de yeni porta taşınıyordu; sunucuya SSH ile girilemeyebiliyordu. Artık yeni portun açıldığı doğrulanmadan SSH taşınmıyor; açılamazsa ayar geri konuyor ve neden kaydedilmediği söyleniyor.
- Kapatılan ya da kaldırılan VPN çalışmayı sürdürdüğü hâlde kapandı deniyordu. Artık durum durdurmadan sonra okunuyor; VPN hâlâ çalışıyorsa işlem hata veriyor ve yapılandırması silinmiyor.

### Değişenler

- Yeni Docker kurulumlarında, sonradan oluşturulan bütün ağlarda adres yazılmamış portların varsayılan adresi 127.0.0.1'dir.
- Panel kaldırılırken onay bekleyen bir SSH ya da güvenlik duvarı değişikliği varsa deneme süresi sonlandırılır: o andaki ayarlar kalır, betik bunu yazar.
- Kurulum `gpgv` paketini de kurar (Node sürümlerinin imza denetimi için); sunucuda yoksa ilk Node indirmesinde panel kurar. Ayarlar › Bağımlılıklar sekmesinde görünür.

## [1.62.2] - 2026-12-23

Bu sürüm üç acil sorunu kapatır: biri sunucunun güvenliğiyle, biri panelin dışarıdan kapatılabilmesiyle, biri uygulama verisinin kaybıyla ilgilidir.

### Güvenlik

- Panelle gelen ve sonradan indirilen Node sürümlerinin dosyaları root yerine sunucudaki sıradan bir kullanıcı hesabına ait kalabiliyordu; o hesap, panelin root olarak çalıştırdığı programı değiştirebiliyordu. Artık hepsi root'a ait kuruluyor. Var olan kurulumlar güncellemede ve agent her başladığında düzeltilir; `npm run doctor` bunu ayrıca denetler.
- Oturum açmamış biri, bozuk biçimli ya da yarıda kesilen tek bir bağlantı isteğiyle paneli kapatabiliyordu. Panel kendiliğinden yeniden başlıyor ama o sırada süren işler kesiliyordu. Artık böyle istekler yalnızca kapatılıyor.
- Güncelleyin.

### Düzeltilenler

- Ayarlar'da adıyla eklenen kalıcı bir yolun çalışan sürümdeki dosyaları taşınmıyordu. Sonraki dağıtım boş bir klasör bağlıyor; önceki sürüme dönmek ya da eski sürümlerin silinmesi bu dosyaları kalıcı olarak yok ediyordu. Artık dosyası olan bir yol adıyla eklenmiyor, “Kalıcı yap…” dosyaları taşıyor (Ayarlar'da da sunuluyor) ve dosyalar taşınmadan yeni dağıtım başlamıyor.
- Önceki bir sürüme dönmek, o sürümün kalıcı yoldaki kendi klasörünü siliyordu. Artık hiçbir dosya silinmiyor: `shared/` altında kopya yoksa dönülen sürümün dosyaları kalıcı kopya oluyor, varsa `shared/.replaced/<sürüm>/` altına alınıyor.
- “Kalıcı yap…”, `shared/` altında eski bir kopya varken uygulamanın kullandığı güncel dosyaları siliyordu. Artık güncel dosyalar kalıcı oluyor, eski kopya kenara alınıyor.
- Bir klasör ve içindeki bir yol birlikte kalıcı yapılmışsa dağıtım, içteki yolun kalıcı dosyalarını siliyordu. Artık içteki yol klasörüyle birlikte korunuyor; liste kaydedilirken içteki satır kendiliğinden kalkar.
- Kaydederken dosyayı yenisiyle değiştiren uygulamalarda kalıcı dosya her dağıtımda eski hâline dönüyordu. Artık dağıtım bunu fark edip duruyor ve nedenini söylüyor.
- Silinen eski bir sürüm kalıcı bir yolda hâlâ kendi dosyalarını tutuyorsa bunlar silinmeden önce `shared/.replaced/<sürüm>/` altına alınıyor.
- Panel bir geri dönüşün ya da geri yüklemenin ortasında kapanırsa, açılışta o işin üzerinde çalıştığı sürüm klasörü silinebiliyordu. Başarısız bir geri dönüşün hedefi olan sürüm de, bu sunucuda başarılı bir dağıtım kaydı yoksa (örneğin yedekten geldiyse) sonraki dağıtımda siliniyordu. Artık yalnızca yarıda kalmış ya da başarısız olmuş yeni bir dağıtımın klasörü silinir.
- Aynı Node sürümü aynı anda iki kez kurulmaya başlarsa ya da kurulum yarıda kalırsa bozuk bir sürüm klasörü kalabiliyordu. Artık sürüm başına tek kurulum çalışır ve yarım kalan iz bırakmaz.

### Değişenler

- Genel bakıştaki “Bu dosyalar sonraki dağıtımda kaybolur” uyarısı, listede yazılı olduğu hâlde dosyaları taşınmamış kalıcı yolları da gösteriyor.
- `.ssh`, `.replaced` ve `.before-deploy` kalıcı yol adı olarak kabul edilmiyor; bu adlar `shared/` altında panele ayrılmıştır.

## [1.62.1] - 2026-12-23

Bu sürüm, sunucuya SSH ile girilememesine yol açabilen bir durumu kapatır.

### Düzeltilenler

- SSH ayarları kısa sürede art arda kaydedilince SSH sunucusu kapalı kalabiliyor, sunucuya SSH ile girilemiyordu: Ubuntu 24.04 ve sonrasında on saniye içinde üç port değişikliği, diğer sistemlerde altı kayıt yetiyordu. Artık art arda kayıtlarda SSH açık kalıyor. Bu duruma düşmüş bir sunucuda ayarı bir kez daha kaydetmek SSH'yi geri getirir. SSH ayarlarını panelden yönetiyorsanız güncelleyin.
- Aynı durum panelden yönetilen diğer servislerde de vardı: bir servisi art arda yeniden başlatmak ya da VPN, fail2ban, DNS sunucuları, günlük saklama ve otomatik yama ayarlarını art arda kaydetmek ilgili servisi durmuş bırakabiliyordu. Otomatik yamalar bu yüzden fark edilmeden durabiliyordu.

### Değişenler

- SSH yeni ayarlarla da önceki ayarlarla da başlamazsa Güvenlik sayfası bunu açıkça söylüyor ve nedenine bakılacak komutu gösteriyor. Önceden yalnızca genel bir hata görünüyordu.

## [1.62.0] - 2026-12-23

### Düzeltilenler

- Aynı anda birden fazla disk yanıt vermeyi keserse panelin dosya işleri yine durabiliyordu. Artık bu sorguların sayısı baştan sınırlı, sağlam diskler okunmaya devam ediyor.
- Kopyalama ve başka diske taşıma, yeri ayrılmadan başlayabiliyordu; küçük ve hızlı olanlar denetlenmeden bitebiliyordu. Artık yer kesinleşmeden tek bayt yazılmıyor.
- Panel güncellemesinde indirme, arşivi açma, yedek alma ve veritabanı kopyası da disk izlemesine girdi. Yer biterse etkin sürüm değişmeden duruyor. (Bu sürümden sonraki güncellemelerde geçerlidir.)
- Ağ diskinde yeni bir işe yer ayrılırken iki saniye öncesinin boş alanına bakılabiliyordu; artık her seferinde yeniden soruluyor.
- Yarıda kalan bir yüklemenin diski o sırada bağlı değilse geçici dosyası kalıcı olarak unutuluyordu. Artık disk geri gelene kadar on dakikada bir yeniden deneniyor.
- Panelin dolu disk için ayırdığı yer yazılırken panel kısa süre (ölçümde 50 ms'ye kadar) bekleyebiliyordu; artık arka planda yazılıyor.

### Değişenler

- Disk dökümünde okunamayan dosyalar varsa o bölüm “en az 12 GB” diye gösteriliyor; önceden eksik ölçüm tam gibi görünüyordu.

## [1.61.0] - 2026-12-23

### Düzeltilenler

- Disk tamamen doluyken yeniden başlayan panel açılmıyordu. Artık açılış için de önceden yer ayrılıyor; elektrik kesintisinden ve gece bakımından sonra da girilebiliyor.
- Aynı anda başlayan yüklemeler aynı boş yeri kullanabilir sanılıyor, birlikte diski doldurabiliyordu. Artık her yüklemenin yeri baştan ayrılıyor ve yükleme boyunca disk izleniyor.
- Başka bir diske taşıma, disk korumasının dışında kalıyordu. Aynı disk içindeki taşıma yine her zaman çalışır.
- Panel güncellemesi yalnızca başlarken denetleniyordu. Artık indirme ve derleme boyunca da izleniyor, yer biterse etkin sürüm değişmeden duruyor.
- Diskte az yer varken önceki sürüme dönmek de engelleniyordu.
- Yanıt vermeyen bir ağ diski, disk denetimleri biriktikçe panelin başka işlerini geciktirebiliyordu.
- Ana sayfadaki disk dökümü, başka diskteki klasörleri ve iç içe klasörleri ana diskin kullanımına ekleyebiliyordu. Taşınmış Docker klasörü de artık doğru ölçülüyor.
- Yarıda kalan yüklemelerin geçici dosyaları, sunucu servisi o sırada yeniden başlarsa diskte kalıyordu.

## [1.60.0] - 2026-12-23

### Eklenenler

- **Disk dolmaya karşı koruma.** Diskte az yer kaldığında yedekleme, dağıtım, yükleme, imaj indirme ve paket yükseltme başlamıyor, sürenler disk dolmadan durduruluyor; sayfada nedeni ve gereken yer yazıyor. Ayrılan pay diskin %5'i kadardır (512 MB ile 3 GB arası). Silme, geri alma, başlatma ve durdurma her zaman çalışır.
- **Disk tamamen dolsa da panele girilebiliyor.** Panel, giriş ve temizlik için veritabanında önceden yer ayırıyor.
- **Ana sayfadaki Disk kutusu neyin yer kapladığını gösteriyor.** Her satır, o bölümün temizlendiği sayfaya gidiyor.

### Düzeltilenler

- Neredeyse dolu bir diskte eski yedekleri silmek yer açmadan başarısız olabiliyordu.
- Kaynak sınırı kurulamayan sunucularda, güncellemeden önceki sürümün başlattığı ağır işler yeni sürümde fark edilmiyordu.
- Paneldeki sürüm notlarında kalın yazılar yıldız işaretleriyle görünüyordu.

### İyileştirmeler

- Sürüm notlarının sonunda, yayından sonra çalışan uzun testlerin sonucu yazıyor.

## [1.59.0] - 2026-12-22

### Düzeltilenler

- Kaynak sınırı kurulamayan sunucularda, sunucu servisi yeniden başlarken ilgisiz bir süreç önceki ağır işlerden sanılıp sonlandırılabilirdi. Artık yalnızca bu sunucunun kendi başlattığı işler sonlandırılıyor.
- Yedek listesi sayfada ya da geri yüklemede kullanılırken bellek hesabından düşebiliyordu. Liste artık son kullanan bitirene kadar sayılıyor.
- Yarıda kalan bir toplu silmenin ardından, yedek listesi okunurken tamamlanan yeni bir yedek yanlışlıkla eksik işaretlenebilirdi.

## [1.58.0] - 2026-12-22

### Güvenlik

- İki adımlı doğrulama, kurtarma kodları ve parola aynı anda iki yerden değiştirilirse yalnızca biri uygulanıyor, diğeri bunu söylüyor. Eskiden gösterilen kurtarma kodları geçersiz kalabiliyordu.
- Güncelleyin.

### Düzeltilenler

- Geri yükleme sırasında disk hata verirse dosyalar yazılmış sayılabiliyordu. Artık geri yükleme başarısız oluyor ve eski veriler yerine konuyor.
- Kaynak sınırı kurulamayan sunucularda, sunucu servisi yeniden başlarken önceki ağır işler fark edilmiyordu.
- Önceki bir iş sürerken kapsayıcı kaldırma, yeniden adlandırma ve uygulama silme de bekletiliyor. Başlatma ve durdurma çalışmaya devam ediyor.
- Yarıda kalan bir toplu silmeden sonra depoya erişilemezse yedekler tam görünmeye devam edebiliyordu. Durumları artık depo yeniden okunana kadar bilinmiyor sayılıyor.
- Yedek listesi gösterilemediğinde sayfada gerçek neden yazıyor.

### İyileştirmeler

- Saklama kuralları, geri yükleme ve toplu silme, sayfada listelenemeyecek kadar büyük depolarda da çalışıyor.
- Aynı anda okunan ve saklanan yedek listeleri ortak bir bellek sınırını paylaşıyor.

## [1.57.0] - 2026-12-22

### Güvenlik

- Parola ya da iki adımlı doğrulama değişince, yarım kalmış girişler de geçersiz oluyor.
- Aynı anda gönderilen giriş denemeleri hesap ve adres sınırlarını aşamıyor.
- Oturumu doğrulanamayan web terminalinin bağlantısı 15 saniye sonra kesiliyor. Kabuk açık kalıyor; yeniden girince kaldığı yerden sürüyor.
- Güncelleyin.

### Düzeltilenler

- Geri yüklemenin hemen ardından elektrik kesilirse geri gelen dosyalar boş kalabiliyordu. Dosyalar artık diske yazılmadan geri yükleme bitti sayılmıyor.
- Silinmekte olan bir geri yüklemeden aynı anda dosya alınmaya başlanabiliyordu.
- Docker yığınlarının geri yüklenmesi ve düzenlenmesi, yığın klasöründe belirli adları taşıyan bir dosyanızın üzerine yazabiliyordu.
- Sunucu yoğunken girilen kurtarma kodu, denetlenmeden hatalı sayılabiliyordu. Sayfa artık yeniden denemenizi söylüyor ve deneme sayılmıyor.
- Toplu yedek silme yarıda kalırsa parçası silinmiş yedekler tam görünmeye devam edebiliyordu.
- Yedek deposuna erişilemediğinde "yedek bulunamadı" yazıyordu. Artık gerçek neden gösteriliyor.
- Üst üste başarısız olan zamanlanmış işlerin sayısı panel yeniden başlayınca sıfırlanıyor, uyarı gecikebiliyordu.
- Sunucu servisi yeniden başlamadan önce kalan bir iş sürerken dosya taşıma, silme ve Docker değişiklikleri de bekletiliyor.

### İyileştirmeler

- Ağır işler kaynak sınırı olmadan çalışıyorsa ya da bekletiliyorsa bildirim geliyor. Sınır kurulamayan sunucularda bu işler en düşük öncelikle sürüyor.
- Çok sayıda yedek içeren depolar panelde daha az bellek kaplıyor. Listelenemeyecek kadar büyük bir depo paneli durdurmak yerine açıklama gösteriyor.
- Yedek depoları en çok ikişer ikişer okunuyor; küçük sunucularda bellek kullanımı azaldı.

## [1.56.0] - 2026-12-22

### Güvenlik

- Giriş korumaları sıkılaştırıldı: günlük hatalı doğrulama kodu sınırı panel yeniden başlasa da korunuyor, aynı anda gönderilen denemeler sınırı aşamıyor. Kilidi `recover.mjs unlock` kaldırır.
- Yoğun giriş denemelerinde parola doğrulamasının kullanabileceği bellek artık her durumda sınırlı.
- Güncelleyin.

### Düzeltilenler

- Yoğun bir anda yapılan ilk hatalı girişten sonra, var olmayan kullanıcı adları panel yeniden başlayana kadar "meşgul" yanıtı alabiliyordu.
- Sunucu servisi yeniden başladığında önceki işlemler durdurulamazsa yenileri yanlarında başlayabiliyordu. Ağır işlemler artık eskiler gerçekten bitene kadar bekletiliyor ve sayfada nedeni yazıyor.
- Uzun süren bir geri yükleme sırasında, kullandığı açılmış yedek gece temizliğinde ya da elle silinebiliyordu.
- Servislerinin bir kısmı başka dosyadan gelen (`include`) Docker yığınları, geri yüklemede yedekteki imaj yerine etiketin bugünkü imajıyla başlayabiliyordu. Böyle bir servisin imajı sabitlenemiyorsa geri yükleme, çalışan yığın durdurulmadan sona eriyor.

## [1.55.1] - 2026-12-22

### Düzeltilenler

- Debian 13'te sunucu dili değiştirilemiyordu ("Access denied"): dağıtım, kullanılan yöntemi root'a da kapatıyor. Dil artık dağıtımın kendi aracıyla ayarlanıyor. 1.55.0 notlarında bunun geçici bir hata olduğu yazılmıştı; doğru değildi.

## [1.55.0] - 2026-12-22

### Düzeltilenler

- Ubuntu 26.04'te panelin çalıştırdığı derleme ve depo betiklerindeki `${…}` ifadeleri boşalıyordu. Alt modüllü depolar bu yüzden eksik dağıtılıyordu; `${…}` kullanan derleme komutları da yanlış çalışabiliyordu.
- Sunucudan gelen bazı hatalar sayfada İngilizce gösteriliyordu ("not found", "timed out", "fetch failed"). Artık sayfanın dilinde bir cümle ve ardından ayrıntı yazıyor.
- Sınırı aşan bir istek gönderildiğinde tarayıcı, nedeni söyleyen yanıt yerine kopmuş bağlantı görebiliyordu.
- Sunucu dilini değiştirmek, bir paket kurulumunun hemen ardından "Access denied" hatasıyla başarısız olabiliyordu.

### İyileştirmeler

- Panel güncellemelerinin günlüklerinden son yirmisi saklanıyor, eskileri siliniyor.

## [1.54.0] - 2026-12-22

### Güvenlik

- Bir hesap adına açılan terminal artık yalnızca o hesabın gruplarıyla çalışıyor; arşivden çıkarılan dosyalar arşivdeki sahibi ve özel izinleri almıyor.
- Panelin kendini güncellemesi yalnızca doğrulanıp kurulmuş bir sürüm klasöründen yapılabiliyor. Node, restic ve rclone indirmeleri ürünle gelen özetlerle karşılaştırılıyor.
- Git depolarından veri çeken işler, panelin yetkilerini taşımayan ayrı bir sistem hesabıyla (`atc-git`) çalışıyor. Hesap güncellemede kendiliğinden oluşturulur.
- Kurulum anahtarı sistem günlüğüne yazılmıyor. Parola, anahtar ve çerez alanları panelin ve agent'ın günlüklerinde gizleniyor. Var olmayan bir adla yapılan hatalı girişte yazılan ad denetim kaydına geçmiyor.

Güncelleyin.

### Düzeltilenler

- 512 KB'tan büyük dosyalar panele yüklenemiyordu: dosya yöneticisi, uygulama ve site arşivleri ile veritabanı dökümleri "413" hatasıyla geri çevriliyordu. Artık boyut sınırı yalnızca formlara uygulanıyor; yüklemeler parça parça sunucuya aktarılıyor.
- Sunucu › VPN sayfasındaki Cihazlar kartı telefonda yana taşıyor, cihaz adı ve adresi harf harf bölünüyordu. Durum artık telefonda cihaz adının altında gösteriliyor.
- İngilizce arayüzde sayılı metinler tekil sayıda da çoğul yazılıyordu ("1 sessions ended").
- Bağlantı koptuğunda bazı ekranlar tarayıcının kendi dilindeki ham hatasını gösteriyordu. Nedeni bilinmeyen hatalar da "Girilen değerler geçersiz" diye bildiriliyordu.
- Yarıda kesilmiş bir yedek açma işlemi, sonraki açılışta tamamlanmış sayılabiliyordu.
- Bozuk tek bir bildirim kanalı kaydı bütün kanalların bildirimlerini durdurabiliyordu.
- Panel yeniden başlarken yarım kalan ağır işler arkada çalışmayı sürdürebiliyordu.

### İyileştirmeler

- Büyük dosya indirmeleri ve denetim kaydının CSV çıktısı parça parça gönderiliyor; yavaş bir bağlantı panelin belleğini şişirmiyor. Panel servisinin bellek kullanımına üst sınır kondu.
- Boştaki sunucuda daha az iş yapılıyor: güvenlik taraması yarım saatte bir çalışıyor, bağlı uzak disklerin bekleyen dosyaları her dakika sayılmıyor, yoğun bir sunucuda açık sayfa yokken ölçümler daha seyrek alınıyor, dakikalık görevlerin kayıtları tek seferde yazılıyor.
- Yedeğe bakmak için hazırlanan veritabanı kopyaları bir hafta sonra siliniyor.
- Hata bildirimleri 8 saniye ekranda kalıyor ve metni seçilebiliyor. Klavye kullananlar için "İçeriğe geç" bağlantısı eklendi; sekmeler diğer düğmelerle aynı yükseklikte.

- Kurulum belgesine "Panel açılmıyorsa" ve "Bir anahtar ya da parola kaybolduysa" bölümleri eklendi.

### Değişen davranış

- Ayarlar'daki "Güvenlik" sekmesinin adı "Giriş güvenliği", sunucu servislerindeki "Güncellemeler" sekmesinin adı "Paket güncellemeleri" oldu; menüdeki "Güvenlik" ve ayarlardaki "Güncellemeler" ile karışmıyor.
- Yeni uygulama penceresinde "Kök klasör" alanı "Gelişmiş ayarlar" bölümüne taşındı; uygulamanın ayarlar sayfasında da aynı bölümde.
- Arşivden çıkarılan dosyaların sahibi artık arşivdeki hesap değil; gerekirse dosya yöneticisinden değiştirin.
- Güvenlik ayarlarında sunucuda elle yapılan bir değişikliğin ana sayfadaki uyarıya yansıması yarım saati bulabilir; "Yenile" hemen günceller.

## [1.53.0] - 2026-12-22

### Güvenlik

- Sunucudaki daha az yetkili bir hesabın, yöneticinin sıradan bir işlemi (SSH anahtarı ekleme, veritabanı dosyası geri yükleme, dosya izni ya da sahibi değiştirme) sırasında yetkisini yükseltmesine yol açabilen durumlar kapatıldı. Bu işlemler artık bir bağlantının (symlink) gösterdiği yere değil, yalnızca adı verilen dosya ya da klasörün kendisine uygulanıyor.
- Compose dosyası denetimi sıkılaştırıldı: proje klasörünün dışındaki `env_file`, `label_file` ve derleme klasörleri, `..` ile dışarı çıkan bağlama yolları ve yığının parçası olmayan bir kapsayıcının ağını, süreçlerini ya da belleğini paylaşma (`container:`) artık reddediliyor.
- İki adımlı girişte bir günde yirmi hatalı koddan sonra hesap on iki saat kod kabul etmiyor.
- Panel TLS ile çalışırken düz http üzerinden gelen yazma istekleri reddediliyor; tema değiştirme yönlendirmesi yalnızca panelin kendi sayfalarına gidiyor; panelin adres ayarı yalnızca geçerli bir sunucu adı kabul ediyor.

Güncelleyin.

### Düzeltilenler

- Dosya yöneticisinden yaklaşık 768 KB'tan büyük bir dosya yüklemek panel ile agent arasındaki bağlantıyı koparıyordu; o sırada süren yedekleme, dağıtım gibi işler de iptal oluyordu. Yükleme parçaları artık bağlantının mesaj sınırına sığıyor.
- Sunucu dili, swappiness, otomatik güncelleme saatleri, veritabanı ayarları ve bildirim kuralları formlarında, sayfa verisi yenilenince yazmakta ya da seçmekte olduğunuz değer kayboluyordu. Kaydedilmemiş değerler artık korunuyor.

### Değişen davranış

- Proje klasörünün dışındaki bir dosyayı `env_file` ile okuyan ya da klasörün dışından derlenen mevcut yığınlar, dosya düzeltilene kadar başlatılamaz ve güncellenemez; panel hangi servisin neden reddedildiğini söyler.
- Bir bağlantının (symlink) izni dosya yöneticisinden değiştirilemez; sahibi değiştirilirse yalnızca bağlantının kendisi değişir.

## [1.52.0] - 2026-12-22

### Düzeltilenler

- Compose dosyasında adı tırnak içinde yazılmış bir servisin (`"worker":`) imajı geri yüklemede ve geri almada sabitlenmiyordu; servis etiketin o anki imajıyla başlayabiliyordu. Artık bu servisler de sabitleniyor. Ayrıca sabitlenmiş dosya, ondan kapsayıcı oluşturulmadan önce Docker Compose'un kendi okumasıyla denetleniyor; bir servis kendi imajıyla başlamayacaksa işlem başka bir sürümü başlatmadan duruyor. Güncelleyin.
- Bir servisin birden fazla kopyası (replica) varsa ve bazıları elle durdurulmuşsa, geri alınan bir Docker geri yüklemesi bunları ayırt edemiyordu. Geri alma yarıda kesildiyse de eksik kapsayıcılar oluşturulmuyor ya da durdurulmuş olanlar başlatılabiliyordu. Artık her kapsayıcının durumu ayrı tutuluyor, eksikler tamamlanıyor ve yalnızca önceden çalışanlar başlatılıyor. Güncelleyin.

- Ayarlar'da kendi "Kaydet" düğmesi olan alanlarda (oturum süresi, açık oturum sınırı, sunucu saat dilimi), bir değeri kaydedip hemen ardından başka bir değer seçince, önceki kaydın sayfa yenilemesi seçiminizi eski değere geri çevirebiliyordu; düğme de pasif kalıyordu. Artık kaydedilmemiş seçiminiz korunuyor.

### İyileştirmeler

- Yedekler ekranı artık en fazla üç deponun kopya listesini bellekte tutuyor. Panelin büyük listelerde tükettiği bellek gerçek bir testle ölçülüyor.

## [1.51.0] - 2026-12-22

### Düzeltilenler

- Çok sayıda ve uzun yollu yedek kopyası olan depolarda, kopya listesinin bir parçası panel ile agent arasındaki 1 MB'lık mesaj sınırını aşıp bağlantıyı kesebiliyordu; o sırada bekleyen başka işlemler de etkilenebiliyordu. Liste artık boyutuna göre sayfalara bölünüyor ve agent onu bütünüyle bellekte tutmadan, Restic'ten geldikçe okuyor. Güncelleyin.
- Yedekler ekranının kopya listesi her yol için en yeni 200 kopyayı tek mesajda alıyordu: büyük depolarda ekran açılamayabiliyor, eski bir kopya üzerindeki işlem "kopya yok" hatası verebiliyordu. Liste artık eksiksiz ve 50'şerlik sayfalarla gösteriliyor; "Tümünü sil" süzgecin bütün kopyalarını kapsıyor. Güncelleyin.
- İmajı compose dosyasında bir YAML çapasından (`<<: *temel`) ya da `extends` ile gelen servisler geri yüklemede ve geri almada sabitlenmiyor, etiketin o anki (yeni) imajıyla başlatılabiliyordu. Artık bu servisler de kendi imajlarıyla başlatılıyor; sabitlenemeyen bir yapıda işlem başka bir sürümü başlatmadan duruyor. Uygulama mağazası güncellemesinin geri alınması da aynı şekilde korunuyor. Güncelleyin.
- Başarısız bir Docker geri yüklemesi geri alınırken, geri yüklemeden önce durdurulmuş kapsayıcılar ve servisler de başlatılıyordu. Artık yalnızca önceden çalışanlar yeniden başlatılıyor. Güncelleyin.

## [1.50.0] - 2026-12-22

### Düzeltilenler

- Sunucuda derlenmiş imajlarla çalışan bir Docker yığınının geri yüklemesi, imajın etiketi sonradan başka bir imaja geçtiyse hiçbir şey değiştirmeden duruyordu: panel imajı hiç bulunmadığı bir imaj deposundan indirmeye çalışıyordu. Artık sunucudaki aynı imaj, adı ne olursa olsun bulunup kullanılıyor. Güncelleyin.
- Bir Docker yığınının geri yüklemesi geri alınırken, sunucuda derlenmiş imajları olan eski kapsayıcılar "imaj bulunamadı" diye yeniden oluşturulamıyordu. Artık sunucudaki imajlarla oluşturuluyor. Güncelleyin.
- Saklama politikası büyük depolarda kopyaların yalnızca bir kısmını görüyordu: liste, her yol için en son bin kopyayla sınırlıydı. Bu yüzden bir yedeğin bazı parçaları sahipsiz sayılabiliyor ve bekleyen silmeler gözden kaçabiliyordu. Artık depodaki bütün kopyalar parça parça okunuyor; liste eksik gelirse hiçbir şey silinmiyor.
- Aynı yedeğin parça listesi aynı anda iki kez okunduğunda (ör. Yedekler ekranı ve saklama işi), okumalardan biri diğerinin geçici dosyasını silebiliyordu. Artık her okuma kendi dosyasını kullanıyor.
- Aynı restic deposunun bir kopyası panele ayrı bir depo olarak eklendiğinde, bir deponun yedek setleri kaydı diğerinin yedeklerini etkileyebiliyordu. Artık kayıtlar depoya göre ayrı tutuluyor.
- Silinen kopyaların verisini depodan temizleyecek prune adımı, panel kapanırsa ya da başarısız olursa bir daha çalıştırılmayabiliyordu. Artık prune tamamlanana kadar kalıcı olarak hatırlanıyor.

## [1.49.0] - 2026-12-22

### Önemli

- Bir yedeğin parça listesi kayıpken, hiçbir yedeğin adını vermediği kopyalar artık saklama politikasıyla silinmiyor. Kayıp listeli yedeği Yedekler ekranından elle sildiğinizde saklama politikası eskisi gibi çalışır.
- Açılmış yedekler temizlenirken silinemeyen bir klasör varsa artık listede kalıyor ve neden silinemediği gösteriliyor.

### Düzeltilenler

- Bir Docker yığınının geri yüklemesi geri alınırken eski kapsayıcılar eski imajlarla oluşturuluyor, ancak hemen ardından etiketin güncel imajıyla yeniden oluşturulabiliyordu; eski veriler başka bir sürümle çalışabiliyordu. Artık eski imajlar oluşturmada da başlatmada da kullanılıyor ve yığının kendi compose dosyası hiç değiştirilmiyor; panel bu sırada kapansa da dosya bozulmuyor. Güncelleyin.
- Saklama işinin silmeye başlamadan önce yazdığı kayıt, ani bir elektrik kesintisinde kaybolabiliyordu. Artık ilk kopya silinmeden önce diske yazılıyor.
- Yarıda kalan bir saklama işi, binden fazla kopyası olan bir depoda bekleyen silmeleri listede göremeyince silinmiş sayabiliyordu. Artık her biri depoda kimliğiyle tek tek aranıyor.
- Yarıda kalan silmeler tamamlandıktan sonra silinecek yeni kopya yoksa, silinen kopyaların verisi depoda kalıyordu. Artık depo bu durumda da temizleniyor.
- Aynı depoya ayrı ayrı yedeklenen iki Docker yığınının yedekleri saklama politikasında tek seri sayılıyordu; bir yığının yeni yedeği diğerinin son yedeğinin silinmesine yol açabiliyordu. Artık her yığının kendi serisi var; eski yedekler de yığının klasöründen ayrılıyor.
- Başka bir panelin yedeği ilk kez okunurken, listesinde adı geçen ama depoda artık olmayan parçalar fark edilmiyor ve yedek sağlam sayılabiliyordu. Artık böyle bir yedek eksik sayılıyor.
- Açılmış yedekler temizlenirken silinemeyen klasörler listeden kalkıyor ve diskte yer kaplamaya devam ediyordu. Bakım ekranı da bunların yerini boşalmış gösteriyordu. Artık yalnızca gerçekten boşalan alan gösteriliyor.
- Yedek için geçici olarak başlatılan ve normalde kapalı duran bir veritabanı yeniden durdurulamazsa, bu yalnızca yedeğin günlüğüne yazılıyordu. Artık yedek uyarılı sayılıyor ve bildirimde görünüyor.

## [1.48.0] - 2026-12-22

### Önemli

- Parça listesi kaybolmuş bir yedek artık saklama politikasıyla silinmiyor; bütün hâlinde tutuluyor ve saklama işinin günlüğünde adıyla yazılıyor. Böyle yedekleri Yedekler ekranından elle silebilirsiniz.
- Docker geri yüklemesi geri alınırken eski kapsayıcının imajı sunucuda da imaj deposunda da yoksa, artık etiketin güncel sürümü eski verilerle başlatılmıyor. Geri alma bu adımda duruyor, eski veriler yerinde kalıyor.

### Düzeltilenler

- Parça listesi kaybolmuş bir yedeğin parçaları, saklama politikası uygulanırken zamana bakılarak tahmin edilebiliyordu; başka bir yedeğin parçası birlikte silinebiliyordu. Güncelleyin.
- Panel veritabanı kaybolduğunda ya da depo başka bir sunucuya bağlandığında yedeklerin uyarılı mı sağlam mı olduğu bilinmiyordu ve saklama politikası uyarılı bir yedeği sağlam sayabiliyordu. Artık yedeğin sonucu depodaki listesine de yazılıyor; sonucu bilinmeyen bir yedek, sağlam olduğu bilinen bir yedeğin önüne geçmiyor.
- Saklama işi yarıda kesilirse bir sonraki çalışma politikayı yeniden hesaplıyor ve kısmen silinmiş bir yedeği tutulacaklar arasına alabiliyordu. Artık silinmeye başlanan kopyalar önceden kaydediliyor ve bir sonraki çalışmada önce bu silme tamamlanıyor.
- Restic kopya kimliği döndürmediğinde yedek parçası başarılı sayılabiliyordu. Artık başarısız sayılıyor; dosya kopyası olmayan bir yedek de bütün sayılmıyor.
- Kopyaları Yedekler ekranından elle silmek ya da depoda başka bir yerden silmek, panelin yedek setleri kaydında eski parçalar bırakıyordu. Artık kayıt depodaki gerçek listeyle uzlaştırılıyor; parçası eksilen yedek artık bütün sayılmıyor.
- Yedekler ekranı yanıt verdikten sonra beklemedeki liste okumaları sürüyor ve bekleme sırası sınırsız büyüyebiliyordu. Artık sıra sınırlı; ekranın artık beklemediği okumalar sıradan çıkarılıyor.
- Panel ayarlarının geri alınmasında Caddy, WireGuard ya da zamanlanmış görevlerin güncellenmesi başarısız olursa, bir sonraki açılışta bu adım tamamlanmış sayılıp atlanabiliyordu. Artık adım, sunucu yeni ayarları uyguladıktan sonra tamamlanmış sayılıyor.
- Geri yüklemenin eklediği bir kaydı başka bir yönetici sonradan değiştirmişse geri alma bu kaydı yine de siliyordu. Artık sonradan değiştirilen eklenmiş kayıtlar korunuyor.
- Docker geri alınırken eski kapsayıcının imajı sunucuda yoksa etiketin güncel sürümü indiriliyordu. Artık önce imajın kesin özeti (digest) ile aynı sürüm getiriliyor. Eski bir Compose yığınının her servisi de çalıştırdığı imajla yeniden oluşturuluyor.
- Veritabanı klasörü geri yüklenirken agent'a ulaşılamaması ya da bir disk hatası, klasör yokmuş gibi değerlendirilebiliyordu. Artık geri yükleme bu durumda hiçbir şeyi değiştirmeden duruyor.
- Panel bir işlemi agent hazırlanırken iptal ederse ya da bağlantı kapanırsa, işlem kimse beklemediği hâlde başlayabiliyordu. Artık iptal en baştan geçerli.

## [1.47.0] - 2026-12-22

### Önemli

- Saklama politikası artık yedek setlerini, yedek geçmişi temizlense de bir arada tanıyor. Geçmiş temizlendikten sonra ayrı ayrı saklanmış eski parçalar, ilk yedekte bütün setler hâlinde değerlendirilir; politikanın tutmadığı setler bütün parçalarıyla silinir.

### Düzeltilenler

- Yedek geçmişi temizlendiğinde ya da gece bakımı eski kayıtları sildiğinde saklama politikası bir yedeğin parçalarını yine ayrı ayrı değerlendiriyordu. Artık bir yedeğin hangi parçalardan oluştuğu geçmişten ayrı tutuluyor; panelin kaydı yoksa yedeğin depodaki kendi listesi okunuyor. Güncelleyin.
- Silme yarıda kesilirse bir yedeğin bir kısmı depoda kimliksiz kalabiliyordu. Artık yedeğin dosya kopyası en son siliniyor; bir sonraki saklama işi yarım kalanı tamamlıyor.
- Saklama politikası bir günün, haftanın ya da ayın yedeği olarak uyarılı bir yedeği seçip aynı dönemin sağlam yedeğini silebiliyordu. Artık her dönemde önce sağlam yedek tutuluyor.
- Parça listesi kaybolan yeni bir yedekte, daha eski listeler de silinmişse geri yükleme parçaları yine zamana bakarak tahmin edebiliyordu. Artık yedeğin dosya kopyası listesi olduğunu kendisi söylüyor ve geri yükleme tahmin etmiyor.
- Geri alma, sürüm kayıtlarını geri getirdikten sonra panel kapanırsa açılışta aynı adımı yeniden çalıştırıp geri gelmiş kayıtları silebiliyordu. Artık kayıtları değiştiren her adım, tamamlandığı bilgisiyle aynı veritabanı işleminde yazılıyor.
- Geri yüklemenin yazdığı bir kaydı başka bir yönetici sonradan değiştirirse, geri alma bu değişikliği eski değerle eziyordu. Artık sonradan değiştirilen alanlar korunuyor ve günlükte adıyla yazılıyor.
- Geri almanın son adımından sonra günlük yazılamazsa geri alma başarılı görünüyordu. Artık bu durum hata olarak bildiriliyor.
- Docker geri yüklemesi geri alınırken eski kapsayıcı, etiketin o anki imajıyla yeniden oluşturuluyordu; imaj deposuna ulaşılamazsa geri alma duruyordu. Artık kapsayıcı, sunucuda duruyorsa çalıştırdığı imajın kendisiyle oluşturuluyor.
- Birden fazla birimi olan bir Docker geri yüklemesinin geri alınması yarıda kesilirse açılıştaki ikinci deneme başarısız oluyordu. Artık kalan birimler yerinde dolduruluyor ve adım güvenle tekrar çalışıyor.
- Panel adresi değiştirilirken sunucunun yanıtı kaybolursa yapılandırma yeni adreste kalabiliyordu. Artık eski adres her durumda yeniden yazılıyor.
- Panelin kaydı olmayan büyük bir depoda Yedekler ekranındaki kopyalar sekmesi, depodan çok sayıda listeyi aynı anda okumaya çalışıyordu. Artık en çok ikisi aynı anda okunuyor; ekran en fazla birkaç saniye bekliyor.
- Dosya araması okunamayan klasörleri sessizce atlıyordu. Artık sonuçların eksik olabileceği söyleniyor. Kapanmayan bir arama da birkaç saniye içinde zorla sonlandırılıyor ve sırayı tutmuyor.
- Genel aramada (Ctrl+K) Türkçe karakterli bir metin, 500'den fazla kaydı olan sunucularda var olan bir kaydı bulamayabiliyordu. Artık her arama veritabanında Türkçe harflere uygun yapılıyor.

### Güvenlik

- Docker geri yüklemesi sürerken eski kapsayıcının ortam değişkenleri (parolalar, erişim anahtarları) panel veritabanına açık hâlleriyle yazılıyordu. Artık panelin anahtarıyla şifrelenerek yazılıyor. Güncelleyin.

## [1.46.0] - 2026-12-21

### Önemli

- 1.45.0'daki uyarı genişliyor: 1.45.0'dan önce alınmış tek Docker yığını yedekleri ve sunucunun komut satırından alınmış panel yedekleri de imaj deposu hesaplarının giriş bilgilerini açık hâlleriyle içerebilir. Bu yedekleri başka yerlere kopyaladıysanız ya da başkalarıyla paylaştıysanız, imaj deposu hesaplarının parolalarını veya erişim anahtarlarını depo tarafında değiştirin.

### Düzeltilenler

- Saklama politikası bir yedeğin parçalarını ayrı ayrı değerlendiriyordu; bir günün dosyaları bir yedekten, veritabanları başka bir yedekten kalabiliyordu. Artık her yedek bütün parçalarıyla birlikte tutuluyor ya da birlikte siliniyor. Güncelleyin.
- Bazı dosyaları okunamayan ya da çalışırken kopyalanan bir veritabanı içeren yedek "başarılı" görünüyordu. Artık "uyarı" olarak görünüyor ve bildirim gidiyor.
- Parça listesi depoya yazılamadığı hâlde yazılmış sayılabiliyordu; geri yüklemenin okuyamayacağı kadar uzun bir liste de yazılabiliyordu. Artık ikisinde de yedek "eksik" olarak bitiyor.
- Parça listesi kaybolmuş bir yedekte geri yükleme, veritabanı ve Docker kopyalarını zamana bakarak tahmin ediyordu; başka bir yedeğin kopyası geri gelebilirdi. Artık geri yükleme duruyor ve nedenini söylüyor. Yedekler ekranı da bir Docker kopyasını yalnızca geri yüklemenin gerçekten geri getireceği yedekle birlikte sunuyor.
- Geri yükleme yarıda kesilirse açılışta eski kapsayıcılar ve verileri, uygulamanın eski sürümünün süreçleri ve sürüm kayıtları geri gelmiyordu. Artık hepsi kendiliğinden geri geliyor.
- Panel verisi geri yüklemesi geri alınırken bu arada başka bir yöneticinin eklediği kayıtlar da silinebiliyordu. Artık yalnızca geri yüklemenin yazdığı kayıtlar geri alınıyor.
- Geri alma başarısız bir adımdan sonra kalan adımlara geçebiliyordu; açılıştaki geri alma, yerine geri konmuş eski bir klasörü silebiliyordu. Artık geri alma ilk başarısız adımda duruyor ve yalnızca geri yüklemenin kendi oluşturduğunu siliyor.
- Panel adresi değişikliği geri alınamazsa hata yutuluyordu; aynı anda iki adres değişikliği birbirine karışabiliyordu. Artık değişiklikler sırayla yürüyor, geri alınamayan adım kullanıcıya bildiriliyor.
- İmaj deposu hesapları kaydedilirken sunucuyla bağlantı koparsa panel ile sunucu farklı hesap listeleriyle kalabiliyordu. Artık liste açılışta ve gece bakımında yeniden eşitleniyor.
- Dosya düzenleyici, açıkken diskten silinen bir dosyayı kaydedince yeniden oluşturuyordu. Artık "dosya silindi" deniyor; kayıttan hemen önce sürüm bir kez daha denetleniyor.
- Dosyalar penceresinde adında satır sonu olan dosyalar aramayı bozuyordu; bekleyen aramalar sınırsız birikiyordu. Artık aramalar doğru okunuyor, en çok 8 arama bekliyor ve iptal edilen arama kuyruktan çıkıyor.
- Genel arama (Ctrl+K) bütün kayıtları okuyordu. Artık yalnızca gereken sütunları okuyor ve kayıtları veritabanında süzüyor.

### Güvenlik

- Geliştirme araçlarının kullandığı eski bir bağımlılık güncellendi; `npm audit` uyarısı kalmadı. Kurulu sunucuları etkilemiyordu.

## [1.45.0] - 2026-12-21

### Önemli

- 1.44.0'dan önce alınmış yedekler, imaj deposu hesaplarının giriş bilgilerini açık hâlleriyle içerebilir. Bu yedekleri başka yerlere kopyaladıysanız ya da başkalarıyla paylaştıysanız, panelde kayıtlı imaj deposu hesaplarının parolalarını veya erişim anahtarlarını depo tarafında değiştirin.

### Düzeltilenler

- Tek bir Docker yığınının yedeği ve sunucunun komut satırından alınan panel yedeği, imaj deposu hesaplarının giriş bilgilerini hâlâ içerebiliyordu. Artık hiçbir yedeğe girmiyor. Güncelleyin.
- Bir site, sunucunun önünde vekil sunucu olmadığında da şifrelenmemiş bağlantıyla açılabiliyordu. Artık HTTPS'e yönlendirme yalnızca güvenilir vekil sunucunun bildirdiği bağlantılarda atlanıyor. Güncelleyin.
- Çok parçalı yedeklerde parça listesi yazılamıyor ya da çok uzun olduğu için yazılmıyordu; yedek yine de başarılı sayılıyordu. Artık liste uzunluk sınırı olmadan yazılıyor, olmazsa bir kez daha deneniyor, yine olmazsa yedek "eksik" olarak bitiyor.
- Bir parçası uyarıyla biten yedekten sonra saklama politikası eski sağlam yedekleri silebiliyordu. Artık uyarı varken eski yedeklerin hepsi korunuyor.
- Geri yüklenecek parça listesi çok sayıda yedeğin arasında bulunamayabiliyordu; okunan listeler panelin belleğinde sınırsız birikiyordu. Artık her yedek kendi listesiyle doğrudan bulunuyor, bellekteki kopyalar sınırlı ve kısa ömürlü.
- Geri yükleme sırasında güç kesilir ya da panel kapanırsa panel kayıtları, yeni kapsayıcılar, veritabanları ve uygulama süreçleri yarım kalabiliyor, açılışta yalnızca yönetici uyarılıyordu. Artık bunlar da bir sonraki açılışta kendiliğinden geri alınıyor.
- Geri alma adımları kaydedilemediğinde geri alma bağımlı adımlara geçebiliyordu; kayıt kapatılamadığında geri yükleme "başarılı" görünüyordu. Artık geri alma o noktada duruyor, geri yükleme uyarıyla bitiyor ve bildirim gidiyor.
- Veritabanı sürüm geçişi yarıda kesilip iki kapsayıcı da kaybolursa yeni veri alanı siliniyor ve veritabanı geri gelmiyordu. Artık veritabanı eski veri alanından yeniden kuruluyor; olmazsa veri silinmeden kritik bildirim gidiyor.
- Yarım kalan kapsayıcı değişimlerinden kalan eski kapsayıcılar yalnızca panel yeniden başlatılınca temizleniyordu. Artık her gece de temizleniyor.
- Panel adresi değiştirilirken yapılandırma yazılamaz ya da panel yeniden başlatılamazsa web sunucusu yeni adreste, panel eski adreste kalıyordu. Artık değişiklik tümüyle geri alınıyor.
- Sertifika yüklemesi ya da silmesi web sunucusunca reddedilince, bu arada başka bir yöneticinin eklediği sertifika da siliniyordu. Artık yalnızca reddedilen değişiklik geri alınıyor.
- Güvenilir vekil sunucu ayarlarını ve imaj deposu hesaplarını aynı anda değiştiren iki işlem birbirinin değişikliğini geri alabiliyordu. Artık değişiklikler sırayla yürüyor.
- Genel arama (Ctrl+K), sunucudaki bütün siteleri, uygulamaları, veritabanlarını ve kapsayıcıları her açılışta tarayıcıya gönderiyordu. Artık yazılan metne uyanlardan her türden en çok 20 tanesi geliyor.
- Dosyalar penceresinde nadir bir adla yapılan arama bütün diski tarayabiliyordu. Artık arama 250.000 girdiden sonra duruyor ve "sonuçlar sınırlandı" diyor; aynı anda en çok iki arama yürüyor.
- Dosya düzenleyicide aynı saniye içinde iki kez değişen bir dosyada, başkasının değişikliği fark edilmeden üzerine yazılabiliyordu. Artık dosyanın sürümü daha kesin karşılaştırılıyor.

### Güvenlik

- Sürüm imzası anahtarları ikinci kez döndürüldü: ilk anahtar emekliye ayrıldı, yeni bir yedek anahtar eklendi. Kurulu sunucular güncellemeyi her zamanki gibi alır; `install.sh`'yi elle doğrulayanlar için README ve KURULUM'daki anahtarlar güncellendi.

## [1.44.0] - 2026-12-21

### Düzeltilenler

- İmaj deposu hesaplarının giriş bilgileri, sunucuda tutuldukları açık hâlleriyle dosya yedeğine de giriyordu. Artık yedeğe girmiyor; panel geri yüklemeden sonra hesapları kendi şifreli kaydından yeniden yazıyor. Güncelleyin.
- Herkese açık bir imaj deposu hesabı eklerken depo yanlış parolayı reddetse de hesap kabul ediliyordu. Artık giriş bilgileri depoya ayrıca soruluyor; reddedilen hesap kaydedilmiyor.
- Git LFS kullanan uygulama ve sitelerin aynasında dosyaların bütün eski sürümleri birikiyordu. Artık her güncellemeden sonra yalnızca dalın son commit'inin dosyaları kalıyor.
- Dosyalar penceresinde kök klasörden yapılan arama `/proc` ve `/sys` dahil bütün diski sonuna kadar tarıyor, ardından her sonuç için ayrıca bir istek yapıyordu. Artık bu klasörler atlanıyor, arama sınıra ulaşınca duruyor ve sonuçların türü aynı taramadan geliyor.
- Eşzamanlılık düzeltmeleri:
  - Bir sitenin ilk sertifikası alınamazsa, arada alan adları değiştirilmiş olsa bile sitenin HTTPS'i kapatılıyordu.
  - Caddy bir değişikliği reddedince site eski hâline dönerken, o sırada kaydedilmiş başka bir değişikliği de geri alabiliyordu.
  - Uygulama silerken ya da mağaza uygulaması kaldırırken panel tam o anda durursa yarım kayıt kalabiliyordu; artık kayıtlar tek seferde siliniyor.
  - Kapsayıcıya bağlı sitelerde, yüklenemeyen bir adres değişikliği yüklenmiş sayılabiliyordu.
- Sunucu sayfasındaki 30 günlük grafikler seri başına 2880 nokta okuyordu. Artık saatlik ortalama veritabanında hesaplanıyor (720 nokta); sayfa daha az bellek ve veriyle açılıyor.

### Değişenler

- Sürüm imza anahtarları GitHub'da yalnızca sürüm etiketlerinin erişebildiği `release` ortamına taşınıyor. Bu sürüm, sunucuların zaten güvendiği yedek anahtarla imzalandı ve yeni bir yedek anahtar getiriyor; anahtar zinciri kopmuyor.

## [1.43.1] - 2026-12-21

### Değişenler

- Ana ekrana eklenen iPhone uygulamasında menünün son satırı (dil, tema, çıkış) ekranın altına, ana ekran çubuğunun hemen üstüne indi; altında boş bir şerit kalmıyor.

## [1.43.0] - 2026-12-21

### Eklenenler

- Siteler › Panel adresi: "HTTP'yi HTTPS'e yönlendir" anahtarı ve alan adı yönlendirmesi (root → www ya da www → root). Öteki ad için sertifika da alınır; yalnız yönlendirme değiştiğinde panel yeniden başlamaz.
- Sitelerin Yönlendirmeler penceresinde de "HTTP'yi HTTPS'e yönlendir" anahtarı.

### Değişenler

- Otomatik HTTPS'li siteler ve panel artık `http://` ile gelen ziyaretçiyi `https://` adresine gönderiyor (308). Önceden aynı sayfa düz HTTP'de de açılıyordu. Önde HTTPS'i kendisi üstlenen bir vekil (Cloudflare "Flexible") varsa döngü olmaz. İstemeyen site için anahtar kapatılabilir.

## [1.42.1] - 2026-12-21

### Düzeltilenler

- Ana ekrana eklenen iPhone uygulamasında menü açılınca ekranın altında siyah bir şerit kalıyordu: menü sayfayı yerinde tutarken iOS pencereyi durum çubuğu kadar kısaltıyordu. Artık pencere menü açıkken de tam boy kalıyor.

## [1.42.0] - 2026-12-21

Bu sürüm, yarım kalan kapsayıcı değişimlerinin kurtarılmasını sağlamlaştırır, yedeklerin başka bir sunucuda da doğru parçalarla geri yüklenmesini sağlar ve imaj deposu hesapları ile yüklenen sertifikalardaki iki eksiği kapatır.

### Eklenenler

- Her yedek, hangi anlık görüntülerden oluştuğunu depoya küçük bir "parça listesi" olarak da yazar. Panelin kayıtları olmadığında (başka bir sunucuya taşınma, kaybolan panel) geri yükleme parçaları bu listeyle bir araya getirir; önceden zamanlarına bakılıyordu ve geç biten bir döküm bir sonraki yedeğe sayılabiliyordu. Liste Anlık görüntüler sekmesinde görünmez; yedek işinin kaydında "list of parts" satırı olarak yazar.
- Yeni bildirim türü: **Yarım kalan kapsayıcı değişimi**.

### Düzeltilenler

- Panel bir veritabanının sürüm değişimi sırasında kapanırsa, açılışta yeni sürüm çalışıyor görünse de cevap vermiyorsa değişim tamamlanmış sayılıyordu. Artık yeni sürüm cevap vermezse eski sürüm eski verisiyle yeniden çalıştırılır ve bildirim gelir.
- Yarım kalan bir sürüm değişiminden kalan geçici kapsayıcı durdurulamazsa, eski kapsayıcı yine de aynı veri dosyalarıyla başlatılabiliyordu. Artık başlatılmaz; panel her açılışta yeniden dener ve kritik bildirim gönderir. Güncelleyin.
- Değişimden sonra silinemeyen eski kapsayıcılar (`…-atc-old-…`) unutuluyordu; artık panelin bir sonraki açılışında kaldırılıyor. Docker açılışta cevap vermezse yarım kalan değişimler de artık atlanmıyor, bir sonraki açılışa kalıyor.
- İmaj deposu hesabı silinince ya da değiştirilince, başka hesaplar da varsa eski giriş bilgisi bir sonraki Compose işlemine kadar diskte kalıyordu. Artık hemen kaldırılıyor. Güncelleyin.
- Sertifika yüklerken zincirdeki ara sertifikaların imzası ve geçerlilik tarihleri de denetleniyor. Süresi dolmuş bir ara sertifikayla yüklenen zincir, bütün tarayıcıların siteyi reddetmesine yol açıyordu.
- Belgelerde kalan eski "kayıt defteri" terimi "imaj deposu" oldu.

## [1.41.1] - 2026-12-21

Bu sürüm, yarım kalan geri yüklemelerin güvenle geri alınmasını, yedek sırasında uygulamaların yanlışlıkla başlatılmasını ve HTTPS hedefli proxy sitelerinde sertifika denetimini düzeltir. Bütün kurulumların güncellemesi önerilir.

### Düzeltilenler

- Geri yükleme yarıda kesilip geri alınırken panel ikinci kez kapanırsa ya da geri yükleme bittiği anda elektrik giderse, geri getirilen klasör silinebiliyordu. Her geri alma adımı artık bittiği anda diske yazılıyor ve hiçbir adım iki kez çalışmıyor. Güncelleyin.
- Açılışta ajan henüz hazır değilken yarım kalan bir geri yükleme hiç geri alınmadan "geri alındı" sayılabiliyordu. Geri alınamayan adımlar artık saklanıyor ve açılışta birkaç kez yeniden deneniyor; olmazsa kritik bildirim geliyor. Yeni bir geri yükleme de önce bunları bitirmeyi deniyor.
- Yarım kalan bir uygulama ya da veritabanı geri yüklemesi geri alınırken o uygulamanın zamanlanmış görevleri ve dump geçmişi silinebiliyor, siteleri uygulamadan kopabiliyordu.
- Önceki bir yedeğin başlatamadığı uygulamalar için yapılan yeniden deneme, yeni bir yedeğin kopyalama sırasında durdurduğu uygulamaları başlatabiliyordu. Güncelleyin.
- HTTPS hedefli proxy sitelerinde bazı alan adlarının sertifikası denetlenmiyordu. Artık her alan adının sertifikası denetleniyor. Güncelleyin.

### Eklenenler

- Siteler › proxy: hedef `https://` ile başlıyorsa "Hedefin sertifikasını doğrula" anahtarı. Varsayılan olarak alan adlarında ve genel adreslerde açık, yerel ağ adreslerinde (kendinden imzalı sertifika) kapalı.

## [1.41.0] - 2026-12-21

Bu sürüm, panelin tamamında aramayı, okunur zamanlamaları ve paneldeki belge bağlantılarını getirir.

### Eklenenler

- Ara (Ctrl+K ya da ⌘K; menüde büyüteç): sayfalar ve sekmeler, siteler (alan adıyla da), uygulamalar, kapsayıcılar, yığınlar ve veritabanları tek pencerede. Oklarla seçilir, Enter ile gidilir; Terminal ve Dosyalar sayfanın üstünde açılır. Açık bir pencere varken kısayol bir şey yapmaz.
- Zamanlanmış görevler ve yedek zamanı cron ifadesi yerine okunur metinle gösteriliyor ("Her gün 03:00", "Her pazartesi 02:30"). Günün belli bir saatindeki zamanlamalar "(sunucu saati)" diye belirtiliyor, çünkü yanındaki "Sonraki" zamanı tarayıcının saat diliminde. Görevlerde ifade, satırın üzerine gelince görünüyor; okunur karşılığı olmayan ifadeler olduğu gibi gösteriliyor.
- Yedekler, Güvenlik, Uygulamalar, Mağaza, Bildirimler, Sunucu ve Ayarlar sayfalarında ilgili belgeye bağlantı. Yeni belgeler: VPN, API, uygulama mağazası, güvenlik ve terim sözlüğü.

### Değişenler

- Terimler bütün panelde tek: "konteyner" yerine "kapsayıcı", "registry/kayıt defteri" yerine "imaj deposu", "hizmet" yerine "servis", "belirteç" yerine "token", "agent" yerine "ajan".

## [1.40.0] - 2026-12-21

Bu sürüm, şifreli imaj depolarını, ön vekil ayarını ve sitelerde yol yönlendirmeyi getirir.

### Eklenenler

- Docker › Ayarlar'da şifreli depo hesapları: Docker Hub, GitHub, GitLab ya da kendi deponuzun giriş bilgisiyle özel imajlar indirilebiliyor. Hesap; imaj indirirken, yığınlarda ve güncelleme denetiminde kullanılıyor. Giriş, kaydetmeden önce deneniyor; parola şifreli saklanıyor.
- Kapsayıcıya bellek ve işlemci sınırı konabiliyor. Sınırlar düzenlemede, imaj güncellemesinde ve yedekten dönüşte korunuyor.
- Siteler › Ön vekil: Cloudflare'e güvenmek kapatılabiliyor ve sizin yönettiğiniz başka vekiller (yük dengeleyici) eklenebiliyor. Cloudflare'in adres listesi haftada bir yenileniyor.
- Siteler › Sertifikalar'da "Kendi sertifikanızı yükleyin…": içindeki adları kullanan siteler onu kullanıyor. Süresi bitmeden uyarı geliyor; biterse site otomatik sertifikaya dönüyor.
- Yol yönlendirme: bir sitenin `/api` gibi yollarını başka bir uygulama ya da sunucu yanıtlayabiliyor (site sayfası › Erişim ve yönlendirme).
- Proxy sitesinin hedefi `https://` olabiliyor. Alan adının sertifikası doğrulanıyor; yerel ağ adreslerinde denetlenmiyor.

### Değişenler

- Ziyaretçinin adresi artık `CF-Connecting-IP` başlığından değil, güvenilen vekillerin `X-Forwarded-For` zincirinin sonundan okunuyor. Cloudflare için sonuç aynı; ek bir vekil tanımlandığında o vekilin olduğu gibi geçirdiği bir `CF-Connecting-IP` başlığı adres uyduramıyor.

### Düzeltilenler

- Joker sertifikayla açılan bir site, siteler listesinde sertifikası yokmuş gibi görünüyordu.

## [1.39.0] - 2026-12-21

### Eklenenler

- Yedekler › Plan › Yedek sırasında durdurma: kart artık yalnızca seçilenleri gösteriyor (özet satırı, ad ve tür, satırdan "Listeden çıkar"; 10'dan fazlasında arama, 50'den fazlasında kaydırdıkça devamı). Yenileri "Ekle…" penceresinden seçiliyor: arama ve tür süzgeci sunucuda çalışıyor, liste 100'er satırla geliyor, aramalar arasında işaretler korunuyor ve seçilenler tek istekle ekleniyor. Yüzlerce uygulama, yığın ve kapsayıcı olan sunucuda sayfa artık yüzlerce anahtar satırı göstermiyor.
- Güvenlik › fail2ban: yasaklı IP'ler tablosunda arama (IP ya da jail; adres çubuğunda kalır) ve sayfalı yükleme. Liste 100'er adresle gelir, aşağı kaydırdıkça devamı yüklenir; binlerce yasaklı adres olan bir sunucuda sayfa artık bütün listeyi bir kerede taşımıyor.
- Cloudflare proxy'si arkasındaki panel ve siteler ziyaretçinin gerçek adresini görüyor: Caddy, yalnızca Cloudflare'in yayımladığı adreslerden gelen isteklerde `CF-Connecting-IP` başlığına güveniyor. Giriş denemesi sınırları, denetim günlüğü, oturumlar ve IP izin listeleri bu adresle çalışıyor; başka yerden gönderilen bu başlık yok sayılıyor.
- Site silinirken, DNS sağlayıcı bağlıysa "Bu sunucuyu gösteren DNS kayıtlarını da sil" seçeneği çıkıyor (kapalı gelir; hem siteler listesinde hem sitenin Ayarlar sekmesinde). Yalnızca sitenin alan adlarının bu sunucunun adresini gösteren A ve AAAA kayıtları silinir; başka adresi gösteren kayıtlara ve takma adlara dokunulmaz. Silinen ve silinemeyen kayıtlar bildirilir.
- Uygulama mağazasından kurarken, DNS sağlayıcı bağlıysa "Alan adlarını DNS'te bu sunucuya yönlendir" seçeneği çıkıyor (yeni site penceresindeki gibi, açık gelir). Yönlendirilemeyen ad nedeniyle bildirilir; uygulama ve site yine kurulur.

### Değişenler

- Uygulama › Dağıtım: Dağıt ile Otomatik dağıtım kartları, altında da Dağıtım adımları ile package.json betikleri yan yana.
- Yeni uygulama penceresi orta boyda (M) açılıyor; depo ve dal aynı satırda. Süreç ve Gelişmiş ayarlar kapalı gelen açılır bölümler (bir alanında hata varsa kendiliğinden açılır). Sağlık denetimi, disk sınırı ve özel alt modül anahtarı Gelişmiş ayarlarda. Gelişmiş ayarlar yeni uygulamada boş açılıyordu.
- "Özel alt modülleri de indir" anahtarının açıklaması alt modülün ne olduğunu, kapalıyken neyin atlandığını ve neden dikkat gerektirdiğini anlatıyor.
- Site › Erişim: VPN erişimi ile DNS kayıtları kartları yan yana.
- Güvenlik › fail2ban › Durum: sayaçlar "0 / 264" yerine "0 şimdi · 264 toplam" yazıyor; kart açıklaması jail'in ve iki sayının ne demek olduğunu söylüyor.
- Veritabanı sayfası: Bağlantı sekmesi kalktı; bağlantı bilgileri Genel bakış sekmesinde veritabanı kartının yanında ayrı bir kart. Ayarlar sekmesinde Erişim parolası ve Tehlikeli bölge kartları yan yana.

### Düzeltilenler

- 1.38.0'da Git hesabından eklenen uygulama ve sitelerin dağıtımı başlamadan reddediliyordu (indirme betiği ajanın bir argüman için izin verdiği uzunluğu aşıyordu). Hesaptan dağıtım kullanıyorsanız güncelleyin.
- Git hesabından eklenen ve Git LFS kullanan depolarda kopyalama "smudge filter lfs failed" hatasıyla duruyordu. LFS dosyaları artık sunucudaki aynadan doğrudan kopyalanıyor.
- Dayanıklılık düzeltmeleri; panelin beklenmedik anda kapanması, disk sorunu ya da yavaş yedek deposu gibi durumlarda verinin ve çalışan uygulamaların doğru kalması için hepsini almanız önerilir, güncelleyin:
  - Yedek sırasında durdurma süre sınırına takıldığında başka uygulama durdurulmuyor; sınır yüzünden yarıda kesilen yedek "tutarsız olabilir" olarak işaretleniyor ve eski yedekleri silen saklama kuralı o çalıştırmada uygulanmıyor.
  - Yedekten sonra yeniden başlatılamayan uygulama ve kapsayıcılar 1, 2, 5, 10, 30 dakika sonra, ardından saatte bir yeniden deneniyor; durum bir kez bildiriliyor, düzelince bildirim kapanıyor.
  - Bir yedeğin parçaları (dosyalar, veritabanları, yığınlar) artık kaydedildikleri yedeğe bağlı; geç biten bir döküm ya da aynı depoyu kullanan başka bir sunucunun yedeği geri yüklemede yanlış yedeğe karışmıyor.
  - Yerine geri yükleme, her değişiklikten önce nasıl geri alınacağını diske yazıyor; panel geri yüklemenin ortasında kapanırsa bir sonraki açılışta kenara alınan klasörler yerine konuyor, kayıtlar ve web sunucusu eski haline dönüyor ve durum bildiriliyor.
  - Veritabanı sürüm geçişi ve kapsayıcı değişimleri bir kayıt defterine yazılıyor; yarıda kalan bir değişim açılışta yalnızca kayıtlıysa ve yeni kapsayıcının çalışıp çalışmadığına bakılarak tamamlanıyor ya da geri alınıyor. Sürüm geçişleri ağır işler sınırına da sayılıyor.
  - Diske yazma onayı alınamadığında işlem başarılı sayılmıyor; anahtar değişikliği yarıda kaldıysa panel eski anahtarla açılmıyor, işi tamamlamak için ne yapılacağını yazıyor.
  - Çok öğeli geri yüklemede anlık görüntü listesi bir kez okunuyor.
  - Hiç yanıt vermeyen ve "çalışmıyor" durumundaki izleme hedefleri giderek seyrek (en çok 15 dakikada bir) soruluyor; yüzlerce ölü hedef çalışan hedeflerin denetimini geciktirmiyor.
  - Yayımlanmış bir sürümün dosyaları sonradan değiştirilemiyor.
- Kendi sertifika otoritenizle çalışan Gitea, Forgejo ya da GitLab sunucusu: sistem bu otoriteye güveniyorsa panel de güveniyor. Önceden git indirmesi çalışırken panelin hesap ve depo istekleri sertifika hatasıyla reddediliyordu.
- Yedek sırasında durdurulacaklardan biri (uygulama, yığın ya da kapsayıcı) silindiğinde plandan bir sonraki değişiklikte sessizce düşüyordu. Artık listede "Bulunamadı" etiketiyle kalıyor ve elle çıkarılıyor.
- Yedekler › Plan › Kapsam: "Yedeklenen Docker yığınları" ve "Yedeklenen veritabanları" bütün adları tek paragrafta yazıyordu; artık ilk 10 ad ve kaç tane daha olduğu yazıyor.
- DNS'te yönlendirme yapılamadığında nedeni Türkçe panelde İngilizce yazıyordu (ör. alan adı bağlı Cloudflare hesabında yoksa). Artık "… alan adı bağlı DNS hesabında değil; kaydı alan adının DNS sağlayıcısında kendiniz açın." gibi panelin dilinde yazıyor.

## [1.38.0] - 2026-12-21

Bu sürüm, daha çok projenin değiştirilmeden kurulabilmesini sağlar.

### Eklenenler

- Kök klasör: uygulama deponun bir alt klasöründeyse (monorepo) o klasörü yazmanız yeterli. "Depoyu incele" uygulama bulunan klasörleri listeliyor. Ortak kilit dosyası olan çalışma alanlarında paketler doğru yerden kuruluyor.
- Başlatma biçimi: kendiliğinden, bir dosya, bir komut (ör. `python3 app.py`) ya da "bir klasörü yayınla". `package.json` olmayan projeler de kurulabiliyor.
- GitLab ve Gitea/Forgejo hesapları (Codeberg dahil): depolar listeden seçiliyor, özel depolar erişim anahtarıyla indiriliyor, push ile dağıtımın webhook'unu panel kuruyor. Kendi sunucunuzdaki GitLab ya da Gitea da olur.
- Statik siteler bağlı bir Git hesabından dağıtılabiliyor ve deponun yalnızca bir klasörünü yayımlayabiliyor (ör. `public`, `docs`).
- Uygulamanın kaynağı sonradan değiştirilebiliyor: adres yerine bağlı bir hesap ya da tersi.
- Alt modüller (submodule) indiriliyor. Aynı hesaptaki özel alt modüller için ayrı bir anahtar var; kapalı gelir.
- Git LFS'te duran dosyalar indiriliyor; `git-lfs` ilk gerektiğinde kurulur ve Bağımlılıklar listesinde görünür.

### Değişenler

- Depo adresinde bağlantı noktası yazılabiliyor (ör. `https://git.example.com:8443/ekip/proje.git`).
- Önceki sürüme dönünce o sürümün kendi kök klasörü kullanılıyor; ayarı sonradan değiştirmiş olmanız geri dönüşü bozmuyor.

### Düzeltilenler

- Uygulama mağazasında başka bir sitenin ya da panelin kullandığı alan adı yazıldığında "Site açılamadı" hatası çıkıyordu. Artık kurulum başlamadan alanın altında hangi alan adının kullanımda olduğu yazıyor ve hiçbir şey oluşturulmuyor.

### İç

- GitHub'daki gerçek yedek testleri iki paralel makinede koşuyor (veritabanı sürümleri ayrı, öteki gerçek testler ayrı); yayın başına beş-altı dakika kısa.

## [1.37.0] - 2026-12-21

Bu sürüm, bir sunucuyu başka bir sunucuya taşımayı ve paneli temiz biçimde kaldırmayı sağlar.

### Eklenenler

- Derleme başarısız olursa beş saniye bekleyip yeniden deneniyor, toplam üç deneme. Yazı tipi ya da paket sunucusunun bir anlık yanıt vermemesi artık bir dağıtımı ya da yedekten geri yüklemeyi bozmuyor. Zaman aşımına uğrayan ya da durdurulan derleme yeniden denenmez.
- Açılan bir yedekte "Bütün sunucu" sekmesi: "Hepsini geri yükle…" siteleri, uygulamaları, veritabanlarını, Docker yığınlarını ve panel kayıtlarını doğru sırayla geri getiriyor. Yüklenemeyen bir öğe ötekileri durdurmuyor; sonunda hangileri olduğu yazıyor. Taşımadan sonra elle yapılacaklar aynı sayfada.
- Güvenlik duvarı kuralları, SSH ve fail2ban ayarları da yedeğe giriyor. Toplu geri yüklemeye dahil değiller: "Sunucu ayarları" sekmesinden tek tek uygulanıyorlar; var olan hiçbir kural silinmiyor.
- Kaldırma betiği: `sudo bash /opt/atc-server/current/install/uninstall.sh` paneli kaldırır, siteler ve uygulamalar çalışmaya devam eder. `--stop-hosting` onları da durdurur. Hiçbir klasör silinmez.
- `recover.mjs new-key`: gizli değerlerin şifrelendiği anahtarı değiştirir ve kayıtlı bütün gizli değerleri yeni anahtarla şifreler.

### İç

- Etkilenen testleri seçen betik, sayfa taramasından yalnızca etkilenen sayfaları gerçekten çalıştırıyor (önceden süzgeç hiçbir testi bulamıyordu).

## [1.36.1] - 2026-12-21

### Düzeltilenler

- iPhone'a kurulan panelde menü açılınca altta kalan siyah şerit. Telefonda ölçüldü: menü açılırken sayfanın kaydırması kilitlendiğinde iOS pencereyi durum çubuğu kadar kısaltıyordu (956 yerine 894 piksel). Menü açıkken sayfanın kendisine artık dokunulmuyor; arkadaki sayfanın kaymasını menünün karartması engelliyor.

## [1.36.0] - 2026-12-21

Bu sürüm, veritabanlarının ve yedeklerin eksiksiz geri gelmesini sağlar.

### Eklenenler

- Yedek sırasında durdurma: Yedekler > Plan sayfasında seçtiğiniz uygulama, Docker yığını ve kapsayıcılar kopyalanırken kısa süre duruyor; dosyaları ve veritabanı aynı ana ait oluyor. Varsayılan olarak kapalı. Son duruşun ne kadar sürdüğü yazıyor.
- Veritabanını başka sürüme geçirme: "Başka sürüme geçir…" yedeğini alıp yeni sürüme yüklüyor; ad, port ve parola değişmiyor, eski veri durdurulmuş olarak saklanıyor. Bir yedek, daha yeni sürümlü yeni bir veritabanına da yüklenebiliyor.
- Kapsayıcısı silinmiş bir veritabanı "Kapsayıcıyı yeniden oluştur…" ile duran verisiyle geri geliyor. Birim boşsa hiçbir şey oluşturulmuyor.
- Panelin veritabanı bozulursa tek komut yeter: `npm run restore -- --latest` en yeni sağlam kopyayı bulup geri yükler. `--list` kopyaları denetleyerek gösterir, `--repo` uzak depodan alır.

### Değişenler

- Docker yedeği, bir veritabanı sunucusundaki bütün veritabanlarını ve kullanıcıları alıyor; önceden yalnızca ilk veritabanı alınıyordu. Verisi bir klasörde ya da başka yerde açılmış bir birimde duran ve durdurulmuş veritabanları da kapsanıyor.
- SQLite dosyaları, uygulama yazarken de bütün ve tutarlı kopyalanıyor.
- Döküm dosyasının biçimi adından değil içinden anlaşılıyor: düz SQL, sıkıştırılmış ve PostgreSQL özel biçimi yüklenebiliyor.
- Onaylanan değişiklikler (ayarlar, kullanıcılar, oturum kapatma, anahtarlar, dağıtım kayıtları) yanıt verilmeden önce diske yazılıyor; ani bir elektrik kesintisi onları geri alamıyor.
- Sunucunun crontab'ı panele taşınırken üstündeki değişkenler (PATH, MAILTO…) de geliyor.

### Düzeltilenler

- Kurulumda seçilen yedek saati kullanılmıyor, yedek hep 03:00'te alınıyordu. Yedek planını panelden hiç kaydetmediyseniz güncellemeden sonra yedek, kurulumda seçtiğiniz saatte alınır.
- Saklama kuralı, aynı depoya yazan başka bir sunucunun yedeklerini de siliyordu. Artık yalnızca bu sunucunun yedeklerini seyreltiyor.
- Sunucunun IP adresi değişince panel eskisini göstermeye devam ediyordu. DNS denetimi de yalnızca IPv6 kaydı yanlış olan alan adını doğru sayıyordu.

### İç

- Gerçek yedek testinde uygulamaların klasörleri kendi proje klasörlerinde; sürekli yazan test uygulamaları küçük bir makinenin diskini doldurmayacak hızda yazıyor.
- Uçtan uca testler: veritabanını başka sürüme geçirme ve eski verinin ayrı veritabanı olarak kalması, yedek sırasında durdurulacakların seçimi.

## [1.35.2] - 2026-12-21

### Eklenenler

- Telefonda ekran ölçüleri: menüdeki sürüm numarasına art arda beş kez dokununca tarayıcının bildirdiği yükseklikler, menünün ve karartmanın kenarları ve ekranın en altında ne çizildiği gösteriliyor. Yeniden beş dokunuş kapatır. iPhone'a kurulan panelde menünün altında kalan siyah şeridin ölçülmesi için.

## [1.35.1] - 2026-12-21

### Düzeltilenler

- iPhone'a kurulan panelde menü açılınca ekranın altında siyah bir şerit kalıyordu. Menü artık sayfanın kaydırma ayarına dokunmuyor; arkadaki sayfa yine dokunuşla kaymıyor.

## [1.35.0] - 2026-12-21

Bu sürüm, dağıtımlar ters gittiğinde çalışan uygulamayı korur.

### Eklenenler

- Dağıtımdan önce veritabanı yedeği: uygulamanın Dağıtım sekmesindeki anahtar açılınca, adımlar çalışmadan önce uygulamanın kullandığı panel veritabanları ve `shared/` içindeki SQLite dosyaları saklanıyor. Yedek alınamazsa dağıtım başlamadan duruyor.
- Panel, veritabanını değiştiren dağıtım adımlarını tanıyor. Geri alma penceresi, veritabanının o sürüme dönmeyeceğini ve dağıtımdan önce alınan yedeklerin yerini gösteriyor.
- Süren bir dağıtım durdurulabiliyor.
- Sağlık denetimi 404 ve 403'ü de sağlıklı sayan eski uygulamalar listede işaretli. Son dönen kod uygunsa aralık tek tıkla 200-399 oluyor.
- Docker yığını silerken "Durdurulamasa da sil" seçeneği.

### Değişenler

- Panel bir dağıtımın ortasında kapanırsa uygulamayı düzeltme işi bitene kadar unutulmuyor: ajan geç açılırsa bekleniyor, sonuç bildiriliyor. Yarıda kalan ilk dağıtım tamamlanıyor. Düzeltilemezse uygulamanın sayfasında uyarı çıkıyor.
- Örnek sayısı, küme kipi ve bellek sınırı `package.json`, çatı derlemesi ve tek süreçli ecosystem dosyasıyla başlayan uygulamalarda da uygulanıyor. Önceden yalnızca başlatma dosyası yazılmışsa uygulanıyordu.
- Bellek, alt süreçlerle birlikte ölçülüyor ve sınır buna göre işletiliyor; npm ile başlayan uygulamalarda sınır etkisizdi.
- Ecosystem dosyasındaki her sürecin günlüğü ayrı dosyada; canlı günlük satırın hangi süreçten geldiğini yazıyor.

### Düzeltilenler

- Geçişten önce başarısız olan bir dağıtım (örneğin derleme hatası) çalışan uygulamayı boş yere yeniden başlatıyor, durmuş olanı çalıştırıyordu.
- Başarısız ilk dağıtımdan sonra çalışmayan süreç sürekli yeniden başlıyordu; başarısız dağıtımların klasörleri de diskte kalıyordu.
- Durdurulamayan bir Docker yığını listeden siliniyor, kapsayıcıları sahipsiz çalışmaya devam ediyordu. Mağazadan kurulan uygulamalar için de geçerliydi.
- Yeni bir uygulamaya, sunucuda elle açılmış bir servisin kullandığı port verilebiliyordu.
- GitHub hesabıyla bağlı bir uygulamanın yalnızca dalı değiştirilince hesap bağlantısı kopuyordu.
- Bir uygulama silinince aynı kimlikli sitenin dağıtım geçmişi de siliniyordu.

### İç

- Yalnızca sürüm numarası değişince bütün testler koşmuyor (`scripts/affected-tests.mjs`).

## [1.34.1] - 2026-12-21

### Düzeltilenler

- Panel kendini güncelledikten sonra sistem günlüğüne her saniye "atc-update-…: Failed to open /run/systemd/transient/…" satırı düşüyordu. Panel, bir servisin durumunu okurken sistemin yazdığı bu satırı yeni bir değişiklik sanıp servisi yeniden okuyordu; artık yalnızca başlama, durma, çökme gibi durum değişikliklerine bakıyor.
- Güncelleme penceresinde güncelleme bitince "Kapat" ve "Yenile" düğmeleri ayrı satırlardaydı; artık yan yana.

## [1.34.0] - 2026-12-20

Bu sürüm, bir şey sessizce bozulduğunda haber verilmesini sağlar ve menüyü sadeleştirir.

### Eklenenler

- Bir uygulama ya da kapsayıcı kendiliğinden durunca ya da sürekli yeniden başlayınca bildirim geliyor. Bildirimler > Kurallar sayfasındaki "Çökmeler" anahtarıyla kapatılabilir; elle durdurma bildirilmez.
- "Kurulu sürümler" kartında "pm2'yi yenile…": güncelleme, uygulamalarınız kesilmesin diye pm2'yi eski sürümde bırakır; artık uygun bir zamanda tek tıkla etkin sürüme geçirebilirsiniz. Onayda kaç uygulamanın kesileceği yazar, sonunda hepsinin geri geldiği denetlenir.
- Dış gözetim: healthchecks.io ya da Better Stack gibi bir hizmetin adresini ekleyin, panel onu her dakika çağırsın. Sunucu tümüyle kapanırsa size o hizmet haber verir.
- Sessiz saatler: bu saatlerde kritik olmayan bildirimler bekletilir, süre bitince gönderilir.
- Yeni bildirimler: panel bir süre kapalı kaldı, sunucunun DNS'i yanıt vermiyor, yedek 48 saattir alınmadı ya da başlayamadı, sunucu yeniden başlatma bekliyor, zamanlanmış bir iş arka arkaya başarısız oldu, izleme geride kalıyor.
- Panel sayfası, bildirim gönderemeyen kanalları gösteriyor. Yedekler sayfası, bütün yedekler aynı sunucudaysa uyarıyor.
- İzleme, ölçülemeyen süreyi ayrı gösteriyor. Sunucu sayfasındaki ATC Server kartı izleme kuyruğunu ve son çalışması başarısız olan zamanlanmış işleri gösteriyor.

### Değişenler

- Terminal ve Dosyalar artık sayfa değil, hangi sayfadaysanız onun üstünde açılan pencereler: menünün üstündeki simgelerle açılıyor, kapatınca kaldığınız sayfada oluyorsunuz. Eski adresleri (yer imleri, telefondaki kısayol) pencereyi açar.
- Dosyalar da aynı pencerenin içinde düzenleniyor. Kaydetmeden kapatmak isterseniz soruluyor; önceden sayfadan ayrılınca değişiklikler sessizce kayboluyordu.
- Servisler ve Günlük, Sunucu sayfasında "Ayarlar"dan önce birer sekme oldu; Servisler sekmesinde Servisler, Süreçler ve Güncellemeler duruyor. `/services` adresi kalktı.
- Menü: en üstte panelin adı ve araç simgeleri; en altta kullanıcı adı ve sürüm, onun altında solda dil ve tema, sağda çıkış.
- Sunucunun kendi DNS'i yanıt vermediğinde izlenen siteler "çöktü" sayılmıyor, "ölçülemedi" sayılıyor; tek bir DNS uyarısı geliyor. Adı gerçekten silinmiş bir site yine bildiriliyor.
- Çözülmemiş uyarılar yalnızca ilk anda değil, aralıklarla yeniden gönderiliyor.
- Ajan ve servis uyarıları tek bir kaçırılmış yanıtla açılıp kapanmıyor.
- Bağlanamayan uzak disk giderek seyrek deneniyor (5 dakikadan bir saate kadar). Sunucu parolayı, anahtarı ya da sunucu kimliğini reddederse denemeler duruyor ve bu söyleniyor; önceden 30 saniyede bir sonsuza kadar deneniyordu.
- Servisler sekmesi `wg-quick@wg0` ve `postgresql@16-main` gibi örnek adlı servisleri de gösteriyor; çöktüklerinde bildirim geliyor.

### Düzeltilenler

- Pencereler ve kartlar yüklenirken boyut değiştirmiyor: görev geçmişi, dağıtım ve yedek günlükleri, çalışma ortamı, birim seçici, imaj araması, yığın düzenleme, DNS kayıtları, yedek listesi ve dosya listesi.
- Pencerede açılan dosya listesinde "Yenile", 10 saniyeye kadar eski listeyi gösterebiliyordu.
- Sunucunun DNS'i kısa süre yanıt vermediğinde bekleyen bildirimler "kalıcı hata" sayılıp hiç gönderilmiyor, tarayıcı bildirimi kayıtları da siliniyordu. Artık yeniden deneniyor; kayıt yalnızca tarayıcının hizmeti "yok" dediğinde siliniyor.
- Takılan bir gönderimin bağlantısı süre dolunca gerçekten kapanıyor; aynı bildirimin ikinci denemesi birincisi bitmeden başlamıyor.
- Otomatik güvenlik yamaları kapatılınca paket listesi de yenilenmiyor, panel hep "güncelleme yok" diyordu.
- Gece bakımında veritabanı günlüğünün küçültülmesi paneli bekletmiyor; başka bir okuma yüzünden yapılamazsa yeniden deneniyor ve üç gece üst üste yapılamazsa söyleniyor.
- Yarıda kalan bir Node indirmesi diskte artık bırakmıyor.
- Bir iş (yığın güncelleme, imaj çekme, veritabanı işi…) bitince açık sayfa kendiliğinden yenileniyor; önceden Docker gibi sayfalarda sonuç ancak sayfa yenilenince görünüyordu.
- Yedekten kurulmuş bir yığın, güncellendikten sonra da "güncelleme hazır" görünüyordu: kapsayıcı aynı imajı başka bir kimlikle çalıştırıyordu. Artık imajın içeriği karşılaştırılıyor.
- Terminal penceresi açılan her oturumla uzuyordu; açık oturumlar listesi artık sabit yükseklikte, kendi içinde kayıyor.
- Dosyalar penceresinde uzun bir klasörün altı kesiliyor ve kaydırılamıyordu; liste artık pencerenin içinde kayıyor.
- Panel, Sunucu ve Ayarlar sayfalarının başlığının altında da ne içerdiğini söyleyen bir satır var.
- Sürüm notlarındaki adres ve komutlar, işaretleriyle birlikte düz metin olarak görünmüyor; kod olarak gösteriliyor.
- iPhone'a kurulan panelde menü ya da pencere açılınca ekranın altında hâlâ siyah bir şerit kalabiliyordu: arkadaki karartma artık ekranın tamamını kaplıyor ve orada bulanıklaştırılmıyor.
- Yazı tipi sayfayla birlikte geliyor; ilk açılışta geç gelince tabloların satırları yerinden oynuyordu.

### İç

- Tarama, sayfa yüklenirken içeriğin kaymadığını da ölçüyor.
- `npm run test:affected`: bir değişiklikten sonra yalnızca onun etkileyebileceği testler koşar. Bütün testler her gönderimde GitHub Actions'ta koşmaya devam ediyor; artık aynı anda çalışan dokuz işe bölünmüş durumda (tarayıcı testleri dört parça, geri alma denemesi iki parça), yaklaşık 45 yerine 10 dakika.
- Erişilebilirlik ve düzen taraması tek dosyada (`e2e/sweep.e2e.ts`): her sayfa ve her sekme, 800–1440 piksel ve telefon, ayrıca İngilizce arayüz. Taramada olmayan bir sayfa testi düşürür.
- Ajanın günlük, kullanıcı ve Node sürümü işlemlerinin birim testleri.

## [1.33.2] - 2026-12-20

Bu sürüm, sunucunun dışında kalmaya yol açabilen durumları kapatır.

### Güvenlik

- Kullanıcı adını bilen biri, yanlış parola deneyerek yöneticiyi dışarıda tutamıyor: hesabın kilidi, o hesapla daha önce girilmiş adresleri engellemiyor. Adres başına kilit aynen duruyor.
- SSH portu değişince fail2ban yeni portu koruyor. Önceden eski portta kalıyordu; daha önce değiştirilmiş portlar da güncellemede düzelir.
- Güvenlik duvarını kapatıp açmak, yalnız belirli adreslere açık SSH kuralının yanına herkese açık bir kural eklemiyor.
- Denetim günlüğü terminal açmayı ve dosya ile veritabanı dökümü indirmeyi de yazıyor.

Güncelleyin.

### Eklenenler

- Sunucuda root yetkisi olan kişi panele girişi geri alabiliyor: `scripts/recover.mjs` ile yeni parola, iki adımlı girişi kapatma, kilit kaldırma, panel ve SSH'yi "Yalnız VPN"den çıkarma. Anlatımı: `docs/KURULUM.md`, 12. bölüm.

### Düzeltilenler

- SSH anahtarları sunucuda okunabiliyor: "Anahtar ekle" geçerli bir anahtarı da geri çeviriyor, sunucuda zaten duran anahtarlar listede görünmüyordu.
- Güvenlik duvarı kapalıyken yapılan VPN değişiklikleri artık duvarın sakladığı kurallara da işleniyor. Önceden kaldırılmış bir "Yalnız VPN" kuralı duvarda kalıyor, duvar yeniden açılınca SSH herkese kapanıyordu; duvar kapalıyken kurulan VPN de açılınca kopuyordu.
- Panel ya da SSH yalnız VPN'e açıkken son izinli cihazı silmek, kapatmak, yenilemek, VPN'i kapatmak ya da portunu değiştirmek reddediliyor; hangi kuralın önce kaldırılacağı söyleniyor.
- Elle eklenmiş bir kural SSH'yi herkese kapatıyorsa güvenlik duvarı açılmıyor ve silinecek kural gösteriliyor.
- Güvenlik sayfasının "SSH açık mı" hesabı kuralların sırasını, engelleri, `OpenSSH` gibi uygulama adlarını ve VPN'i sayıyor.
- SSH ayarı, kullanıcı silme, sudo yetkisini alma ve anahtar kaldırma aynı soruyu soruyor: bundan sonra SSH ile girebilen bir yönetici kalıyor mu? Kalmıyorsa işlem reddediliyor.
- Başka bir SSH ayar dosyası panelin ayarının önüne geçiyorsa "kaydedildi" denmiyor; hangi dosyadaki hangi satırın engellediği söyleniyor.
- İzleme geçmişinde ve kaynak kullanımı grafiklerinde dönem değiştirilince içerik silinip pencere küçülmüyor: yenisi gelene kadar eskisi yerinde kalıyor.
- Dosya indiren bağlantılardan sonra (denetim günlüğünde "CSV indir", Dosyalar sayfasında "İndir") yükleniyor çubuğu ekranda kalmıyor.
- "Kurulu sürümler" kartında pm2'nin kullandığı sürümün açıklaması karttan taşmıyor ve bir sorun olmadığını söylüyor.
- Terminal, panel sayfalarının açıldığı her adreste açılıyor. Önceden HTTPS'i dışarıda biten bir vekilin arkasında ya da IP ile girişte 403 verebiliyordu.

## [1.33.1] - 2026-12-20

Bu sürüm güvenlik açıklarını ve veri kaybına yol açabilen hataları kapatır. **Bütün sunucuları güncelleyin.** Güncellemeden sonra birden çok örnekle çalışan uygulamaları panelden bir kez yeniden başlatın.

### Güvenlik

- Barındırılan bir uygulamanın kendi hesabının dışına çıkmasına yol açabilen iki açık kapatıldı: uygulama klasörleri ile günlükleri, ve birden çok örnekle çalışma. Klasörler güncellemede kendiliğinden düzeltilir; çok örnekli uygulamalar ilk yeniden başlatmada ya da dağıtımda yeni düzene geçer.
- Dosyalar sayfasından açılan bir dosya panelin adresinde kod çalıştıramıyor.
- Compose dosyası denetimi, sunucuya erişim veren birkaç yazım biçimini daha yakalıyor.
- Sitelerin ve uygulamaların yayımlanan sürümünde, kendi klasörünün dışını gösteren bağlantılar reddediliyor.
- Caddy yapılandırma dosyası artık sunucudaki öteki hesaplarca okunamıyor.
- Yeni bir uygulama, sunucuda zaten var olan başka bir hesabı devralamıyor.

### Eklenenler

- Docker yedeğini geri yüklerken, yedekteki imaj kayıt defterinden silinmişse etiketindeki sürümle kurma seçeneği. Seçilmezse hiçbir şey değiştirilmeden durulur.

### Değişenler

- Docker: yalnızca panelden oluşturulan kapsayıcılar düzenlenebiliyor. Elle başlatılmış bir kapsayıcının formda görünmeyen ayarları düzenlemede kayboluyordu.
- Docker temizliği panelin veritabanı kapsayıcılarını ve içinde PostgreSQL verisi olan adsız birimleri silmiyor; neleri bıraktığını söylüyor.

### Düzeltilenler

- Panel kendini güncelleyemiyordu: "Bu sürüm imzalı değil ya da SHA-256 dosyası yok" hatası çıkıyordu. Özet dosyası artık indiriliyor; indirilemezse gerçek neden söyleniyor. **1.30.0–1.33.0 sürümlerindeki sunucularda bu güncellemeyi bir kez elle yapın:** kurulum komutunu yeniden çalıştırmak yeterli, veriler ve ayarlar korunur.
- Sunucu yeniden başladıktan sonra güncelleme penceresinde kalan "Son güncellemenin durumu okunamadı" uyarısı artık çıkmıyor.
- iPhone'a kurulan panelde menü ya da pencere açılınca ekranın altında siyah bir şerit kalıyordu.
- Telefonda üst çubuktaki dikey ayraç ortalandı.
- PostgreSQL 17 ve öncesinde, kapsayıcı yeniden oluşturulunca (port, parola ya da imaj değişikliği) veritabanı boş açılabiliyordu. Veri artık bulunup veritabanının kendi birimi olarak kullanılıyor; başka bir ana sürümle açma reddediliyor.
- Kapsayıcı ya da veritabanı ayarı değişirken yenisi oluşturulamazsa veya açılır açılmaz kapanırsa önceki geri geliyor. Önceden eskisi silinmiş oluyordu. Panel bu sırada kapanırsa iş açılışta tamamlanıyor.
- Docker yedekleri geri yüklenirken özetiyle saklanan imajlar indirilemiyordu; artık iniyor ve çalışan hiçbir şey durdurulmadan önce indiriliyor.
- Ortam değişkenlerinde çok satırlı, tırnaklı ve ters bölü içeren değerler bozulmadan saklanıyor; okunamayan satırlar söyleniyor.
- Uzun adlı iki uygulama aynı kimliği alamıyor.

## [1.33.0] - 2026-12-20

### Güvenlik

- SSH'yi yalnız VPN'e açan kural artık sshd'nin dinlediği bütün portları koruyor. Önceden yalnızca tek bir port korunuyor, öteki portlar herkese açık kalıyordu.
- SSH portu okunamazsa VPN kuralı uygulanmıyor ve neden olduğu söyleniyor. Önceden portun 22 olduğu varsayılıyordu; SSH başka bir porttaysa sayfa "yalnız VPN" derken port açık kalabiliyordu.
- SSH portu panelden değiştirilince VPN koruması da yeni porta taşınıyor. Önceden koruma eski portta kalıyordu.

Güncelleyin.

### Eklenenler

- Yeni ayarlar; varsayılanlar önceki sabit değerlerle aynı:
  - Bildirimler › Kurallar: uygulama diski için uyarı (%80) ve kritik (%95) eşikleri, uygulama belleği uyarısı (%85).
  - Ayarlar › Bakım: uygulama ve site başına saklanan sürüm sayısı (5), izleme geçmişinin süresi (30 gün), gece bakımının (04:45) ve güncelleme denetiminin (04:23) saati.
  - Ayarlar › Güvenlik: kullanıcı başına açık oturum sınırı (5).
- İzleme geçmişi 30 günden uzun tutulursa geçmiş penceresinde 90 gün ve 1 yıl da seçilebiliyor.
- Güvenlik sayfası SSH'nin dinlediği bütün portları gösteriyor; portlar okunamazsa bunu ve nedenini gösterecek komutu söylüyor.
- Bulunamayan ya da açılamayan sayfalar artık panelin dilinde ve temasında bir hata sayfası gösteriyor; gezinme menüsü yerinde kalıyor.

### Değişenler

- `npm run doctor` ve panel güncellemesinin çıktısı, kurulum gibi Türkçe.
- Telefona kurulan panelin kısa adı uygulama adından geliyor; uzun adlarda "ATC" yazmıyor.

### Düzeltilenler

- Güvenlik duvarı açılırken ve fail2ban ayarlanırken SSH'nin bütün portları hesaba katılıyor; `ListenAddress` ile verilen portlar da okunuyor.
- SSH anahtarı penceresindeki bağlantı komutu sunucunun gerçek SSH portunu yazıyor; önce hep varsayılan port yazılıyordu.
- Siteler sayfasındaki sertifika uyarısı, bildirim kuralındaki gün sayısını kullanıyor; önce hep 7 gündü.
- Yeni zamanlanmış görevin ve crontab'dan alınan görevin klasörü, kullanıcının sunucudaki gerçek ev klasörü; önce `/home/<ad>` varsayılıyordu.
- Docker'ın veri klasörü başka bir yere taşınmışsa kapsayıcı bağlantıları disk listesinde ve disk uyarılarında görünmüyor.
- Açık oturumlar listesi karta sığıyor: telefonda cihaz adı tarihin üstüne binmiyor, bilgisayarda son etkinlik ve oturumu kapatma düğmesi kaydırmadan görünüyor. IP adresi ve son etkinlik artık cihazın altında.
- İzleme geçmişinde hızla başka bir süreye ya da izlemeye geçince eski isteğin grafiği yenisinin üstüne yazılmıyor.
- Kanal deneme bildirimi seçilen bildirim dilinde gidiyor; önce hep İngilizceydi.
- İzleme listesindeki hata nedeni ve bildirim kanalının son hatası panelin dilinde. Karşı sunucudan ya da sistemden gelen ham hata metni olduğu gibi kalıyor.
- Mağaza şablonundaki alan hataları, Docker birimi oluşturma hatası ve kurulan uygulamanın açıklaması panelin dilinde.

## [1.32.0] - 2026-12-20

### Güvenlik

- VPN erişim kuralları artık doğrudan portlarda da cihaz bazlı:
  - Port, SSH, uygulama ve Docker portu kuralları yalnızca kuralda seçilen cihazların VPN adreslerine açılıyor. Önceden, kural belirli cihazlar için yazılmış olsa da VPN'e bağlı her cihaz bu portlara erişebiliyordu; cihaz kısıtı yalnızca Caddy üzerinden açılan sitelerde ve panelde uygulanıyordu.
  - Aynı portu birden fazla kural koruyorsa, bu kuralların seçtiği cihazların hepsi girebiliyor. Kapalı bir cihaz ve VPN kapalıyken hiçbir cihaz giremiyor; port yine kapalı kalıyor.
- Docker portlarının VPN koruması IPv4 ile IPv6'da aynı:
  - Docker IPv6 trafiğini de süzüyorsa koruma IPv6 zincirine de yazılıyor.
  - Docker'ın kendi vekil süreci (docker-proxy) üzerinden, özellikle IPv6'da gelen bağlantılar da sunucunun güvenlik duvarında kapatılıyor.
  - Önceden yalnızca IPv4 korunuyordu.
- Docker port korumaları tek bir işlemle değişiyor (`iptables-restore`): eski kurallar çıkarılıp yenileri tek seferde yazılıyor. Ara bir anda port açık kalmıyor, yarıda kesilen bir değişiklik de eski kuralları yerinde bırakıyor. Güvenlik duvarındaki (ufw) VPN kuralları da artık önce yeni kural eklenip sonra eskisi silinerek değişiyor.
- Korunması gereken bir Docker portu varken Docker'ın `DOCKER-USER` zinciri yoksa VPN uygulaması artık açıkça hata veriyor; önceden hata vermeden "uygulandı" diyordu. Güvenlik duvarı kapalıyken korunacak herhangi bir port varsa uygulama baştan reddediliyor.
- VPN uygulanırken Docker kapsayıcı listesi alınamazsa uygulama duruyor ve sunucudaki korumalar olduğu gibi kalıyor. Önceden boş liste kullanılıyor ve Docker portlarının korumaları kaldırılabiliyordu.
- Compose servisine bağlı kapsayıcı sitelerinin portları artık VPN korumasına giriyor. Önceden kapsayıcı adıyla eşleşmediği için hiç korunmuyordu.
- Durmuş bir kapsayıcının portları da korunuyor: kapsayıcının ayarlarındaki port bağlantıları okunuyor. Önceden durmuş kapsayıcının portu listede görünmediği için koruması düşüyor, kapsayıcı başlayınca port herkese açılıyordu.
- Docker başladığında ya da yeniden başlatıldığında VPN port korumaları kendiliğinden yeniden kuruluyor. Önceden sunucu açılırken Docker ajandan sonra başlarsa korumalar bir sonraki VPN değişikliğine kadar hiç kurulmuyordu.
- Mağazada kendi yazdığınız ya da kaynaktan eklediğiniz şablonlar için kurulum ve güncelleme penceresinde güvenlik incelemesi gösteriliyor: root olarak çalışan ya da kullanıcısı belirtilmemiş konteynerler, Docker soketi, sunucudaki klasörlerin bağlanması, sunucunun ağı/süreçleri/IPC alanı, ayrıcalıklı konteyner, ek yetkiler (`cap_add`), aygıtlar ve güvenlik seçenekleri. Panelin zaten çalıştırmadığı ayarlar "Reddedilir", izin verilen ama bilinmesi gereken ayarlar "Dikkat" etiketiyle listeleniyor.
- Panel, ziyaretçi adresini bildiren başlığa (`X-Forwarded-For`) yalnızca istek Caddy'den geldiğinde güveniyor: Caddy her isteğe yalnızca panelin bildiği bir belirteç ekliyor. Önceden sunucudaki herhangi bir süreç panele doğrudan bağlanıp başka bir adres uydurabiliyordu.
- Girişte aynı anda en çok iki parola doğrulaması çalışıyor, gerisi kısa bir sırada bekliyor; sıra doluysa "birkaç saniye sonra yeniden deneyin" deniyor ve bu yanlış parola sayılmıyor. Önceden çok sayıda eşzamanlı deneme sunucu belleğini doldurabiliyordu.
- E-posta kanalı her portta STARTTLS ister; port 25'te de artık şifresiz gönderilmez. Sunucu STARTTLS sunmazsa e-posta gönderilmez ve kanal hata gösterir. Sunucu sertifikası her zaman doğrulanır, en az TLS 1.2 kullanılır.
- Kullanıcı adı olmayan bir iç ağ aktarıcısı için kanal ayarlarına **Şifresiz göndermeye izin ver** seçeneği eklendi (varsayılan kapalı). Kullanıcı adı girilmiş bir kanalda bu seçenek kaydedilemez; giriş bilgileri hiçbir zaman düz metin gitmez. STARTTLS sunmayan bir port 25 aktarıcısı kullanıyorsanız bu seçeneği açın.
- İlk kurulum artık çalıştırılmadan önce doğrulanabiliyor. Her sürüm, `install.sh`'i SHA-256 özeti (`install.sh.sha256sum`) ve yayıncı imzasıyla (`install.sh.sig`) birlikte yayınlıyor; yayın iş akışı ikisini de üretip doğruluyor. README ve `docs/KURULUM.md`, betiği indirip özetini ve imzasını denetledikten sonra çalıştırmayı adım adım anlatıyor; yayıncı anahtarlarının listesi de orada. Anahtar değişimi bu listeyi de güncelliyor. Önceden `curl … | bash` ile gelen betik hiçbir şeyle karşılaştırılamıyordu.
- Panelin güncelleme denetimi, bir sürümdeki ilk `.sha256` dosyasını değil, paketin kendi `<paket>.sha256` dosyasını okuyor. Eski paneller ilk `.sha256` dosyasını okuduğu için `install.sh`'in özeti bilerek başka bir uzantıyla (`.sha256sum`) yayınlanıyor.
- CI ve yayın iş akışlarındaki her GitHub Action artık sürüm etiketine (`@v4`) değil, tam bir commit SHA'sına sabitlendi; yanında sürümü yorum olarak yazıyor. Bir etiketin başka koda taşınması, imza anahtarını tutan iş akışına kod sokamıyor. Sabitlenmemiş bir `uses:` satırını bir test yakalıyor.

Güncelleyin.

### Eklenenler

- Veritabanı yedeği yeni bir veritabanına geri yüklenebiliyor (Yedekler sekmesi, satır menüsü): aynı motor ve sürümle yeni bir veritabanı kurulup yedek oraya yükleniyor, yedeğin alındığı veritabanına dokunulmuyor.
- Docker yedeklerinin (volume, yığın, konteyner) anlık görüntü menüsünde "Geri yükle…" var: verinin birlikte alındığı tam yedek açılıyor, geri yükleme onun Docker sekmesinden başlatılıyor.
- API anahtarları için 1 ve 7 günlük geçerlilik süreleri eklendi.
- `scripts/soak.mjs` artık veritabanı ve WAL boyutunu, sorgu süresini ve panel ile ajanın olay döngüsü gecikmesini de kaydediyor ve sınır aşılınca başarısız oluyor.

### Değişenler

- Uygulama sağlık denetimi artık ayarlanabilir durum kodları kullanıyor:
  - Yeni uygulamalarda varsayılan 200–399; 404 ya da 403 dönen bir sürüm artık sağlıklı sayılmıyor ve geri alınıyor.
  - Uygulama ayarlarında "Sağlıklı sayılan durum kodları" alanıyla değiştirilebiliyor (örnek: `200-399, 401`).
  - Var olan uygulamalar önceki davranışla (200–499) devam ediyor; çalışan bir uygulama güncellemeden sonra birden geri alınmasın diye.
- Geri alınan sürüm de aynı denetimden geçiyor: önceki sürüm başlamazsa ya da sağlıklı cevap vermezse dağıtım "başarısız" bitiyor ve hata her iki sürümün sorununu yazıyor. Önceden geri alma sonucu denetlenmeden "geri alındı" deniyordu.
- Dağıtım sırasında panel ya da sunucu kapanırsa açılışta yarım kalan iş toparlanıyor: canlı sürüm kayıtlı sürümden farklıysa kayıtlı sürüme geri dönülüyor, yarım kalan sürüm klasörü siliniyor. Veritabanı geçişlerinin (migration) geri alınmadığı belgede açıkça yazıyor (`docs/uygulamalar.md`).
- Push ile gelen dağıtımlar artık kalıcı sırada iş bitene kadar tutuluyor: iş sürerken panel kapanırsa açılışta yeniden çalışıyor; iş sürerken gelen yeni push kaybolmuyor, iş bitince bir kez daha çalışıyor.
- Zamanlanmış görevi "Şimdi çalıştır" ile başlatınca kısa süren görevin sonucu hemen geçmişte görünüyor ve bildirim başarılı mı başarısız mı bittiğini söylüyor. Önceden "çalıştırıldı" deniyor ama sonuç bir dakikaya kadar geçmişe düşmüyordu.
- Zamanlanmış görevlerde uygulamalardan bağımsız, yetkisiz bir görev kullanıcısı (`atc-task`) sunuluyor ve ilk seçildiğinde oluşturuluyor. Önceden giriş kabuğu olan bir kullanıcı ya da uygulama yoksa tek seçenek root'tu.
- Veritabanının Bağlantı sekmesinde "Bağlantıyı sına" düğmesi var: uygulamaların kullandığı kullanıcı ve parolayla giriş deneniyor, sunucu portu varsa açık olduğu da denetleniyor.
- Docker işlemleri için kaynak kilidi genişledi:
  - Aynı imajı silme ve çekme, aynı volume'u ya da ağı değiştirme işlemleri aynı anda çalışamıyor. İkincisi "başka bir işlem sürüyor" diye hemen reddediliyor.
  - Bir imaj kimliğiyle ve bütün etiketleriyle tek kaynak sayılıyor.
  - Kapsayıcı oluşturulurken kullandığı imaj, volume ve ağlar silinemiyor.
  - Budama (prune) her Docker işleminden ayrı, tek başına çalışıyor.
- Kapsayıcının adı ya da kimliği çözülemediğinde de çakışma yakalanıyor:
  - Docker'ın bilmediği bir ad, o adla süren bir oluşturmayla çakışıyor.
  - Docker cevap vermediği için çözülemeyen bir ad başka bir işlemle aynı anda çalışmıyor.
- Yarıda kalan Docker işlemleri tutarsız durum bırakmıyor:
  - Ağ ayarı değiştirilirken yeni ağ oluşturulamazsa eski ağ aynı ayarlarla (alt ağı dahil) geri geliyor. Önceden ağ kayboluyordu.
  - Başlatılamayan yeni bir kapsayıcı durmuş hâlde bırakılmıyor ve aynı oluşturma yeniden denenebiliyor.
  - Başarısız bir Compose işleminden sonra her servisin hangi durumda kaldığı günlüğe ve hata ayrıntısına yazılıyor.
- Çok büyük klasörler (20.000'den fazla öğe) artık bütün adlar belleğe alınmadan, sayfa sayfa okunuyor. Bu klasörlerde liste sıralanmadan, diskte durdukları sırayla gösteriliyor ve sayfada bunu söyleyen bir not çıkıyor; 500.000 dosyalık bir klasörde sayfa yarım saniyenin altında açılıyor.
- Sunucu o an çok meşgulken (aynı anda çok fazla okuma ya da dolu bir iş sırası) sayfa artık "Internal Error" yerine "birkaç saniye sonra yeniden deneyin" diyor; API aynı durumda 503 ve `Retry-After` döndürüyor. Dosyalar sayfası bu durumda yanlışlıkla "ajan çalışmıyor" demiyor.
- Terminal, yavaş bir bağlantıda çok çıktı üreten bir komutta (ör. büyük bir dosyayı `cat` etmek) artık sunucu belleğini doldurmuyor: tarayıcı yetişemediğinde komut bekletiliyor, yetişince devam ediyor. Bir dakika boyunca hiç okumayan bağlantı kapanıyor; kabuk açık kalıyor ve yeniden bağlanınca son çıktı geliyor.
- Yedeklerin üç sonucu var: başarılı, eksik ve başarısız. Bazı parçaları (dosyalar, bir veritabanı, bir Docker yığını) alınamayan yedek artık başarılı görünmüyor; Yedekler sayfasında "Eksik" etiketiyle, alınamayan parçalarla birlikte listeleniyor, ana sayfada uyarı çıkıyor ve bildirim buna göre gidiyor. Önceden en az bir parça kaydedildiyse yedek başarılı sayılıyordu.
- Docker okunamadığında (servis kapalı, cevap vermiyor) Docker parçası artık sessizce atlanmıyor: alınamayan parça olarak sayılıyor ve yedek eksik bitiyor. Bu durumda geri yükleme için saklanan Docker listesi de silinmiyor.
- Bir veritabanının dökümü alınamadığında yedeğe konan canlı dosya kopyası artık tutarlı bir yedek gibi gösterilmiyor: kopya "Tutarsız olabilir" etiketiyle saklanıyor, döküm alınamayan parça olarak sayılıyor ve yedek eksik bitiyor. Bu kopyadan geri yüklerken işlem kaydı uyarı yazıyor.
- Eksik ya da başarısız biten yedekten sonra saklama kuralı (eski anlık görüntülerin silinmesi) çalışmıyor; böylece eksik bir yedek, eski tam yedekleri silemiyor.
- Dosyalar, veritabanları ve Docker birimleri sırayla, farklı anlarda alınıyor. Her parçanın zamanı kaydediliyor; Yedekler sayfasındaki satır, parçaların hangi aralıkta alındığını gösteriyor. Sınırlar `docs/yedekleme.md`'de anlatılıyor.
- Mağaza uygulamasının güncellemesi başarısız olursa uygulama kendiliğinden eski hâline dönüyor: önceki compose dosyası ve ayarları, önceki imajlarla (etiketle değil, özetiyle: `imaj@sha256:…`) geri yazılıyor ve uygulama yeniden başlatılıyor. İş kaydı güncellemenin neden başarısız olduğunu ve geri dönüşün başarılı olup olmadığını yazıyor. Önceden yeni dosya ve yarım çekilmiş imajlar yerinde kalıyordu.
- Mağaza uygulamalarının kurulu sürümünün imaj özetleri servis başına saklanıyor. Docker yedekleri de her yığının ve konteynerin çalıştırdığı imajların özetini tutuyor; geri yükleme, etiketler o günden beri başka bir sürümü gösterse bile yedekteki imajlarla kuruyor. Özet artık kayıt defterinde yoksa etiketle kuruluyor ve iş kaydı bunu yazıyor.
- Mağaza güncellemesinden önceki yedek eksik bittiyse (bir parçası alınamadıysa) güncelleme başlamıyor ve hiçbir şey değişmiyor.
- `npm run restore`: geri yükleme kaydı ve önceki hâlin kopyası, güvenilmeden önce diske yazılıyor (dosya ve klasörü `fsync`); kaydın silinmesi de diske işleniyor. Elektrik kesintisinden sonra içi boş bir kayıt kalmıyor, başarılı bir geri yükleme de kendiliğinden geri alınmıyor.
- `npm run restore`: veritabanı kopyalanmadan önce WAL aktarımının (`wal_checkpoint(TRUNCATE)`) gerçekten bittiği denetleniyor; veritabanını hâlâ kullanan bir süreç varsa birkaç kez yeniden deneniyor, olmazsa hiçbir şey değişmeden açık bir hatayla duruluyor. Önceden sonucu okunmuyordu ve kopya son yazılanları kaçırabiliyordu.
- Panel kayıtlarının geri yüklenmesi (VPN, DNS sağlayıcısı, zamanlanmış görevler, uptime denetimleri, ayarlar): kayıtlar yazıldıktan sonra sunucu yeni hâli uygulayamazsa (WireGuard, Caddy ya da systemd reddederse) kayıtlar eski hâline dönüyor ve eski yapılandırma yeniden uygulanıyor. Önceden veritabanı değişmiş, sunucu eski hâlde kalıyordu.
- Uptime denetimleri, zamanlanmış görevler ve bildirim kanalları geri yüklenirken aynı kayıt bu sunucuda varsa artık silinip yeniden oluşturulmuyor, yerinde güncelleniyor: denetimin ölçüm geçmişi, görevin çalışma geçmişi ve kanalın gönderim geçmişi korunuyor. Geri yükleme penceresi bunu söylüyor.
- VPN cihazlarının son bağlantısı ve toplam trafiği veritabanında saklanıyor; sunucu ya da WireGuard yeniden başlayınca sıfırlanmıyor.
- Ölçüm özetleme uzun bir aradan sonra bütün satırları belleğe almıyor, parça parça çalışıyor.
- Bildirim kanalları artık birbirini beklemiyor: aynı anda en fazla 4 gönderim yapılır, tek bir gönderim en fazla 90 saniye sürer. Takılan bir e-posta sunucusu ya da webhook sonraki turlarda diğer kanalları durdurmaz. Bir kanalın kendi bildirimleri yine sırayla gider.
- Webhook'taki `X-ATC-Delivery` kimliği aynı teslimin her denemesinde aynı kalıyor ve yeniden deneme aynı bildirimleri gönderiyor; alıcı tekrarları bu kimlikle ayıklayabilir. E-postalar da aynı kimliği `Message-ID` ve `X-ATC-Delivery` olarak taşır. Teslimin en az bir kez olduğu kanal penceresinde yazıyor; ayrıntılar `docs/bildirimler.md` belgesinde.
- Birden fazla imza anahtarı değişimini kaçırmış bir sunucu artık panelden doğrudan en son sürüme güncellenebiliyor. Güncelleme, sunucunun güvendiği anahtarla imzalanmış en yeni ara sürümü kuruyor; o sürüm sonraki anahtarı tanıdığı için bir sonraki adıma geçiyor. Her adım tam bir güncelleme gibi doğrulanıyor; yarıda kalan yürüyüş, **Güncellemeyi başlat** düğmesiyle ulaştığı sürümden sürüyor. Önceden bu adımları yönetici elle yapmak zorundaydı. Ayrıntılar `docs/surum-imzasi.md`'de.

### Düzeltilenler

- Kurulum, GitHub'ın girişsiz istek sınırı dolduğunda sürümü indirirken 403 ile yarıda kalabiliyordu. Herkese açık depoda dosyalar artık bu sınıra girmeyen adresten iniyor.
- Yeni kurulum betiği, `--release` ile seçilen eski bir sürümü (1.31.0 ve öncesi) kuramadan duruyordu.
- Türkçe panelde bildirim geçmişi olayları İngilizce gösteriyordu. Olaylar artık okuyanın dilinde görünüyor; e-posta, push ve diğer kanallara giden metnin dili Bildirimler > Kurallar'daki "Bildirim dili" ile seçiliyor (varsayılan Türkçe). Bu sürümden önceki olaylar yazıldıkları dilde kalır.
- Ürün adı hiçbir yerde sabit yazılı değil; Ayarlar > Genel'deki uygulama adı kullanılıyor: Sunucu sayfasındaki panel kartı, Bağımlılıklar'daki panel ve ajan adları, mağazanın yerleşik şablon kaynağı, webhook örneği, API belgesinin başlığı ve başlıksız gelen bildirimler. Önceden bu yerlerde "ATC Server" yazıyordu.
- Dosya pencerelerinde (disk, sürüm, uygulama dosyaları) liste gelene kadar kısa süre "Bu klasör boş" görünüyordu; artık "Yükleniyor" görünüyor.
- İşlemci modeli bazı ARM sunucularda (ör. sanal makinelerde) "bilinmiyor" görünüyordu; artık `/proc/cpuinfo` içindeki üretici ve çekirdek bilgisinden okunuyor.
- Dosya yöneticisinde yeni oluşturulan bir dosyanın zamanı kısa süre "gelecekte" görünebiliyordu: göreli zaman artık tarayıcı saatine değil sunucu saatine göre hesaplanıyor ve hiçbir zaman ileri tarih göstermiyor.
- Aynı klasöre sembolik bağlantı ya da çift eğik çizgi (`//`) üzerinden ulaşan iki dosya işlemi (ör. bir klasörü silerken bağlantısı üzerinden taşımak) artık aynı anda başlamıyor; ikincisi "başka bir işlem sürüyor" diye reddediliyor.
- Aynı terminal penceresinden art arda gelen iki "aç" isteği artık iki kabuk açmıyor.
- Terminal ile ajan arasındaki bağlantı, cevap gelmeyen isteklerde sonsuza kadar beklemiyor ve aşırı büyük mesajlarda kapanıyor.
- Canlı akışlar (SSE), okumayan bir tarayıcıya keepalive satırları eklemeye devam etmiyor; uzun süre hiç okumayan bağlantı kapanıyor ve tarayıcı yeniden bağlanıyor.
- Uptime izlemesi düzenlenirken adres boş bırakılınca "geçersiz adres" hatası çıkıyordu; boş adres artık eklemedeki gibi hedefin kendi adresi demek.
- Yığın oluşturma denetim kaydı servis sayısı yerine dosyanın uzunluğunu yazıyordu.
- Hiç dağıtılmamış bir uygulamada "son dağıtım arşivden" yazıyordu.
- Arka plan servisinin (pm2) hâlâ kullandığı eski panel sürümü elle silinemiyor ve sürüm listesinde işaretli; otomatik temizlik onu zaten koruyordu.
- Çok sayıda çalışma süresi denetimi varken yanıt vermeyen hedefler turu uzatıyordu: 500 hedefin hepsi yanıt vermezse dakikalık bir denetim yaklaşık 14 dakikada bir çalışıyordu. Denetim havuzu artık kuyrukla birlikte 6'dan 24'e kadar büyüyor.
- Güncelleme ortasındaki bir elektrik kesintisi ya da çökme sunucuyu yarım bir sürümde bırakabiliyordu: geri dönüş yalnızca çalışan betiğe bağlıydı ve betik kesilince hiç çalışmıyordu. Artık geçişten önce diske eşitlenmiş bir güncelleme kaydı yazılıyor (önceki sürüm, yeni sürüm, yapılandırma ve Caddy ayarının kopyası, veritabanı kopyasının yeri; `/var/lib/atc-server/.update`). Açılışta `atc-update-recover` servisi, panel, ajan ve Caddy başlamadan önce yarım kalan güncellemeyi bitiriyor ya da önceki sürüme geri döndürüyor. Etkin sürüm bağlantısı da tek adımda değişiyor; kesinti artık "etkin sürüm yok" durumu bırakamıyor.

## [1.31.0] - 2026-12-20

### Güvenlik

- Sürüm imzası için anahtar geçişi:
  - Sunucular artık iki anahtara güveniyor: sürümleri imzalayan etkin anahtar ve yedek anahtar. İkisinin de özel yarısı yalnızca GitHub'da duruyor.
  - Etkin anahtar kaybolur ya da değişmesi gerekirse `scripts/release-key.mjs --rotate` yedeği etkin yapıyor, yeni bir yedek ekliyor ve eski anahtarı listeden çıkarıyor.
  - Sunucular, güncellemeyle yeni listeyi alırken hiçbir sürümü reddetmiyor; değişimden sonraki sürüm, zaten güvendikleri anahtarla imzalanıyor.
  - Ayrıntılar `docs/surum-imzasi.md`'de.
- Yayın iş akışı artık yalnızca `main` dalındaki ve CI çalışmasının tüm adımlarından geçmiş bir commit'i imzalayıp yayınlıyor. Testleri başarısız olan ya da `main`'de olmayan bir commit'e konan etiket yayınlanmıyor.

### Değişenler

- Komut satırından kurulum ve güncelleme, geçişten sonraki her hatada geri dönüyor: systemd birimleri, yapılandırma, servislerin yeniden başlatılması, Caddy ve sağlık denetimi. Önceki sürümün birimleri, Caddy ayarı ve `/etc/atc-server` içeriği geri konuyor; yeni sürüm şemayı değiştirdiyse veritabanı da güncelleme öncesine dönüyor. Önceden bu ara adımlardan birinde hata olursa betik geri dönmeden duruyordu.
- Kurulum artık eski sürümleri ancak yeni sürüm sağlıklı açıldıktan sonra temizliyor; o anda kullanılan ve geri dönülecek sürüm hiç silinmiyor. Önceden budama geçişten hemen sonra yapılıyordu: başarısız kurulumlar biriktiğinde geri dönülecek sürümün klasörü silinebiliyor ve kurulum yarım kalmış yeni sürümde takılıyordu.
- Kurulum ve güncellemenin sağlık denetimi artık panel ve veritabanının yanında şunlara da bakıyor: root ajanı yeni sürümle cevap veriyor mu, temel bir yönetim işlemini yapabiliyor mu ve Caddy çalışıyor mu. Bu ayrıntılı denetim (`/api/health?deep=1`) yalnızca sunucunun kendisinden istenebiliyor.
- Kurulum, güncelleme (panelden ya da komut satırından) ve `npm run restore` ortak bir sistem kilidi kullanıyor. Biri sürerken başlatılan ikincisi hemen duruyor; iki işlem aynı anda etkin sürümü ya da veritabanını değiştiremiyor.
- `npm run restore`:
  - Geri yükleme kaydı yazılamazsa (disk dolu) panel eski hâliyle yeniden açılıyor; önceden kapalı kalıyordu.
  - Geri alma sonrasında panel sağlıklı açılmazsa yarım kalan geri yükleme kaydı silinmiyor. `npm run restore -- --undo` yeniden denenebiliyor, `npm run doctor` durumu göstermeye devam ediyor.
- VPN:
  - Aynı erişim kuralı, cihaz ya da ayar iki kez art arda değiştirildiğinde, başarısız olan eski işlemin geri alması daha yeni değişikliği artık ezmiyor. Geri alma, yalnızca kendi yazdığı değer hâlâ yerindeyse çalışıyor.
  - İlk VPN kurulumu yarıda kalırsa sunucuda oluşmuş WireGuard yapılandırması, DNS birimi ve güvenlik duvarı kuralları da temizleniyor. Panel çökmüşse bu temizlik bir sonraki açılışta yapılıyor.
- Alan adı çözümlemesi (uptime denetimleri, bildirimler):
  - Aynı anda en fazla 2 çözümleme çalışıyor; aynı ad için süren tek çözümleme paylaşılıyor.
  - En fazla 64 ad bekleyebiliyor. Çözümleme bir iş parçacığında sürüyor ve iptal edilemiyor; bu sınırlar sayesinde cevap vermeyen DNS sunucuları sürecin iş parçacıklarını tüketemiyor.
  - Artık kimsenin beklemediği bir çözümleme hiç başlatılmıyor.

## [1.30.0] - 2026-12-20

### Güvenlik

- Sürüm paketleri artık yayıncı imzalı. Paketi GitHub Actions oluşturuyor ve imzalıyor; imza anahtarı yalnızca GitHub'da gizli değer olarak duruyor. Kurulum betiği ve panelin kendi güncellemesi, paketi hem SHA-256 hem imzayla doğruluyor. İkisinden biri yoksa ya da tutmazsa paket kurulmuyor. Doğrulama OpenSSH'nin `ssh-keygen` aracıyla yapılıyor; yeni bağımlılık yok. 1.29.0 ve öncesi imzasız olduğundan bu sürümler artık `install.sh --release` ile kurulamıyor.

### Değişenler

- Komut satırından kurulum ve güncelleme (`install.sh`, `npm run update`) artık yeni sürümü etkin yapmadan önce deniyor. Yeni sürüm, veritabanının bir kopyasıyla ayrı bir portta açılıyor; sağlık denetimine ve giriş sayfasına cevap vermezse etkin sürüm hiç değişmiyor. Geçişten sonra panel sağlıklı açılmazsa önceki sürüme otomatik dönülüyor; yeni sürüm veritabanı şemasını değiştirdiyse veritabanı da güncelleme öncesine dönüyor. Sağlık denetimi başarısız olursa kurulum hatayla bitiyor.
- `npm run restore` artık mevcut veritabanını silmiyor:
  - Eski veritabanı ve ayarlar önce kenara kopyalanıyor; son 3 kopya saklanıyor.
  - Her dosya yanına yazılıp atomik olarak yerine taşınıyor.
  - Disk dolması, servis açılmaması ya da bozuk ayar gibi bir hatada eski hâl kendiliğinden geri konuyor.
  - Elektrik kesintisinde `npm run restore -- --undo` yarım kalan işlemi geri alıyor; `npm run doctor` bu durumu gösteriyor.
- Zamanlanmış yedek ve yedek doğrulama, iş sıraya alındığında değil gerçekten bittiğinde başarılı sayılıyor. Başarısız olan ya da başlayamayan çalıştırma (örneğin elle başlatılmış bir yedek sürerken) zamanlayıcı kaydına başarısız olarak yazılıyor.
- Çalışırken ayarları değiştirilen zamanlanmış görev artık "çalışıyor" durumunda takılı kalmıyor ve sonraki çalıştırmaları atlanmıyor.
- Yarıda kalan zamanlanmış görevler, kurtarılmadan önce panel yeniden kapanırsa da kaybolmuyor; bir sonraki açılışta yeniden ele alınıyor.
- VPN:
  - Erişim kuralı ya da cihaz değişikliği güvenlik duvarına uygulanamazsa veya iş durdurulursa, panel tam olarak o değişikliği geri alıyor. Aynı anda yapılmış başka bir değişiklik etkilenmiyor.
  - Ardından önceki durum sunucuya (WireGuard, güvenlik duvarı, Caddy) yeniden uygulanıyor. Böylece panelde görünen erişim politikasıyla sunucudaki politika her zaman aynı kalıyor.
- Ajanın Docker kilidi:
  - Bir kapsayıcı adıyla, kısa kimliğiyle ya da tam kimliğiyle çağrılsa da tek kaynak sayılıyor.
  - Bir Compose yığını işlemi sürerken yığındaki kapsayıcılara, kapsayıcı işlemi sürerken de yığına komut gönderilemiyor.
  - Aynı yığındaki farklı kapsayıcılar ise aynı anda yönetilebiliyor.
- Ağır iş sırasında, sıraya girmeden önce iptal edilen bir iş artık hiç başlamıyor. Önceden iptal gözden kaçıyor ve iş sonra çalışıyordu.
- Önbellekte aynı anda süren yükleme sayısına sınır geldi: önbellek başına 8, toplam 64. Sınır aşılırsa yeni istek reddediliyor; sayfalar ise o veriyi beklemeden açılıyor.
- İş günlükleri artık boyutla da sınırlı: satır başına 2 KiB, iş başına 256 KiB. Uzun satırlar kesiliyor, eski satırlar düşüyor.
- Uptime denetimleri ve bildirimlerde zaman aşımı artık alan adı çözümlemesini (DNS) de kapsıyor. Cevap vermeyen bir DNS sunucusu denetimi süresinden fazla bekletemiyor. SMTP ve web push için de 10 saniyelik çözümleme sınırı var.
- Testler:
  - Kurulum: CI'da her gönderimde iki bozuk sürüm kuruluyor. Hiç açılmayan sürüm ön denemede reddediliyor; canlıda düşen sürümden önceki sürüme dönülüyor.
  - Geri yükleme: disk dolması, elektrik kesintisi (üç farklı adımda), servisin açılmaması ve bozuk ayar senaryoları gerçek SQLite dosyalarıyla sınanıyor.

## [1.29.0] - 2026-12-20

### Değişenler

- Uygulama silme, site silme, sistem dilini değiştirme, bağımlılık sürümlerini denetleme ve VPN uygulama artık isteğin içinde beklemiyor; arka plan işi olarak çalışıyor. İş 1,5 saniyede biterse sonuç hemen geliyor. Bitmezse sağ alttaki iş penceresi o işle açılıyor: orada günlüğü ve durumu görülüyor, iş durdurulabiliyor. Durdurulan bir uygulama silme işleminde kayıt kalıyor; silme yeniden çalıştırılınca kalan iş tamamlanıyor. Silinmekte olan bir site ya da uygulama için dağıtım başlatılamıyor.
- Site kaydedildikten sonra yapılan VPN koruma güncellemesi artık kaydı bekletmiyor; arka planda iş olarak çalışıyor.
- Ağır işlere veritabanı yedeği ve geri yüklemesi, yedek deposu budama ve silme, uygulama betikleri ve Node sürümü kurulumu da eklendi. Böylece bunlar da aynı anda en fazla 2 ağır iş kuralına uyuyor. Sırada en fazla 16 ağır iş bekleyebiliyor; fazlası, sıra dolu denerek reddediliyor. Aynı anda gelen bir istek yığını da bu sınırı aşamıyor.
- Ajan, aynı kapsayıcıya, Docker yığınına, pm2 uygulamasına ya da systemd servisine aynı anda iki değiştirici komut çalıştırmıyor. İkinci komut, hangi kaynağın meşgul olduğu söylenerek reddediliyor.
- Panel veritabanının bakımı: tam VACUUM artık gece değil, panel açılırken ve henüz hiçbir isteğe cevap vermeden bir kez yapılıyor. Haftalık bütünlük denetimi kendi iş parçacığında, ayrı bir salt okunur bağlantıyla çalışıyor; panel o sırada beklemiyor. WAL checkpoint ve boş sayfa iadesi adımlarının süreleri ölçülüyor ve Sunucu sayfasında gösteriliyor.
- Metrik ortalamaları artık zamana göre ağırlıklı. Makine yoğunken örnekler 15 saniyede, sakinken 5 saniyede bir alınıyor. Düz ortalamada sakin dönem üç kat sayılıyor ve yoğunluk olduğundan düşük görünüyordu.
- Panelin zamanlanmış görevlerinin son başlangıç, bitiş, sonuç ve hata bilgileri ile çalışma, hata ve kesilme sayıları kalıcı olarak tutuluyor. Panel bir görevin ortasında kapanırsa bir sonraki açılışta bu fark ediliyor. Güvenle tekrarlanabilen görevler (budama, denetimler) hemen yeniden çalışıyor. Zamanlanmış yedek ise kendiliğinden tekrarlanmıyor; yöneticiye "Zamanlanmış panel görevi yarıda kesildi" bildirimi gidiyor.
- Sunucu sayfasındaki "ATC Server" kartına yeni bilgiler eklendi:
  - panelin ve ajanın işlemci kullanımı ve açık dosya sayısı;
  - son dakikadaki sayfa ve REST API yanıt süreleri;
  - ajan çağrılarının süresi ve ağır okumaların ajanda sırada bekleme süresi;
  - önbellek isabet oranı ve son veritabanı bakımı;
  - son 24 saatin işlemci ve bellek grafikleri. Geçmiş, dakikada bir satır olarak 7 gün saklanıyor.
- Yük testi:
  - Senaryolar ayrıldı: geçerli istekler, hatalı anahtar ve aşırı büyük gövde, bir de ikisi birlikte.
  - Hatalı istekler ayrı bir istemci adresinden geliyor ve geçerli isteklerin IP engeline takılmasına yol açmıyor.
  - Geçerli API istekleri anahtar başına dakikada 120 istek sınırının altında, bir anahtar havuzundan gönderiliyor. Eskiden ölçülen API isteklerinin yarısı 429 cevabıydı.
  - Gecikme yalnızca başarılı cevaplardan ölçülüyor.
  - Her sayfa, API ucu ve akış için en az başarılı cevap sayısı aranıyor.
  - Bellek artışı, ilk 3 dakikalık ısınmadan sonrası için değerlendiriliyor. Ajanın heap kullanımı da izleniyor; heap büyürse sızıntı sayılıyor.
- Birden fazla çizgisi olan grafiklerin (bellek ve takas, ağ alma ve gönderme, panel ve ajan) altında artık hangi rengin hangi çizgi olduğunu söyleyen bir gösterge var. Önceden çizgiler yalnızca renkle ayırt ediliyordu.
- "ATC Server" kartındaki işlemci ve bellek grafiklerinin başlıkları görünüyor.
- GitHub Actions'ta kaynak bütçesi artık yük testinden önce, panel boştayken ölçülüyor. Yük testinin hemen ardından panel belleğini henüz geri vermemiş oluyordu ve bütçe haksız yere aşılmış görünüyordu.
- GitHub Actions'ta gerçek geri yükleme denetimi:
  - yedekten sonra veri değiştirilip bir satır siliniyor;
  - yedek geri yükleniyor ve panel yeniden başlıyor;
  - eski verinin geri geldiği ve panelin sağlıklı açıldığı doğrulanıyor.

## [1.28.0] - 2026-12-19

### Düzeltilenler (yarış durumları)

- Eşzamanlılık ve yarış durumları raporu eklendi (`docs/research/eszamanlilik-raporu.md`): istek içinde ve arka planda yapılan işler, bekletme kaynakları, yarış durumlarının envanteri ve test durumları, iyileştirme seçeneklerinin maliyet ve fayda değerlendirmesi.

- VPN uygulamaları artık güvenlik duvarındaki diğer değişikliklerle sırayla yapılıyor ve her biri sırası geldiğinde güncel durumu okuyor. Eskiden aynı anda iki uygulama başlayabiliyordu (örneğin ayarlar kaydedilirken bir cihaz eklenince). Bu durumda eski bilgiyle başlayan uygulama en son bitip yeni cihazı wg0'dan düşürebiliyordu.
- Güvenlik duvarı kuralı artık numarasıyla değil, içeriğiyle (eylem, hedef, kaynak) siliniyor. VPN kurallarını yeniden yazınca numaralar kayıyor ve bu yüzden yanlış kural silinebiliyordu.
- Dağıtımı ya da betiği süren bir uygulama, dağıtımı süren bir site ve kurulumu ya da güncellemesi süren bir mağaza uygulaması artık silinemiyor. Panel işin bitmesini beklemesini söylüyor; eskiden yarım kalmış dosyalar ve kayıtlar kalabiliyordu.
- Dosya yöneticisinde aynı yol üzerinde (ya da biri ötekinin içinde olan yollarda) aynı anda iki iş çalışamıyor. Örneğin kopyalaması süren bir klasör silinemiyor; ikinci iş, yolu belirterek reddediliyor.
- Bir sayfa kendi işleminden sonra yenilendikten sonraki 1,5 saniye içinde başka bir oturumun yaptığı değişiklik o sayfaya yansımıyordu. Artık sayfa yalnızca kendi oturumunun yankısını atlıyor, başka oturumların değişikliğinde yenileniyor.
- Canlı güncelleme, bir sayfadaki formun bir alanı doldurulurken artık o sayfanın verisini yenilemiyor; alan bırakılınca yeniliyor. Eskiden pencere dışındaki formların altından sayfa verisi değişebiliyordu.
- Üzerinde yedekleme ya da geri yükleme süren bir yedek deposu artık kaldırılamıyor.
- Cloudflare bölgeleri yeniden okunurken kaldırılan ya da değiştirilen API anahtarı artık geri gelmiyor.
- Eski dağıtım kayıtlarının silinmesi parçalara bölündü. Gecikmiş metriklerin ortalaması alınırken satırlar artık her seferinde yeniden kopyalanmıyor; bu karesel bir yavaşlamaya yol açıyordu.

### Değişenler

- GitHub Actions denetimi, mesaj dosyalarını derleyip yedeği doğru adla bulacak şekilde düzeltildi.
- Sunucu sayfasındaki "ATC Server" kartı, olay döngüsü gecikmesine ölçüm aralığının kendisini (20 ms) de katıyordu; boştaki panel 28 ms gecikiyor görünüyordu. Artık yalnızca gerçek gecikme gösteriliyor.
- Yük testi, bellek artışını yalnızca 30 dakika ve daha uzun koşularda değerlendiriyor. Birkaç dakikalık koşu, başlangıçtan sonra belleğin oturmasını sızıntı sanıyordu (GitHub Actions'taki 5 dakikalık test).

### Eklenenler

- Her gönderimde GitHub Actions'ta amd64 denetimi çalışıyor: tip denetimi, lint, birim testleri, bağımlılık güvenlik taraması ve tüm E2E testleri. Ardından temiz bir makineye son sürüm kuruluyor, bu sürüme güncelleniyor, yedek alınıp geri yükleme denetiminden geçiriliyor, kısa bir yük testi ve kaynak bütçesi ölçümü yapılıyor.
- Yük testi (`scripts/soak.mjs`) istekleri gruplara göre sayıyor: oturumla açılan sayfalar, geçerli anahtarla REST API, yanlış anahtar, çok büyük gövde, olay akışları. Her grup için p50/p95/p99 ve hata oranı veriyor. Uzun koşularda saatte bir kayıt yazıyor (`--hourly`). Hesap olmayan temiz bir test makinesinde (`--temp-user`) geçici bir kullanıcıyla çalışıp sonunda o kullanıcıyı siliyor.

### Eklenenler

- Sunucu sayfasının genel bakış sekmesine "ATC Server" kartı eklendi. Kart panelin ve ajanın bellek kullanımını ve çalışma süresini, son bir dakikadaki olay döngüsü gecikmelerini, panel veritabanının ve yazma günlüğünün boyutunu, çalışan ve sırada bekleyen ağır işleri gösteriyor.
- VPN cihazları kartına bağlantı tanılaması eklendi. Etkin bir cihaz hiç bağlanmadıysa panel nedenini söylüyor. Sunucuya VPN portundan hiç paket ulaşmadıysa, sağlayıcının güvenlik duvarında portun açılmasını ve cihazdaki adresin denetlenmesini öneriyor. Paket ulaştığı hâlde el sıkışma olmadıysa, cihaz yapılandırmasının eski olabileceğini ve QR kodunun yenilenmesini öneriyor.

### Değişenler

- Ağır işler (derleme ve dağıtım, yedekleme ve geri yükleme, imaj çekme, yığın kurma, büyük dosya işlemleri, sistem güncellemesi) aynı anda en fazla iki tane çalışıyor. Sonrakiler sırayla bekliyor; bekleyen iş, günlüğünde neden beklediğini yazıyor ve beklerken durdurulabiliyor. Başka bir ağır işin içinden başlatılan iş (mağaza güncellemesinden önce alınan yedek gibi) sıra beklemiyor.
- Mağazanın günlük imaj denetimi, birkaç kurulumun ortak kullandığı imajı kayıt deposuna bir kez soruyor.
- Tek yığının yedeği (mağaza güncellemesinden önce alınan yedek) yalnızca o yığının kapsayıcılarını inceliyor. Kapsayıcılar en fazla dörderli gruplar hâlinde inceleniyor.
- Yedek deposundaki ağır budama (`prune`) her yedekten sonra değil, her depo için haftada bir yapılıyor. Saklama kuralı (`forget`) her yedekte uygulanmaya devam ediyor.
- Kaynak ölçümleri, makine yoğunken (işlemci %90'ın üzerinde ya da yük çekirdek sayısının iki katından fazla) ve canlı grafik açık değilken 5 yerine 15 saniyede bir alınıyor. Ölçümler artık üst üste binmiyor; bir sonraki ölçüm, önceki bittikten sonra zamanlanıyor.

### Düzeltilenler

- Zamanlanmış görevler, panelin kaçırdığı dakikaları telafi ediyor. Panel o dakikada yeniden başlıyor olsa (örneğin bir güncelleme sırasında) ya da bir süre yanıt veremese bile, son altı saat içinde zamanı gelmiş görevler (gece bakımı, yedek, mağaza denetimi) gün boyunca atlanmıyor; bir kez, gecikmeli olarak çalışıyor.

### Eklenenler

- Panel veritabanına gece bakımı eklendi. Her gece yazma günlüğü (WAL) ana dosyaya işlenip sıfırlanıyor ve silinen kayıtların bıraktığı boş alan diske geri veriliyor. Haftada bir hızlı bütünlük denetimi yapılıyor; denetim hata bulursa "Panel veritabanında bütünlük hatası" adlı kritik bir bildirim gönderiliyor. İlk gece, dosya küçükse, boş alanın parça parça geri verilebilmesi için dosya bir kez yeniden yazılıyor.

### Değişenler

- REST API'deki site ve uygulama listeleri artık yalnızca istenen sayfayı veritabanından okuyor (`LIMIT/OFFSET`); toplam kayıt sayısı ayrı bir sayımla geliyor. Uygulama listesinde süreç bilgisi de yalnızca o sayfadaki uygulamalar için soruluyor.
- Büyük silmeler (denetim kaydı, bildirimler, metrikler, kullanım ve erişilebilirlik örnekleri, görev geçmişi, giriş denemeleri) parça parça yapılıyor ve parçalar arasında panel başka isteklere cevap verebiliyor. Günlerce kapalı kalmış bir sunucudaki uzun birikim bile istekleri bekletmiyor.
- Erişilebilirlik denetimlerinin 7 ve 30 günlük oranları artık kesin: dönem, başladığı saatin başından itibaren sayılıyor. Eskiden ilk saatin bir bölümü tahminle hesaplanıyordu.

### Düzeltilenler

- Saat başına denk gelen bir erişilebilirlik denetimi, o saatin özeti çıkarıldıktan sonra kaydedildiği için iki gün sonra kayboluyordu. Saatlik özet artık saat bittikten iki dakika sonra çıkarılıyor; okuma tarafı da özetle ham örnekleri tam sınırda ayırıyor, böylece hiçbir ölçüm kaybolmuyor ya da iki kez sayılmıyor.

## [1.27.0] - 2026-12-19

### Değişenler

- Bir sayfa açılırken başka bir sayfaya geçilirse eski sayfanın veri isteği iptal edilir ve sunucu o istek için ajanda yürüttüğü işi durdurur. Böylece kimsenin göremeyeceği bir cevap için sunucuda yük oluşmaz. Gidilen sayfanın verisi (önceden yüklenmiş olsa da) korunur. Form işlemleri (servis başlatma, yedekleme gibi) ve birden fazla isteğin paylaştığı okumalar hiçbir zaman iptal edilmez; iş kuyruğundaki işler de sayfadan çıkılsa bile tamamlanır.

## [1.26.0] - 2026-12-19

### Eklenenler

- Durum etiketleri sayfa yenilenmeden güncellenir. Bir işlemin cevabı yeni durumu taşır ve servisin başlığı, liste satırı ve penceresi aynı anda değişir. Sunucuda kendiliğinden olan değişiklikler (başladıktan hemen sonra çöken bir servis, dışarıdan durdurulan bir konteyner, pm2'nin yeniden başlattığı bir uygulama, bağlanan ya da kopan bir VPN cihazı, durumu değişen bir erişilebilirlik denetimi, biten bir iş, başka bir sekmede ya da başka bir yöneticinin yaptığı bir değişiklik) açık sayfalara tek bir olay akışıyla gelir; yalnız etkilenen bölüm yenilenir. Yoklama yapılmaz. Tarayıcıda açık panel sayfası yoksa ajan hiçbir şeyi izlemez.

- Kayıt listesi gösteren her kartın başlığında artık yenile ikonu var: VPN cihazları ve erişim kuralları, görevler, ağ, uzak diskler, yama geçmişi, API anahtarları, denetim günlüğü, mağaza (kurulu uygulamalar ve şablonlar), yedek deposu, uygulama dağıtımları ve dosyaları, bağlı siteler, sürüm geçmişi, alan adı DNS kayıtları, sistem güncellemeleri, panel sürümleri ve devam eden terminal oturumları. Simge yalnızca o kartın verisini yeniler. Listesi olup yenile ikonu olmayan bir kart artık lint denetiminden geçmiyor (`card-refresh`).

### Düzeltilenler

- Telefonda ve kurulu uygulamada (PWA) menü açıkken arkadaki sayfa da kayıyordu. Menü açıkken sayfa yerinde durur, menü kendi içinde rahatça kaydırılır; menü kapanınca sayfa kaldığı yerden kaydırılabilir. Menü kapandığında sayfa artık en üste de atlamıyor.
- iPhone'da kurulu uygulamada sayfanın üstündeki yükleme çubuğu çentiğin ve durum çubuğunun arkasında kalıyordu. Çubuk artık güvenli alanın hemen altında duruyor ve dokunmatik ekranlarda daha kalın.
- Bağımlılıklar sekmesinin sistem paketleri listesinde panelin sonradan kurduğu paketler görünmüyordu: VPN için `wireguard-tools` ve `dnsmasq-base`, disk kotası için `quota`, fail2ban için `python3-systemd`. Bu paketler artık kuruldukları sunucularda listeleniyor. Panelin kurduğu her paketin listede olduğunu bir test denetliyor.
- VPN bağlantı adresi olarak sunucunun genel IP'si yerine panelin alan adı önerilebiliyordu. Bu alan adı Cloudflare proxy'si arkasındaysa cihazlar hiç bağlanamıyor ve bunun nedeni hiçbir yerde görünmüyordu. Artık sunucunun genel IP'si önerilir. Cloudflare'e, özel bir ağa ya da hiçbir adrese çözülen bir bağlantı adresi kaydedilmez; mevcut ayar böyleyse VPN sekmesinde nedeniyle birlikte uyarı gösterilir.
- Yalnızca VPN'den erişim kuralı kaldırılırken Caddy yapılandırmayı bazen "sertifika dosyası yok" hatasıyla reddediyordu: aynı anda çalışan iki Caddy uygulaması birbirinin joker sertifika dosyalarını siliyordu. Caddy uygulamaları artık sırayla çalışır.
- Kapsayıcı oluşturma penceresi, sayfanın verisi yenilendiğinde girilen değerleri siliyordu. Pencere artık yalnızca açılırken sıfırlanır; canlı yenilemeler de açık bir pencere kapanana kadar bekler.
- Hiç başlatılmamış bir servisin ya da saat dilimi kısaltmasıyla (CET gibi) başlama zamanı bildiren bir servisin sayfası hata veriyordu.

## [1.25.0] - 2026-12-19

### Eklenenler

- Uygulama mağazasında **Kaynaktan ekle**: Docker Hub bağlantısı ya da imaj adı, herhangi bir herkese açık Git deposu (GitHub, GitLab, Gitea, Codeberg…; deponun içindeki bir compose dosyası da olur) ya da compose dosyası adresi verilir. Panel kaynağı okur, değişkenlerden soruları, yayımlanan porttan ya da imajın kayıt bilgisinden web servisini ve portunu çıkarır; şablon kaydedilmeden önce düzenleyicide açılır.
- İçe aktarılan şablonlar kaynaklarında izlenir: Git deposunun izlenen dalı ya da adresteki dosya her gece okunur. Compose dosyası değiştiyse şablon "Kaynakta yeni sürüm" olarak işaretlenir, bildirim gider; "Yeni sürümü incele…" farkı satır satır gösterir, onaylanınca yeni değişkenler soru olarak eklenir, sürüm bir artar ve kurulu uygulamalara güncelleme sunulur. "Kaynağı şimdi denetle" geceyi beklemeden okur.

- Yedekten geri yüklemede "Panel kayıtları"na yeni parçalar: çalışma süresi denetimleri, zamanlanmış görevler, VPN (sunucu anahtarı, cihazlar, site/uygulama/port kuralları), DNS sağlayıcısı (anahtar ve bu sunucudaki sitelerin joker sertifikaları) ve mağaza şablonlarım. Kilitlenmemek için panel ve SSH VPN kuralları, eski anahtarlar yeniden çalışmasın diye API anahtarları geri alınmaz.
- Yedek planı sayfasındaki "Bir sonraki yedeklemede alınacaklar" kutusu Docker yığınlarını da listeler; mağazadan kurulanlar mağaza adlarıyla görünür.

### Değişenler

- Mağazadan kurulmuş bir yığın yedekten geri yüklenince mağaza kaydı da gelir (gerekirse kendi şablonuyla): uygulama mağazada görünmeye ve güncellenebilmeye devam eder.
- Mağaza güncellemesinden önce alınan yedek artık tüm sunucuyu değil yalnızca o yığını ve panel kayıtlarını alır. Bu kısmi yedekler ayrı etiketlenir; saklama kuralı gecelik tam yedeği bunların yüzünden silmez.
- Kaynaktan alınan compose dosyası şablona uygun hale getirilir: `container_name` kaldırılır (iki kurulum çakışmasın), `./data` gibi klasör bağlamaları ve `${UPLOAD_LOCATION}` gibi klasör değişkenleri adlandırılmış Docker birimine dönüşür (yedeğe girer), web portu sunucuda yayımlanmaz ve siteye bağlanır. Derleme (`build:`), depodaki dosyaları bağlama ve yığının kendi `.env` dosyası dışındaki ortam dosyaları açıkça belirtilerek reddedilir.

### Düzeltilenler

- Terminal sayfasına girerken devam edilecek en yeni kabuk az önce kapanmışsa ekran boş kalıyordu; artık yerine yeni bir kabuk açılır.
- Şablonlarım tablosunda Kaynak sütunu ad sütununun yanında sıkışıyor, adres ve son denetim tarihi harf harf bölünüyordu; sütun artık okunur bir genişlikte kalır.
- VPN'in özel DNS servisi (`atc-vpn-dns`) systemd-resolved çalışmayan sunucularda hiç açılmıyordu ("resolv-file is missing"). Artık sunucuda hangi çözümleyici listesi varsa (`/run/systemd/resolve/resolv.conf` ya da `/etc/resolv.conf`) o okunur; hiçbiri yoksa genel çözümleyiciler sorulur.

### Kaldırılanlar

- Mağaza katalogları (HTTPS JSON dosyaları) kaldırıldı; yerini kaynaktan ekleme aldı. Bir katalog şablonundan kurulmuş uygulamaların şablonu güncellemede "Şablonlarım"a taşınır, uygulama güncellenebilir kalır.

## [1.24.0] - 2026-12-19

### Eklenenler
- Denetim günlüğünde "Sonuç" süzgeci: yalnız başarılı ya da yalnız başarısız işlemler listelenebilir; başarısız kayıtlar "Başarısız" etiketiyle görünür.
- Denetim günlüğünde her kaydın ayrıntısı açılabilir; pencere zamanı, kişiyi, bölümü, işlemi, hedefi ve adresi de gösterir.
- Panel veritabanındaki her tablonun yedekte ve geri yüklemede nerede durduğu tek bir listede tutuluyor; yeni bir özelliğin tablosu bu karar verilmeden eklenemez (test).
- Mağazadaki kurulu uygulamaların imajları günde bir kez kayıt deposuyla karşılaştırılıyor (yalnız HEAD isteği; Docker Hub çekme sınırına sayılmaz). Daha yeni imaj varsa Kurulu sekmesinde "Yeni imaj var" görünüyor, Güncelle komutu güncel imajları çekip yeniden başlatıyor ve bir kez bildirim gidiyor (yeni olay türü: "Mağaza uygulamasına yeni imaj").
- Uygulama kurulurken alan adının yanında HTTPS kutusu: işaretliyse site sertifikayla HTTPS, değilse HTTP olarak açılıyor (varsayılan kapalı). Uygulamaya verilen adres (`ATC_URL`) seçilen şemayla yazılıyor.
- `scripts/soak.mjs`: kurulu panelde sayfa, API ve olay akışı (okuyan, takılan, bırakılan istemciler) yükünü dakikalarca ya da saatlerce sürdürüp panel ve ajanın belleğini, açık dosyalarını ve gecikmeyi ölçen uzun süreli yük testi.
- Uygulama mağazasına 16 yeni uygulama: Ghost, Vaultwarden, Umami, Matomo, Wiki.js, Paperless-ngx, FreshRSS, Jellyfin, Metabase, Directus, NocoDB, code-server, listmonk, ntfy, Stirling-PDF, Mealie. Yeni kategoriler: Analiz, Verimlilik, Medya, İletişim.
- Bağlantılarını kendi adresinden kuran uygulamalarda (Ghost, Vaultwarden, Nextcloud, Paperless-ngx, Directus, code-server) alan adı artık zorunlu; bu uygulamalar alan adı olmadan kurulamıyor. Şablonlar bunu `web.domain: "required"` ile bildirir.

### Değişenler
- Denetim günlüğünde VPN, zamanlanmış görevler, uygulama mağazası, terminal, API ve güncelleme kayıtları artık "Diğer" yerine kendi bölümlerinde görünür.
- Denetim günlüğü telefonda okunur: zaman, kişi ve hedef işlemin altında gösterilir; uzun hedefler iki satırda kesilir.
- DNS token'ı kaydedilirken ve "Bağlantıyı dene" ile yalnız bölge listesi değil, her bölgenin DNS kayıtlarına erişim de denenir; yalnız kullanılabilen bölgeler saklanır.
- Panel ve ajan V8 heap üst sınırıyla çalışıyor (256 MB / 192 MB): büyük sunucularda yük altında panel 550 MB yerine 350 MB civarında kalıyor.
- Uygulama mağazasında kategori etiketi uygulama adıyla aynı satırın sonunda duruyor; kurulum penceresi küçük (S) boyutta açılıyor.
- REST API'nin liste uçları (`/sites`, `/apps`, `/containers`) artık sayfa sayfa yanıt veriyor: `limit` (varsayılan 100, en çok 500) ve `offset`; toplam kayıt `X-Total-Count`, sonraki sayfa `Link` başlığında. Yanıt yine düz bir dizi.
- Uygulama mağazasında arama, kategori süzgeci ve sayfalama sunucuda yapılıyor; sayfaya yalnız gösterilen 24 uygulama gidiyor. Katalog şablonları bir kez ayrıştırılıp doğrulanıyor ve katalog ya da kendi şablonların değişene kadar bellekte tutuluyor; kurulumda şablon doğrudan bulunuyor.
- Uptime kontrolleri dakika görevini artık beklemiyor: sırası gelen kontroller kalıcı bir işçi havuzuna alınıyor, yavaş bir hedef diğerlerinin dakikasını kaçırmasına yol açmıyor. Aralık kontrolün başladığı andan sayılıyor.
- Docker kapsayıcıları ve uygulamaların CPU/bellek özetleri tek SQL sorgusuyla (GROUP BY) çıkarılıyor; eski kayıtlar 500'lük dilimlerle siliniyor.
- Zamanlanmış görev geçmişi her dakika baştan okunmuyor: ajan yalnız son okunan konumdan sonra eklenen satırları gönderiyor.

### Düzeltilenler
- Yalnız "Zone › Read" izni olan bir Cloudflare token'ı kabul ediliyor, joker sertifika sonra anlaşılmaz bir "Authentication error" ile düşüyordu; token artık kaydedilirken eksik "Zone › DNS › Edit" iznini açıkça söyleyerek reddedilir.
- Tam geri yüklemeden ya da yeni sunucuya taşımadan sonra VPN, ayarları yeniden kaydedilene kadar kurulmuyordu; panel açılırken VPN'i veritabanından kurar.
- API anahtarı ekleme penceresinde izin alanlarının satırları arasında boşluk yoktu.
- Oturum denetimli olay akışlarında (SSE) yavaş bağlanan bir istemci için tutulan veri 256 KB sınırını aşabiliyordu; akış artık istemci okudukça ilerliyor.
- Zaman aşımı ya da iptal sonrası ajan, dosya listeleme, disk kullanımı, arama ve Docker istekleri gibi ağır işleri de durduruyor. Bekleyen ağır iş kuyruğu en çok 64 işle sınırlı; fazlası hemen "meşgul" yanıtı alıyor.
- Giriş ve API istek sınırlayıcıları süresi dolan adresleri dakikada bir temizliyor ve en çok 10 000 adres tutuyor; internete açık sunucularda bellek artık birikmiyor.
- Uptime oranları tam olarak son 24 saat / 7 gün / 30 günü kapsıyor; önceden başlangıç bir önceki tam saate yuvarlandığı için 59 dakikaya kadar fazla veri sayılıyordu.
- REST API istek gövdesinin boyutu okunurken denetleniyor; 64 KB'ı aşan gövde belleğe alınmadan reddediliyor.

## [1.23.0] - 2026-12-19

### Eklenenler
- Uygulama mağazası (yeni menü öğesi):
  - Yerleşik şablonlar: WordPress, Nextcloud, n8n, Grafana, Gitea, Uptime Kuma. Her uygulama kendi Docker Compose yığını olarak kurulur; veriler adlandırılmış birimlerde durur ve Docker yedeğine girer.
  - Kurulum birkaç soru sorar. Boş bırakılan parolalar güçlü olarak üretilir ve kurulumdan sonra bir kez gösterilir. Cevaplar yığının `.env` dosyasında (yalnız root okur) ve panelde şifreli tutulur; denetim günlüğüne yazılmaz.
  - Alan adı verilirse kapsayıcıya bağlı HTTPS sitesi açılır.
  - Kurulu sekmesi: durum, site, şablonun yeni sürümü çıkınca güncelleme (isteğe bağlı önce bütün depolara yedek; cevaplar ve veriler korunur), verilerle ya da verisiz kaldırma.
  - Şablonlarım: panelde `app.json` + `compose.yaml` yazma; şema denetimi ve kurulum sorularının canlı önizlemesi.
  - Kataloglar: HTTPS üzerinden alınan JSON şablon listeleri (ör. bir Git deposundaki ham `catalog.json`), isteğe bağlı SHA-256 sabitleme; geçersiz şablonlar atlanır, alınamayan katalog son geçerli şablonlarını korur.

## [1.22.0] - 2026-12-19

### Eklenenler
- REST API (`/api/v1`) ve API anahtarları (Ayarlar › API):
  - Anahtar başına bölüm bazında okuma ya da yazma izni (sunucu, siteler, uygulamalar, Docker, yedekler, işler), isteğe bağlı geçerlilik süresi ve izinli IP adresleri/aralıkları. Anahtar bir kez gösterilir; panel yalnız özetini (SHA-256) saklar. Son kullanım zamanı ve adresi listede görünür; iptal onaylıdır.
  - İstekler yalnız `Authorization: Bearer` ile kabul edilir, tarayıcı oturumu kabul edilmez. Anahtar başına dakikada 120 istek; hatalı anahtarla 20 denemeden sonra adres 15 dakika engellenir.
  - Uç noktalar: sunucu durumu; siteler ve statik site dağıtımı; uygulamalar, dağıtım, başlat, durdur, yeniden başlat, kesintisiz yenile; kapsayıcılar ve başlat/durdur/yeniden başlat; yedek depoları, son çalışmalar ve şimdi yedek al; işin durumu ve günlüğü.
  - Yazma istekleri panelin kendi işlemlerini çalıştırır: aynı doğrulamalar, aynı işler ve denetim günlüğünde "API: <anahtar adı>" kaydı.
  - OpenAPI 3.1 belgesi `/api/v1/openapi.json`; Ayarlar › API'de uç nokta listesi ve `curl` örneği.

## [1.21.0] - 2026-12-19

### Eklenenler
- WireGuard VPN (Sunucu › VPN):
  - WireGuard panelden kurulur; VPN açılıp kapatılabilir ve kaldırılabilir; sunucunun anahtarı panelde şifreli saklanır. Varsayılan bölünmüş tünel: cihazlar yalnız VPN ağına tünelden ulaşır, internet trafikleri kendi yolundan gider.
  - Cihaz ekleme, devre dışı bırakma, yeni anahtar verme ve silme. Cihazın dosyası ve QR kodu yalnız bir kez gösterilir; cihazın özel anahtarı sunucuda saklanmaz. Cihaz listesinde bağlantı durumu, son el sıkışma ve trafik görünür.
  - Yalnız VPN'den erişim: bir site, uygulama, panel, SSH ya da herhangi bir port yalnız seçili cihazlara açılır. Caddy diğer herkese 403 döner; sitenin ya da uygulamanın doğrudan portu ve Docker'ın yayımladığı portlar güvenlik duvarında VPN dışına kapanır. VPN kapalıyken bu hedefler kimseye açılmaz. Herkese açık siteler etkilenmez.
  - Site ayarlarının Erişim sekmesinde ve uygulama ayarlarında "VPN erişimi" kartı aynı kuralı yönetir.
  - Kendini dışarıda bırakma koruması: panel kuralı yalnız izinli bir cihazdan VPN üzerinden kaydedilir; SSH kuralı için ya VPN'den bağlanmış olmak ya da izinli bir cihazın bağlı olması gerekir. Bu kurallar güvenlik duvarı açıkken kaydedilir.
  - İsteğe bağlı özel DNS: VPN cihazları adları sunucunun VPN adresinden sorar; yalnız VPN'den açılan sitelerin adları sunucuya çözülür. Bir DNS sağlayıcı bağlıysa bu siteler sertifikalarını DNS doğrulamasıyla alır.

### Düzeltilenler
- Yeni kurulumda sunucunun yedek deposu okunamaz hale gelebiliyordu: kurulum servisleri yeniden başlatırken önceki ajanın başlattığı depo oluşturma sürüyor, yeni ajan aynı klasörde ikinci kez oluşturuyordu. Depo oluşturma artık ajan yeniden başlasa da süren bir dosya kilidiyle tek tek yapılır.

## [1.20.1] - 2026-12-19

### Değişenler
- Panel ve ajan sunucudan daha az kaynak alır:
  - Docker kapsayıcı istatistikleri tek yerden, en çok dört kapsayıcı aynı anda okunarak toplanır ve 20 saniye boyunca bütün okuyuculara aynı sonuç verilir. pm2 süreç listesi de birkaç saniye paylaşılır; süreç başlatılıp durdurulunca hemen tazelenir.
  - İzleme oranları (24 saat, 7 gün, 30 gün) ve haftalık/aylık grafikler saatlik özetlerden okunur. Ham ölçümler 2 gün, özetler 30 gün saklanır. Kontrol sıklığı arttıkça sayfa yavaşlamaz; mevcut ölçümler güncellemede özete aktarılır.
  - İzleme kontrolleri altı işçilik bir havuzda çalışır: yavaş yanıt veren bir hedef diğer kontrolleri bekletmez.
  - Bellek uyarısı bütün uygulamalar için tek sorgu çalıştırır. Görev listesi her görevin yalnız son çalışmasını, çıktısı olmadan okur.
  - Önbellekler sınırlı: en az kullanılan kayıt önce atılır, süresi dolanlar dakikada bir silinir.
  - Yavaş bir tarayıcıya canlı akışlar bellekte birikmez: metriklerde yalnız en yeni ölçüm bekler; geride kalan günlük akışı kapanır ve yeniden bağlanınca baştan gönderilir.
  - Panelin vazgeçtiği (zaman aşımına uğrayan) ajan işi ajanda da durdurulur. Büyük dizin listesi, disk kullanımı, imaj listesi gibi ağır okumaların en çok dördü aynı anda çalışır; hafif işler bunları beklemez.
  - Dosya yöneticisi büyük dizinlerde yalnız gösterilen sayfadaki dosyaların bilgisini okur (adla sıralıyken).
  - Uygulama, Docker ve sunucu sayfalarındaki birbirinden bağımsız okumalar aynı anda yapılır.
- Tarayıcı tarafı:
  - Grafik kütüphanesi ilk grafik çizilirken, terminal görünümünün stili terminal açılırken yüklenir.
  - Uzun günlüklerde görünmeyen satırlar çizilmez.
  - Arka plandaki sekmede yenilemeler durur; canlı akışlar 30 saniye sonra kapanır ve sekmeye dönülünce yeniden açılır.
- Geliştirme: `npm run budget` panelin ve ajanın boştaki bellek, işlemci ve veritabanı boyutunu ölçer ve `scripts/resource-budget.json` sınırlarıyla karşılaştırır.

## [1.20.0] - 2026-12-19

### Eklenenler
- Ayarlar › DNS: Cloudflare API token'ı girilerek panel bir DNS sağlayıcıya bağlanır. Token kaydedilmeden önce bölgeler listelenerek denenir, şifreli saklanır ve bir daha gösterilmez; gereken izinler (Zone › Zone › Read, Zone › DNS › Edit) sekmede adım adım yazılı. Bağlantı yeniden denenebilir, token onayla kaldırılabilir.
- Site › Erişim ve yönlendirme sekmesinde DNS kayıtları kartı: sitenin her alan adının sağlayıcıda nereyi gösterdiği (bu sunucu, başka bir adres, Cloudflare proxy, takma ad, kayıt yok, bölgesi sağlayıcıda değil) ve sunucunun genel adresi. Bu sunucuyu göstermeyen bir ad onayla buraya yönlendirilir (IPv4 için A, IPv6 için AAAA; proxy kapalı; adın diğer adres kayıtları silinir, takma ada dokunulmaz).
- Yeni site penceresinde DNS sağlayıcı bağlıysa "Alan adlarını DNS'te bu sunucuya yönlendir" anahtarı (Docker'dan site eklerken de); yönlendirilemeyen ad nedeniyle birlikte bildirilir, site yine oluşur.
- Joker sertifika: `*.alan.com` adlı HTTPS siteleri için panel Let's Encrypt'ten sertifikayı DNS doğrulamasıyla (DNS-01) kendisi alır. Doğrulama kaydı (`_acme-challenge` TXT) DNS sağlayıcıda açılır ve iş bitince silinir; sertifika Caddy'ye yüklenir, Caddy bu ad için kendisi sertifika istemez. Anahtar şifreli saklanır. Sertifika bitişine 30 gün kala yenilenir; alınamazsa "Joker sertifika alınamadı" bildirimi gider ve 12 saat sonra yeniden denenir. Sertifikalar sekmesinde satırı, son hatası ve "Şimdi yenile…" var.
- Docker kapsayıcılarının kaynak geçmişi: her çalışan kapsayıcının işlemci ve bellek kullanımı dakikada bir kaydedilir; kapsayıcının Genel bakış sekmesinde son 1 saat, 24 saat ve 7 gün grafiği. Geçmiş kapsayıcının adıyla tutulur, güncellenip yeniden oluşturulan kapsayıcıda kesilmez. Uygulamaların geçmişiyle aynı tabloda, aynı seyreltme ve saklama süresiyle tutulur (mevcut uygulama geçmişi taşınır).

### Düzeltilenler
- Zamanlanmış görevler: ajanın çalışma günlüğü geçmişin sakladığından (son 50) daha çok çalışma tutar; geçmişten düşen eski bir çalışma dakikada bir yeniymiş gibi yeniden alınıyor ve yeniden bildirilebiliyordu. Her görev artık kaydettiği en son çalışmanın bitiş zamanını kalıcı tutar; ondan eski bir çalışma bir daha alınmaz.
- İş kuyruğu: bekleyen iş, başlatılmadan önce kuyruktan siliniyordu; başlatma hata verirse ya da panel tam o anda kapanırsa iş kayboluyordu. Kayıt artık iş başlayınca silinir. Başlatılırken kalan kayıt açılışta yeniden başlatılır, hata veren iş artan aralıklarla (1, 2, 4… dakika) beş kez daha denenir.
- Elle eski sürüme geçiş: daha yeni bir sürümün değiştirdiği veritabanını eski sürümün okuyup okuyamayacağı geçişten önce denetlenir; eski sürümün beklediği bir tablo ya da sütun yoksa geçiş hiçbir şey değişmeden reddedilir. Geçilen sürüm sağlıklı açılmazsa çalışan sürüme otomatik dönülür.
- İzleme: kontrol sürerken beklenen HTTP kodu, aranacak metin ya da zaman aşımı değiştirilirse eski ayarlarla alınan sonuç kaydediliyordu. Sonuç artık yalnız ayarlar aynı kaldıysa kaydedilir; değişiklikten sonra "Şimdi kontrol et" eski kontrolü beklemeden yeni ayarlarla sorar.

## [1.19.0] - 2026-12-19

### Eklenenler
- Uygulamanın Genel bakış sekmesinde "pm2 sürecini sil…": uygulamanın pm2 süreçleri durdurulup pm2 listesinden silinir, dosyalar, sürümler ve ayarlar kalır. Süreç yokken aynı yerde "Başlat…" çıkar; başlatma, başlatılacak dosyayı (başlangıç dosyası, ecosystem, package.json, derleme çıktısı) yeniden arar ve süreçleri yeni plana göre kurar.
- Uygulamanın Genel bakış sekmesinde "Çalışma ortamı…" düğmesi: çalışan sürecin gerçekte hangi ortam değişkenleriyle başladığını sistemden okuyup gösterir (her süreç ve örnek ayrı). Gizli görünen değerler noktalı gelir, anahtarla açılır; pm2'nin kendi değişkenleri ayrı bir anahtarla gösterilir; ada ve değere göre aranabilir.
- Zamanlanmış görevler (Sunucu › Zamanlanmış görevler): bir komutu hazır zamanlamayla (5 dakikada bir, saatlik, günlük, haftalık, aylık) ya da cron ifadesiyle düzenli çalıştırın. Bir uygulamaya bağlanan görev o uygulamanın kullanıcısı, klasörü ve ortam değişkenleriyle çalışır.
- Her çalışmanın başlangıcı, süresi, sonucu ve çıktısı görevin geçmişinde; son 50 çalışma saklanır. Görev elle de çalıştırılabilir, duraklatılıp sürdürülebilir. Önceki çalışma bitmeden yenisi başlamaz; zaman aşımını geçen çalışma durdurulur.
- Başarısız çalışmada bildirim gönderilir (isteğe göre her çalışmada ya da hiç); sonraki başarılı çalışma sorunu kapatır.
- Sunucudaki mevcut crontab satırları listelenir; biri tek tıkla panele görev olarak taşınır ve crontab'daki satır yorum satırına çevrilir. Paketlerin kurduğu sistem görevlerine dokunulmaz.
- Site sayfasında "Erişim ve yönlendirme" sekmesi; her site türünde (statik, proxy, uygulama, kapsayıcı) var. Proxy, uygulama ve kapsayıcı siteleri de artık listeden açılan bir sayfaya sahip.
- www yönlendirmesi (example.com ↔ www.example.com, yol ve sorgu korunur) ve özel yönlendirmeler (`/eski /yeni 301`, `/blog/*` gibi önekler, 301 ya da 302).
- Parola koruması (kullanıcı adı ve parola; parola yalnız argon2id özeti olarak saklanır), IP izin listesi (adres ya da ağ; diğerleri 403 alır).
- Bakım sayfası: açıkken ziyaretçiler kendi yazdığınız metni görür (503, `Retry-After`). Yanıt başlıkları: her yanıta eklenecek başlıklar.
- Her değişiklik Caddy'ye hemen yüklenir; Caddy kabul etmezse eski kurallar yerinde kalır. Hatalı satır numarasıyla gösterilir.
- Uygulama kaynak geçmişi: uygulamanın Genel bakış sekmesinde son 1 saat, 24 saat ve 7 gün için işlemci ve bellek grafiği. Ölçüm dakikada birdir ve uygulamanın bütün süreçleri toplanır.
- Bellek, yeniden başlatma sınırının %85'inin üstünde 10 dakika kalırsa "bellek sınırına yakın" uyarısı gider; %75'in altına inince kapanır.
- Denetim günlüğü (Ayarlar › Denetim günlüğü): panelden yapılan her değişikliğin kimin tarafından, ne zaman, hangi adresten yapıldığı listelenir.
- Bölüm, kişi, metin ve tarih aralığına göre süzülebilir; süzgeç adreste tutulur, bağlantısı paylaşılabilir. Liste 50'şer kayıtlık sayfalara bölünür.
- Kaydın ayrıntısı pencerede açılır. Süzülmüş liste CSV olarak indirilir; hücreler bir tablo programında formül olarak çalışmaz.
- Erişilebilirlik izleme (Siteler › İzleme): her site kendi alan adından, her uygulama sunucudaki kendi portundan düzenli olarak denenir. Sıklık 1, 5 ya da 15 dakika seçilebilir.
- Art arda iki başarısız denemede "yanıt vermiyor" bildirimi, ilk başarılı denemede "düzeldi" bildirimi gider.
- Son 24 saat, 7 gün ve 30 gün için erişilebilirlik yüzdesi ve yanıt süresi grafiği gösterilir. Yanıt vermeyen siteler site listesinde işaretlenir.
- Her izleme için adres (yalnızca sitenin kendi alan adları ya da uygulamanın kendi portu), zaman aşımı, beklenen durum kodu ve sayfada aranacak metin ayarlanabilir. "Şimdi dene" ve izlemeyi durdur/başlat eklendi.
- Otomatik dağıtım: uygulama ve statik site Dağıtım sekmesinde "Push gelince dağıt". Depoya izlenen dala push gelince dağıtım kendiliğinden başlar. Panel imzalı bir webhook adresi ve bir kez gösterilen gizli değer verir; GitHub, GitLab, Gitea ve Forgejo desteklenir. Depo bağlı bir GitHub hesabından seçildiyse webhook tek tıkla depoya eklenir.
- Dağıtım sürerken gelen push sıraya alınır ve bitince en son commit dağıtılır; zaten dağıtılmış commit yeniden dağıtılmaz. Diğer dallar ve silinen dallar yok sayılır.
- Sürümler listesinde push ile başlayan dağıtımlar "Git (push ile)" diye görünür. Son çağrının sonucu kartta görünür; gizli değer yenilenebilir.
- Hatalı imzalar adres başına sınırlanır; her çağrı denetim kaydına yazılır. Uygulama ya da site silinince webhook da kaldırılır.

### Değişenler
- İzleme sıklığına 30 dakikada bir, 1 saatte bir, 4 saatte bir, 12 saatte bir ve 24 saatte bir seçenekleri eklendi.
- Her izlemede kaç başarısız denemeden sonra yanıt vermiyor sayılacağı ayarlanabiliyor (art arda 1–5 deneme, varsayılan 2). Alanın altında, seçilen sıklık ve deneme sayısıyla bir kesintinin bildiriminin ne kadar gecikebileceği yazıyor (ör. 4 saatte bir ve 3 denemede 12 saat).
- Erişilebilirlik izleme ayrı bir modül oldu: menüde kendi İzleme sayfası var, Siteler'deki İzleme sekmesi kalktı. Artık hiçbir şey kendiliğinden izlenmiyor; İzleme ekle… ile sunucudaki bir site, bir uygulama ya da herhangi bir herkese açık adres eklenir, ad, adres, sıklık, zaman aşımı, beklenen durum kodu ve aranan metinle ayarlanır, aynı yerden düzenlenir, durdurulur ya da silinir. Site ya da uygulama izlemesinde adres boş bırakılırsa hedefin kendi adresini izler. Güncellemede, kendiliğinden eklenmiş ve hiç değiştirilmemiş izlemeler kaldırılır; ayarı değiştirilmiş olanlar kalır.
- Uygulama sayfasının Ayarlar sekmesinde Uygulama, Süreç, Sağlık denetimi ve Gelişmiş ayrı kartlar oldu, ikişer yan yana duruyor; Gelişmiş artık kapalı bir bölüm değil. Yeni uygulama penceresi aynı alanları tek sütunda göstermeye devam ediyor (aynı bileşen, `cards` seçeneği).
- Site sayfasında "Erişim ve yönlendirme" ile "Ayarlar" sekmelerindeki kartlar artık yan yana duruyor (geniş ekranda; telefonda alt alta).
- Site sayfasında sekmelerin sağındaki simge, siteyi yeni sekmede açıyor.
- Yönlendirme penceresinde alan adı yönlendirmesi seçenekleri kısaldı ("root → www", "www → root"); seçilen seçeneğin sitenin kendi adlarıyla yazılmış tam açıklaması alanın altında görünüyor.
- Sitenin bakım sayfası yeniden tasarlandı: tam ekran, Türkçe ve İngilizce, dışarıdan hiçbir şey yüklemeyen sade bir sayfa. Sahibin yazdığı metin varsayılan satırların yerine geçiyor; sitenin adı altta yazıyor.
- Arka plan işleri (dağıtım, yedekleme, kopyalama, güncelleme…) artık panel veritabanında tutuluyor. İş tepsisi ve iş pencereleri, günlükleri ve sonuçlarıyla birlikte, panel yeniden başladıktan sonra da görünüyor (son 200 iş, iş başına son 2000 satır). Panel yeniden başladığında süren işler "Yarıda kesildi" olarak bitiyor; bağlı dağıtım ve veritabanı dökümü kayıtları da "çalışıyor"da takılı kalmıyor. Yarıda kesilen iş kendiliğinden tekrarlanmıyor.
- Uygulama sayfasında Yeniden başlat, Yeniden yükle, Durdur ve Başlat artık simge düğmeleri olarak sekme satırının sağında duruyor ve her sekmede görünüyor. Genel bakış'ta "Çalışma ortamı…" ilk sırada. Sekme bileşeni (`PageTabs`) bunun için `buttons` alanı aldı; başka sayfalar da aynı yeri kullanabilir.
- Uygulamanın Dağıtım sekmesinde dağıtım adımları artık açık geliyor; görmek için düğmeye basmak gerekmiyor.
- Dağıtım adımlarının sonunda sabit bir "Başlat (pm2)" satırı var: son dağıtımda neyin başlatıldığını (ör. `package.json`, `ecosystem.config.cjs (web, worker)`) ve neyin hangi sırayla arandığını gösterir. Satırdaki "Dağıtımdan sonra başlat" anahtarı kapatılırsa dağıtım kurar, derler ve yeni sürümü bağlar ama uygulamayı başlatmaz; başlatma Genel bakış'tan yapılır. Geri alma ve yedekten dönme her zaman başlatır.

### Düzeltilenler
- Bir dağıtım sürerken webhook'tan gelen ve beklemeye alınan dağıtım yalnızca bellekte tutuluyordu; panel yeniden başlarsa kayboluyordu. Bekleyen işler artık kalıcı bir kuyrukta: açılışta sırayla başlatılıyor ve aynı hedefe gelen ikinci push ikinci bir kayıt açmıyor.
- Panel güncellemesi sağlık denetiminden geçemeyip eski sürüme döndüğünde veritabanı yeni sürümün şemasında kalıyordu; geriye uyumsuz bir migration eski sürümü açılmaz bırakabilirdi. Güncellemeden hemen önce veritabanının tutarlı bir kopyası alınıyor (`/var/backups/atc-server/pre-update-<kimlik>.db`, son 3'ü tutulur). Yeni sürüm yeni migration getirdiyse geri dönüşte bu kopya yerine konuyor. Yeni şemalı veritabanı silinmiyor, `panel.db.failed-<zaman>` adıyla kenarda kalıyor. Bu koruma, onu içeren sürümden yapılan ilk güncellemeyle birlikte devreye girer.
- Çalışma süresi kontrolleri, sitenin alan adı, uygulamanın portu ya da sitenin yayın durumu değişince güncellenmiyordu; eski adresi denemeye ve yayından kaldırılmış siteyi kontrol etmeye devam ediyordu. Artık her eşitlemede hedefin kendi adresini izliyor; adres değişince durum sıfırlanıyor. Kullanıcının elle girdiği adres korunuyor, ama hedefe artık ait değilse otomatik adrese dönülüyor. Yayında olmayan site "Site yayında değil" olarak görünüyor ve denenmiyor.
- Dakikalık görev ile "Şimdi kontrol et" aynı kontrolü aynı anda çalıştırabiliyordu (çift örnek, durum ve bildirim yarışı). Çalışan bir kontrol yeniden başlatılmıyor; ikinci çağrı süren denemenin sonucunu alıyor. Deneme sırasında adresi ya da ayarı değişen kontrolün sonucu yazılmıyor.
- Çalışma süresi kontrolü yönlendirme yapan (ör. http → https, / → /login) sağlıklı bir siteyi kapalı sayıyordu: denetim 3xx cevabı başarılı kabul ediyor ama istek bu cevapta hata veriyordu. 3xx artık izlenmeden başarılı sayılıyor; anahtar kelime aranan bir kontrolde ise hangi adrese yönlendirdiği yazılıyor.
- Sunucu sayfasındaki bellek grafiğinin ekseni, seçili aralıktaki en yüksek kullanıma göre ölçekleniyordu; bellek artırıldıktan sonra eski tepe değer (ör. 3.7 GB) en üstte kalıyordu. Ölçek artık sunucunun toplam belleği.
- Kalıcı yapılan bir `ecosystem.config.*` dosyası yollarını `__dirname` ile yazıyorsa, yeniden başlatma ve dağıtım "apps[0]: relative path" hatasıyla duruyordu. Dosya artık bağlantının durduğu sürüm klasöründeymiş gibi değerlendiriliyor.
- Kalıcı yapılan bir yapılandırma dosyası (ör. `ecosystem.config.cjs`) uygulamanın Dosyalar sekmesindeki yapılandırma dosyaları listesinden kayboluyordu. Artık "Kalıcı (shared)" etiketiyle listeleniyor; düzenleme `shared/` altındaki asıl dosyaya yapılıyor, böylece kaydetmek bağlantıyı bozmuyor.
- Silme ve onay pencereleri artık iş bitene kadar açık kalıyor: düğme dönüyor, üstteki yükleme çubuğu ilerliyor; pencere ancak liste güncellendiğinde kapanıyor. Önceden uygulama silinirken pencere hemen kapanıyor, birkaç saniye hiçbir şey olmamış gibi görünüyordu.
- Bütün form gönderimleri (kaydet, sil, başlat, durdur…) ve kullanıcının başlattığı okumalar (günlük, geçmiş, depo ve dal listesi, imaj arama, dosya gezgini…) üstteki yükleme çubuğunu gösteriyor; sayfa verisi yeniden gelene kadar sürüyor.
- Uygulamayı Genel bakış'tan yeniden başlatmak ya da durdurduktan sonra başlatmak artık Ortam sekmesinde kaydedilen değişkenleri uygular. Önceden düz bir `pm2 restart` yapılıyordu ve yeni değerler ancak bir sonraki dağıtımda sürece geçiyordu. Yeniden başlatma artık dağıtımın son adımıyla aynı şekilde (aynı başlangıç dosyası kuralı, güncel ortam, bellek sınırı ve örnek sayısı) şu anki sürümü başlatır; kod çekmez, kurmaz, derlemez. Onay pencereleri bunu ve başlatılacak dosyanın nasıl bulunduğunu açıkça yazıyor.

### Geliştirme
- E2E tek işçiyle çalışıyor; sayı çekirdek sayısından bağımsız. 4 çekirdekli makinede Playwright varsayılanı 2 işçiye çıkmıştı ve ortak sahte sunucuyu paylaşan dosyalar aynı anda koşup birbirinin nesnelerini sayıyordu.
- Grafik ve izleme dönem adları (1 saat, 24 saat, 7 gün, 30 gün) tek yerden geliyor; Sunucu, İzleme ve uygulama grafikleri aynı adları kullanıyor.
- Performans bütçesi testi (`npm run test:budget`, tam testte de koşar): sayfaların yüklediği JavaScript (sıkıştırılmış) sabit sınırların altında kalmalı; aşılırsa test en büyük dosyaları sayar.

## [1.18.6] - 2026-12-18

### Düzeltilenler
- Kaydırma çubukları daha ince ve temaya uygun: koyu temada koyu gri, açık temada açık gri. Sayfa temasını tarayıcıya bildiriyor; iPhone ve Mac'in kendi çizdiği kaydırma göstergeleri ve form denetimleri de temaya uyuyor.

### Geliştirme
- Erişilebilirlik taraması telefon görünümünde yalnızca varsayılan koyu temada; iki tema masaüstünde taranıyor.

## [1.18.5] - 2026-12-18

### Değişenler
- Sol menü: çıkış simgesi beyaz ve uygulama adının satırında en sağda; en altta kullanıcı adı, aynı satırın sonunda dil ve tema düğmeleri.

### Düzeltilenler
- Kurulu uygulamada (iPhone) pencereler durum çubuğunun altına girmiyor; çentik ile alt çizgi arasındaki alanda ortalanıyor ve o alandan uzun olanların içi kayıyor. Telefonda tam ekran açılan pencerelerin içeriği çentiğin altından başlıyor.
- iPhone'da kurulu uygulamada klavye bir kez açıldıktan sonra ekran yüksekliği kısa okunuyordu (pencereler yukarıda, menü kısa kalıyordu); yükseklik artık ekranın kendisinden alınıyor.

### Geliştirme
- Uçtan uca testlerde telefon görünümü yalnızca ekran düzenini sınayan testleri koşuyor; genişlikten bağımsız akışlar bir kez, masaüstünde koşuyor.

## [1.18.4] - 2026-12-18

### Eklenenler
- Bildirim kanalı menüsünde "Bekleyenleri temizle…": kanalda gönderilmeyi bekleyen ve gönderilemeyen bildirimler, kaç tane olduğunu söyleyen bir onaydan sonra gönderilmeden silinir. Kanalın ayarları ve olay geçmişi kalır.
- Menü başlığında çalışan sürüm yazıyor ("Menü - v1.18.4").

### Düzeltilenler
- "Olayları temizle" silinen olayların bekleyen gönderimlerini de siliyor; olayı silinmiş gönderimler kuyruktan kendiliğinden atılıyor (kanallarda kalan "bekliyor" etiketi kalkıyor).
- Kurulu uygulamada açılış ekranı yalnızca uygulama açılırken görünüyor; sayfa yenilenince ya da aşağı çekip yenileyince artık görünmüyor (uygulama kapanıp açılıyormuş gibi duruyordu).

## [1.18.3] - 2026-12-18

### Düzeltilenler
- Tarayıcı bildirimleri: iPhone ve Mac'te (Apple bildirim servisi) gönderimler "BadWebPushTopic" ile reddediliyordu. Aynı olayın yeni bildiriminin eskisinin yerine geçmesini sağlayan konu değeri artık her servisin kabul ettiği biçimde.

## [1.18.2] - 2026-12-18

### Düzeltilenler
- Tarayıcı bildirimleri: panel yeniden kurulduğunda ya da anahtarları yenilendiğinde tarayıcıda kalan eski abonelik yeniden kullanılıyordu; test bildirimi her cihazda "HTTP 400" ile reddediliyordu. Eski anahtarla yapılmış abonelik artık kendiliğinden yenileniyor (panel açılınca ya da Bildirimler sayfasında), yeniden açıp kapatmak gerekmiyor.
- Tarayıcı bildirimleri: abonelik tarayıcı tarafından yenilendiğinde gönderilen kayıt reddediliyordu; artık kabul ediliyor.
- Tarayıcı bildirimleri: bir gönderim reddedilince hatada yalnızca "HTTP 400" değil, bildirim servisinin verdiği neden de yazıyor. İmza konusu artık yalın https adresi.
- Telefonda sol menü sayfanın içeriği ne olursa olsun ekranın tamamı yüksekliğinde açılıyor; menü ekrana sığmazsa kendi içinde kayıyor. Kurulu uygulamada menü çentik ve durum çubuğunun altında kalmıyor.

## [1.18.1] - 2026-12-18

### Düzeltilenler
- Panel sürüm güncellemesi: ilerleme penceresi kapatılınca güncelleme artık öteki işler gibi sağ alttaki iş tepsisine düşüyor. Başka bir sayfaya geçince ya da Panel ana sayfasındaki pencere kapanınca da kaybolmuyor; tepsiden aynı ilerleme (aşama, günlük, sonuç) açılıyor. Biten güncelleme sonucu ile birlikte birkaç saat tepside kalıyor.

## [1.18.0] - 2026-12-18

### Eklenenler
- Panel uygulama olarak (PWA): Ayarlar › Genel › "Uygulama olarak kullan" kartı. Tarayıcı yükleme öneriyorsa "Uygulamayı yükle…" düğmesi, iPhone ve iPad'de Safari adımları, diğer tarayıcılarda menüdeki yükleme ögesi gösteriliyor. Panel HTTP ile açıksa yükleme, güncelleme ve bildirimlerin neden HTTPS istediği yazıyor.
- Yeni sürüm uyarısı: panel güncellenince açık sayfalarda "Panelin yeni sürümü hazır · Yenile" çıkıyor. Yeni sürüm ancak "Yenile"ye basınca devreye giriyor; doldurulan bir form kendiliğinden kaybolmuyor.
- Sunucuya ulaşılamıyor ekranı: bağlantı kesilince ya da panel yeniden başlarken sunucudan hiçbir veri içermeyen bir ekran çıkıyor ve bağlantı gelince sayfa kendiliğinden geri açılıyor. Cihazda sayfa ya da veri saklanmıyor; önbellekte yalnızca panelin kendi dosyaları ve simgeler var.
- Yüklü uygulamada: simgede açık uyarı sayısı (bildirim gelince uygulama kapalıyken de güncelleniyor), simgeye basılı tutunca Sunucu, Uygulamalar, Bildirimler ve Terminal kısayolları, açılış ekranı, iPhone çentiği ve alt çubuk için güvenli alan, sayfanın en üstünde aşağı çekip yenileme (kısa çekiş verileri, uzun çekiş sayfayı yeniler).

### Düzeltilenler
- Varsayılan yedek deposu, panel açılışı ile restic kurulumu aynı anda depoyu oluşturmaya kalkınca açılamaz hale gelebiliyordu ("config or key … is damaged"). Aynı yere yapılan depo oluşturmaları artık sırayla yapılıyor; ikincisi hazır depoyu bulup parolasını doğruluyor. Debian 13 sistem testinde bulundu.
- Testlerde uygulama dağıtımı, sahte motorda çökecek süreç olmadığı halde her seferinde 3 saniye bekliyordu; tam E2E turu yaklaşık bir dakika kısaldı.

## [1.17.0] - 2026-12-18

### Eklenenler
- Panel › Kurulum durumu: açık satırlar sayfa değiştirmeden pencerede ayarlanıyor. Otomatik yedek (aç/kapat ve zamanlama), iki adımlı doğrulama (QR kodu ve kurtarma kodları), bildirim kanalı ekleme (eklenince bildirimden "Test gönder") ve Caddy (durum, başlat/yeniden başlat, ayrıntılar). Pencereler, ilgili sayfadaki kart ve formların aynısını gösteriyor.
- Güvenlik › Kullanıcılar › Anahtar ekle: pencere iki sekmeli. "Manuel"de açık anahtarı yapıştırırsınız; "Otomatik"te sunucu bir Ed25519 anahtar çifti üretir, açık anahtarı kullanıcıya ekler, gizli anahtarı bir kez indirmeniz için verir. Gizli anahtar sunucuda saklanmaz, günlüğe ve denetim kaydına yazılmaz. Pencere, dosyayı yerine koyma, isteğe bağlı parola koyma ve bağlanma komutlarını macOS/Linux ve Windows için gösterir.
- Ayarlar › Güncellemeler › Kurulu sürümler: her satırda sürüm notları ikonu. Notlar o sürümün kendi klasöründeki CHANGELOG'dan okunur; GitHub'a gitmez, özel depoda da çalışır.

### Değişenler
- Servis sayfası: birimin günlüğü "Canlı akış" ile sayfada canlı izlenebiliyor (Servisler › Günlük'teki parçanın aynısı).
- Docker › Kapsayıcılar: satır menüsündeki "Günlükler…" kapsayıcının günlüğünü sayfadan çıkmadan, canlı olarak pencerede açıyor.
- Veritabanları: Docker kurulu değilse Docker'ı bu sayfadan kurabilirsiniz; Docker sayfasındaki kurulum kartının aynısı.
- Yedekler › Depo ekle: "Uzak disk ekle…" Sunucu › Diskler'deki formu depo penceresinin üstünde açıyor; disk bağlanınca depo penceresine dönülüyor.
- Uygulama ayarları ve yeni uygulama: disk sınırları sunucuda kapalıyken alanın altında "Disk sınırlarını aç…" var; Sunucu › Diskler'deki kota kartı pencerede açılıyor.
- Depoyu incele ve Node sürümleri: deponun istediği aralığı karşılayan en yakın, hâlâ desteklenen LTS sürümü öneriliyor (örneğin ">=22.17" için v22). Aralıkta LTS yoksa en yeni kararlı sürüm bir uyarıyla öneriliyor; LTS sürümlerin yanında "LTS" etiketi var.
- Panel ve Sunucu › Ayarlar: "Güncellemeleri aç…" bekleyen paket güncellemelerini sayfa değiştirmeden pencerede açıyor; pencerede Servisler › Güncellemeler bölümünün aynısı var (paket listesi, "Tümünü yükselt", yeniden başlatma uyarısı).
- Panel: "Sürüm güncellemelerini aç…" panelin sürüm durumunu ve "Güncellemeyi başlat" düğmesini pencerede gösteriyor.
- Kurulu sürümler: "Bu sürüme dön" düğmesi ikon oldu.
- Anahtar ekleme penceresi orta boyda açılıyor; komutların soldaki boşluğu kalktı.
- Sürüm notlarında başlıklar ve maddeler biçimli gösteriliyor (önceden ham Markdown).

### Düzeltilenler
- Depoyu incele, Node'un ön sürümlerini (ör. v27.0.0-alpha) öneriyordu ve "Şimdi indir" bu sürümle "bilgiler geçersiz" hatası veriyordu. Ön sürümler artık hiç önerilmiyor.
- Ayarlar › Güncellemeler: panel güncellemesi sürerken ilerleme penceresi kapatılınca geri açılamıyordu. Kartta artık "güncelleme sürüyor" notu ve "İlerlemeyi göster…" düğmesi var.

## [1.16.1] - 2026-12-18

### Değişenler
- Yedekler: ilk kurulumda plan hazır seçeneklerle geliyor: otomatik yedek açık, her gece 03:00; doğrulama haftalık Pazar 05:00; saklama kuralı "Dengeli" (son 7 yedek, 4 haftalık, 6 aylık). Önceden varsayılanlar hiçbir hazır seçeneğe uymadığı için "Özel" görünüyordu.
- Ayarlar › Güvenlik: oturumlar solda, iki adımlı doğrulama sağda.

### Düzeltilenler
- Panel ziyaretçinin adresi yerine Caddy'nin adresini (127.0.0.1) görüyordu: fail2ban'deki "Benim IP'mi ekle" 127.0.0.1 öneriyordu; oturum listesi, denetim kaydı ve giriş denemesi sınırları da herkesi aynı adres sayıyordu. Artık Caddy'nin ilettiği gerçek adres kullanılıyor.

## [1.16.0] - 2026-12-18

### Eklenenler
- Uygulamalar: isteğe bağlı disk sınırı (Ayarlar sekmesi, MB ya da GB). Sınır Linux'un kullanıcı kotasıyla uygulanır: uygulamanın bütün dosyaları (sürümler, kalıcı yollar, günlükler) sınırı geçemez. Genel bakışta doluluk çubuğu; %80'de uyarı, %95'te kritik uyarı ve "Uygulama disk sınırı dolmak üzere" bildirimi. Sınır mevcut kullanımın altına çekilirken alan uyarıyor.
- Sunucu › Diskler: "Disk sınırları" kartı. Kotayı yeniden başlatmadan tek işle açıyor: quota paketi, /etc/fstab'a kullanıcı kotası (eski dosya yanında saklanır, bağlama reddederse geri konur), yeniden bağlama ve ilk sayım. Kapsayıcıda, XFS'te ve kotasız dosya sistemlerinde nedenini söylüyor ve hiçbir şeyi değiştirmiyor.
- Dağıtım hatası açıklaması: uygulama kendi disk sınırına ulaştığında "Uygulamanın disk sınırı doldu" diyor (sunucu diski dolu uyarısından ayrı).

### Değişenler
- Yedekler: otomatik yedek planı yeni kurulumda açık geliyor (her gece 03:30, sunucudaki varsayılan yerel depoya). Planı hiç kaydetmemiş sunucularda güncellemeden sonra da açık olur; kapatmak için Yedekler › Plan'daki anahtar yeterli.
- Ayarlar › Güvenlik: iki adımlı doğrulama ve oturumlar kartları geniş ekranda yan yana duruyor.

## [1.15.0] - 2026-12-18

### Eklenenler
- Güvenlik › fail2ban: "Asla yasaklanmayacak IP'ler" alanı (fail2ban `ignoreip`). Her satıra bir IP ya da ağ (10.0.0.0/24) yazılır; listedeki adresler kaç kez yanlış giriş yapsa da yasaklanmaz, şu an yasaklıysa kaydedince yasakları kalkar. "Benim IP'mi ekle" düğmesi paneli açtığınız adresi tek tıkla ekler.

### Değişenler
- Güvenlik › SSH: "Parola ile giriş" ve "Root girişi" açıklamaları hangisinin kime uygulandığını söylüyor: biri bütün kullanıcılar için, diğeri yalnızca root için.

## [1.14.0] - 2026-12-18

### Eklenenler
- Uygulamalar: "Depoyu incele" deponun istediği Node sürümü sunucuda yoksa "Node vX'i şimdi indir" düğmesini gösteriyor. İndirme pencereden çıkmadan yapılıyor, günlüğü öneri kutusunda akıyor; bitince sürüm kurulu olarak seçiliyor.
- Güvenlik › fail2ban: açma/kapama anahtarı. Kapatınca hizmet durur ve açılışta başlamaz, yasaklar kalkar; ayarlar ve paket korunur, yeniden açmak için kurulum gerekmez.
- Uygulamalar: yeni uygulama penceresinde "Depoyu incele" düğmesi var. Panel depoyu geçici bir klasöre çekip okur, depoya bir şey yazmaz. İstenen Node sürümünü `.nvmrc`, `.node-version`, `.tool-versions`, `volta` ya da `engines` alanından alır. Örnek ortam dosyasındaki değişkenleri doldurulmuş olarak gösterir; parola ve anahtarlar için rastgele değer üretir. SQLite dosyalarını ve yükleme klasörlerini kalıcı yol olarak önerir. Her önerinin hangi dosyadan geldiği yazar ve değiştirilebilir.
- Uygulamalar: seçilen Node sürümü sunucuda yoksa dağıtım onu önce indirir.
- Uygulamalar: başarısız bir dağıtımın ya da işin günlüğünün üstünde nedenin açıklaması var. Panel günlükten eksik ortam değişkenini, uymayan Node sürümünü, package.json ile uyuşmayan kilit dosyasını, biten belleği ya da diski, dolu portu, porta yanıt vermeyen uygulamayı, bulunamayan paketi ve erişilemeyen depoyu tanır; her biri için ne yapılacağını yazar.
- Uygulamalar: çalışan uygulama sürüm klasörüne dosya yazdıysa Genel bakış sekmesi "Bu dosyalar sonraki dağıtımda kaybolur" der. Klasörleri yeni dosya sayısıyla listeler; "Kalıcı yap…" o klasörü dosyaları silmeden shared/ altına taşır ve her sürüme bağlar.

### Değişenler
- Yedekler › Plan: sıklık ya da cron değiştikçe "Sonraki çalışmalar" ve "Sonraki doğrulama" kaydetmeden önce güncelleniyor (sunucunun saatine göre hesaplanır); geçersiz bir cron yazarken bu hemen söyleniyor.
- Güvenlik › fail2ban: "Bulma süresi"nin adı "Hata sayma süresi" oldu; üç ayarın her biri ne anlama geldiğini örnekle anlatıyor.
- Güvenlik › Kullanıcılar: "Anahtar ekle" penceresi anahtarın nasıl üretileceğini adım adım anlatıyor. Anahtar üretme, açık anahtarı gösterme (macOS/Linux ve Windows PowerShell) ve bağlanma komutları kopyalama düğmesiyle veriliyor; bağlanma komutunda kullanıcı adı, sunucu adresi ve SSH portu hazır yazılı.
- Güncellemeler: yükseltme çıktısı kartı bekleyen güncellemeler listesinin üstünde.
- Kurulum: yedekleme aracı restic artık kurulumla birlikte gelir (sabit sürüm, sha256 özeti denetlenerek indirilir); Yedekler sayfasında ayrıca kurmak gerekmez. İndirme kurulum sırasında başarısız olursa sayfadaki "restic'i kur" düğmesi yedek yol olarak kalır. Güncellemeler de eksikse kurar.
- Uygulamalar: başlangıç dosyası, başlatma argümanları ve kalıcı yollar "Gelişmiş ayarlar" düğmesinin arkasında. Panel bunları depodan bulduğu için çoğu uygulama onlara gerek duymaz. Bir alanda hata varsa bölüm kendiliğinden açılır. Dağıtım sekmesindeki dağıtım adımları da "N adımı göster" ile açılır.

### Düzeltilenler
- GitHub hesabı ekleme: "GitHub ile yetkilendir"de GitHub istemci kimliğini tanımadığında panel "Depo bulunamadı ya da anahtarın bu depoda yönetici yetkisi yok" diyordu. Artık kimliğin tanınmadığını ya da uygulamada cihaz onayının kapalı olduğunu açıkça söylüyor.
- Onay pencereleri: tehlikeli işlemlerin onay penceresinde "Vazgeç" de işlemi çalıştırıyordu (örneğin yedeğin içindekilerinden geri yükleme). Bu, panelin tüm onay pencerelerinde düzeltildi.
- Güvenlik › SSH: root girişi "Yalnızca anahtar" olarak kaydedilirken root'un anahtarı olup olmadığına bakılmıyordu. Anahtar yoksa artık kaydedilmiyor ve alanın altında nedeni yazıyor; ajan da aynı denetimi yapıyor.
- Giriş: panelde HTTPS kapalıyken giriş ekranı `https://` ile açıldığında (ya da önünde Cloudflare gibi bir vekil varken) giriş yapılamıyor, ekranda "İstek gönderilemedi" yazıyordu. Panel artık kendi alan adından gelen isteği adres `http` ya da `https` olsun kabul ediyor; başka sitelerden gelen istekler yine reddediliyor. Reddedilen bir istekte "sunucuya ulaşılamıyor" yerine gerçek neden yazıyor.
- Güncellemeler: sunucu yeniden başlatıldıktan sonra panel yeniden yanıt verse de ekran "Sunucu yeniden başlatılıyor"da kalıyordu, sayfayı elle yenilemek gerekiyordu. Ekran artık panelin ne zamandır açık olduğuna bakıyor; yeniden başlatmadan sonra açılmış bir panel görünce sayfayı kendisi yeniliyor.
- Ana sayfa: panelin alan adı eklendikten sonra sertifika alındığı halde kurulum kartı birkaç dakika "Sertifika bekleniyor" diyordu; sertifika görünmüyorsa kart Caddy'ye yeniden soruyor.
- Uygulamalar: sürüm klasörüne yazılan dosyalar uyarısı, uygulamanın kendini yeniden derlediği durumda derleme çıktısını, kaynak klasörünü ve kilit dosyalarını da "kaybolacak" sayıyordu; bunlar artık sayılmıyor.

## [1.13.0] - 2026-12-18

### Eklenenler
- Ayarlar › Güvenlik: oturum süresi seçilir: 1 gün, 7 gün, 30 gün, 4 ay ya da süresiz. Panel bu süre boyunca kullanılmazsa yeniden giriş istenir; yeni süre açık oturumlara da uygulanır.
- Güvenlik: Docker portları tüm adreslere açıksa (compose'da `0.0.0.0:8080:80` gibi) güvenlik duvarı sekmesi ve bulgu listesi uyarır. Docker bu bağlantıları duvar kurallarından önce geçirir.

### Değişenler
- Parola değişince bu tarayıcı dışındaki tüm oturumlar kapanır.
- Başka bir siteden gönderilen değişiklik istekleri JSON dahil reddedilir; eskiden yalnızca form gönderimleri denetleniyordu.
- HTTPS ile açılan panel tarayıcıya yalnızca HTTPS kullanmasını söyler (HSTS, 30 gün).

### Düzeltilenler
- Oturum kapatıldığında, sonlandırıldığında ya da süresi dolduğunda açık terminal ve canlı akışlar birkaç saniye içinde kesilir ve o oturumun kabuğu kapanır. Eskiden bağlantı açık kalıyordu.
- Güvenlik duvarında bir kural silinince IPv6 eşi de silinir; eskiden port IPv6 üzerinden açık kalıyordu.
- `//` ile başlayan adresler sunucu hatası yerine giriş sayfasına ya da 404'e gider.

## [1.12.0] - 2026-12-18

### Eklenenler
- Yedekler: açılmış bir yedeğin "İçindekiler" sayfası siteleri, uygulamaları, veritabanlarını, Docker yığın ve kapsayıcılarını ve panel ayarlarını listeler. "Geri yükle…" seçileni dosyaları, kaydı ve bağlantılarıyla yerine koyar. Şimdiki hali önce kenara alınır; geri gelen çalışmazsa eski hali döner, çalışırsa eskisi silinir.
- Yedekler: uygulamaların ve sitelerin yayındaki sürümü de yedeğe girer; eskiden yalnızca yüklenen dosyalar ve ayarlar alınıyordu.
- Yedekler: panelden açılan yığın ve kapsayıcıların birimleri yedeklenir. İçlerindeki PostgreSQL, MySQL ve MariaDB çalışırken kopyalanmaz, tutarlı bir döküm olarak alınır. Panel dışında oluşturulanlara dokunulmaz.

### Değişenler
- Panel koyu temayla açılır. Açık temayı seçenlerin tercihi korunur.
- Yedekler: anlık görüntüdeki "Geri yükle…" artık "Yedeği aç…" adını taşır; yedeği ayrı bir klasöre açar ve sunucudaki hiçbir şeyi değiştirmez.

### Düzeltilenler
- Veritabanları: oluşturma işi, veritabanı gerçekten yanıt verene kadar bekler. Eskiden erken "tamamlandı" deniyor, hemen alınan yedek başarısız olabiliyordu.
- Dağıtım: başlayamayan uygulamanın çıktısında yalnızca bu başlatmanın hataları görünür; eski günlük satırları karışmaz.

## [1.11.0] - 2026-12-17

### Eklenenler
- Docker: bir kapsayıcıya ya da yığının her servisine "Site ekle…" ile alan adı bağlanır. Dışarıya port açmak gerekmez; kapsayıcı yeniden oluşturulup adresi değişse de site çalışmaya devam eder. Bağlı siteler kapsayıcılarda, yığınlarda ve durdurma, silme onaylarında görünür.
- Siteler: yeni "Docker" türü. Program ziyaretçiyi başka bir adrese yönlendiriyorsa (WordPress'in site adresi gibi) panel bunu site eklenirken söyler.
- Docker: indirilmiş daha yeni bir imajı olan kapsayıcı ve yığınlarda "Güncelleme hazır" rozeti. Panelden oluşturulan kapsayıcılar da tek adımda güncellenir.
- Veritabanları: "Güncellemeleri indir ve uygula…" önce veritabanını yedekler, sonra aynı verilerle yeni imajla başlatır.

### Değişenler
- Yığınlar: "İmajları çek" yerine "Güncellemeleri indir ve uygula…". Yeni imajlar indirilir ve yalnızca imajı değişen kapsayıcılar yeniden oluşturulur; eskiden indirilen imaj, yığın yeniden başlatılana kadar kullanılmıyordu.

### Düzeltilenler
- Docker: imajın yeni sürümü indirilince kapsayıcının yanında imaj adı yerine uzun bir kimlik görünüyordu.
- Kapsayıcı konsolu: içinde kabuk olmayan imajlarda konsolun neden açılmadığı açıklanır.

## [1.10.0] - 2026-12-17

### Eklenenler
- Uygulamalar: package.json içinde start betiği olmayan projeler de açılır. Panel derleme çıktısını tanır: SvelteKit, Nuxt ve Astro sunucularını başlatır, yalnızca dosya üreten projelerin (Astro, Vite, Next.js dışa aktarımı…) klasörünü yayınlar.
- `npm run test:os` her işletim sisteminde siteleri, uygulamaları, GitHub'daki açık projeleri, veritabanlarını, Docker yığınlarını ve yedekleri de dener; sistemi yeniden başlatıp hepsine bir daha bakar.

### Değişenler
- Dosyalar: terminal simgesi sayfadan ayrılmadan, bulunulan klasörde bir terminal penceresi açar. Uygulamanın dosyalarında uygulamanın kendi hesabıyla bağlanır.
- Terminal ve kapsayıcı konsolu da öbür sayfalarla aynı sıkı içerik güvenliği politikasıyla (CSP) çalışır.

### Düzeltilenler
- Sunucu yeniden başlarken panel ajandan önce açılırsa ilk başlatması hata veriyor ve panel birkaç saniye geç geliyordu.
- Telefonda menüden bir sayfa seçilince menü kendiliğinden kapanır.
- Terminal: bir uygulamanın hesabıyla açılan terminalde `node`, `npm`, `pnpm`, `yarn` ve `bun` bulunmuyordu. Artık uygulamanın kendi Node sürümü ve ortam değişkenleriyle açılır.
- Uygulamalar: pnpm 12 kullanan projelerin paket kurulumu `unexpected value 'false' for '--prod'` hatasıyla bitiyordu.
- Uygulama › Dağıtım: bir package.json betiği çalıştırıldıktan ya da penceresinden vazgeçildikten sonra "Çalıştır…" düğmeleri sayfa yenilenene kadar tepki vermiyordu.

## [1.9.0] - 2026-12-17

### Eklenenler
- Debian 12 ve 13 ile Ubuntu 26.04 desteklenir. `npm run test:os` paneli temiz sistemlere kurup sisteme özgü bütün işlemleri çalıştırır.
- Yedekler › Anlık görüntüler: zaten açılmış bir dosya ya da veritabanı yedeği yeniden açılmak istenirse panel uyarır ve yerini gösterir. "Sil ve yeniden aç" önce yenisini açar, sonra eskisini siler.
- Siteler: her satırda siteyi canlı adresinde, yeni sekmede açan simge vardır. Yayını kapalı sitelerde görünmez.

### Düzeltilenler
- Arka plan işleri: pencerede işler arasında gezerken "Çıktı bekleniyor" yazısı bir an görünüp ekranı titretiyordu; biten işin rozeti de bir an "sürüyor" oluyordu.
- Yedekler: telefonda anlık görüntünün saati ortadan bölünmez.
- Yedekler: depodan ikinci kez alınan veritabanı yedeği aynı dosyayı gösteren ikinci bir satır açıyordu; birini silmek diğerini de bozuyordu.
- Listeler: telefonda uzun kayıt adları ve site adresleri yandaki sütuna taşmaz, alt satıra geçer.
- Siteler: HTTPS rozeti kısaldı ("HTTPS · tarih"); telefonda anahtarın altına girmez.
- Ubuntu 24.04: sunucuya henüz SSH ile bağlanılmamışken SSH ayarları okunamıyor, bu yüzden güvenlik duvarı açılamıyor ve fail2ban kurulamıyordu.
- fail2ban kurulumu, servis henüz açılırken yeniden başlatıldığı için ara sıra hatayla bitiyordu.
- SSH ayarı uygulanamazsa eski ayara dönülür.
- Güvenlik › Güvenlik duvarı: kaynak adresi yazılmadan kural eklemek `Wrong number of arguments` hatası veriyordu.

### Değişenler
- İşletim sistemine özgü her şey (paketler, güvenlik duvarı, otomatik yamalar, diller, Docker deposu) tek bir katmanda toplandı; yeni bir işletim sistemi bir profil dosyası ve kurulum betiğinde bir satırla eklenir. Adımlar: `docs/YENI-ISLETIM-SISTEMI.md`. Ubuntu'da panel aynı çalışır.
- Yedekler › Anlık görüntüler: "Dökümü çek" işleminin adı "Veritabanının yedeklerine ekle" oldu; pencere yedeğin hangi sayfada listeleneceğini yazar. Panel her yerde "döküm" yerine "yedek" der.
- Yedekler: "Zamanlanmış" sütununun adı "Otomatik yedek" oldu; saklama kuralının her alanı neyi koruduğunu yazar.
- Kurulum ve `npm run doctor` sonunda sunucunun panelin gereksinimlerine uyduğu denetlenir.
- Paket kurulumları, o sırada başka bir paket işlemi sürüyorsa hata vermek yerine iki dakikaya kadar bekler.
- Ayarlar › Bağımlılıklar: `ufw` satırı "Güvenlik duvarı" adıyla görünür; paketin adı kaynak sütunundadır.

## [1.8.0] - 2026-12-17

### Eklenenler
- Sunucu › Ayarlar: DNS sunucuları panelden ayarlanır. Her adres önce denenir; yanıt vermeyen varsa hiçbir şey değişmez, kayıttan sonra adlar çözülemezse eski ayara dönülür. Boş bırakılırsa ağın verdiği sunucular kullanılır.
- Sunucu › Ayarlar: güvenlik yamalarının saati seçilir. İstenirse sunucu, bir yama gerektirdiğinde seçilen saatte kendiliğinden yeniden başlar (kapalı gelir).
- Sunucu › Ayarlar: takas alanının ne kadar kullanılacağı ve sistem dili seçilir. Dil kurulu değilse önce kurulur.

### Düzeltilenler
- Yedekler: sayfa açıklaması her deponun şifreli olduğunu söylüyordu; yalnızca parolası olan depolar şifrelidir.
- Onay pencereleri: panele ulaşılamadığında sayfanın yerine hata sayfası geliyordu; artık sayfa kalır, hata bildirim olarak görünür.

### Değişenler
- Anahtarlar, bilgi kutuları, açıklama yazıları, yeni parola alanları ve boş liste görünümleri her sayfada aynı ortak parçadan çizilir. Form içindeki anahtarlar ayar satırlarıyla aynı düzendedir.

## [1.7.1] - 2026-12-17

### Eklenenler
- Her sunucunun kendi yedek deposu vardır: `/var/backups/atc-restic`. Kendiliğinden kurulur, listede "Varsayılan" yazar ve bağlantısı kaldırılamaz. Klasör ve içindekiler Dosyalar sayfasından silinemez, taşınamaz, yeniden adlandırılamaz. Orada açılamayan eski bir depo varsa silinmez, `atc-restic-old-…` adıyla yanına alınır.
- Yedekler › Depolar: bağlantı kaldırılırken "Yedek dosyalarını kalıcı olarak sil" seçilebilir; kutu her zaman işaretsiz gelir. İşaretlenirse önce dosyalar silinir, sonra depo listeden kalkar; silinemezse depo listede kalır. Klasördeki başka dosyalara dokunulmaz.

### Değişenler
- Yedekler › Depolar: depo, sunucuya ekli disklerden seçilir; SFTP ve S3 bağlantı bilgisi burada artık sorulmaz. Yeni disk yalnızca Sunucu › Diskler sayfasından eklenir. Önceden bağlanmış SFTP ve S3 depoları çalışmaya devam eder.
- Yedekler › Depolar: deponun boyutu ve anlık görüntü sayısı adının yanında yazar.

### Düzeltilenler
- Ana sayfa: kurulum listesi artık yedek deposunun varlığını değil, zamanlanmış yedeğin açık olup olmadığını gösterir.
- Sunucu › Ayarlar: takas alanının boyutu, dosyanın adı ne olursa olsun değiştirilebilir. Ubuntu kurulumunun oluşturduğu `/swap.img` için "not managed by the panel" hatası veriyordu.
- Arka plana bırakılan iş bitince sayfa kendiliğinden yenilenir; eskiden yalnızca iş penceresi açıkken yenileniyordu. İş sürerken okunmaya başlanmış eski sayılar da artık saklanmaz.
- Takas değişirken yeni dosya açılmadan eskisi kapatılmaz; disk ya da bellek yetmiyorsa hiçbir şey değişmeden nedeni yazılır.

## [1.7.0] - 2026-12-17

### Eklenenler
- Yedekler › Depolar: istediğiniz kadar yedek deposu bağlanır; yerel klasör, takılı ya da uzak disk, SFTP ve S3. Klasör diskten başlayarak seçilir. Zamanlanmış yedek, açık olan her depoya sırayla alınır; biri başarısız olursa diğerleri sürer. Var olan depo kendiliğinden listeye geçer.
- Şimdi yedekle ve Depoyu doğrula: hangi depolar için çalışacağı seçilir.
- Siteler: satır menüsünden "HTTPS'i aç…" ve "HTTPS'i kapat…"; Sertifikalar sekmesinde "Sertifika iste…". Sertifikanın alınışı canlı izlenir; alınamazsa HTTPS kendiliğinden kapanır ve site http ile açılmaya devam eder.
- Uygulama › Dağıtım: her adımın başında bir anahtar. Kapatılan adım listede kalır, dağıtımda atlanır.
- Uzun işler durdurulabilir: yedekleme, geri yükleme, kopyalama, arşivleme, silme.

### Değişenler
- Ağır işler (yedekleme, kopyalama, arşiv, silme, uygulama derlemesi, paket kurulumu) ayrı, düşük öncelikli işçilerde çalışır. Ne kadar sürerlerse sürsünler siteler, veritabanları ve panel önceliklidir; belleğin en çok dörtte üçünü kullanabilirler.
- Yedekleme, geri yükleme ve veritabanı dökümünde süre sınırı yok.
- Arka plan işleri büyük bir pencerede açılır: solda liste, sağda seçilen işin canlı çıktısı; telefonda tam ekran.
- Ana sayfadan girişe yönlenince adres sade `/login` olur.
- Menüdeki logo ve ad ana sayfaya götürür. Menü, sekme, düğme ve etiket yazıları seçilmez.
- Bütün formlar tek ortak koddan gönderilir.

### Düzeltilenler
- Yedekler: diski bağlı olmayan bir depoya yedek alınmaz; önceden yedek, sunucunun kendi diskine yazılabilirdi.
- Yedekler: yavaş bir depo sayfanın açılmasını bekletiyordu.
- Yedekler › Plan: zamanlama açılınca "kapatıldı" yazıyordu.
- Panel yeniden başlayınca yarıda kalan yedek sonsuza kadar "çalışıyor" görünüyordu.
- Giriş ve kurulum sayfalarında bildirimler görünmüyordu.
- Formlar: sunucuya ulaşılamadığında bazı formlar hiçbir şey göstermiyor, giriş ve ayar formları hata sayfasına dönüp yazılanı siliyordu. Artık hepsi nedeni söyler ve yazılan yerinde kalır.

## [1.6.0] - 2026-12-17

### Değişenler
- Sunucu › Diskler › Uzak diskler: satır menüsündeki "Aç" klasörü sayfadan ayrılmadan bir pencerede gösterir.
- Dosyalar › Kopyala ve Taşı: hedef artık yazılmaz, seçilir. Önce disk (bu sunucu, takılı ve uzak diskler), sonra yalnızca klasörlerin göründüğü sade bir ekran; seçilen yerin tam yolu alana kendiliğinden yazılır.
- Uzun süren kopyalama ve taşıma ilerleme yüzdesiyle arka planda sürer.
- Kopyalanan dosyalar sahibini, izinlerini ve tarihini korur.
- Kartlar, sekmeler ve sayfa bağlantıları tek ortak komponentten çizilir; telefonda her kartın düğmeleri aynı yerdedir.

### Düzeltilenler
- Giriş: oturum yokken olmayan bir adres açıldıysa girişten sonra 404 yerine ana sayfa gelir.
- Dosyalar: başka bir diske taşıma hata veriyordu; büyük dosyaların kopyası 15 saniyede kesiliyordu.

## [1.5.0] - 2026-12-17

### Eklenenler
- Sunucu › Diskler › Uzak diskler: SMB, NFS, SFTP, S3 ve WebDAV klasörleri `/mnt/<ad>` altına bağlanır. Bağlantı kaydetmeden önce denenir, sunucu yeniden başlayınca ya da bağlantı kopunca kendiliğinden yeniden kurulur. Durum, doluluk, yeniden bağlanma, düzenleme ve kaldırma aynı satırda. Parolalar veritabanında şifreli, sunucuda yalnızca root'un okuduğu dosyalarda durur.
- Bildirim: uzak disk iki dakika yanıt vermezse ve geri gelince.
- Ayarlar › Bağımlılıklar: uzak diskler için kurulan rclone, cifs-utils, nfs-common ve fuse3.

### Düzeltmeler
- Dosyalar: içinde bağlı bir disk olan klasör silinemez (silme, uzaktaki dosyaları da siliyordu).

## [1.4.0] - 2026-12-16

### Eklenenler
- Siteler › Sertifikalar: her alan adının sertifikası, veren kurum, başlangıç ve bitiş tarihi, kalan gün, yaklaşık yenilenme zamanı ve kullanan site. Geçerli sertifika silinip yeniden oluşturulabilir (alınamazsa eskisi geri konur), kullanılmayanlar tek tek ya da topluca silinir. Site satırının menüsünden de açılır.
- Sunucu › Ayarlar: güvenlik yaması kayıtları. Otomatik güncellemenin her çalışması, kurduğu paketler (önceki ve yeni sürüm), kuramadıkları ve nedeni; bekleyen yamalar.
- Sunucu › Ayarlar › Kimlik: dış IP adresi, işletim sistemi ve güvenlik güncellemelerinin biteceği tarih, sanal ya da fiziksel sunucu ve sağlayıcısı, sunucu notu. Dış IP ağ kartında yoksa yalnızca düğmeye basınca Cloudflare'e sorulur.

### Değişenler
- Sertifika uyarısı yalnızca bir sitenin ya da panelin kullandığı sertifikalar için gönderilir.

## [1.3.2] - 2026-12-16

### Düzeltilenler
- Güncelleme ve yeniden kurulum bütün siteleri Caddy'den düşürüyordu; alan adları panelin giriş sayfasını gösteriyordu. Kurulum artık sitelerin olduğu yapılandırmayı korur, Caddy'yi kesintisiz yeniden yükler; panel de her açılışta siteleri yeniden uygular.
- Güvenlik › SSH ve Fail2ban, Yedekler › Plan: sayfa verisi arka planda yenilenince forma yazılanlar silinebiliyordu.
- Ayarlar › Güncellemeler: sürüm notları uzadıkça denetim `Unterminated string in JSON` ile başarısız oluyordu; GitHub cevabı artık kesilmeden okunur.

### Değişenler
- Bütün tablolar tek ortak bileşenle çiziliyor; satır yüksekliği, boşluklar ve satır menüleri her sayfada aynı. Uygulamalar ve diğer bağlantılı listelerin satırları Siteler listesindeki yüksekliğe indi.
- Panel › Kurulum durumu: alan adı, HTTPS ve sertifika, web sunucusu, iki adımlı doğrulama, yedek deposu ve bildirim kanalı da denetleniyor; eksik adımın yanında ayar sayfasını açan düğme var.
- Panel: uyarılar sayfanın en üstünde, çalışma süresi, yük ve disk kutularından önce.
- Sunucu › Ayarlar: otomatik güvenlik güncellemeleri kendi kartında; ne yaptığı, son ve sonraki çalışma zamanı, yeniden başlatma gerekip gerekmediği yazıyor.
- Ayarlar: Oturumlar sekmesi kalktı; oturumlar Güvenlik sekmesinde.
- Ayarlar › Bağımlılıklar: kurulumun eklediği bütün sistem paketleri (derleyici, Python, SSH istemcisi, curl…) ayrı bir kartta listeleniyor.
- Ayarlar: Görünüm sekmesi kalktı; tema, dil, tarih ve saat kartları Genel sekmesinde.
- Uygulamalar listesi: her uygulama iki satır. İlkinde ad, durum, port ve Node sürümü; ikincisinde RAM, CPU, yeniden başlatma sayısı ve çevrimiçi süresi.

## [1.3.1] - 2026-12-16

### Güvenlik
- Uygulamalar: GitHub hesabının erişim anahtarıyla çalışan git, uygulama dizinindeki `.gitconfig` dosyasını okuyabiliyordu (1.3.0). Anahtar artık yalnızca panelin kendi dizinindeki depo kopyasını (`/srv/atc-git`) güncellerken kullanılır; uygulamalar kodu bu kopyadan, anahtarı görmeden alır.

Güncelleyin.

### Eklenenler
- Uygulamalar: pnpm, Yarn ve Bun projeleri. Panel hangisinin kullanıldığını `packageManager` alanından ya da kilit dosyasından anlar, projenin istediği sürümle kurar; sunucuya ayrıca bir şey kurulmaz.

### Düzeltilenler
- Arayüz: gri etiketlerin başındaki tire simgesi bütün sayfalardan kalktı.
- Siteler: sertifika etiketleri tek başına anlaşılıyor; “Yok” yerine “HTTPS kapalı”, “Yenileme gecikti” yerine “Sertifika bekleniyor” yazar.
- Siteler: düzenleme penceresinde tür (Statik, Proxy, Uygulama) artık değiştirilebilir. Statik siteden geçerken dosyalar sunucuda kalır; site silinince onlar da silinir.
- Uygulamalar: `start` betiği `next start` gibi bir araç çağıran projeler, sunucuda ayrıca Node kurulu değilse başlayamıyordu; uygulamanın Node sürümü artık sürecin `PATH`'inde.
- Uygulama › package.json betikleri: `git pull` ve `git fetch` kullanan betikler `could not read Username for 'https://github.com'` ile düşüyordu; artık uygulamanın deposuna kimlik bilgisi gerekmeden erişir.
- Uygulama › package.json betikleri: betiklerin çağırdığı `pm2 restart`, `reload`, `startOrReload` ve `stop` yalnızca o uygulama için panel üzerinden yapılır (`npm run update`, `npm run deploy`). Betik kodu güncellediyse panel yeni commit'i gösterir.

## [1.3.0] - 2026-12-16

### Eklenenler
- Docker › Kapsayıcı oluştur: seçilen imajın ayarları indirilmeden registry'den okunur (Docker Hub, GHCR, Quay, MCR, GCR, ECR Public, GitLab). Kapsayıcı adı, boş sunucu portları ve birimler önerilir. Sunucunun işlemcisine uygun sürümü olmayan ya da bulunamayan imaj için uyarı çıkar.
- Docker: dolu ya da yinelenen sunucu portu gönderilmeden reddedilir.
- Docker: İmaj çek ve kapsayıcı formlarında aynı salt okunur imaj alanı; tıklamak, Enter ya da büyüteç imaj seçiciyi açar.
- Docker: kapsayıcı birden fazla ağa bağlanabilir; ağlar onay kutulu liste olarak seçilir ve düzenlemede tamamı korunur.
- Docker: kapsayıcı formunda Komut alanı. Yalnızca kabuk açan imajlarda (alpine, ubuntu) komut gerektiği söylenir; düzenleme kapsayıcının komutunu korur.
- Docker › Kapsayıcı: sürekli yeniden başlayan kapsayıcının nedeni ve çözümü ayrıntı sayfasında yazar.
- Lint: yardım metni olan bir alanın yanına elle hizalanan düğme `field-row` kuralıyla reddedilir.
- Dosyalar: klasör kartının başlığında “Bu dizinde terminal aç” düğmesi; terminal sayfası `?cwd=` ile o dizinde yeni bir kabuk açar (uygulama Dosyalar sekmesi dahil).
- Uygulama › Dağıt: “package.json betikleri” kartı. Geçerli sürümün betikleri listelenir, her biri onaydan sonra uygulama hesabıyla sürüm dizininde `npm run <betik>` olarak canlı günlükle çalışır (`apps.script` denetim kaydı).
- Uygulama › Ortam değişkenleri: çalışma modu seçimi (NODE_ENV). production, development ya da özel bir değer; kurulum, derleme ve çalışan süreç bu değerle başlar. Yeni `node_env` sütunu (göç 0010), varsayılan production.
- Docker imaj seçici: "İmaj çek" penceresi seçilen imajın Docker Hub sürümlerini listeler (en yeni önce, `latest` seçili); ad yeniden düzenlenince sürüm düşer. Aynı seçici kapsayıcı oluşturma/düzenleme penceresinde bir pencere olarak açılır: imaj alanı salt okunur, yanındaki büyüteç Docker Hub'da arar ya da tam adı kabul eder. Ajan `docker.image.tags` işlemi, `GET /api/docker/tags`, sürümler 10 dk önbellekte.
- Docker birim seçici: kapsayıcı formunda birimler alanının yanındaki büyüteç adlandırılmış birimleri listeler, yerinde yeni birim oluşturur (`POST /api/docker/volumes`, denetlenir) ve seçilen birimi kapsayıcı yoluyla birlikte `ad:/yol` satırı olarak ekler.
- Metin alanları (`TextField`, `TextareaField`) yanlarına bir ikon düğmesi (`action`) alabilir.

### Değişenler
- Uygulamalar: GitHub hesabından seçilen depolar hesabın erişim anahtarıyla indirilir; depoya dağıtım anahtarı eklenmez. Anahtar yalnızca panel hesabında kalır, uygulama hesapları göremez. Eski uygulamaların depodaki anahtarı ilk başarılı git dağıtımında kaldırılır.
- Çok satırlı alanlar artık `rows` ile boyutlanır (içeriğe göre büyüme kaldırıldı) ve varsayılan iki satırdır: portlar, ortam değişkenleri, birimler, alan adları, paylaşılan yollar, bildirim test metni iki satırla açılır; compose ve ortam düzenleyicileri kendi yüksekliklerini korur.
- Yedekler › Genel bakış: Başlatan sütunundaki etiketlerde tire simgesi yok (etiket, durum değil).
- Uygulama › Genel bakış: "Siteler sayfası" düğmesi Bağlı siteler kartının başlık satırına, Yenile ile aynı biçimde ikon düğmesi olarak taşındı.

### Düzeltilenler

- Docker › Düzenle: birimler disk yolu yerine adlarıyla gelir (birimli kapsayıcı düzenlenemiyordu); imajın varsayılan değişkenleri forma dolmaz, böylece sürüm yükseltmede eski `PATH`/`PG_VERSION` değerleri taşınmaz.
- Uygulama › Dağıt: `package-lock.json` içermeyen projeler varsayılan `npm ci` adımında düşüyordu; kilit dosyası yoksa `npm install` çalışır ve günlükte yazar.
- Kurulum: birkaç güncellemeden sonra pm2'nin çalıştığı sürüm dizini siliniyor, hiçbir uygulama başlatılamıyordu (`Cannot find module … ProcessContainerFork.js`). Kurulum bu dizini artık korur; eski kurulumlarda pm2'yi bir kez yeniden başlatır, uygulamalar kısa süre kapanıp açılır.
- Uygulama › Dağıt: ortam değişkenleri yalnızca çalışan sürece veriliyordu; kurulum, derleme ve diğer dağıtım adımları da artık aynı değerlerle çalışır (derlemede `SESSION_SECRET is not set` gibi hatalar).
- Uygulama › Dağıt: sürümde `.env` yoksa panel, ortam değişkenlerinden bir tane yazar (yalnızca uygulama hesabı okur); `node --env-file=.env`, dotenv ve Vite kullanan projeler değişmeden çalışır. Depoyla gelen `.env` dosyasına dokunulmaz.
- Uygulama › Dağıt: `ecosystem.config` içindeki `cwd: __dirname` ve `path.join(__dirname, …)` yolları reddediliyordu; sürüm içindeki mutlak yollar artık kabul edilir. `cron_restart` ve `autorestart: false` uygulanır; işini bitirip kapanan zamanlanmış süreç dağıtımı düşürmez, uygulamayı durmuş göstermez.
- Uygulama › Dağıt: varsayılan kurulum adımı `npm ci --include=dev`; production modunda derleme araçları kurulmadığı için derleme `vite: not found` ile düşüyordu.
- Uygulama › Dağıt: kalıcı yollar dağıtım adımlarından önce bağlanır, böylece göçler korunan veritabanında çalışır; olmayan `.db`/`.sqlite` yolu dizin olarak oluşturulmaz. Paneldeki değişken, depodaki varsayılanı ezer.
- Docker › Günlükler: temizleme ve otomatik kırpma günlük dosyasını sıfırlıyordu; Docker bundan sonra "son N satır" isteklerine hiç yanıt vermiyor ve işlemciyi doldurabiliyordu, sayfa açılmıyordu. Dosya artık boyutu korunarak boşaltılır, döndürülmüş kopyalar da silinir; panel son satırları dosyadan okur.
- Docker: `latest` etiketi çok etiketli imajlarda da (nginx) sürüm listesinde yer alır.

## [1.2.1] - 2026-12-16

### Eklenenler
- Erişilebilirlik taraması `e2e/a11y.e2e.ts`: her sayfa ve sekme (giriş sayfası, uygulama ve site ayrıntıları dahil) açık ve koyu temada, masaüstü ve telefonda axe-core ile WCAG 2.2 AA'ya göre taranır; `serious`/`critical` ihlaller testi düşürür, hafif olanlar yazdırılır. Sürüm kontrol listesinin parçasıdır.

### Düzeltilenler
- Açık tema kontrastı: rozet, uyarı kutusu ve uyarı içi bağlantı metinleri 4.5:1'in altındaydı (ör. durum rozetleri 3.6–4.4:1). Sessiz metin, başarı, uyarı, bilgi ve hata tonları koyulaştırıldı; koyu tema değişmedi.
- Tablolar: bağlantı içermeyen geniş bir tablo (ağ arayüzleri, kapsayıcı ayrıntısı) yalnızca fareyle kaydırılabiliyordu; tablo kabı artık odak alır ve klavyeyle kaydırılır.

## [1.2.0] - 2026-12-16

### Eklenenler
- Önbellek tutarlılığı: biten her iş bir kancaya bildirilir; fail2ban kurulumu bitince güvenlik bulguları, restic kurulumu ve apt yükseltmesi bitince bağımlılık durumu önbellekten düşer. Güvenlik eylemleri bulguları eylem bittikten sonra düşürür. Ana sayfadaki yük kartına "Yenile" eklendi; ana sayfanın bütün önbelleklerini (bulgular, paket listesi, disk ölçümü) ezer.
- Ajan: sürüm dizini silme işlemi geçersiz yol için protokolde olmayan `invalid` kodunu kullanıyordu; `bad_request` oldu (ajan derlemesi `tsc` ile yeniden temiz).
- Küçük yük azaltmaları: terminal bağlantı değişiminde yalnızca kendi verisini yeniler; açık olaylar önem derecesine göre SQL'de süzülür; site listesi ve site ayarları uygulama adlarını yalnızca gösteren sekmede okur; oturum listesi yalnızca Oturumlar sekmesinde; günlük sorgusu ve disk kullanımı yan yana; GitHub dal listesi 60 sn önbellekte; restic'in iki `stats` taraması paralel.
- Güvenlik › Kullanıcılar: kullanıcılar paralel sorgulanır ve anahtar listesi her kullanıcı için bir kez okunur; fail2ban hapisleri ajanda paralel sorgulanır. Ayarlar › Bakım iki disk taramasını yan yana çalıştırır. Servisler › İşlemler: sıralama ölçütü ajana gider, böylece pid/kullanıcı/komut sıralaması gerçekten ilk 100'ü gösterir. Dosya listeleri birkaç saniye önbellekte tutulur (sayfa ve sıralama değişimleri dizini yeniden taramaz; panelin her yazma işlemi ve "Yenile" önbelleği düşürür). Anlık görüntü ve döküm listeleri sınırlarını söyler.
- Docker: hacimlerin kullanımda olup olmadığı kapsayıcı listesinden okunur (kapsayıcı başına inspect yok); ağ listesi paralel sorgulanır, seçim kutuları için yalnızca adlar çekilir; kapsayıcı detayı tüm listeyi değil yalnızca kendi kaydını okur; yığınların compose metni listeyle gelmez, düzenleme penceresi açılınca çekilir ve her kayıtlı sürüm için bir kez diskten okunur.
- Uygulama ve site sürüm listeleri dağıtım günlüklerini taşımaz; günlük "Günlüğü göster…" penceresi açılınca çekilir. "Son dağıtılan commit" tek sorguyla bulunur. Sürüm dizini boyutları için `du` 120 sn sınırıyla ve dosya sayımı olmadan çalışır (büyük `node_modules` dizinlerinde boyut boş kalmaz). Uygulamalar listesi yalnızca gösterilen sekmenin verisini çeker; hesap başına uygulama sayısı tek geçişte; Loglar sekmesi pm2'yi iki kez sormaz.
- Panel ana sayfası: güvenlik bulguları 5 dakikalık kural döngüsünde hesaplanıp önbellekten okunur (her güvenlik eylemi önbelleği düşürür), bağımsız okumalar paralel çalışır, kök disk ajan yerine doğrudan dosya sisteminden ölçülür.
- Panel güncelleme kontrolünün sonucu veritabanına yazılır; yeniden başlatma sonrası ana sayfa ve Ayarlar › Güncellemeler bilinen sürümü hemen gösterir.
- Ayarlar › Bağımlılıklar durumu 30 dakika önbellekte; "Yenile", "Kontrol et" ve biten yükseltme işleri yeniden okutur.
- Yedekler: depo istatistiği ve anlık görüntü listesi önbellekte tutulur; her yedek/kontrol/silme işi bitince, depo bağlanıp ayrılınca ve "Yenile" ile yeniden okunur. Depo kartı ölçümün ne zaman alındığını söyler. Süzgeç değişimi depoyu yeniden taramaz; çalıştırma günlükleri listeyle değil pencere açılınca çekilir; plan sekmesi restic'i sorgulamaz.
- Kartlardaki "Yenile" düğmesi artık sunucu önbelleğini de ezer: önce kartın kapsamındaki önbellekler boşaltılır (`POST /api/refresh`), sonra veri yeniden çekilir; böylece bellekten gelen değerler istendiğinde anlık hâle gelir.
- Yedekler › Genel bakış "Son yedekleme" kartı son 30 kayıt penceresinden değil doğrudan son dosya yedeğinden okunur (çok veritabanlı planlarda kart "hiç" diyebiliyordu).
- Servisler › Güncellemeler sekmesi ana sayfayla aynı 10 dakikalık paket listesi önbelleğini kullanır; "Yenile" ve "Güncellemeleri kontrol et" listeyi yeniden çeker.
- Sunucu › Ayarlar › "Kapat…" artık hesap parolasını yeniden sorar (alan `autocomplete=off`, tarayıcı doldurmaz); hatalı parola giriş sınırlayıcısına sayılır ve `server.poweroff.denied` olarak denetlenir.
- Panel ana sayfası › "{uygulama adı} yükü" kartı (başlık Ayarlar › Genel'deki uygulama adını kullanır): panel, ajan ve Caddy servislerinin cgroup'tan okunan belleği ve işlemci payı (çalışmıyorsa rozet), kurulum + Node sürümleri / panel verisi / günlükler disk boyutları (beş dakika önbellek). Agent op'u `system.selfUsage`.
- Docker › Ağlar: panelden eklenen ağ düzenlenir (ad ve iç ağ anahtarı); Docker ağı yerinde değiştiremediği için boş ağ silinip verilen adla yeniden oluşturulur (alınmış ad satır içinde reddedilir), bağlı kapsayıcı varken düğme devre dışı. Agent op'u `docker.network.update` (`newName`).
- Veritabanı detayı › Ayarlar: "Erişim parolası" kartı; "Parolayı yenile…" onaydan sonra yeni rastgele parola üretir (PostgreSQL `ALTER ROLE`, MariaDB `ALTER USER`; Redis/Valkey kapsayıcıyı yeni `--requirepass` ile yeniden oluşturur), iş penceresinde izlenir, yeni parola Bağlantı sekmesinde. Denetim kaydı `databases.password`.
- `SettingRow` artık etiketin yanında rozet alır (`badge` snippet); Güvenlik › Genel bakış bulguları, güvenlik duvarı anahtarı, Ayarlar › İki adımlı doğrulama ve Sunucu › NTP rozetleri satır sonundan etiketin yanına taşındı.
- Veritabanı detayı › Yedekler: Redis ve Valkey yedekleri de panelden geri yüklenir ("Geri yükle…"). Akış: AOF ve kayıt noktaları kapatılır, dosya `dump.rdb` olarak yerine konur (eski panel dökümlerinin sonundaki 40 baytlık EOF işareti kesilir), kapsayıcı AOF'suz başlatılıp RDB okunur, AOF yeniden açılıp yeniden yazımı beklenir, kapsayıcı normal komut satırıyla yeniden oluşturulur; iki kısa kesinti, iş penceresinde izlenir.
- Yedekler › Anlık görüntüler: her anlık görüntü satır menüsünden "Sil…" ile, hepsi kart başlığındaki "Tümünü sil…" ile depodan kalıcı olarak silinir (`restic forget` + budama, iş penceresinde izlenir, `forget` çalıştırma kaydı). Agent op'u `restic.forget-snapshots`. Denetim kayıtları `backups.snapshot.delete`, `backups.snapshots.delete`.
- Yedekler › Genel bakış › Son çalıştırmalar: "Geçmişi temizle…" kayıtları siler; süren işler ve dizini duran geri yüklemeler kalır. Denetim kaydı `backups.runs.clear`.
- Ayarlar › Bakım › Disk kullanımı (eski adı "Günlük dosyaları"): "Yedek geri yükleme dizinleri" satırı boyut ve sayıyla; "Temizle…" bütün geri yükleme dizinlerini ve kayıtlarını siler. Denetim kaydı `settings.restores.clear`.
- Yedekler › Anlık görüntüler › Son geri yüklemeler: her geri yükleme "Sil…" ile kaldırılır (dizin ve kayıt silinir, depodaki anlık görüntüye dokunulmaz); liste artık son üçle sınırlı değil. Denetim kaydı `backups.restore.delete`.
- Ortak `FilterTabs`: URL'ye bağlı liste süzgeçleri (Bildirimler › Olaylar: Tümü/Bilgi/Uyarı/Kritik; Yedekler › Anlık görüntüler: Tümü/Dosyalar/Veritabanları) ayrı düğmeler yerine tek parçalı sekme görünümünde.
- Veritabanı ekle: serbest imaj alanı kaldırıldı (veritabanı olmayan bir imaj seçilebiliyordu). Motor seçiminin yanında Docker Hub'dan okunan "Sürüm" listesi var (resmi imajın sürüm etiketleri, en yenisi üstte, varsayılan seçili; liste alınamazsa varsayılan kullanılır); seçilen sürüm yalnızca motorun sabit deposuna eklenir. Motor rozetleri çalışan sürümü gösterir ("PostgreSQL 17"). API `GET /api/databases/versions?engine=`.
- Ortak `ImageSearchField`: imaj alanı + yanında "İmaj bul"; Docker › İmaj çek bunu kullanır, düğme alt çubuktan alanın yanına geçti.
- Docker › İmaj çek: Enter ya da "İmaj bul" Docker Hub'da arar (yazarken sorgu atılmaz); eşleşen imajlar resmi rozeti, yıldız ve açıklamayla listelenir, seçilen ad alana yazılır, etiket elle eklenebilir; "İmajı çek" indirir. Agent op'u `docker.image.search`, API `GET /api/docker/search?q=`.
- Docker › Yığın oluştur/düzenle: compose alanı satır numaralı, YAML renklendirmeli kod düzenleyici (`CodeEditor`, CodeMirror; tema renklerini izler, isteğe bağlı yüklenir).
- Dosya yöneticisi gömülebilir: `FileManager start="/yol"` kendi listesini `GET /api/files/view` üzerinden çeker, klasörlerde yerinde gezer, işlemleri Dosyalar sayfasına gönderir. Yedekler › "Dosyalarda aç…" geri yüklenen ağacı sayfadan ayrılmadan bir pencerede gösterir.
- Ayarlar › Güncellemeler: kurulu sürümler tek tek silinir ("… sürümünü sil", etkin sürüm hariç; agent op'u `panel.release.remove`); "Kurulu sürümler" ve "Güncelleme kaynağı" kartları yan yana.
- Panel ana sayfası: işletim sistemi güncellemeleri "Kurulum durumu" kartının yanında kendi kartında (rozet + "Güncellemeleri aç").
- Ayarlar › Bakım: kayıt ve günlük dosyası kartlarında yenile.

### Değişenler
- **İki adımlı doğrulama isteğe bağlı.** Kurulum sihirbazı iki adımda biter (anahtar, yönetici hesabı) ve paneli açar; TOTP, Ayarlar › Güvenlik'ten "Etkinleştir" ile kurulur (QR + anahtar, kod doğrulama, kurtarma kodları bir kez gösterilir) ve "Devre dışı bırak…" ile kapatılır (anahtar ve kurtarma kodları silinir). Kapalıyken giriş yalnızca parola ister; açıkken akış eskisi gibi. Denetim kayıtları `account.totp.enable` / `account.totp.disable`.
- Pencere başlığındaki S / M / L ve kapat simgeleri artık en üstte kendi satırında; başlık ve açıklama tam genişlikte.
- Servisler › Güncellemeler: yenile ve "Tümünü yükselt" kart başlığında ikon olarak (standart sıra).
- Terminal: "Yeni oturum" ve "Oturumu kapat" kullanıcı seçicisiyle aynı hizada; yardım metni satırın altında.
- Ayarlar › Bağımlılıklar: "Güncellemeleri denetle" kendi ikonuyla (paket arama), yalnızca denetler; güncellemesi olan satırda "Güncel değil" rozeti ve satır sonunda "Güncelle".
- Ayarlar › Güvenlik açıklaması düzeltildi (hassas işlem doğrulaması değil, girişteki ikinci adım).
- Güvenlik › Güvenlik duvarı: açma/kapama kartı ve kurallar kartı geniş ekranda yan yana.
- Yedekler › Anlık görüntüler: etiket rozetleri (Dosyalar, DB: …) tire simgesi olmadan, süzgeç amaçlı ham `db` etiketi gizli; "Son geri yüklemeler" kartı ne olduğunu anlatır (geri yükleme üzerine yazmaz, ayrı dizine açılır, dosyalar elle taşınır), her satırda tarih başlığı, dizin açıklaması, "Yolu kopyala" ve "Dosyalarda aç…".

### Düzeltilenler
- Sunucuyu kapat: hatalı parola iletisi iki kez (form ve alan) aynı cümleyle çıkıyordu; form "Sunucu kapatılmadı.", alan "Parola hatalı." der.
- Bağımlılık denetimi: pm2'nin eski `semver` kopyası (ReDoS uyarısı) kök `overrides` ile 7.8.6'ya sabitlendi; `npm audit --omit=dev` temiz.
- Ana sayfa: güncelleme satırı kurulum durumu kartına taşındı; sayfa sekmesiz üç kart kuralını (lint `page-tabs`) ihlal ediyordu.
- Yedekler: Redis ve Valkey veritabanı anlık görüntüleri "failed to save /db/<ad>.rdb: command failed: exit status 1" ile düşüyordu. `redis-cli --rdb /dev/stdout` boruya yazarken dosyayı kesip fsync etmeye çalışıp 1 ile çıkıyor; döküm artık `--rdb -` ile stdout'a akıtılıyor (regresyon testi).
- Redis/Valkey dökümleri `redis-cli --rdb` akışıyla alınıyordu; bu akışın sonundaki 40 baytlık EOF işareti sunucunun dosyayı "Wrong RDB checksum" ile reddetmesine yol açıyordu (geri yüklenemez yedek). Döküm artık `SAVE` sonrası veri dosyasının kendisi; eski dökümler geri yüklenirken işaret kesilir.
- "Kopyala" düğmeleri (geri yükleme yolu, Git dağıtım anahtarı) düz http üzerinden açılan panelde panoya yazmıyordu: tarayıcılar Clipboard API'sini yalnızca güvenli kaynaklarda sunar, hata bildirimi gözden kaçıyor ve panoda eski içerik kalıyordu. Ortak `copyText` gizli metin alanı + `execCommand('copy')` ile geri düşer (regresyon testi).
- Docker › Yığınlar: compose işinin günlük penceresinde her satır `[object Object]` görünüyordu; agent'ın `{ line }` olaylarından metin alınıyor.
- Uygulama ekle: GitHub hesabı / depo / dal alanları arasında boşluk yoktu.
- `scripts/dup-check.test.mjs` öz-testleri mesaj dosyası olmayan fixture ağacında ve sabit metinli fixture'larda düşüyordu.

### Eklenenler (önceki)
- Sayfa düzeni standardı: sayfa başlığında yalnızca başlık ve rozetler; her liste ve genel bakış kartının başlık satırının sonunda aynı ikon düğmeleri aynı sırada (arama, yenile, ekle, ardından kaydın eylemleri). Başlıktaki "Yeni…/Ekle…" düğmeleri liste başlığına, kapsayıcı/veritabanı/servis detaylarındaki başlat/durdur/yeniden başlat/düzenle düğmeleri Genel bakış kartına indi; yedek "Denetle/Şimdi yedekle/Bağlan", güvenlik "Kural ekle/Yasakla", bildirim "Kanal ekle/Test olayı" ilgili kartlara taşındı. Yeni ortak bileşenler `HeaderIconButton`, `AddButton`; `ListHeader` başlık yanında rozet alır; `header-actions` lint kuralı sırayı ve ikon zorunluluğunu denetler.
- Yenile artık yalnızca ilgili sayfanın verisini çeker (`depends`/`invalidate` anahtarları, `src/lib/refresh.ts`); kenar çubuğu ve oturum verisi yeniden yüklenmez. Her liste kartında yenile var (uygulamalar, Git hesapları, Node sürümleri, siteler, kanallar, abonelikler, kurallar, yasaklı IP'ler, kullanıcılar, günlükler).
- Yenile düğmesi her sayfada yalnızca ikon; etiketi erişilebilir ad olarak kalır.
- Ayarlar › Bakım: panel kayıtlarının saklama sınırları (bildirim olayları, gönderim geçmişi, denetim günlüğü, giriş denemeleri, yedek çalıştırmaları, dağıtım kayıtları, metrik geçmişi) ve günlük dosyası sınırları (uygulama günlüğü boyutu/kopya, kapsayıcı günlüğü boyutu, journald süresi/boyutu) tek formda; kayıt türü başına sayı, en eski kayıt, süresi dolan adedi ve "Temizle…"; günlük dosyaları için boyut ve "Temizle…"; "Tümünü şimdi temizle…". Gece 04:45'te aynı iş otomatik çalışır (eski `notify.prune` yerine).
- Bildirimler › Olaylar: "Temizle…" çözülmüş ve tek seferlik olayları gönderim kayıtlarıyla siler; açık uyarılar kalır.
- Günlük gösterilen her yerde temizleme: uygulama günlükleri (başlıkta), kapsayıcı günlükleri ("Günlükleri temizle…"), sistem günlüğü (Servisler › Günlük ve servis detayı, "Günlüğü temizle…"; journald tüm birimler için boşaltılır).
- Uygulama ayarları: "Kalıcı yollar" (uploads, SQLite dosyası gibi sürüm-göreli yollar `shared/` altında tutulur ve her sürüme bağlanır); çalışma kipi her zaman görünür (tek kopyada fork'a sabit); form "Uygulama / Süreç / Sağlık denetimi" gruplarında iki sütun (`FieldGroup`).
- Dağıtım: başlatılan süreç 3 s içinde çöker ya da yeniden başlarsa dağıtım başarısız sayılır, hata günlüğünün son satırları dağıtım günlüğüne yazılır ve önceki sürüme dönülür (sağlık denetimi kapalı olsa da).
- Liste başlıklarında arama: Uygulamalar, Siteler (yeni), Servisler, Süreçler (yeni) arama kutusu ve yenile düğmesi başlık satırının sağında (`SearchField`); uygulama listesinde durum rozeti adın yanında.
- Ayarlar › Bağımlılıklar: panelin dayandığı yazılımların listesi (panel, agent, Node çalışma zamanı, pm2, Caddy, Docker, fail2ban, ufw, git, restic) kurulu sürüm, servis durumu, kaynak (apt / GitHub sürümü / panelle gelir) ve bilinen en yeni sürümle; "Güncellemeleri denetle" paket listesini yeniler; apt paketleri satırdan tek tek güncellenir (iş penceresi), restic sabitlenen sürüme yeniden kurulur, panel parçaları Güncellemeler sekmesine yönlendirir. Agent op'u `deps.status`.
- Durum rozetleri her listede adın yanında (Git hesapları, kapsayıcılar, imajlar, birimler, ağlar, yığınlar, veritabanları, siteler, bildirim kanalları) ve detay sayfalarında başlığın yanında (uygulama portu + durumu, kapsayıcı, veritabanı, servis, site). Ortak `RowTitle` ve `PageHeader badges`.
- Arama kutusu başlık satırında: Git hesapları, kurulu Node sürümleri, Docker kapsayıcılar/imajlar/birimler/ağlar/yığınlar, veritabanları (ortak `ListHeader` + `matchesQuery`); boş sonuç metni tek ("Eşleşen kayıt yok").
- Uygulama detayı: "Süreç" ve "Bağlı siteler" kartları geniş ekranda yan yana; ayarlar formunda alan grupları çizgiyle ayrılır (`FieldGroup`, Bakım sekmesinde de).
- Dosyalar: işaretli öğe varken "{n} öğeyi sıkıştır…" düğmesi görünür, "Ara…" doğrudan araç çubuğunda; "Diğer işlemler" menüsü kaldırıldı.
- Docker › Ayarlar › Temizle: "Kullanılmayan imajlar" seçeneği hiçbir kapsayıcının kullanmadığı imajları (etiketliler dahil) siler; onay metni sayıyı ve açılacak yeri söyler.
- Sunucu › Ayarlar: zaman dilimi seçicisi aranabilir oldu.
- Ayarlar › Görünüm › Tarih ve saat: paneldeki her tarih için zaman dilimi, tarih sırası ve 12/24 saat biçimi seçilir (panel geneli; varsayılan UTC, yıl-ay-gün, 24 saat).
- Ayarlar › Güncellemeler: "Güncel" rozeti kart başlığının yanında.
- Her pencerenin başlığında, kapat simgesinin solunda S / M / L boyut kutuları: pencere üç ön tanımlı boyda görüntülenir; günlük bölmeleri boyutla birlikte büyür.
- Uygulama detayı › Sürümler: her sürümün disk boyutu ve toplam; satır menüsünde "Dosyalar…" (sürüm klasörünü pencerede açan dosya yöneticisi) ve "Sil…"; başlıkta "Başarısız sürümleri sil…" (kayıt + klasör + günlük); kayıtsız sürüm klasörleri ayrı kartta tek tek ya da toplu silinir.
- Uygulama detayı › Dosyalar sekmesi güncel sürümün kök dizininde açılır.
- Yedekler: çalıştırma kayıtları en yeni 500 ile sınırlı; fazlası her yedek çalışmasının sonunda silinir.
- Uygulama detayı › Dosyalar sekmesi: uygulama dizinine sınırlı dosya yöneticisi (okuma, yazma, oluşturma, silme, yükleme, arşiv) ve güncel sürümdeki package.json, .env, ecosystem dosyaları için düzenleme kısayolları; düzenleyici sekmeye geri döner.

### Düzeltmeler
- Yedekler: "Geçmişi temizle…" onayı tablodaki 30 satırı değil silinecek gerçek kayıt sayısını söyler; "Tümünü sil…" açık olan süzgeci (Dosyalar/Veritabanları) uygular, böylece listelenen ile silinen aynıdır. Anlık görüntüler sekmesi artık çalıştırma listesini boşuna çekmez.
- Veritabanı sürüm listesi yalnızca büyük ve küçük sürümleri gösterir (8, 8.4; yama sürümleri değil); yük kartındaki işlemci payı ilk açılışta da ölçülür.
- Güvenlik güncellemesi uyarısı, güncellemeler kurulduktan hemen sonra çözüldü olarak işaretlenir; eskiden bir sonraki saatlik kurala kadar açık kalıyordu (`updateHooks`).
- Yedekler › Anlık görüntüler › Son geri yüklemeler: kart son 30 çalıştırma içinden seçiyordu; birkaç gece yedeğinden sonra diskte duran geri yükleme listeden düşüyordu. Geri yüklemeler artık kendi sorgusuyla listelenir ve dizin silinene kadar görünür.
- Güvenlik duvarı açılırken SSH ve 80/443 kuralları yalnızca mevcut bir ALLOW kuralı bu portu kapsamıyorsa eklenir; önceden her açışta `80,443/tcp` kuralı `80/tcp` + `443/tcp` yanına ikinci kez geliyordu.
- Sunucu › Ayarlar sekmesi açılırken "ajan bağlı değil" uyarısı bir an görünüp kaybolmuyor.
- install.sh: elle ya da başka bir dizinden başlatılmış bir pm2 daemon'u varsa durdurup `pm2-root` birimini başlatır; uygulamalar kurulu pm2'den çatallanır (aksi halde uygulama kullanıcıları daemon'un dosyalarını okuyamayıp "MODULE_NOT_FOUND" ile çöküyordu).
- ConfirmForm sonucu, sayfa verisi yenilenmeden önce bildirilir (yenileme düğmeyi kaldırsa da bildirim kaybolmaz).
- Onay pencereleri (günlükleri temizle, yeniden başlat, oturumları sonlandır…) onaylandığında kapanıyor; önceden işlem yapılsa da pencere açık kalıyordu.
- "Etiketsiz imajlar" temizliği gerçekten yalnızca etiketsiz imajları siliyor; önceden kullanılmayan etiketli imajları da kaldırıyordu.
- Sunucu saati seçilen zaman diliminde ve canlı akıyor; zaman dilimini kaydet düğmesi seçiciyle hizalı; kenar çubuğunda çıkış ve tema simgeleri aynı hizada.
- Terminal: devam ettirilen kabuğun hesabı kullanıcı seçiminde görünüyor.
- Kurulum belgesi `docs/KURULUM.md` eklendi.
- Kart başlığındaki birden çok düğme (ör. Ayarlar › Oturumlar: Yenile + Diğer tüm oturumları sonlandır) yan yana; `Card.Action` artık satır düzenidir ve düzen taraması bunu denetler.

## [1.1.0] - 2026-12-15

### Değişenler
- Uygulamanın başlangıç dosyası isteğe bağlı oldu: boş bırakılırsa depodaki `ecosystem.config.cjs/js/json` girdileri ayrı pm2 süreçleri olarak (`app-<id>:<girdi>`) başlatılır, yoksa `package.json` `start` betiği çalıştırılır; durum, yeniden başlat/durdur ve günlükler tüm girdileri kapsar ve genel bakışta süreç tablosu görünür.
- Yedekler › Plan sekmesi üç bölüme ayrıldı (yedekleme zamanı, kapsam, saklama kuralı), her biri kendi düğmesiyle kaydedilir; sıklık ve depo doğrulaması hazır seçeneklerle seçilir, cron yalnızca "Özel"de görünür; saklama için hazır kurallar eklendi.
- Depo parolası isteğe bağlı oldu: boş bırakılırsa depo şifrelenmez (restic `--insecure-no-password`) ve bu durum depo kartında "Parolasız" olarak görünür.
- Pencereler (dialog, yan panel, onay) dışına tek tıklama artık kapatmaz; çift tıklama veya Esc kapatır.
- Doğrulama kodu yalnızca girişte bir kez sorulur; hassas işlemler için 10 dakikalık "yeniden doğrulama" adımı ve uyarı kutusu kaldırıldı.

### Düzeltmeler
- Panelden oluşturulan kapsayıcılar artık "veritabanı kapsayıcısı" sayılmıyor: silinebilir ve düzenlenebilir.
- Mesaj dosyalarında yinelenen anahtar lint hatası (`duplicate-key`).
- Geri bildirim taraması: liste kartlarında "Yenile" (Docker, servisler, günlük, yedek çalıştırmaları/anlık görüntüler, veritabanları, dump'lar, dosyalar, oturumlar, fail2ban); fail2ban yasağı kaldırma satır ikonu; servis satırındaki ipucu kart açıklamasına taşındı; Docker ve dump menülerinde "Sil…"; CPU/bellek hücresinde başlık sözcükleri tekrar etmiyor; kapsayıcı durumu/sağlığı ve servis son sonucu çevrildi; dosya silme onayında boyut, oturum sonlandırma onayında cihaz ve IP; Docker ayarları, sunucu ayarları ve fail2ban kartları iki sütun.
- Form iletişim kutuları başarılı gönderimde önce kapanıp işi devreder, sayfa verisini sonra yeniler; "Depoyu doğrula" gibi depo kilidini tutan işlerde kutu artık açık kalıp tekrar tekrar iş başlatılmasına yol açmıyor.
- Docker sayfa başlığındaki ikinci "Temizle…" düğmesi kaldırıldı; temizleme yalnızca Ayarlar sekmesindeki kartta.
- PostgreSQL kapsayıcısının sağlık denetimi artık veritabanına bağlanıyor (`pg_isready -d`); kullanıcı adıyla aynı adda veritabanı aranıp her 10 sn'de FATAL yazılmıyor. Mevcut kapsayıcılar yeniden oluşturulana kadar eski denetimi taşır.
- Ayarlar › Güncellemeler: "Son denetim" saniyeli gösteriliyor ve başarısız denetimden sonra da yenileniyor.
- Terminal: `exit` ile kapanan kabuk açık oturumlar listesinde "Başka yerde açık" diye kalmıyor; liste hemen yenilenir ve ajan çıkmış kabukları listelemez.
- Süreçler: komut hücrelerindeki tek tek "?" ipuçları kalktı; açıklama kart başlığında bir kez yer alıyor.
- Kenar çubuğundaki çıkış ikonu çerçevesiz; tema ve dil düğmeleriyle aynı hizada.
- Canlı akışlar (günlük, kapsayıcı/uygulama günlükleri, sunucu ölçümleri) açılır açılmaz "Canlı" olur; boşta bir birimde ilk kayıt gelene kadar 25 sn'ye varan "Yeniden bağlanıyor…" kalmıyor.
- Günlük süzgeçleri: satır seçimi "Son 100/500/2000 kayıt" açılır listesi oldu, "Yalnızca bu açılıştan beri" seçeneği açıklamasıyla gösteriliyor.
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
- Uygulamalar › Git hesapları sekmesi: GitHub hesapları kişisel erişim anahtarıyla ya da kendi OAuth uygulamanızla cihaz akışı üzerinden eklenir (`GET /user` ile doğrulanır, anahtar şifreli ve salt yazılır), yeniden doğrulanır ve kaldırılır.
- Uygulama oluştururken kaynak olarak "GitHub hesabından" seçilebilir: hesap → aranabilir depo listesi → dal (varsayılan dal önceden seçili); uygulamanın SSH dağıtım anahtarı depoya salt okunur olarak API ile eklenir, yetki yoksa dağıtım sekmesinden tekrar denenir veya elle eklenir. Uygulama silinince anahtar GitHub'dan da kaldırılır.
- Sunucu › Ayarlar: ağ arayüzleri ve adresleri, takas alanı (boyut değiştir / kaldır, iş olarak), otomatik güvenlik güncellemeleri anahtarı, yeniden başlat / kapat onayları.
- Docker yönetimi terminal gerekmeden: "Ağlar" sekmesi (listele, oluştur, iç ağ, sil), "Yığınlar" sekmesi (compose dosyası panelde yazılır/düzenlenir, ajan doğrular, up/down/pull/restart ve silme iş olarak akar, kapsayıcılar yığın etiketiyle listelenir), birim oluşturma, kapsayıcı düzenleme (aynı adla yeniden oluşturma: imaj, portlar, ortam, birimler, yeniden başlatma kuralı, ağ), kapsayıcı detayında ortam değişkenleri tablosu (gizli değerler istenince gösterilir).
- Docker › kapsayıcı detayında "Konsol" sekmesi: kapsayıcının içinde kabuk (docker exec, bash/sh), terminal altyapısıyla; terminal yüzeyi `TerminalPane` bileşenine çıkarıldı.
- Veritabanları › Ayarlar: ad, veritabanı adı, kullanıcı adı ve sunucudan erişim sonradan değiştirilebilir; ad/port değişikliğinde adlar veritabanında yeniden adlandırılır (PostgreSQL rol+veritabanı, MariaDB kullanıcı) ve kapsayıcı aynı birimle yeniden oluşturulur (iş olarak).
- Docker temizleme: "Tümü" seçeneği (durmuş kapsayıcılar + etiketsiz imajlar + kullanılmayan birimler).
- Veritabanları › Yedekler: "Yedek yükle…" ile bilgisayardaki bir yedek dosyası (motora göre .dump/.sql/.sql.gz/.rdb) sunucuya yüklenip yedek listesine eklenir ve geri yüklenebilir.
- Docker › Kapsayıcılar: "Kapsayıcı oluştur…" (ad, imaj, port eşlemeleri, ortam değişkenleri, adlandırılmış birimler); imaj gerekirse çekilir, kapsayıcı atc ağında başlatılır, iş olarak izlenir.
- Yedekler › Plan: "Ek yollar" ve "Hariç tutulanlar" için sunucuda gezinen bir yol seçici ("Yol seç…"); kartlar geniş ekranda iki sütun.
- Sunucu › Ayarlar sekmesi: sunucu saati, zaman dilimi (timedatectl listesinden), NTP eşitleme anahtarı ve ana makine adı değişikliği; hepsi denetim günlüğüne yazılır.
- Güvenlik › Kullanıcılar: "Kullanıcı ekle…" (bash kabuğu, parola, isteğe bağlı sudo) ve satır menüsünde "Kullanıcıyı sil…" (ev dizini seçimli); root silinemez.
- Terminal: oturum hangi kullanıcıyla açılacak seçilebilir (varsayılan root); kabuk o hesabın uid/gid, ev dizini ve giriş kabuğuyla çalışır, listede kullanıcı sütunu var.
- Sunucu › Diskler: "Yenile" butonu.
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

[Unreleased]: https://github.com/alitalipcalikoglu/atc-server/compare/v1.3.2...HEAD
[1.3.2]: https://github.com/alitalipcalikoglu/atc-server/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/alitalipcalikoglu/atc-server/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/alitalipcalikoglu/atc-server/releases/tag/v1.3.0
[1.2.1]: https://github.com/alitalipcalikoglu/atc-server/releases/tag/v1.2.1
[1.2.0]: https://github.com/alitalipcalikoglu/atc-server/releases/tag/v1.2.0
[1.1.0]: https://github.com/alitalipcalikoglu/atc-server/releases/tag/v1.1.0
[1.0.0]: https://github.com/alitalipcalikoglu/atc-server/releases/tag/v1.0.0
