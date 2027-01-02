# Veritabanları

**Veritabanları** sayfası PostgreSQL, MySQL, MariaDB, MongoDB, Redis ve Valkey kurar ve yönetir. Her veritabanı kendi Docker kapsayıcısında, kendi biriminde çalışır; bu yüzden önce Docker kurulu olmalıdır (**Docker** sayfası kurar).

## Kurulum ve bağlantı

**Yeni veritabanı…** motoru, sürümü, veritabanı adını ve kullanıcı adını sorar. Parolayı panel üretir. Boş bırakılan adlar veritabanına verdiğiniz addan türetilir. Adlar küçük harfle başlar, harf, rakam ve alt çizgi içerir; MySQL kullanıcı adı en çok 32, öteki adlar en çok 63 karakterdir. Kurulum, uygulamanın kullanıcısıyla giriş denenmeden bitti sayılmaz.

- **Aynı sunucudaki uygulama** `127.0.0.1` ve veritabanının portuyla bağlanır. Bunun için **Sunucudan erişim** açık olmalıdır.
- **Docker'daki uygulama** kapsayıcının adıyla bağlanır; port açılması gerekmez.
- **Dışarıya açılmaz.** Port yalnız `127.0.0.1` üzerindedir. Kendi bilgisayarınızdan bağlanmak için SSH tüneli kullanın: `ssh -L 5432:127.0.0.1:<port> kullanici@sunucu`.

Bağlantı dizesi ve parola **Genel bakış** sekmesindeki bağlantı kartındadır. **Bellek sınırı** aşılırsa sistem kapsayıcıyı kapatır ve kapsayıcı yeniden başlar; panel sunucunun belleğine göre bir değer önerir.

Motorların bilinmesi gereken farkları:

- **MySQL ve MariaDB** aynı istemcilerle çalışır, ama biri öbürünün yedeğini her zaman yükleyemez. Uygulamanız özellikle MySQL istemiyorsa ikisinden biri olur; MariaDB daha az bellek kullanır.
- **MongoDB** hesabı sunucunun tamamına aittir; bağlantı dizesinde bu yüzden `authSource=admin` vardır. Tek üyeli bir replica set olarak kurulur: transaction ve change stream isteyen uygulamalar (Prisma gibi) çalışır. Bağlantı dizesindeki `directConnection=true` silinmemelidir, yoksa uygulama bağlanamaz. 1.92.0'dan önce kurduğunuz bir veritabanında bunu **Ayarlar › Replica set** ile açın; önce uygulamaların bağlantı dizesine `&directConnection=true` ekleyin. Intel ve AMD işlemcide AVX, Arm işlemcide ARMv8.2 gerekir; yoksa kurulum başlamadan söylenir.

## Veri

**Veri** sekmesi veritabanının içini gösterir; ayrı bir program kurmanız gerekmez. Veritabanı çalışıyor olmalıdır.

- **Tablolar** (MongoDB'de koleksiyonlar, Redis ve Valkey'de bölümler) boyutları ve yaklaşık kayıt sayılarıyla listelenir.
- **Kayıtlar** sayfa sayfa gelir; filtrelenir ve sütun başlığına basınca sıralanır. Kalem düğmesi kaydın bütün değerlerini açar, yalnızca değiştirdiğiniz alanlar yazılır. Birincil anahtarı olmayan tablonun kayıtları yalnızca okunur.
- **Yapı** sütunları, türleri ve dizinleri gösterir.
- **Sorgu** tek bir komut çalıştırır ve ilk 500 satırı gösterir. PostgreSQL, MySQL ve MariaDB'de SQL; MongoDB'de JSON olarak bir komut belgesi; Redis ve Valkey'de kendi komutları yazılır.
- Değişiklik yapan bir sorgu 60 saniyede bitmezse durdurulur ve yaptığı geri alınır. MySQL ve MariaDB bunu doğrulayamazsa panel söyler; yeniden çalıştırmadan önce sonucu denetleyin.
- Kayıtlar kartındaki "…" menüsü, filtreye uyan bütün kayıtları CSV ya da satır başına bir JSON olarak indirir. Aktarma dört dakikada bitmezse durur; büyük bir tablo için yedek alın.

Sorguda **Değişikliğe izin ver** kapalıyken veri değiştirilemez: komut okuma kipinde çalışır. Bu, yanlışlıkla yapılan değişikliği önler; veritabanının yönetici hesabıyla çalıştığı için güvenlik sınırı değildir. Açtığınızda komut onayınızdan sonra hemen çalışır ve yalnızca bir yedek geri alır.

Okuyan komut 30, değiştiren komut 60 saniyede durdurulur. Kayıt ekleme, değiştirme, silme, dosyaya aktarma ve sorgular denetim günlüğüne yazılır; değerler ve sorgunun metni yazılmaz.

## Yedek alma ve geri yükleme

**Yedekler** sekmesindeki **Yedek al…** veritabanı çalışırken döküm alır. Gece yedeği de her veritabanının dökümünü ayrıca depoya yazar ([Yedekleme](yedekleme.md)). Sunucudaki döküm dosyaları şifrelenmez; onları yalnız root okuyabilir. Yedek deposundaki kopyalar şifrelidir.

| İşlem | Ne olur |
| --- | --- |
| **Geri yükle…** | Yedek mevcut verinin yerine geçer. Yedekten sonraki değişiklikler ve sonradan açılmış tablolar gider. |
| **Yeni veritabanına geri yükle…** | Yerindeki veritabanına dokunulmaz; yedek ayrı bir veritabanında açılır. Bir yedeği denemenin güvenli yoludur. |
| Yedek dosyası yükleme | Başka bir sunucudan aldığınız dökümü listeye ekler; sonra geri yüklersiniz. |

Bir yüklemenin yarıda kalması hâlinde ne olduğu motora göre değişir: [Veritabanı yedeğini yerine yükleme](#yedeği-yerine-yüklemek).

### Yedeği yerine yüklemek

- Yedek, veritabanının **yerine** geçer: yedekten sonra açılmış tablolar da gider ve veritabanı yedeğin alındığı andaki hâline döner. Bir döküm aracının yazmadığı, birkaç SQL komutundan oluşan dosya ise mevcut verinin üzerinde çalıştırılır.
- Yedek yalnız tabloları değil, veritabanının ayarlarını da taşır: PostgreSQL'de veritabanına ve kullanıcılara verilen ayarlar (`search_path` gibi), MySQL ve MariaDB'de veritabanının karakter kümesi ve sıralaması ile uygulama kullanıcısının öbür veritabanlarındaki hakları. Sunucunun tanımadığı bir sıralama atlanır ve günlükte yazar.
- PostgreSQL yedekleri tek işlemle yüklenir: yükleme yarıda kalırsa veritabanı önceki hâliyle kalır.
- Sonu eksik (yarıda kesilmiş) döküm yüklenmiş sayılmaz; yükleme hatayla biter.
- Başka bir sunucudan gelen döküm bu veritabanına yüklenir. Dökümdeki veritabanı adı, tablo sahipleri ve bu sunucuda olmayan kullanıcılara verilmiş yetkiler atlanır.
- Panel her yüklemeden önce mevcut verinin yedeğini kendisi alır; alamazsa (ör. diskte yer yok) yükleme başlamaz. Yanlış yedeği yüklediyseniz bu yedeği geri yükleyin. Pencerede “Mevcut verinin yedeğini almadan yükle” seçilirse bu adım atlanır.
- MongoDB yedeği `mongodump --archive` ile yazılan tek dosyadır (`.archive`, sıkıştırılmışsa `.archive.gz`). Sunucudaki bütün veritabanlarını ve hesapları içerir. Yüklediğiniz dosyadaki hesaplar alınmaz; dosyada tek veritabanı varsa bu veritabanının adına yüklenir. Yedek alınırken yazılan kayıtlar yedeğin bir bölümünde olup öbüründe olmayabilir.
- Redis ve Valkey dosyası önce veritabanının bir kopyasına yüklenir; kopya dosyayla açılırsa veritabanı onun verisine geçer, açılmazsa veritabanına hiç dokunulmaz. Kendiniz yüklediğiniz bir dosyadan önce veritabanının şimdiki hali yedeklenir.
- Redis ve Valkey yedeği arka planda alınır; bağlı uygulamalar beklemez. Bunun için yeterli bellek yoksa yedek yine alınır, ama o sırada istemciler bekler.

### Kendiliğinden alınan yedekler

Panelin **kendiliğinden aldığı veritabanı yedeklerinden** veritabanı başına son 5 tanesi saklanır: dağıtımdan önce alınanlar (`deploy-…`) ve geri alınamayan bir yüklemeden önce alınanlar (`load-…`) ayrı ayrı sayılır. Elle aldığınız, yüklediğiniz ve bir yedekten çıkardığınız dosyalar bu sayıma girmez ve silinmez.

## İstenen ana dönmek

Yedek, veritabanını yedeğin alındığı ana döndürür. **Yedekler** sekmesindeki **İstenen ana dönme** kartı ise her değişikliği saklar: yanlışlıkla silinen bir tablo ya da hatalı bir güncelleme, saniyesi seçilerek geri alınabilir. Kendiliğinden açık değildir. PostgreSQL 13, MySQL 8.0.26, MariaDB 10.6 ve daha yenilerinde çalışır.

- **Aç…** veritabanını günlüğüyle yeniden başlatır (kısa kesinti) ve ilk tam kopyasını alır. Kaç gün geriye dönülebileceğini siz seçersiniz (1–30 gün, önerilen 7).
- Panel sonraki tam kopyaları kendisi alır: dört güne kadar her gece, daha uzun sürelerde sürenin dörtte birinde bir. Süresi dolan kopyalar ve günlükler kendiliğinden silinir.
- **Bir ana dön…** tarih ve saati sorar. O saniyeye kadar yapılan her şey geri gelir, sonrası gelmez.

| Nereye | Ne olur |
| --- | --- |
| **Yeni bir veritabanına** | Çalışan veritabanına dokunulmaz; eski veriler yanında açılan yeni bir veritabanına gelir. Silinen birkaç kaydı almak için uygundur. |
| **Bu veritabanının yerine** | Ad, port ve parola aynı kalır. Eski hâl ayrı yerde hazırlanır, veritabanı yalnız değişim sırasında kısa süre durur. Şimdiki veriler silinmez: “(… öncesi)” ekiyle, durdurulmuş ayrı bir veritabanı olarak kalır. Hazırlık başarısız olursa hiçbir şey değişmez. |

Bilmeniz gerekenler:

- Kopyalar ve günlükler veritabanıyla **aynı diskte** durur (`/var/lib/atc-rewind`, yalnız root okur, şifrelenmez). Bozulan diske ya da silinen sunucuya karşı korumaz ve gece yedeğine girmez; bunun için [yedek deposu](yedekleme.md) gerekir.
- Yer ihtiyacı yazma miktarıyla büyür: her değişiklik ve birkaç sıkıştırılmış tam kopya saklanır. Kart ne kadar yer tuttuğunu gösterir. Diskte yer azalırsa yalnız son kopya tutulur.
- Dönülen veritabanı o günkü imajla açılır. Sürüm değiştirdikten sonra değişimden önceki bir ana dönerseniz eski sürüm gelir.
- MySQL ve MariaDB'de günlüğe yazmak her kaydı biraz yavaşlatır. MySQL'de uzun bir günlüğün oynatılması dakikalar sürebilir.
- Zamanı belirleyen, değişikliğin günlüğe yazıldığı andır. Saati geriye alınan bir sunucuda sonuç kayabilir.
- Günlük yazılamazsa (örneğin disk dolarsa) panel **Zamanlanmış görev başarısız** bildirimi gönderir. PostgreSQL o sırada günlüğünü kendi biriminde biriktirir.
- **Kapat…** saklanan kopyaları ve günlükleri siler.

## Yedek sunucu ve devralma

Bir PostgreSQL veritabanının sürekli güncellenen kopyası başka bir sunucuda tutulabilir. Öteki sunucu giderse kopya onun yerine geçer: siz isteyince ya da kendiliğinden. MySQL, MariaDB, MongoDB, Redis ve Valkey için bu yoktur; onlarda [yedek deposu](yedekleme.md) kullanılır.

**Kurmak için** (A veritabanının bugünkü sunucusu, B yedeğin duracağı sunucu):

1. A'da veritabanının **Yedekler** sekmesinden **İstenen ana dönme**yi açın. Yedek, onun yazdığı günlüğü okur.
2. A'da **Ayarlar › API** sekmesinden bir anahtar oluşturun: **Veritabanları** bölümüne yazma, **Sunucu** ve **Uyarılar** bölümlerine okuma izni verin. Bu anahtar veritabanlarındaki verinin tamamını okuyabilir; **İzinli adresler** alanına B'nin adresini yazın.
3. B'de [A'yı **Sunucular** penceresine ekleyin](sunucular.md), sonra **Veritabanları** sayfasındaki **Yedek veritabanları** kartında **Yedek ekle…** düğmesine basın. Kart, listede başka bir sunucu varken görünür.

B önce tam kopyayı alır, sonra her dakika yeni değişiklikleri getirir; bir iki dakika geriden izler. İki sunucunun işlemci türü aynı olmalıdır. B'de veritabanı kadar disk ve ona yakın bellek gerekir.

| Devralma | Ne olur |
| --- | --- |
| **Devral…**, A yanıt veriyorken | A'daki veritabanı durur, son değişiklikleri alınır, B'de çalışmaya başlar. Hiçbir değişiklik kaybolmaz. |
| **Devral…**, “kapalı; ona sormadan devral” işaretliyken | B elindeki kopyayla başlar. Son bir iki dakika kaybolabilir. A geri gelince panel oradaki veritabanını durdurur. |
| **Kendiliğinden devralma** | A ne B'den ne de tanık sunucudan dört dakikadan uzun süre ulaşılabilir olursa B aynı şeyi kendisi yapar ve bildirim gönderir. |

Her devralmada B'de yeni bir adres ve yeni bir parola oluşur. **Uygulamaların bağlantı bilgilerini siz değiştirirsiniz**; uygulamalar ve alan adları taşınmaz. A'daki eski veri silinmez: veritabanı orada durdurulmuş olarak kalır, sayfasındaki **Burada çalıştır…** ile geri açılabilir. Yeni veritabanında **İstenen ana dönme** kapalıdır; yeniden açın.

**Kendiliğinden devralmayı aç…** üçüncü bir sunucu ister: tanık. Tanık da B'nin sunucu listesinde olmalı, anahtarı **Veritabanları** bölümüne yazma izni taşımalı ve A'ya ulaşabilmelidir; veriyi görmez. İki sunucunun aynı anda asıl olmaması için A'daki veritabanı yalnız B ya da tanık ona ulaşabildiği sürece çalışır:

- B ile tanığın ikisi birden A'ya üç dakika ulaşamazsa A'daki veritabanı **durur**, A sağlam olsa bile. Biri yeniden ulaşınca ve B devralmamışsa kendiliğinden başlar.
- A yeniden başladığında veritabanı, B'den ya da tanıktan izin gelene kadar (en çok bir iki dakika) bekler.
- Yalnız A'nın paneline ulaşılamaması devralmayı başlatır. A'nın paneli yanıt verirken veritabanı bozulursa devralma başlamaz; siz devralırsınız.
- Panel uzun süre kapalı kalırsa (durdurulmuş servis, yarım kalmış güncelleme) bu da ulaşılamama sayılır.
- A bir sanal makineyse ve askıya alınıp sonradan sürdürülürse, durdurma süresi askıdayken işlemez: A kısa süre çalışmaya devam edebilir. Devralmadan sonra askıdaki makineyi açmadan önce ağını kesin.
- Açmak ve kapatmak A'daki veritabanını kısa süre keser. Açıkken veritabanı durdurulamaz; izin beklerken elle de başlatılamaz. A'nın adminine düşen çıkış yolu **Genel bakış** sekmesindeki **Serbest bırak…** düğmesidir.
- Bir veritabanını yalnız bir sunucu kendiliğinden devralabilir. O açıkken başka bir sunucudaki yedek, A yanıt veriyorsa devralamaz. A kapalıyken iki sunucu birden “kapalı” diye devralırsa iki ayrı veritabanı oluşur; A geri gelince panel bunu bildirir. Bu yüzden veritabanı başına tek yedek tutun.

A geri gelip yanıt verdiği hâlde veritabanını durdurmazsa (örneğin anahtarın yazma izni yoksa) B bildirim gönderir ve denemeyi sürdürür. Tanık görevini yapmaz olursa da bildirim gelir: o sürede kendiliğinden devralma çalışmaz.

Yedek izlemeyi bırakırsa (A'da eski bir ana dönüldü, sürüm değişti ya da günlüğün bir bölümü silindi) bildirim gelir; **Baştan kopyala…** yeniden kurar. **Yedeği kaldır…** yalnız B'deki kopyayı siler.

## Sürüm değiştirmek

- **Aynı sürümün güncel imajı**: önce yedek alınır, sonra veritabanı aynı verilerle yeniden başlar.
- **Başka sürüme geçir…**: yedek alınır ve seçilen sürümle yeni bir birime yüklenir. Ad, port, parola ve bağlantı bilgileri değişmez; bu sırada bağlı uygulamalar veritabanına erişemez. Eski veri silinmez: listede "(eski <sürüm>)" ekiyle, durdurulmuş ayrı bir veritabanı olarak kalır. Bir adım başarısız olursa eski sürüm aynı verilerle yeniden başlar; yanıt vermezse iş bunu yazar. Önce **Yeni veritabanına geri yükle…** ile yeni sürümü denemek en güvenlisidir.

## Sık karşılaşılanlar

- **"Kurulum tamamlanmadı"**: imaj indirilemediği için kapsayıcı hiç oluşturulamamıştır, içinde veri yoktur. Karttaki **Kurulumu yeniden dene…** aynı ad, port ve parolayla sürdürür.
- **"Kapsayıcı bulunamadı"**: kapsayıcı panelin dışında silinmiştir. Verisi birimde duruyorsa karttaki düğme kapsayıcıyı aynı birim, port ve parolayla yeniden kurar.
- **Parola yenilenemiyor**: PostgreSQL, MySQL, MariaDB ve MongoDB parolası yalnızca veritabanı çalışırken değişir; önce başlatın.
- **Parola yenilendikten sonra uygulama bağlanamıyor**: eski parola hemen geçersiz olur. Yeni bağlantı dizesini uygulamanın ortam değişkenlerine yazıp uygulamayı yeniden başlatın.
- **Silme** kapsayıcıyı, birimi ve sunucudaki dökümleri kaldırır; geri alınamaz. Yedek deposundaki kopyalar saklama kuralı silene kadar durur. Docker kapsayıcıyı ya da birimi silemezse veritabanı listede kalır; **Docker silemese de kaydı sil** seçeneği kaydı ve dökümleri yine de kaldırır, geride kalanı sunucuda kendiniz silersiniz.
