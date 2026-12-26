# Yedekleme ve geri yükleme: sonuçlar ve sınırlar

Bu sayfa panelin yedeklerinin neyi garanti ettiğini, neyi etmediğini anlatır.

## Bir yedeğin parçaları

Her yedek, seçilen her depoya sırayla şu parçaları yazar:

1. **Dosyalar**: `/etc/atc-server`, `/etc/caddy`, panel verisi, uygulamalar, siteler ve plana eklenen klasörler. Panel veritabanının kopyası “Panel verileri” kapalıyken ve `*.db` gibi bir hariç tutma kuralı varken de alınır; yedek onsuz açılamaz. Docker yedekleniyorsa yığınların dosyaları da her zaman alınır.
2. **Veritabanları**: paneldeki her yönetilen veritabanının dökümü (`pg_dump`, `mariadb-dump`…).
3. **Docker**: panelin yığınlarının ve kapsayıcılarının birimleri. Çalışan bir PostgreSQL, MySQL ya da MariaDB varsa bütün veritabanları ve kullanıcıları dökülür; durdurulmuşsa birimi olduğu gibi kopyalanır. Kök parolasını imajın rastgele ürettiği MySQL ve MariaDB'de (`MYSQL_RANDOM_ROOT_PASSWORD`) yalnız uygulamanın kendi veritabanı dökülebilir. Aynı sunucuda başka bir veritabanı da varsa panel onu adıyla uyarır ve birimin tamamını da kopyalar; yedek “uyarıyla” kapanır. Veritabanı imajın adından ve birimdeki dosyalardan tanınır: adı farklı imajlar (`bitnami/postgresql`, kendi imajınız) ve verisini başka bir yolda tutanlar (`/config`) da dökülür. Dökümü olmayan veri depoları (MongoDB, Elasticsearch, LevelDB, RocksDB, LMDB dosyaları tutan her kapsayıcı) çalışırken kopyalanır ve kopya “Tutarsız olabilir” etiketini taşır; tutarlı kopya için kapsayıcıyı plandaki durdurma listesine ekleyin.
4. **Parça listesi**: bu yedeğin hangi anlık görüntülerden oluştuğunu yazan küçük bir anlık görüntü (`manifest` etiketli). Panel bunu kendi kayıtlarında da tutar; liste, panelin kayıtları olmadığında (başka bir sunucuya taşınma, kaybolan panel) parçaları doğru bir araya getirmek içindir. Anlık görüntüler listesinde görünmez, saklama politikası onu da diğerleri gibi siler.

Dosyalardaki ve birimlerdeki SQLite veritabanları, SQLite'ın kendi yedekleme yöntemiyle, uygulama yazarken bile tutarlı kopyalanır. Sürekli yazılan bir veritabanı birkaç denemeden sonra tek seferde kopyalanır. Günlüğü WAL olan veritabanında uygulama bu sırada yazmaya devam eder. Günlüğü WAL olmayan (`delete`, `truncate`) veritabanında tek seferlik kopya bitene kadar hiçbir yazma tamamlanamaz; panel bu yüzden kopyanın süresini ölçer ve iki saniyeyi aşacaksa o dosyayı tek seferde kopyalamaz, yedeği uyarıyla kapatır ve nedenini yazar. Böyle bir uygulamada veritabanını WAL kipine alın (`PRAGMA journal_mode=WAL`).

### Yedeğe girmeyenler

- **Yeniden üretilebilenler**: uygulamaların `node_modules`, `.cache` ve `.npm` klasörleri ile yayında olmayan sürümleri. Geri yükleme bağımlılıkları yeniden kurar.
- **Klasörün içine bağlanmış başka diskler**: yedek, bir klasörün bulunduğu dosya sisteminden çıkmaz. `/srv/apps/x/yuklemeler` ayrı bir diskse ya da ağdan bağlıysa içi kaydedilmez; o klasörü **Plan** sekmesinde ayrıca ekleyin.
- **Önbellek işaretli klasörler**: içinde geçerli bir `CACHEDIR.TAG` dosyası bulunan klasörler atlanır.
- **Yığınların dışarıdaki bağlama klasörleri**: Docker parçası adlandırılmış birimleri kaydeder. Compose dosyasındaki `/srv/veri:/data` gibi mutlak bir yol birim değildir ve kendiliğinden yedeğe girmez; o klasörü **Plan** sekmesinde ekleyin.

Yedekte olmayan panel dosyaları: imaj depolarının ve uzak disklerin sunucudaki açık parola ve anahtar dosyaları (`/etc/atc-server/registry-accounts.json`, `/etc/atc-server/docker`, `/etc/atc-server/disks`). Panel bunları veritabanında şifreli tutar ve gerektiğinde yeniden yazar.

## Dört sonuç

| Sonuç | Anlamı |
| --- | --- |
| Başarılı | Bütün parçalar kaydedildi. |
| Uyarılı | Bütün parçalar kaydedildi ama bir şey not edildi: okunamayan bir dosya, tutarsız olabilecek bir kopya, henüz karşıya geçmemiş bir yükleme. Neyin uyarı verdiği ayrıntıda yazar. |
| Eksik | Bazı parçalar kaydedildi, bazıları alınamadı. Hangileri alınamadıysa satırda ve bildirimde yazar. |
| Başarısız | Hiçbir parça kaydedilemedi (depo açılmadı, disk yok…). |

- Docker okunamazsa (servis kapalı, cevap vermiyor) Docker parçası alınamamış sayılır; yedek eksik biter.
- Bir veritabanının dökümü alınamazsa birimindeki canlı dosyalar yine de kopyalanır, ama bu kopya **"Tutarsız olabilir"** etiketini taşır: veritabanı yazarken alınmış dosyalar açılmayabilir ya da son işlemleri eksik olabilir. Döküm parçası alınamamış sayılır; yedek eksik biter.
- Saklama kuralı, en az bir parçası kaydedilen her yedekten sonra çalışır. Uyarılı ya da eksik bir yedek, tam yedeklerin yerini alamaz: kural tam yedeklere kendi aralarında ayrıca uygulanır, böylece son tam yedekler (kuralın saydığı kadar) her zaman durur. Depoda en çok kuralın iki katı kadar yedek kalır. Hiçbir parçası kaydedilemeyen yedekten sonra saklama çalışmaz.
- Mağaza güncellemesinden önce alınan yedek eksik biterse güncelleme başlamaz.

## Parçalar aynı anda alınmaz

Dosyalar, veritabanları ve Docker birimleri **sırayla, farklı anlarda** alınır; sunucu bu sırada çalışmaya devam eder. Yedekler sayfasındaki her satır parçaların hangi zaman aralığında alındığını gösterir; her parçanın başlangıç ve bitiş zamanı ayrıntılarda yazar.

Bunun sonucu: bir uygulama hem bir dosyaya hem bir veritabanına yazıyorsa, geri yüklenen dosya ile geri yüklenen veritabanı birkaç dakika farklı anlara ait olabilir. Örneğin veritabanında adı geçen bir yükleme dosyalar arasında henüz olmayabilir.

Bu farkın önemli olduğu uygulamalar için **Yedekler › Plan › Yedek sırasında durdurma** kartında o uygulamayı, yığını ya da kapsayıcıyı seç. Panel önce çalışırken bir ön kopya alır, sonra kısa süre durdurup yalnızca değişenleri ve veritabanını kopyalar ve yeniden başlatır. Dosyalar ve veritabanı böylece aynı ana ait olur. Hiçbir şey seçili değilken hiçbir uygulama durmaz. Yedeği trafiğin en az olduğu saate kurmak duruşu en az hissettirir.

Her bir veritabanı dökümü kendi içinde tutarlıdır: PostgreSQL ve InnoDB tabloları tek bir işlem içinde dökülür (MyISAM gibi işlem desteklemeyen tablolar bu garantinin dışındadır).

## İmajlar

Docker yedekleri her yığının ve kapsayıcının çalıştırdığı imajların özetini (`imaj@sha256:…`) da saklar. Geri yükleme etiket yerine bu özetle kurar; etiket o günden beri başka bir sürümü gösteriyor olsa bile yedekteki sürüm gelir. İmajlar, çalışan hiçbir şey durdurulmadan önce indirilir. Özet imaj deposunda artık yoksa geri yükleme hiçbir şeyi değiştirmeden durur. Geri yükleme penceresindeki seçenek açılırsa o imaj etiketiyle kurulur ve iş kaydı bunu yazar; etiket daha yeni bir sürümü gösteriyor olabilir.

Mağaza uygulamasının güncellemesi başarısız olursa önceki compose dosyası ve ayarları, önceki imajların özetiyle geri yazılır ve uygulama yeniden başlatılır.

## Panel kayıtlarını geri yükleme

İzlemeler, zamanlanmış görevler, bildirim kanalları, VPN ve DNS sağlayıcısı geri yüklenirken:

- Bu sunucuda aynı kimlikle duran kayıt yerinde güncellenir; ölçüm, çalışma ve gönderim geçmişi korunur.
- Kayıtlar yazıldıktan sonra sunucu yeni hâli uygulayamazsa (WireGuard, Caddy ya da systemd reddederse) kayıtlar eski hâline döner ve eski yapılandırma yeniden uygulanır.

## Tek bir öğeyi geri yükleme

Bir siteyi, uygulamayı, veritabanını ya da Docker yığınını ötekilere dokunmadan geri almak için:

1. **Yedekler → Anlık görüntüler** sekmesinde istediğiniz günün yedeğini açın. Dosyalar bir klasöre çıkarılır; bu, yerindeki hiçbir şeyi değiştirmez.
2. Açılan yedeğin **İçindekiler** sayfasında öğenin sekmesine (site, uygulama, veritabanı, Docker) geçin.
3. Öğenin satırındaki **Geri yükle…** neyin değişeceğini, neyin duracağını söyler ve onay ister. Silinmiş bir öğe de buradan geri gelir.
4. Yalnız bir dosya gerekiyorsa **Dosyalarda aç…** ile çıkarılan klasöre gidin ve dosyayı yerine kopyalayın.

Veritabanının verisini yerindekine dokunmadan görmek için **Veritabanları → (veritabanı) → Yedekler** sekmesindeki **Yeni veritabanına geri yükle…** kullanılır.

Bir yığının yedeğinde veritabanlarından birinin ne dökümü ne dosyaları varsa geri yükleme başlamaz ve eksik olanı adıyla söyler; şimdiki veri yerinde kalır. Geri yüklenecek klasörün içine bir disk bağlıysa da başlamaz: diski ayır, geri yükle, yeniden bağla.

## Başka bir sunucuya geri yükleme

Yedek, başka bir sunucuda (yeni kurulmuş panel, başka `APP_KEY`) açılıp geri yüklenebilir: yedekteki gizli değerler yedeğin içindeki `panel.env` anahtarıyla okunur ve yeni sunucunun anahtarıyla yazılır. Yeni sunucuda olmayan veritabanı ve kapsayıcılar yedekten kurulur. Bunun için iki sunucunun veri klasörü (`DATA_DIR`, varsayılan `/var/lib/atc-server`) aynı olmalıdır.

Bütün sunucuyu taşımak için:

1. Yeni sunucuya paneli kur ve Yedekler sayfasında eski sunucunun deposunu ekle.
2. En yeni yedeğin dosyalarını aç, **İçindekiler**'e gir.
3. **Bütün sunucu** sekmesinde **Hepsini geri yükle**'yi seç. Öğeler bağlı oldukları sırayla gelir. Yüklenemeyen bir öğe ötekileri durdurmaz; sonunda adı ve nedeni yazar, tek başına yeniden denenebilir.
4. **Sunucu ayarları** sekmesinden güvenlik duvarını, SSH'yi, fail2ban'ı, Linux kullanıcılarını ve sistem ayarlarını tek tek uygula. Her biri ayrı onay ister ve yalnızca eksik olanı ekler: hiçbir kural, kullanıcı, anahtar ya da yetki silinmez.
5. Aynı sayfadaki listeyi tamamla: DNS kayıtları, panel kullanıcıları, API anahtarları, uzak diskler ve yedek depoları.
6. Eski sunucunun adı yenisinden farklıysa **Anlık görüntüler** sekmesi bunu söyler: eski adı **Eski ad olarak kaydet…** ile bu sunucunun eski adı sayın, yoksa saklama kuralı o yedekleri hiç seyreltmez.

### Farklı mimari ve işletim sistemi sürümü

Yeni sunucu eskisinden farklı bir işlemci mimarisinde (arm64 yerine amd64 ya da tersi) ya da farklı bir Ubuntu/Debian sürümünde olabilir. Neyin olduğu gibi geldiği, neyin gelmediği yedeğin nasıl alındığına bağlıdır:

| Öğe | Farklı mimaride / sürümde |
| --- | --- |
| Uygulamalar ve siteler | Gelir. Yedekte `node_modules` yoktur; geri yükleme uygulamayı yeni sunucuda yeniden kurar ve derler, yerel eklentiler yeni mimari için derlenir. |
| Yönetilen veritabanları | Gelir. Döküm (`pg_dump`, `mariadb-dump`) mimariden bağımsızdır. Yeni sunucudaki veritabanı sürümü eskisiyle aynı ya da daha yeni olmalıdır; daha eski bir sürüme yüklenen döküm reddedilebilir. |
| Docker birimleri: çalışırken dökülen veritabanları | Gelir (döküm). |
| Docker birimleri: durdurulmuşken olduğu gibi kopyalanan veritabanları, "Tutarsız olabilir" etiketli kopyalar | Aynı mimaride gelir. Farklı mimaride açılacağına güvenme: PostgreSQL veri klasörü mimariler arasında taşınmaz. Taşımadan önce veritabanı çalışırken yedek al. |
| Docker birimlerindeki öteki dosyalar | Gelir. |
| İmajlar | Yedek imajı özetiyle (`imaj@sha256:…`) kurar. Çok mimarili imajın özeti her mimaride çalışır. Yalnızca tek mimari için yayımlanmış imaj öteki mimaride çalışmaz: kapsayıcısı başlamaz. O yığını, compose dosyasına imajın yeni mimarideki karşılığını yazarak yeniden kur; birimleri yedekten ayrıca geri yüklenebilir. |
| Panel kayıtları, sertifikalar, sunucu ayarları | Gelir. |

Mimari ya da sürüm değiştiren geri yükleme otomatik testlerde denenmiyor; yukarıdaki tablo yedeğin alınma biçiminden çıkar. Taşıma gününden önce yeni sunucuda bir kez dene, eski sunucuyu her şey çalışana kadar kapatma.

### Yedekte ne var, ne yok

| Yedekte var | Nasıl geri gelir |
| --- | --- |
| Uygulamalar, siteler, veritabanları, Docker yığınları, panelin kendi kayıtları | **Hepsini geri yükle** ya da tek tek |
| Güvenlik duvarı kuralları, SSH ayarları, fail2ban ayarları | **Sunucu ayarları**, ayrı onayla |
| Linux kullanıcıları: ad, sudo yetkisi, açık SSH anahtarları, disk kotası | **Sunucu ayarları**, ayrı onayla; kullanıcılar parolasız oluşturulur |
| Saat dilimi, takas alanının boyutu, otomatik güvenlik güncellemesi | **Sunucu ayarları**, ayrı onayla; takas yalnızca hiç yoksa oluşturulur |
| Yüklediğiniz ve DNS ile alınan sertifikalar | Panel kayıtlarıyla birlikte |

| Yedekte yok | Ne yapmalı |
| --- | --- |
| Linux kullanıcılarının parolaları (özetleri de alınmaz) | Güvenlik sayfasından yeniden verin |
| Caddy'nin kendiliğinden aldığı sertifikalar ve sertifika sağlayıcısındaki hesap anahtarı (`/var/lib/caddy`) | DNS çevrilince her alan adı için yeniden alınır. Aynı alan adının çok sayıda alt alanı varsa sağlayıcının haftalık sınırına takılmamak için siteleri parça parça açın |
| Sunucu adı, DNS sunucuları, dil ayarı | Sunucu › Ayarlar sayfasından yeniden verin |
| Uzak disklerin ve imaj depolarının sunucudaki açık parola dosyaları | Panel bunları kendi veritabanında şifreli tutar; uzak diski yeniden bağladığınızda dosyalar yeniden yazılır |
| Panel kullanıcıları ve API anahtarları | Yeniden açın ve oluşturun |

## Komut satırından geri yükleme (`atc restore`)

Komutlar root olarak çalışır (`sudo atc restore …`); panelin açılıyor olması gerekmez. `atc` komutu kurulumla gelir ve panelin kendi Node'unu kullanır; sunucuda ayrıca Node ya da npm gerekmez. Yanlış yazılmış ya da fazladan bir seçenekte komut hiçbir şey yapmadan durur ve doğru kullanımı yazar.

| Komut | Ne yapar |
| --- | --- |
| `atc restore --list` | Bu sunucudaki kopyaları yeniden eskiye gösterir ve her birini denetler. |
| `atc restore --latest` | En yeni sağlam kopyayı bulur ve geri yükler. |
| `atc restore <yedek.tar.gz>` | Belirli bir arşivi veritabanı ve ayarlarıyla geri yükler. |
| `atc restore <kopya.db>` | Yalnızca veritabanını geri yükler; ayarlar yerinde kalır. |
| `atc restore --repo <adres> [--snapshot <kimlik>]` | Başka bir yedek deposundan (restic adresi) panelin kayıtlarını alır. Depoyu birkaç sunucu paylaşıyorsa bu sunucunun en yeni yedeği alınır; bu sunucunun yedeği yoksa komut durur ve seçmeniz için sunucuları listeler. Parola sorulur; S3 gibi depoların anahtarları ortam değişkenlerinden okunur. |
| `atc restore --undo` | Yarım kalan geri yüklemeyi geri alır. Geri dönülecek kopya artık yerinde değilse hiçbir şeye dokunmadan durur. |
| `--verify` (bir kopyayla birlikte) | Kopyayı yalnızca denetler, hiçbir şeyi değiştirmez. |
| `--ignore-key` (bir kopyayla birlikte) | Gizli değerleri eldeki anahtarla açılmayan bir kopyayı yine de geri yükler. |

Geri yükleme, kopyadaki gizli değerlerin (kayıtlı parolalar, belirteçler) geri yüklemeden sonra açılabileceğini de denetler: bir arşiv kendi anahtarını içinde taşır; yalnızca veritabanı olan bir kopya ise yerindeki anahtarla okunur. Şifreleme anahtarı değiştirilmeden önceki ya da anahtar kaybından sonraki bir kopya bu yüzden kendiliğinden seçilmez ve `--list` çıktısında "gizli değerleri eldeki anahtarla açılmıyor" diye görünür. Böyle bir kopyayı bilerek geri yüklemek için `--ignore-key` yazılır; kayıtlı gizli değerler sonra panelde yeniden girilir.

`--verify` eklenirse kopya yalnızca denetlenir, hiçbir şey değişmez.

### Panel veritabanı bozulduysa

Belirtisi: panel açılmıyor, `atc doctor` çıktısında "panel veritabanı sağlam" satırı HATA veriyor.

1. `atc restore --latest` çalıştır. Panel durur, en yeni sağlam kopya yerine konur, panel yeniden açılır. Kopyalar şunlardır: `atc backup` arşivleri, güncelleme öncesi kopyalar, her yedekte veri klasörüne bırakılan kopya ve varsayılan yedek deposundaki anlık görüntüler.
2. Bu sunucuda sağlam kopya yoksa `--repo` ile uzak depodan al.
3. Bozuk dosya silinmez; `/var/backups/atc-server/before-restore-…` klasöründe durur.

Kopyadan sonra panelde yapılan değişiklikler (yeni uygulama kaydı, ayar, kullanıcı) geri gelmez. Uygulamaların kendisi, dosyaları ve veritabanları bundan etkilenmez; çalışmaya devam ederler.

### Kesintiye karşı güvenceler

- Geri yükleme kaydı ve önceki hâlin kopyası, güvenilmeden önce diske yazılır (`fsync`); elektrik kesintisinden sonra `atc restore --undo` yarım kalan işi geri alır.
- Veritabanı kopyalanmadan önce WAL aktarımının bittiği denetlenir; veritabanını hâlâ kullanan bir süreç varsa geri yükleme hiçbir şey değiştirmeden durur. Yerindeki veritabanı bozuksa bu denetim atlanır ve dosya olduğu gibi kenara alınır.

## Geri yükleme ya da yedek yarıda kalırsa

- **Veritabanını yedekten geri yükleme.** Gereken imaj, çalışan veritabanına dokunulmadan önce indirilir; indirilemezse hiçbir şey değişmez. Çalışan kapsayıcı silinmez, durdurulup kenara alınır (`…-before-…` adıyla) ve yenisi çalışır hâle gelene kadar öyle kalır. Yeni kurulum ya da yükleme başarısız olursa kenardaki kapsayıcı eski adına döner ve başlatılır.
- **Geri alma tamamlanamazsa.** Bir adım geri alınamadığında (imaj yok, Docker kapalı) Genel bakış'ta “Yarım kalan bir geri yükleme geri alınamadı” uyarısı durur ve yeni geri yükleme başlatılamaz. Sorunu giderip paneli yeniden başlatmak geri almayı yeniden dener. Geri alınamayacağından eminseniz “Kalan adımları bırak…” kalan adımları siler; o adımların dokunduğu şeyler olduğu gibi kalır, elle bakmanız gerekir.
- **Geri alınan uygulama başlamıyorsa.** Dosyalar ve kayıtlar eski hâline döner, başlamayan uygulama geri almayı durdurmaz; günlük nedenini yazar. Geri yüklemeden önce durdurulmuş olan uygulama geri alırken de başlatılmaz.
- **Yarıda kesilen yedek.** Durdurulan ya da panelin kapanmasıyla kesilen bir yedeğin depoya yazdığı parçalar “başarısız yedek” olarak kayda geçer, sonraki tam yedekten sonra saklama kuralıyla silinir. Kesilen yedeğin diskte bıraktığı yarım dökümler ve SQLite kopyaları panel açılırken temizlenir; yedek için başlatılmış durdurulmuş veritabanları yeniden durdurulur.
- **Yedek için durdurulan uygulama silindiyse.** Artık var olmayan uygulama ya da kapsayıcı yeniden başlatılmaya çalışılmaz; listeden düşer ve uyarısı kapanır.

## Veritabanı yedeğini yerine yükleme (Veritabanları › Yedekler)

- Yedek, veritabanının **yerine** geçer: yedekten sonra açılmış tablolar da gider ve veritabanı yedeğin alındığı andaki hâline döner. Bir döküm aracının yazmadığı, birkaç SQL komutundan oluşan dosya ise mevcut verinin üzerinde çalıştırılır.
- PostgreSQL yedekleri tek işlemle yüklenir: yükleme yarıda kalırsa veritabanı önceki hâliyle kalır.
- Sonu eksik (yarıda kesilmiş) döküm yüklenmiş sayılmaz; yükleme hatayla biter.
- Başka bir sunucudan gelen döküm bu veritabanına yüklenir. Dökümdeki veritabanı adı, tablo sahipleri ve bu sunucuda olmayan kullanıcılara verilmiş yetkiler atlanır.
- MariaDB yedekleri ve birden çok veritabanı içeren PostgreSQL yedekleri ya hep ya hiç yüklenemez. Panel bunlardan ve yüklediğiniz dosyalardan önce mevcut verinin yedeğini kendisi alır; alamazsa (ör. diskte yer yok) yükleme başlamaz. Pencerede “Mevcut verinin yedeğini almadan yükle” seçilirse bu adım atlanır.
- Redis ve Valkey dosyası önce veritabanının bir kopyasına yüklenir; kopya dosyayla açılırsa veritabanı onun verisine geçer, açılmazsa veritabanına hiç dokunulmaz.

## Verisi dışarıdan bağlanan Docker birimleri

Sürücü seçenekleriyle tanımlanan birimler (NFS, CIFS, başka bir klasöre ya da diske bağlanan `local` birimler) Docker tarafından yalnızca kapsayıcıları çalışırken bağlanır; yığın durmuşken birimin klasörü boştur.

- **Yedek.** Yığın durmuşsa ya da yedek için durdurulduysa panel birimi kopya süresince kendisi bağlar, sonra bırakır. Bağlanamazsa (sunucuya ulaşılamıyor) o birimin parçası başarısız sayılır ve yedek “eksik” biter; boş klasör sağlam yedek sayılmaz.
- **Geri yükleme.** Panel böyle bir birimi yerine geri yüklemez ve bunu en başta, hiçbir şeye dokunmadan söyler. Dosyaları açılmış yedekte “Dosyalarda aç…” ile bulup birimin bağlandığı yere kendiniz koyabilirsiniz.
- Kendi eklentisiyle bağlanan birimler (`local` dışındaki sürücüler) ve bellekte duran `tmpfs` birimleri bu kapsamda değildir.

## Uzak diskteki depo

SFTP, S3 ya da WebDAV ile bağlanan bir uzak diske yazılan dosya önce bu sunucudaki yazma önbelleğine iner, karşıya sonradan yüklenir. Panel bu yüzden uzak diskteki depoya alınan yedeği, o diskin bekleyen yüklemesi sıfırlanınca tamamlanmış sayar:

- Yükleme sürdükçe yedek bekler ve günlüğüne kaç dosyanın kaldığını yazar.
- On dakika boyunca hiçbir dosya karşıya geçmezse (kota dolmuş, uzak sunucu yazmayı reddediyor, bağlantı kopmuş) yedek **Uyarılı** kapanır ve kaç dosyanın yalnızca bu sunucuda durduğunu yazar. Saklama kuralı o gece çalışmaz: yeni yedek karşıya ulaşmadan eskiler silinmez.
- Bir saat boyunca hiçbir dosyası yüklenmeyen uzak disk için **Uzak diske yükleme bekliyor** bildirimi açılır; yükleme bitince kapanır.

Uzak disk formundaki **En çok yükleme hızı** alanı yüklemeyi sınırlar (saniyede megabayt; 0 sınırsız). Sınır yoksa büyük bir yedek sunucunun bütün çıkış hattını kullanabilir. İndirme sınırlanmaz.

Genel bakış sekmesi, sunucu dışındaki hiçbir depoda yakın tarihli başarılı yedek yoksa bunu söyler: uzak depo otomatik yedekten çıkarılmışsa ya da o depoya yedekler başarısız oluyorsa yeni yedekler yalnızca bu sunucudadır.

## Depo doğrulaması ve geri yükleme provası

Depo doğrulaması (varsayılan: haftada bir) deponun yapısını ve veri paketlerinin on ikide birini okur; on iki haftada bütün paketler okunmuş olur. Uzak depoda okunan bölüm indirilir: indirme ücreti alan bir depolamada her doğrulama deponun on ikide biri kadar indirme demektir, böyle bir depoda aylık doğrulamayı seçin.

Doğrulama, paketlerin sağlam olduğunu söyler; yedeğin geri yüklenebildiğini söylemez. Bu yüzden her doğrulamanın sonunda bir **prova** yapılır: bu sunucunun en yeni yedeği bir geri yüklemenin alacağı gibi alınır, parçalarının depoda durduğuna bakılır, panel veritabanının kopyası yedekten okunup açılır ve boş kalmış veritabanı dökümü aranır. Prova bir şey bulursa doğrulama **Başarısız** kapanır, neyin geri gelmeyeceğini yazar ve bildirim gider.

### Doğrulama hata verirse

Doğrulamanın günlüğü ne yapılacağını söyler. İşlemlerin hepsi Yedekler › Depolar sekmesinde deponun menüsündeki **Depoyu onar…** penceresindedir; iş sürerken o depoya yedek alınmaz.

| Doğrulama ne diyor | Ne yapmalı |
| --- | --- |
| Dizin onarımı öneriyor | **Dizini yeniden oluştur**. Yedekleriniz değişmez. |
| Temizlik (budama) öneriyor | **Kullanılmayan veriyi temizle**. Yedekleriniz değişmez. |
| Hata bulundu | Önce **Dizini yeniden oluştur**, sonra **Bozuk anlık görüntüleri onar**: okunamayan dosyalar o yedeklerden çıkarılır, geri kalanı kullanılabilir kalır. Onarılan yedek “eksik” sayılır. Veri yitirmiş bir veritabanı dökümü geri yüklenmez: ortasında boşluk olan döküm hata vermeden yüklenebilir. Ardından depoyu yeniden doğrulayın. |
| Hata sürüyor | Başka bir depo bağlayın ve hemen yeni bir yedek alın; bozuk depoyu yeni yedekler birikene kadar silmeyin. |

## Zamanlama, saat dilimi ve yaz saati

Yedek ve doğrulama zamanları sunucunun yerel saatiyledir. Saat dilimi Sunucu › Ayarlar'dan değiştirildiğinde panel yeni dilimi hemen kullanır. Saatin ileri alındığı gecede atlanan saate denk gelen iş (örneğin 03:00'ün 04:00 olduğu gecede 03:00 yedeği) saat ileri alınır alınmaz bir kez çalışır; saatin geri alındığı gecede iki kez gelen saatteki iş bir kez çalışır.

## Sunucunun adı değişirse

restic her anlık görüntüye sunucunun adını yazar; saklama kuralı yalnızca bu sunucunun yedeklerini seyreltir. Ad panelden değiştirildiğinde eski ad kendiliğinden bu sunucunun eski adı olarak kaydedilir ve eski yedekler kuralın içinde kalır. Depo başka adlı bir sunucudan geldiyse (taşıma) Anlık görüntüler sekmesi başka adla alınmış yedekleri sayar; ad sizin eski sunucunuzunsa **Eski ad olarak kaydet…** ile kuralın içine alın. Hâlâ yedek alan başka bir sunucunun adını kaydetmeyin: o sunucunun yedekleri de seyreltilir.

## Depoda kalan kilitler

restic çalışırken depoya bir kilit dosyası koyar. Yedekleme, temizlik ya da doğrulama yarıda öldürülürse (elektrik kesintisi, bellek sınırı, sunucunun yeniden başlaması) bu kilit depoda kalır ve restic onu kendiliğinden yok saymaz: yedekten kalan kilit temizliği ve doğrulamayı, temizlikten kalan kilit yedeği ve geri yüklemeyi durdurur.

Panel her yedekten, temizlikten, doğrulamadan ve geri yüklemeden önce sahibi kalmamış kilitleri kendisi kaldırır; çalışmakta olan bir işin kilidine dokunmaz. Aynı işlem elle de yapılabilir: Yedekler › Depolar sekmesinde deponun menüsünden **Bayat kilitleri kaldır**. Komut satırındaki karşılığı `restic unlock` komutudur; `--remove-all` seçeneği çalışan işlerin kilitlerini de sildiği için kullanılmaz.

## Açılmış yedekler ve kendiliğinden alınan veritabanı yedekleri

**Açılmış yedekler** (Yedekler › Yedekler'de bir yedeğin dosyalarını açtığınızda oluşan klasörler) siz silene kadar listede kalır; çalıştırma geçmişi ne kadar uzarsa uzasın kayıtları silinmez. Panel açılırken ve her gece klasör ile kayıtlar karşılaştırılır: yarıda kalmış bir açma silinir, kaydı kalmamış bütün bir klasör yeniden listeye alınır.

Panelin **kendiliğinden aldığı veritabanı yedeklerinden** veritabanı başına son 5 tanesi saklanır: dağıtımdan önce alınanlar (`deploy-…`) ve geri alınamayan bir yüklemeden önce alınanlar (`load-…`) ayrı ayrı sayılır. Elle aldığınız, yüklediğiniz ve bir yedekten çıkardığınız dosyalar bu sayıma girmez ve silinmez.

## Diskte yer azaldığında

Boş yer, diskin %5'inin (en az 512 MB, en çok 3 GB) altındaysa o diske yedek alınmaz; süren bir yedek bu payın yarısına gelince durdurulur. Eski yedekler, geri yükleme klasörleri ve dökümler bu durumda da silinebilir. Yarıda kalan bir yedeğin yazdıkları, ilk temizlikte silinir.

Aynı kural yüklemeler, dağıtımlar, imaj indirmeleri, başka diske kopyalama ve taşımalar ile panel güncellemesi için de geçerlidir. Boyutu baştan bilinen işlerin (yükleme, kopyalama, güncelleme) yeri başlarken ayrılır; boyutu bilinmeyenler (yedek, derleme, imaj indirme) çalışırken izlenir. Bu bir kota değildir: panelin dışındaki programlar diski yine doldurabilir, çok hızlı yazan bir iş de durana kadar payın bir bölümünü kullanabilir.

Temizlik (budama) ve depo doğrulaması bu durumda da başlar, çünkü dolu bir depodan çıkış yolu onlardır; ama çalışırken izlenir ve disk payın yarısına inerse durdurulur. Budama, yarı dolu paketlerin kullanılan kısmını eskileri silmeden önce yeniden yazar; panel ona her seferinde boş yerle pay arasındaki fark kadar yeniden yazma izni verir, pay kalmamışsa yalnızca hiç kullanılmayan paketleri sildirir.

Koruma baytların yanında **dosya düğümlerine (inode)** de bakar: düğümleri bitmek üzere olan disk, boş alanı olsa da dolu sayılır, çünkü yeni dosya oluşturulamaz. Sunucu › Diskler tablosu düğüm doluluğunu gösterir; disk uyarısı hangisi daha doluysa onu bildirir.

Panelin uzak disklerine (SFTP, S3, WebDAV) yazılan dosyalar yüklenene kadar sunucunun kendi diskinde bekler (`/var/cache/atc-server/disks`). Bu yüzden uzak diske yapılan yükleme, kopya, arşivleme ve arşiv açmada sunucunun diski de izlenir; kopya, bağlantı yavaşsa yüklemeleri bekleyerek ilerler.

restic, uzak depoların dizin bilgisinin bir kopyasını sunucunun diskinde tutar (`/var/cache/atc-server/restic`). Sunucunun kendi diskindeki depo için bu kopya tutulmaz. Bir hafta kullanılmayan önbellek ve yarıda ölen bir doğrulamanın bıraktığı geçici önbellek, ajan açılırken silinir; önbellek Ayarlar › Bakım sekmesinden elle de silinebilir.
