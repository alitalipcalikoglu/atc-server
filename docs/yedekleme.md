# Yedekleme

**Yedekler** sayfası sunucunun yedeklerini alır, denetler ve geri yükler. Bu belge yedeklerin neyi garanti ettiğini, neyi etmediğini de anlatır. Bölümler sayfadaki sekmelerin sırasındadır; panel açılmıyorsa sondaki [komut satırına](#komut-satırından-geri-yükleme-atc-restore) bakın.

## Genel bakış

Son yedeği, sıradaki yedeğin zamanını, depoların boyutunu ve son çalışmaları gösterir. Bütün yedekler bu sunucudaysa ya da dışarıdaki yedekler eskimişse burada uyarır.

### Dört sonuç

| Sonuç | Anlamı |
| --- | --- |
| Başarılı | Bütün parçalar kaydedildi. |
| Uyarıyla bitti | Bütün parçalar kaydedildi ama bir şey not edildi: okunamayan bir dosya, tutarsız olabilecek bir kopya, henüz karşıya geçmemiş bir yükleme. Neyin uyarı verdiği ve ne yapmanız gerektiği, Son yedekleme kutusundaki uyarı simgesine basınca ya da geçmişteki kaydın ayrıntısında yazar. |
| Eksik | Bazı parçalar kaydedildi, bazıları alınamadı. Hangileri alınamadıysa satırda ve bildirimde yazar. |
| Başarısız | Hiçbir parça kaydedilemedi (depo açılmadı, disk yok…). |

- Docker okunamazsa (servis kapalı, cevap vermiyor) Docker parçası alınamamış sayılır; yedek eksik biter.
- Docker birimlerinin içinde ne olduğu okunamazsa bir kez daha denenir; yine okunamazsa birimler dosya olarak kopyalanır ama yedek eksik biter. Aralarında dökümü alınması gereken bir veritabanı olabilir.
- Bir veritabanının dökümü alınamazsa birimindeki canlı dosyalar yine de kopyalanır, ama bu kopya **"Tutarsız olabilir"** etiketini taşır: veritabanı yazarken alınmış dosyalar açılmayabilir ya da son işlemleri eksik olabilir. Döküm parçası alınamamış sayılır; yedek eksik biter.
- Bir veritabanı bir dakika içinde hiç yanıt vermezse dökümü başlatılmaz ve o parça alınamamış sayılır; yedek onu beklemez, geri kalanıyla sürer.
- Başlamış bir döküm bir saat boyunca hiç yeni veri getirmezse kesilir ve o parça alınamamış sayılır. Yavaş ama ilerleyen bir dökümün süre sınırı yoktur.
- Geri yüklemede de böyledir: veritabanı bir saat boyunca ne dökümden yeni veri alır ne de işlemciyi ya da diski kullanırsa yükleme kesilir.
- Bir klasörün içi okunamazsa ya da nelerin yedekte olmadığı öğrenilemezse yedek "başarılı" değil uyarılı ya da eksik biter.
- Saklama kuralı, en az bir parçası kaydedilen her yedekten sonra çalışır. Uyarıyla biten ya da eksik bir yedek, tam yedeklerin yerini alamaz: kural tam yedeklere kendi aralarında ayrıca uygulanır, böylece son tam yedekler (kuralın saydığı kadar) her zaman durur. Depoda en çok kuralın iki katı kadar yedek kalır. Hiçbir parçası kaydedilemeyen yedekten sonra saklama çalışmaz.
- Mağaza güncellemesinden önce alınan yedek eksik biterse ya da içindeki bir kopya tutarsız olabilecekse güncelleme başlamaz. Bu yedekte dökümü alınamayan servisler kopyalama süresince durdurulur. Okunurken silinen dosyalar (önbellek gibi) güncellemeyi engellemez; yedeğe girmeyen klasörler işlem günlüğünde adıyla yazar.

### Bir yedeğin parçaları

Her yedek, seçilen her depoya sırayla şu parçaları yazar:

1. **Dosyalar**: `/etc/atc-server`, `/etc/caddy`, panel verisi, uygulamalar, siteler ve plana eklenen klasörler. Panel veritabanının kopyası “Panel verileri” kapalıyken ve `*.db` gibi bir hariç tutma kuralı varken de alınır; yedek onsuz açılamaz. Docker yedekleniyorsa yığınların dosyaları da her zaman alınır. Sunucunun kendi ayarları (güvenlik duvarı, SSH, kullanıcılar) panelin kayıtlarıyla birlikte her bütün yedekte vardır. Uygulamaların, sitelerin ya da eklediğiniz bir klasörün yerinde başka bir yere giden bir bağlantı varsa bağlantının gösterdiği klasörün dosyaları alınır; klasörlerin içindeki bağlantılar bağlantı olarak kalır. Bağlantı `/etc` gibi bir sistem klasörüne gidiyorsa ya da yolundaki bir klasöre root dışındaki bir kullanıcı yazabiliyorsa yalnızca bağlantının kendisi alınır ve yedek bunu uyarı olarak yazar.
2. **Veritabanları**: paneldeki her yönetilen veritabanının dökümü (`pg_dump`, `mysqldump`, `mongodump`…).
3. **Docker**: panelin yığınlarının ve kapsayıcılarının birimleri. Çalışan bir PostgreSQL, MySQL ya da MariaDB varsa bütün veritabanları ve kullanıcıları dökülür; durdurulmuşsa birimi olduğu gibi kopyalanır. Kök parolasını imajın rastgele ürettiği MySQL ve MariaDB'de (`MYSQL_RANDOM_ROOT_PASSWORD`) yalnız uygulamanın kendi veritabanı dökülebilir. Aynı sunucuda başka bir veritabanı da varsa panel onu adıyla uyarır ve birimin tamamını da kopyalar; yedek “uyarıyla” kapanır. Veritabanı imajın adından ve birimdeki dosyalardan tanınır: adı farklı imajlar (`bitnami/postgresql`, kendi imajınız) ve verisini başka bir yolda tutanlar (`/config`) da dökülür. Dökümü olmayan veri depoları (MongoDB, Elasticsearch, LevelDB, RocksDB, LMDB dosyaları tutan her kapsayıcı) çalışırken kopyalanır ve kopya “Tutarsız olabilir” etiketini taşır; tutarlı kopya için kapsayıcıyı plandaki durdurma listesine ekleyin.
4. **Parça listesi**: bu yedeğin hangi anlık görüntülerden oluştuğunu yazan küçük bir anlık görüntü (`manifest` etiketli). Panel bunu kendi kayıtlarında da tutar; liste, panelin kayıtları olmadığında (başka bir sunucuya taşınma, kaybolan panel) parçaları doğru bir araya getirmek içindir. Anlık görüntüler listesinde görünmez, saklama politikası onu da diğerleri gibi siler.

Dosyalardaki ve birimlerdeki SQLite veritabanları, SQLite'ın kendi yedekleme yöntemiyle, uygulama yazarken bile tutarlı kopyalanır. Sürekli yazılan bir veritabanı birkaç denemeden sonra tek seferde kopyalanır. Günlüğü WAL olan veritabanında uygulama bu sırada yazmaya devam eder. Günlüğü WAL olmayan (`delete`, `truncate`) veritabanında tek seferlik kopya bitene kadar hiçbir yazma tamamlanamaz; panel bu yüzden kopyanın süresini ölçer ve iki saniyeyi aşacaksa o dosyayı tek seferde kopyalamaz, yedeği uyarıyla kapatır ve nedenini yazar. Böyle bir uygulamada veritabanını WAL kipine alın (`PRAGMA journal_mode=WAL`). Veritabanı dosyasının adından değil içeriğinden tanınır, uzantısı alışılmadık olsa da bulunur. Panelin içine bakamadığı bir klasör yedeğin uyarılarında yazar.

#### Yedeğe girmeyenler

- **Yeniden üretilebilenler**: uygulamaların sürümlerindeki `node_modules`, `.cache` ve `.npm` klasörleri, uygulama ve site klasörünün hemen altındaki `.cache` ve `.npm` ile yayında olmayan sürümler. Geri yükleme bağımlılıkları yeniden kurar. Bu adı taşıyan bir klasör bir sitenin dosyalarında, yığının klasöründe ya da eklediğiniz bir klasördeyse yedeğe girer.
- **Klasörün içine bağlanmış başka diskler**: yedek, bir klasörün bulunduğu dosya sisteminden çıkmaz. `/srv/apps/x/yuklemeler` ayrı bir diskse ya da ağdan bağlıysa içi kaydedilmez. Panel bunu [Yedekte olmayanlar](#yedekte-olmayanlar) sekmesinde gösterir ve yedeği uyarılı bitirir; oradan tek dokunuşla plana ekleyebilirsiniz.
- **Önbellek işaretli klasörler**: içinde geçerli bir `CACHEDIR.TAG` dosyası bulunan klasörler atlanır.
- **Yığınların dışarıdaki bağlama klasörleri**: Docker parçası adlandırılmış birimleri kaydeder. Compose dosyasındaki `/srv/veri:/data` gibi mutlak bir yol birim değildir ve kendiliğinden yedeğe girmez. Bu klasörler de [Yedekte olmayanlar](#yedekte-olmayanlar) sekmesinde görünür.

Yedekte olmayan panel dosyaları: imaj depolarının ve uzak disklerin sunucudaki açık parola ve anahtar dosyaları (`/etc/atc-server/registry-accounts.json`, `/etc/atc-server/docker`, `/etc/atc-server/disks`). Panel bunları veritabanında şifreli tutar ve gerektiğinde yeniden yazar.

### Parçalar aynı anda alınmaz

Dosyalar, veritabanları ve Docker birimleri **sırayla, farklı anlarda** alınır; sunucu bu sırada çalışmaya devam eder. Yedekler sayfasındaki her satır parçaların hangi zaman aralığında alındığını gösterir; her parçanın başlangıç ve bitiş zamanı ayrıntılarda yazar.

Bunun sonucu: bir uygulama hem bir dosyaya hem bir veritabanına yazıyorsa, geri yüklenen dosya ile geri yüklenen veritabanı birkaç dakika farklı anlara ait olabilir. Örneğin veritabanında adı geçen bir yükleme dosyalar arasında henüz olmayabilir.

Bu farkın önemli olduğu uygulamalar için **Yedekler › Plan › Yedek sırasında durdurma** kartında o uygulamayı, yığını ya da kapsayıcıyı seçin. Panel önce çalışırken bir ön kopya alır, sonra kısa süre durdurup yalnızca değişenleri ve veritabanını kopyalar ve yeniden başlatır. Dosyalar ve veritabanı böylece aynı ana ait olur. Hiçbir şey seçili değilken hiçbir uygulama durmaz. Yedeği trafiğin en az olduğu saate kurmak duruşu en az hissettirir.

Her bir veritabanı dökümü kendi içinde tutarlıdır: PostgreSQL ve InnoDB tabloları tek bir işlem içinde dökülür (MyISAM gibi işlem desteklemeyen tablolar bu garantinin dışındadır).

### İmajlar

Docker yedekleri her yığının ve kapsayıcının çalıştırdığı imajların özetini (`imaj@sha256:…`) da saklar. Geri yükleme etiket yerine bu özetle kurar; etiket o günden beri başka bir sürümü gösteriyor olsa bile yedekteki sürüm gelir. İmajlar, çalışan hiçbir şey durdurulmadan önce indirilir. Özet imaj deposunda artık yoksa geri yükleme hiçbir şeyi değiştirmeden durur. Geri yükleme penceresindeki seçenek açılırsa o imaj etiketiyle kurulur ve iş kaydı bunu yazar; etiket daha yeni bir sürümü gösteriyor olabilir.

Mağaza uygulamasının güncellemesi başarısız olursa önceki compose dosyası ve ayarları, önceki imajların özetiyle geri yazılır ve uygulama yeniden başlatılır.

### Verisi dışarıdan bağlanan Docker birimleri

Sürücü seçenekleriyle tanımlanan birimler (NFS, CIFS, başka bir klasöre ya da diske bağlanan `local` birimler) Docker tarafından yalnızca kapsayıcıları çalışırken bağlanır; yığın durmuşken birimin klasörü boştur.

- **Yedek.** Yığın durmuşsa ya da yedek için durdurulduysa panel birimi kopya süresince kendisi bağlar, sonra bırakır. Bağlanamazsa (sunucuya ulaşılamıyor) o birimin parçası başarısız sayılır ve yedek “eksik” biter; boş klasör sağlam yedek sayılmaz.
- **Geri yükleme.** Panel böyle bir birimi yerine geri yüklemez ve bunu en başta, hiçbir şeye dokunmadan söyler. Dosyaları açılmış yedekte “Dosyalarda aç…” ile bulup birimin bağlandığı yere kendiniz koyabilirsiniz.
- Kendi eklentisiyle bağlanan birimler (`local` dışındaki sürücüler) ve bellekte duran `tmpfs` birimleri bu kapsamda değildir.

## Anlık görüntüler

Her yedek bir anlık görüntüdür. Buradan açılır, içine bakılır ve geri yüklenir.

### Tek bir öğeyi geri yükleme

Bir siteyi, uygulamayı, veritabanını ya da Docker yığınını ötekilere dokunmadan geri almak için:

1. **Yedekler → Anlık görüntüler** sekmesinde istediğiniz günün yedeğini açın. Dosyalar bir klasöre çıkarılır; bu, yerindeki hiçbir şeyi değiştirmez.
2. Açılan yedeğin **İçindekiler** sayfasında öğenin sekmesine (site, uygulama, veritabanı, Docker, klasör) geçin.
3. Öğenin satırındaki **Geri yükle…** neyin değişeceğini, neyin duracağını söyler ve onay ister. Silinmiş bir öğe de buradan geri gelir.
4. Öğe sunucuda duruyorsa pencerede **Önce şimdiki halini yedekle** açık gelir. Veritabanının dökümü kendi **Yedekler** sekmesine, geri kalan her şeyin yedeği depoya yazılır. Bu yedek yedek planına bağlı değildir: yalnız yerine konacak olanı, uygulamada kullandığı veritabanıyla birlikte alır; plan onu kapsamasa da alınır. Yedek ile geri yükleme tek iştir: arada bir dağıtım yapılır, bir ayar, panel kaydı ya da sunucu yapılandırması değişirse geri yükleme durur ve bunu söyler. Klasörler geri yükleme bitene kadar panelin dosya yöneticisine kapalıdır; terminalden ya da SSH ile yapılan dosya değişikliği görülmez, o sırada yapmayın. Bu yedek eksiksiz değilse (okunamayan dosya, tutarsız kopya, uzak diske henüz ulaşmamış yükleme) hiçbir şey değiştirilmez ve neyin eksik olduğu yazılır. Dökümü olmayan bir veri deposunu (MongoDB gibi) çalıştıran yığın ya da kapsayıcı için önce onu plandaki durdurma listesine ekleyin; durdurularak alınan kopya tutarlıdır. Seçeneği kapatırsanız şimdiki hal geri getirilemez.
5. Yalnız bir dosya gerekiyorsa **Dosyalarda aç…** ile çıkarılan klasöre gidin ve dosyayı yerine kopyalayın.

**Klasörler** sekmesinde yedek planına eklediğiniz klasörler durur. Geri yüklemede klasörün bütünü yedektekiyle değişir; onu kullanan çalışan kapsayıcılar bu sırada durdurulup yeniden başlatılır. Kapsayıcı dışındaki programları panel bilmez, onları siz yeniden başlatın. Şu klasörler panelden değiştirilmez, dosyalarını açılmış yedekten kendiniz kopyalarsınız: sistemin ya da panelin klasörünü içerenler, üzerinde ya da içinde disk bağlı olanlar ve sunucuda bulunmayan bir Docker biriminin klasörü.

Geri yükleme bittiği halde bir şey yerine gelmediyse iş **Bitti, eksik var** diye biter ve eksikleri sayar: örneğin VPN anahtarı farklı olduğu için gelmeyen cihazlar, uygulaması burada olmayan görevler ya da yığının kullandığı ama henüz geri yüklenmemiş klasörler. Aynı liste yedek geçmişinde de durur.

Veritabanının verisini yerindekine dokunmadan görmek için **Veritabanları → (veritabanı) → Yedekler** sekmesindeki **Yeni veritabanına geri yükle…** kullanılır.

Bir yığının yedeğinde veritabanlarından birinin ne dökümü ne dosyaları varsa geri yükleme başlamaz ve eksik olanı adıyla söyler; şimdiki veri yerinde kalır. Aynı servisin birden çok veritabanı kapsayıcısı varsa her birinin dökümü kendi adıyla saklanır ve geldiği kapsayıcıya yüklenir; 1.93.8 ve öncesinde böyle bir yığından alınmış yedekte dökümler ayırt edilemediği için geri yükleme başlamaz, dosyaları yedekten açıp elle yükleyebilirsiniz. Yedekte, Compose dosyasının istediğinden çok döküm varsa (kopyalar elle çoğaltılmışsa) geri yükleme yine başlamaz ve şimdiki yığına dokunmaz. Geri yüklenecek klasörün içine bir disk bağlıysa da başlamaz: diski ayırın, geri yükleyin, yeniden bağlayın.

### Başka bir sunucuya geri yükleme

Yedek, başka bir sunucuda (yeni kurulmuş panel, başka `APP_KEY`) açılıp geri yüklenebilir: yedekteki gizli değerler yedeğin içindeki `panel.env` anahtarıyla okunur ve yeni sunucunun anahtarıyla yazılır. Yeni sunucuda olmayan veritabanı ve kapsayıcılar yedekten kurulur. Bunun için iki sunucunun veri klasörü (`DATA_DIR`, varsayılan `/var/lib/atc-server`) aynı olmalıdır.

Bütün sunucuyu taşımak için:

1. Yeni sunucuya paneli kurun ve Yedekler sayfasında eski sunucunun deposunu ekleyin.
2. En yeni yedeğin dosyalarını açın, **İçindekiler**'e girin.
3. **Bütün sunucu** sekmesinde **Hepsini geri yükle**'yi seçin. Öğeler bağlı oldukları sırayla gelir. Yüklenemeyen bir öğe ötekileri durdurmaz; sonunda adı ve nedeni yazar, tek başına yeniden denenebilir. Gelen öğelerden eksik kalan varsa o da sonunda yazar.
4. **Sunucu ayarları** sekmesinden güvenlik duvarını, SSH'yi, fail2ban'ı, Linux kullanıcılarını ve sistem ayarlarını tek tek uygulayın. Her biri ayrı onay ister ve yalnızca eksik olanı ekler: hiçbir kural, kullanıcı, anahtar ya da yetki silinmez.
5. Aynı sayfadaki listeyi tamamlayın: DNS kayıtları, panel kullanıcıları, API anahtarları, uzak diskler ve yedek depoları.
6. **Anlık görüntüler** sekmesi eski sunucunun yedeklerini başka bir sunucunun yedekleri olarak gösterir. Eski sunucu artık yedek almıyorsa **Bu sunucunun say…** ile üstlenin, yoksa saklama kuralı o yedekleri hiç seyreltmez.

Ne kadar sürer: denemede üç site, üç uygulama, dört veritabanı ve iki yığın boş bir sunucuda 6 dakika 38 saniyede yeniden çalıştı. Bunun yaklaşık 2 dakikası panelin kurulumu, 3 dakikası geri yüklemeydi (arm64, 11 çekirdek, depo aynı makinede, veriler birkaç megabayt). Sizde süreyi verinin boyutu ve depoyla aranızdaki bağlantının hızı belirler. Kaybedebileceğiniz en çok veri, son başarılı yedekten sonra yazılanlardır; planı buna göre seçin.

#### Farklı mimari ve işletim sistemi sürümü

Yeni sunucu eskisinden farklı bir işlemci mimarisinde (arm64 yerine amd64 ya da tersi) ya da farklı bir Ubuntu/Debian sürümünde olabilir. Neyin olduğu gibi geldiği, neyin gelmediği yedeğin nasıl alındığına bağlıdır:

| Öğe | Farklı mimaride / sürümde |
| --- | --- |
| Uygulamalar ve siteler | Gelir. Yedekte `node_modules` yoktur; geri yükleme uygulamayı yeni sunucuda yeniden kurar ve derler, yerel eklentiler yeni mimari için derlenir. |
| Yönetilen veritabanları | Gelir. Döküm (`pg_dump`, `mysqldump`, `mongodump`…) mimariden bağımsızdır. Yeni sunucudaki veritabanı sürümü eskisiyle aynı ya da daha yeni olmalıdır; daha eski bir sürüme yüklenen döküm reddedilebilir. |
| Docker birimleri: çalışırken dökülen veritabanları | Gelir (döküm). |
| Docker birimleri: durdurulmuşken olduğu gibi kopyalanan veritabanları, "Tutarsız olabilir" etiketli kopyalar | Aynı mimaride gelir. Farklı mimaride açılacağına güvenmeyin: PostgreSQL veri klasörü mimariler arasında taşınmaz. Taşımadan önce veritabanı çalışırken yedek alın. |
| Docker birimlerindeki öteki dosyalar | Gelir. |
| İmajlar | Yedek imajı özetiyle (`imaj@sha256:…`) kurar. Çok mimarili imajın özeti her mimaride çalışır. Yalnızca tek mimari için yayımlanmış imaj öteki mimaride çalışmaz: kapsayıcısı başlamaz. O yığını, compose dosyasına imajın yeni mimarideki karşılığını yazarak yeniden kurun; birimleri yedekten ayrıca geri yüklenebilir. |
| Panel verileri, sertifikalar, sunucu ayarları | Gelir. |

Mimari ya da sürüm değiştiren geri yükleme otomatik testlerde denenmiyor; yukarıdaki tablo yedeğin alınma biçiminden çıkar. Taşıma gününden önce yeni sunucuda bir kez deneyin, eski sunucuyu her şey çalışana kadar kapatmayın.

#### Yedekte ne var, ne yok

| Yedekte var | Nasıl geri gelir |
| --- | --- |
| Uygulamalar, siteler, veritabanları, Docker yığınları, panelin kendi kayıtları | **Hepsini geri yükle** ya da tek tek |
| Yedek planına eklediğiniz klasörler | **Hepsini geri yükle** ya da **Klasörler** sekmesinden tek tek |
| Güvenlik duvarı kuralları, SSH ayarları, fail2ban ayarları | **Sunucu ayarları**, ayrı onayla |
| Linux kullanıcıları: ad, sudo yetkisi, açık SSH anahtarları, disk kotası | **Sunucu ayarları**, ayrı onayla; kullanıcılar parolasız oluşturulur |
| Saat dilimi, takas alanının boyutu, otomatik güvenlik güncellemesi | **Sunucu ayarları**, ayrı onayla; takas yalnızca hiç yoksa oluşturulur |
| Yüklediğiniz ve DNS ile alınan sertifikalar, web sunucusunun e-posta adresi ve geçirdiği başlıklar | **Panel verileri**, “DNS ve sertifikalar” |
| Panel adı, oturum süresi, yedek planı, uyarı kuralları, denetim günlüğünün gönderildiği yer | **Panel verileri**, “Ayarlar” |

| Yedekte yok | Ne yapmalı |
| --- | --- |
| Linux kullanıcılarının parolaları (özetleri de alınmaz) | Güvenlik sayfasından yeniden verin |
| Caddy'nin kendiliğinden aldığı sertifikalar ve sertifika sağlayıcısındaki hesap anahtarı (`/var/lib/caddy`) | DNS çevrilince her alan adı için yeniden alınır. Aynı alan adının çok sayıda alt alanı varsa sağlayıcının haftalık sınırına takılmamak için siteleri parça parça açın |
| Sunucu adı, DNS sunucuları, dil ayarı | Sunucu › Ayarlar sayfasından yeniden verin |
| Uzak disklerin ve imaj depolarının sunucudaki açık parola dosyaları | Panel bunları kendi veritabanında şifreli tutar; uzak diski yeniden bağladığınızda dosyalar yeniden yazılır |
| Panel kullanıcıları ve API anahtarları | Yeniden açın ve oluşturun |
| Yedek hizmetine ve panele eklenen öteki sunucular, verisi bırakılarak kaldırılan uygulamaların parolaları | Kayıtları yedekteki panel veritabanındadır ama bu sayfadan gelmez. Aynı makineyi yeniden kuruyorsanız [`atc restore`](#komut-satırından-geri-yükleme-atc-restore) ile bütün veritabanını geri yükleyin |

> Bir yedeği geri yüklemek, onu hazırlayabilen kişiye güvenmektir: içindeki uygulamalar, görevler ve ayarlar bu sunucuda çalışır. Kaydı kendi klasörü ya da hesabı dışında bir yer gösteren uygulama ve site geri yüklenmez; yine de başkasının yazabildiği bir depodan geri yükleme yapmayın.

### Panel verilerini geri yükleme

İzlemeler, zamanlanmış görevler, bildirim kanalları, VPN ve DNS sağlayıcısı geri yüklenirken:

- Bu sunucuda aynı kimlikle duran kayıt yerinde güncellenir; ölçüm, çalışma ve gönderim geçmişi korunur.
- Kayıtlar yazıldıktan sonra sunucu yeni hâli uygulayamazsa (WireGuard, Caddy ya da systemd reddederse) kayıtlar eski hâline döner ve eski yapılandırma yeniden uygulanır.

### Geri yükleme ya da yedek yarıda kalırsa

- **Veritabanını yedekten geri yükleme.** Gereken imaj, çalışan veritabanına dokunulmadan önce indirilir; indirilemezse hiçbir şey değişmez. Çalışan kapsayıcı silinmez, durdurulup kenara alınır (`…-before-…` adıyla) ve yenisi çalışır hâle gelene kadar öyle kalır. Yeni kurulum ya da yükleme başarısız olursa kenardaki kapsayıcı eski adına döner ve başlatılır.
- **Geri alma tamamlanamazsa.** Bir adım geri alınamadığında (imaj yok, Docker kapalı) Genel bakış'ta “Yarım kalan bir geri yükleme geri alınamadı” uyarısı durur ve yeni geri yükleme başlatılamaz. Sorunu giderip paneli yeniden başlatmak geri almayı yeniden dener. Geri alınamayacağından eminseniz “Kalan adımları bırak…” kalan adımları siler; o adımların dokunduğu şeyler olduğu gibi kalır, elle bakmanız gerekir.
- **Geri alınan uygulama başlamıyorsa.** Dosyalar ve kayıtlar eski hâline döner, başlamayan uygulama geri almayı durdurmaz; günlük nedenini yazar. Geri yüklemeden önce durdurulmuş olan uygulama geri alırken de başlatılmaz.
- **Yarıda kesilen yedek.** Durdurulan ya da panelin kapanmasıyla kesilen bir yedeğin depoya yazdığı parçalar “başarısız yedek” olarak kayda geçer, sonraki tam yedekten sonra saklama kuralıyla silinir. Kesilen yedeğin diskte bıraktığı yarım dökümler ve SQLite kopyaları panel açılırken temizlenir; yedek için başlatılmış durdurulmuş veritabanları yeniden durdurulur. Kaydı olmayan ama tamamlanmış bir döküm (panelin veritabanı `atc restore` ile eski bir kopyadan döndüyse) silinmez, veritabanının **Yedekler** listesine yeniden eklenir.
- **Yedek için durdurulan uygulama silindiyse.** Artık var olmayan uygulama ya da kapsayıcı yeniden başlatılmaya çalışılmaz; listeden düşer ve uyarısı kapanır.

### Açılmış yedekler

**Açılmış yedekler** (Yedekler › Yedekler'de bir yedeğin dosyalarını açtığınızda oluşan klasörler) siz silene kadar listede kalır; çalıştırma geçmişi ne kadar uzarsa uzasın kayıtları silinmez. Panel açılırken ve her gece klasör ile kayıtlar karşılaştırılır: yarıda kalmış bir açma silinir, kaydı kalmamış bütün bir klasör yeniden listeye alınır.

## Yedekte olmayanlar

Sunucuda duran ama plana göre hiçbir yedeğe girmeyen verileri listeler. Liste her açılışta sunucudan yeniden okunur.

| Ne | Neden yedekte değil | Yedeği uyarılı bitirir mi? |
| --- | --- | --- |
| Yedeklenen bir klasörün içine bağlı disk | Yedek, klasörün kendi diskinden çıkmaz. | Evet |
| Bir yığının ya da kapsayıcının kullandığı dış klasör | Docker parçası yalnızca birimleri kaydeder. | Evet |
| Adsız bir Docker birimindeki veri | Adsız birimin yeri kapsayıcı her yenilendiğinde değişir. Yedeğe eklenemez; Compose dosyasında birime ad verin. | Evet |
| İçinin tamamına bakılamayan yer | Yedektedir. Bazı klasörleri okunamadığı ya da çok fazla olduğu için içinde veritabanı olup olmadığı bilinmez. Olmadığını biliyorsanız uyarıyı kapatın; yedeklenmesi sürer. | Evet |
| Planda kapatılmış bölüm | **Plan** sekmesinde siz kapattınız. | Hayır |
| Panelin dışında kurulmuş kapsayıcı ya da proje | Panel yalnızca kendi kurduklarını yedekler. | Hayır |
| Hiçbir kapsayıcının kullanmadığı birim | Hiçbir yığına ait değildir. | Hayır |
| Panelin dışındaki klasörler | `/home`, `/root`, `/opt`, `/srv`, `/var/www` altındaki dolu klasörler ve ayrı diskler. | Hayır |

- **Yedeğe ekle**, klasörü ya da birimi yedek planına ekler (kapatılmış bir bölümü açar). Sonraki yedekle birlikte kaydedilir.
- **Yedek dışında bırak**, bunu bilerek seçtiğinizi kaydeder: satır listede kalır, yedek artık bu yüzden uyarı vermez. **Yeniden uyar** ile geri alırsınız.
- Eklenen klasörde çalışan bir veritabanı varsa dosyaları o an nasılsa öyle kopyalanır ve tutarlı olmayabilir. Böyle bir veritabanını panelden yönetilen bir veritabanına taşımak ya da kendi dökümünü bir klasöre yazdırıp o klasörü eklemek daha güvenlidir.
- Hariç tutma kuralına uyan yollar burada görünmez: onları zaten bilerek dışarıda bıraktınız.
- Yalnızca geçici dosya, sistem dosyası ya da soket olan yollar (`/etc`, `/proc`, `/var/log`, `docker.sock` gibi) listelenmez.

## Plan

Yedeğin ne zaman alınacağını, neleri kapsadığını ve ne kadar saklanacağını belirler:

- **Zamanlama**: otomatik yedeğin açık olup olmadığı ve hangi kaynakların (panel verileri, uygulamalar, siteler, veritabanları, Docker verileri) alınacağı.
- **Kapsam**: ek klasörler ve dışarıda bırakılacak desenler.
- **Yedek sırasında durdurma**: dosyaları ile veritabanı aynı ana ait olması gereken uygulamalar ([Parçalar aynı anda alınmaz](#parçalar-aynı-anda-alınmaz)).
- **Saklama**: son yedeklerden ve her saat, gün, hafta, ay ve yıldan kaçar tane tutulacağı.

### Zamanlama, saat dilimi ve yaz saati

Yedek ve doğrulama zamanları sunucunun yerel saatiyledir. Saat dilimi Sunucu › Ayarlar'dan değiştirildiğinde panel yeni dilimi hemen kullanır. Saatin ileri alındığı gecede atlanan saate denk gelen iş (örneğin 03:00'ün 04:00 olduğu gecede 03:00 yedeği) saat ileri alınır alınmaz bir kez çalışır; saatin geri alındığı gecede iki kez gelen saatteki iş bir kez çalışır.

## Depolar

Depo, yedeklerin yazıldığı yerdir; birden çok olabilir. Otomatik yedek, anahtarı açık olan her depoya sırayla alınır. En az bir depo bu sunucunun dışında olmalıdır: sunucu ya da diski kaybolursa üzerindeki yedekler de gider.

### Uzak diskteki depo

SFTP, S3 ya da WebDAV ile bağlanan bir uzak diske yazılan dosya önce bu sunucudaki yazma önbelleğine iner, karşıya sonradan yüklenir. Panel bu yüzden uzak diskteki depoya alınan yedeği, o diskin bekleyen yüklemesi sıfırlanınca tamamlanmış sayar:

- Yükleme sürdükçe yedek bekler ve günlüğüne kaç dosyanın kaldığını yazar.
- On dakika boyunca hiçbir dosya karşıya geçmezse (kota dolmuş, uzak sunucu yazmayı reddediyor, bağlantı kopmuş) yedek **Uyarıyla bitti** durumuyla kapanır ve kaç dosyanın yalnızca bu sunucuda durduğunu yazar. Saklama kuralı o gece çalışmaz: yeni yedek karşıya ulaşmadan eskiler silinmez.
- Dosyalar geçmeye devam etse de yedek en çok altı saat bekler, sonra aynı uyarıyla kapanır.
- Bir saat boyunca hiçbir dosyası yüklenmeyen uzak disk için **Uzak diske yükleme bekliyor** bildirimi açılır; yükleme bitince kapanır.

Uzak disk formundaki **En çok yükleme hızı** alanı yüklemeyi sınırlar (saniyede megabayt; 0 sınırsız). Sınır yoksa büyük bir yedek sunucunun bütün çıkış hattını kullanabilir. İndirme sınırlanmaz.

Genel bakış sekmesi, sunucu dışındaki hiçbir depoda yakın tarihli başarılı yedek yoksa bunu söyler: uzak depo otomatik yedekten çıkarılmışsa ya da o depoya yedekler başarısız oluyorsa yeni yedekler yalnızca bu sunucudadır.

### Silinemeyen depo

Sunucuyu ele geçiren biri, sunucunun bağlı olduğu diskteki yedekleri de silebilir: silmek için gereken her şey o sunucudadır. Yedek sunucusu bunu engeller. Yeni yedek kabul eder ve okutur, ama eski yedeğin silinmesini ve değiştirilmesini reddeder; süresi dolan yedekleri kendisi siler.

1. Yedek sunucusunu **başka bir makineye** kurun. O makinede de ATC Server varsa en kolayı [Yedek hizmeti](#yedek-hizmeti) sekmesidir; tek sunucu için Uygulama mağazasındaki **Restic Server** uygulamasını kurun, HTTPS sitesini açın ve saklama süresini seçin. Yoksa restic'in `rest-server` programını `--append-only --private-repos` seçenekleriyle çalıştırın.
2. Korunacak sunucuda **Yedekler › Depolar › Depo ekle** penceresinde **Yedek sunucusu**'nu seçin; adresi, kullanıcıyı ve iki parolayı girin.
3. Panel, sunucudan yedeği oluşturan her türden (veri, dizin, anlık görüntü, anahtar) bir dosyayı silmesini ve depo kaydını değiştirmesini gerçekten ister. Hepsi reddedilirse depo **Silinemez** olarak işaretlenir; reddedilmezse depo yine eklenir ama uyarılırsınız.

Böyle bir depoda:

- Plandaki saklama kuralı işlemez, anlık görüntü silme ve onarma da yoktur; bunlar yedek sunucusunda yapılır.
- Restic Server uygulaması günde bir kez, seçtiğiniz günden eski yedekleri siler. Süre, aynı sunucunun aynı türdeki en yeni **eksiksiz** yedeğine göre sayılır: yedekler durursa, yarıda kalırsa ya da başka bir sunucu depoya yazmayı sürdürürse son sağlam yedek silinmez. Bütün sunucunun yedeği ile tek uygulamanın yedeği ayrı türdür. Tarihi gelecekte olan yedek hesaba katılmaz.
- Bir yedeğin dosyaları, veritabanları ve kapsayıcıları birlikte silinir; süre en son yazılan parçasına göre sayılır. Silmek için hem yedeğin tarihi hem de yedek sunucusuna geldiği an eski olmalıdır; iki sunucudan birinin saatinin yanlış olması yedek sildirmez.
- **1.87.0'dan önce alınan yedeklerin bütünlüğü güvence altında değildir.** Parçaları işaretli olmadığından hangi yedeğe ait oldukları yalnız tarihlerinden tahmin edilir; Anlık görüntüler sekmesinde **Eski biçim** etiketini taşırlar. Restic Server 1.4.0, sunucu işaretli yedek göndermeye başladıktan sonra bunları tek tek silmez: en yenisinin de süresi dolunca hepsi birlikte gider, o zamana kadar yer tutar. Uygulamayı mağazadan güncelleyin. Hâlâ eski sürüm panelle yedeklenen bir sunucuda veritabanları ve kapsayıcılar dosyalarından bir gün sonra silinir; o sunucunun panelini de güncelleyin.
- Uygulama üç gün boyunca temizlik yapamazsa ya da diskin %95'i dolarsa kapsayıcısı **sağlıksız** olur; o makinedeki ATC Server bunu bildirir. Depoya ayrı bir boyut sınırı konmaz; diski, saklama süresine göre seçin.
- Panel her yedekten önce yeniden sorar. Sunucu silmeye izin vermeye başlarsa depo **Artık silinebilir** olur ve ana sayfada uyarı çıkar.
- Her sunucu için ayrı bir Restic Server kurun; her kurulum tek bir kullanıcıya hizmet eder.

Korumanın sınırları:

- Yedek sunucusunun kendisine, paneline ya da SSH erişimine bu sunucudan ulaşılabiliyorsa koruma yoktur. İki makinede aynı parolayı ve anahtarı kullanmayın.
- Panelin denetimi, sunucunun o anda verdiği yanıtı gösterir; yedek sunucusunun yöneticisinin ya da diskine erişebilen birinin yapabileceklerini göstermez.
- Ele geçirilen sunucu gereksiz yedek göndererek karşı tarafın diskini doldurabilir ve eski yedekleri okuyabilir.
- Saldırı saklama süresinden uzun süre fark edilmezse sağlam yedekler süresi dolduğu için silinir. Süreyi buna göre seçin.

### Depo doğrulaması ve geri yükleme provası

Depo doğrulaması (varsayılan: haftada bir) deponun yapısını ve veri paketlerinin on ikide birini okur; on iki haftada bütün paketler okunmuş olur. Uzak depoda okunan bölüm indirilir: indirme ücreti alan bir depolamada her doğrulama deponun on ikide biri kadar indirme demektir, böyle bir depoda aylık doğrulamayı seçin.

Doğrulama, paketlerin sağlam olduğunu söyler; yedeğin geri yüklenebildiğini söylemez. Bu yüzden her doğrulamanın sonunda bir **prova** yapılır: bu sunucunun en yeni yedeği bir geri yüklemenin alacağı gibi alınır, parçalarının depoda durduğuna bakılır, panel veritabanının kopyası yedekten okunup açılır ve boş kalmış veritabanı dökümü aranır. Ardından dökümlerden biri (her hafta sıradaki) yalnız bu iş için açılan, dışarıya kapalı bir veritabanı sunucusuna gerçekten yüklenir ve sunucu silinir; çalışan veritabanlarına dokunulmaz. Redis ile Valkey dosyaları, yığınların içindeki veritabanları ve panelde artık kaydı olmayan veritabanları yüklenemez; hangi dökümün neden yüklenmediği doğrulamanın kaydına tek tek yazılır. Döküm 2 GB'tan büyükse, disk ya da bellek yetmiyorsa ya da yedeğin parça listesi bu sunucuda yoksa deneme yapılamaz; doğrulama o zaman **Başarılı** değil **Eksik** kapanır ve nedenini yazar: depo sağlamdır, geri yüklemenin tamamı denenmemiştir. Prova bir şey bulursa doğrulama **Başarısız** kapanır, neyin geri gelmeyeceğini yazar ve bildirim gider. **İmajı da yedeğe koy** açık olan uygulamalardan birinin (her hafta sıradaki) imajı da denenir ve iki sonuç ayrı yazılır:

- **Dosya sağlam** (`read, every layer whole`): imaj, yedeklenen sürümün ta kendisidir ve her katmanı özetini tutar.
- **Docker'a yüklendi** (`loaded into Docker`): imaj gerçekten yüklenir, ondan hiç başlatılmayan, ağı olmayan bir kapsayıcı oluşturulur, sonra ikisi de silinir. Çalışan uygulamaya dokunulmaz.

Docker kapalıysa, yer yoksa ya da aynı adı başka bir imaj taşıyorsa yükleme denenmez. Doğrulama o zaman **Eksik** kapanır ve nedenini yazar; dosyanın sağlam çıkması, yüklenebildiği anlamına gelmez.

#### Doğrulama hata verirse

Doğrulamanın günlüğü ne yapılacağını söyler. İşlemlerin hepsi Yedekler › Depolar sekmesinde deponun menüsündeki **Depoyu onar…** penceresindedir; iş sürerken o depoya yedek alınmaz.

| Doğrulama ne diyor | Ne yapmalı |
| --- | --- |
| Dizin onarımı öneriyor | **Dizini yeniden oluştur**. Yedekleriniz değişmez. |
| Temizlik (budama) öneriyor | **Kullanılmayan veriyi temizle**. Yedekleriniz değişmez. |
| Hata bulundu | **Bozuk anlık görüntüleri onar**: önce dizin yeniden oluşturulur, sonra okunamayan dosyalar o yedeklerden çıkarılır, geri kalanı kullanılabilir kalır. Onarılan yedek “eksik” sayılır. Veri yitirmiş bir veritabanı dökümü geri yüklenmez: ortasında boşluk olan döküm hata vermeden yüklenebilir. Ardından depoyu yeniden doğrulayın. |
| Hata sürüyor | Başka bir depo bağlayın ve hemen yeni bir yedek alın; bozuk depoyu yeni yedekler birikene kadar silmeyin. |

### Depo diski dolduğunda

Boş yer koruması [bütün işler için ortaktır](sunucu.md#diskte-yer-azaldığında); depoda ayrıca şunlar geçerlidir.

Temizlik (budama) ve depo doğrulaması bu durumda da başlar, çünkü dolu bir depodan çıkış yolu onlardır; ama çalışırken izlenir ve disk payın yarısına inerse durdurulur. Budama, yarı dolu paketlerin kullanılan kısmını eskileri silmeden önce yeniden yazar; panel ona her seferinde boş yerle pay arasındaki fark kadar yeniden yazma izni verir, pay kalmamışsa yalnızca hiç kullanılmayan paketleri sildirir.

restic, uzak depoların dizin bilgisinin bir kopyasını sunucunun diskinde tutar (`/var/cache/atc-server/restic`). Sunucunun kendi diskindeki depo için bu kopya tutulmaz. Bir hafta kullanılmayan önbellek ve yarıda ölen bir doğrulamanın bıraktığı geçici önbellek, ajan açılırken silinir; önbellek Ayarlar › Bakım sekmesinden elle de silinebilir.

### Sunucunun adı değişirse

Panel her anlık görüntüye sunucunun adıyla birlikte ona özgü bir kimlik yazar; saklama kuralı yalnızca bu sunucunun yedeklerini seyreltir. Böylece aynı adı taşıyan iki sunucu tek bir depoya yedek alsa bile birbirinin yedeklerini silmez. Kimlik makineye aittir: panel verileri başka bir makineye geri yüklenirse orada yeni bir kimlik oluşur. Sanal makineyi kopyaladıysanız (klon, disk görüntüsü) kopya aynı kimliği taşır ve ikisi birbirinin yedeklerini seyreltir: kopyada paneli kullanmadan önce `sudo rm -f /etc/machine-id /var/lib/dbus/machine-id && sudo systemd-machine-id-setup` çalıştırıp makineyi yeniden başlatın. Kimliksiz eski yedeklerin (1.69.0 öncesi) hangi sunucuda alındığı yalnız ada bakılarak bilinemez; siz söyleyene kadar hiçbiri silinmez. Anlık görüntüler sekmesi kimliksiz yedekleri ve başka sunucularda alınmış olanları sayar; bunlar bu sunucunun ya da taşındığınız eski sunucunuzunsa **Bu sunucunun say…** ile kuralın içine alın. Hâlâ yedek alan başka bir sunucunun yedeklerini bu sunucunun saymayın: o sunucunun yedekleri de seyreltilir.

### Depoda kalan kilitler

restic çalışırken depoya bir kilit dosyası koyar. Yedekleme, temizlik ya da doğrulama yarıda öldürülürse (elektrik kesintisi, bellek sınırı, sunucunun yeniden başlaması) bu kilit depoda kalır ve restic onu kendiliğinden yok saymaz: yedekten kalan kilit temizliği ve doğrulamayı, temizlikten kalan kilit yedeği ve geri yüklemeyi durdurur.

Panel her yedekten, temizlikten, doğrulamadan ve geri yüklemeden önce sahibi kalmamış kilitleri kendisi kaldırır; çalışmakta olan bir işin kilidine dokunmaz. Aynı işlem elle de yapılabilir: Yedekler › Depolar sekmesinde deponun menüsünden **Bayat kilitleri kaldır**. Komut satırındaki karşılığı `restic unlock` komutudur; `--remove-all` seçeneği çalışan işlerin kilitlerini de sildiği için kullanılmaz.

## Yedek hizmeti

Bu sunucu öteki ATC Server sunucularının yedeklerini saklayabilir. Her sunucunun ayrı hesabı, klasörü ve parolası olur: sunucular birbirinin yedeğini göremez, buradaki yedeklerini de silemez. Hizmet Docker'da çalışan `atc-depot` yığınıdır; sunucu başına yaklaşık 3 MB bellek kullanır.

1. Yedekleri saklayacak sunucuda **Yedekler › Yedek hizmeti › Yedek hizmetini kur** penceresini açın. Klasörü ve bu sunucuyu gösteren bir alan adını seçin. Başka bir disk için o diskteki bir klasörü seçin.
2. **Sunucu ekle** ile yedeği alınacak her sunucuyu ayrı ayrı ekleyin; saklama süresini ve isterseniz en çok yeri seçin. Panel bir **bağlantı kodu** verir.
3. Öteki panelde **Yedekler › Depolar › Depo ekle** penceresinde **Bağlantı kodu**'nu seçip kodu yapıştırın. Panel silme isteğinin reddedildiğini dener ve depoyu **Silinemez** olarak ekler.

Bilinmesi gerekenler:

- **Klasör.** Yolun tamamının sahibi root olmalı ve başka kullanıcı yazamamalıdır; panel öteki klasörleri kabul etmez. Seçilen klasör yoksa hizmet kurulmaz: disk bağlı değilken yedekler sistem diskini doldurmaz.
- **En çok yer.** Sınır dolunca yalnız o sunucunun yeni yedekleri reddedilir; %90'da bildirim gider. Sınır koymazsanız bir sunucu bütün diski doldurabilir.
- **Saklama.** Eski yedekleri bu sunucu günde bir kez siler. Kurallar [Silinemeyen depo](#silinemeyen-depo) bölümündeki Restic Server uygulamasınınkilerle aynıdır; yeni yedek gelmezse eskiler silinmez.
- **Bildirimler.** Hizmet durursa, bir sunucudan seçtiğiniz gün kadar yedek gelmezse ve yer dolmaya yaklaşırsa haber verilir.
- **Kod bir parola gibidir.** Bilen herkes o sunucunun yedeklerini okuyabilir. Kodu sunucuların dışında da saklayın: iki sunucu birden giderse yedekler yalnız onunla açılır.
- **Kaldırma.** Sunucuyu ya da hizmeti kaldırırken yedeklerin silinip silinmeyeceğini siz seçersiniz. Kalan klasör, aynı adla sonradan eklenen sunucuya verilmez.
- Mağazadan kurulmuş Restic Server uygulamaları olduğu gibi çalışır.

Korumanın sınırları:

- Yedekler gönderilmeden önce şifrelenir, ama eskileri silebilmek için depo parolaları bu sunucuda da durur. Bu sunucunun yöneticisi yedekleri açabilir.
- `atc-depot` yığını bu sunucunun kendi yedeğine girmez. Bu sunucunun kendi yedeği için başka bir depo ekleyin.
- Bu sunucu giderse üzerindeki yedekler de gider. Önemli sunucular için ikinci bir depo da kullanın.
- [Silinemeyen depo](#silinemeyen-depo) bölümündeki sınırlar burada da geçerlidir.

## Komut satırından geri yükleme (`atc restore`)

Komutlar root olarak çalışır (`sudo atc restore …`); panelin açılıyor olması gerekmez. `atc` komutu kurulumla gelir ve panelin kendi Node'unu kullanır; sunucuda ayrıca Node ya da npm gerekmez. Yanlış yazılmış ya da fazladan bir seçenekte komut hiçbir şey yapmadan durur ve doğru kullanımı yazar.

| Komut | Ne yapar |
| --- | --- |
| `atc restore --list` | Bu sunucudaki kopyaları yeniden eskiye gösterir ve her birini denetler. |
| `atc restore --latest` | En yeni sağlam kopyayı bulur ve geri yükler. |
| `atc restore <yedek.tar.gz>` | Belirli bir arşivi veritabanı ve ayarlarıyla geri yükler. |
| `atc restore <kopya.db>` | Yalnızca veritabanını geri yükler; ayarlar yerinde kalır. |
| `atc restore --repo <adres> [--snapshot <kimlik>]` | Başka bir yedek deposundan (restic adresi) panelin kayıtlarını alır. Depoyu birkaç sunucu paylaşıyorsa bu sunucunun en yeni yedeği alınır; sunucular aynı adı taşısa da her yedeğin kimliğinden ayırt edilir. Hangisinin bu sunucunun olduğu anlaşılamıyorsa komut durur ve seçmeniz için sunucuları listeler. Parola sorulur; S3 gibi depoların anahtarları ortam değişkenlerinden okunur. |
| `atc restore --undo` | Yarım kalan geri yüklemeyi geri alır. Geri dönülecek kopya artık yerinde değilse hiçbir şeye dokunmadan durur. |
| `--verify` (bir kopyayla birlikte) | Kopyayı yalnızca denetler, hiçbir şeyi değiştirmez. |
| `--ignore-key` (bir kopyayla birlikte) | Gizli değerleri eldeki anahtarla açılmayan bir kopyayı yine de geri yükler. |

Geri yükleme, kopyadaki gizli değerlerin (kayıtlı parolalar, belirteçler) geri yüklemeden sonra açılabileceğini de denetler: bir arşiv kendi anahtarını içinde taşır; yalnızca veritabanı olan bir kopya ise yerindeki anahtarla okunur. Şifreleme anahtarı değiştirilmeden önceki ya da anahtar kaybından sonraki bir kopya bu yüzden kendiliğinden seçilmez ve `--list` çıktısında "gizli değerleri eldeki anahtarla açılmıyor" diye görünür. Böyle bir kopyayı bilerek geri yüklemek için `--ignore-key` yazılır; kayıtlı gizli değerler sonra panelde yeniden girilir.

`--verify` eklenirse kopya yalnızca denetlenir, hiçbir şey değişmez.

### Panel veritabanı bozulduysa

Belirtisi: panel açılmıyor, `atc doctor` çıktısında "panel veritabanı sağlam" satırı HATA veriyor.

1. `atc restore --latest` çalıştırın. Panel durur, en yeni sağlam kopya yerine konur, panel yeniden açılır. Kopyalar şunlardır: `atc backup` arşivleri, güncelleme öncesi kopyalar, her yedekte veri klasörüne bırakılan kopya ve varsayılan yedek deposundaki anlık görüntüler.
2. Bu sunucuda sağlam kopya yoksa `--repo` ile uzak depodan alın.
3. Bozuk dosya silinmez; `/var/backups/atc-server/before-restore-…` klasöründe durur.

Kopyadan sonra panelde yapılan değişiklikler (yeni uygulama kaydı, ayar, kullanıcı) geri gelmez. Uygulamaların kendisi, dosyaları ve veritabanları bundan etkilenmez; çalışmaya devam ederler.

### Kesintiye karşı güvenceler

- Geri yükleme kaydı ve önceki hâlin kopyası, güvenilmeden önce diske yazılır (`fsync`); elektrik kesintisinden sonra `atc restore --undo` yarım kalan işi geri alır.
- Veritabanı kopyalanmadan önce WAL aktarımının bittiği denetlenir; veritabanını hâlâ kullanan bir süreç varsa geri yükleme hiçbir şey değiştirmeden durur. Yerindeki veritabanı bozuksa bu denetim atlanır ve dosya olduğu gibi kenara alınır.
