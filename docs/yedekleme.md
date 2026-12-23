# Yedekleme ve geri yükleme: sonuçlar ve sınırlar

Bu sayfa panelin yedeklerinin neyi garanti ettiğini, neyi etmediğini anlatır.

## Bir yedeğin parçaları

Her yedek, seçilen her depoya sırayla şu parçaları yazar:

1. **Dosyalar**: `/etc/atc-server`, `/etc/caddy`, panel verisi (veritabanının tutarlı kopyası dahil), uygulamalar, siteler ve plana eklenen klasörler.
2. **Veritabanları**: paneldeki her yönetilen veritabanının dökümü (`pg_dump`, `mariadb-dump`…).
3. **Docker**: panelin yığınlarının ve kapsayıcılarının birimleri. Tanınan bir veritabanı (PostgreSQL, MySQL, MariaDB) varsa bütün veritabanları ve kullanıcıları dökülür; durdurulmuşsa birimi olduğu gibi kopyalanır.
4. **Parça listesi**: bu yedeğin hangi anlık görüntülerden oluştuğunu yazan küçük bir anlık görüntü (`manifest` etiketli). Panel bunu kendi kayıtlarında da tutar; liste, panelin kayıtları olmadığında (başka bir sunucuya taşınma, kaybolan panel) parçaları doğru bir araya getirmek içindir. Anlık görüntüler listesinde görünmez, saklama politikası onu da diğerleri gibi siler.

Dosyalardaki ve birimlerdeki SQLite veritabanları, SQLite'ın kendi yedekleme yöntemiyle, uygulama yazarken bile tutarlı kopyalanır.

## Üç sonuç

| Sonuç | Anlamı |
| --- | --- |
| Başarılı | Bütün parçalar kaydedildi. |
| Eksik | Bazı parçalar kaydedildi, bazıları alınamadı. Hangileri alınamadıysa satırda ve bildirimde yazar. |
| Başarısız | Hiçbir parça kaydedilemedi (depo açılmadı, disk yok…). |

- Docker okunamazsa (servis kapalı, cevap vermiyor) Docker parçası alınamamış sayılır; yedek eksik biter.
- Bir veritabanının dökümü alınamazsa birimindeki canlı dosyalar yine de kopyalanır, ama bu kopya **"Tutarsız olabilir"** etiketini taşır: veritabanı yazarken alınmış dosyalar açılmayabilir ya da son işlemleri eksik olabilir. Döküm parçası alınamamış sayılır; yedek eksik biter.
- Eksik ya da başarısız yedekten sonra **saklama kuralı çalışmaz**: eski anlık görüntüler silinmez. Böylece eksik bir yedek, son tam yedeği saklama penceresinin dışına itemez.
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

Uptime denetimleri, zamanlanmış görevler, bildirim kanalları, VPN ve DNS sağlayıcısı geri yüklenirken:

- Bu sunucuda aynı kimlikle duran kayıt yerinde güncellenir; ölçüm, çalışma ve gönderim geçmişi korunur.
- Kayıtlar yazıldıktan sonra sunucu yeni hâli uygulayamazsa (WireGuard, Caddy ya da systemd reddederse) kayıtlar eski hâline döner ve eski yapılandırma yeniden uygulanır.

## Başka bir sunucuya geri yükleme

Yedek, başka bir sunucuda (yeni kurulmuş panel, başka `APP_KEY`) açılıp geri yüklenebilir: yedekteki gizli değerler yedeğin içindeki `panel.env` anahtarıyla okunur ve yeni sunucunun anahtarıyla yazılır. Yeni sunucuda olmayan veritabanı ve kapsayıcılar yedekten kurulur. Bunun için iki sunucunun veri klasörü (`DATA_DIR`, varsayılan `/var/lib/atc-server`) aynı olmalıdır.

Bütün sunucuyu taşımak için:

1. Yeni sunucuya paneli kur ve Yedekler sayfasında eski sunucunun deposunu ekle.
2. En yeni yedeğin dosyalarını aç, **İçindekiler**'e gir.
3. **Bütün sunucu** sekmesinde **Hepsini geri yükle**'yi seç. Öğeler bağlı oldukları sırayla gelir. Yüklenemeyen bir öğe ötekileri durdurmaz; sonunda adı ve nedeni yazar, tek başına yeniden denenebilir.
4. **Sunucu ayarları** sekmesinden güvenlik duvarını, SSH'yi ve fail2ban'ı tek tek uygula.
5. Aynı sayfadaki listeyi tamamla: DNS kayıtları, panel kullanıcıları, API anahtarları, uzak diskler ve yedek depoları.

## Komut satırından geri yükleme (`npm run restore`)

Komutlar kurulum klasöründe (`cd /opt/atc-server/current`) root olarak çalışır; panelin açılıyor olması gerekmez.

| Komut | Ne yapar |
| --- | --- |
| `npm run restore -- --list` | Bu sunucudaki kopyaları yeniden eskiye gösterir ve her birini denetler. |
| `npm run restore -- --latest` | En yeni sağlam kopyayı bulur ve geri yükler. |
| `npm run restore -- <yedek.tar.gz>` | Belirli bir arşivi veritabanı ve ayarlarıyla geri yükler. |
| `npm run restore -- <kopya.db>` | Yalnızca veritabanını geri yükler; ayarlar yerinde kalır. |
| `npm run restore -- --repo <adres> [--snapshot <kimlik>]` | Başka bir yedek deposundan (restic adresi) panelin kayıtlarını alır. Parola sorulur; S3 gibi depoların anahtarları ortam değişkenlerinden okunur. |
| `npm run restore -- --undo` | Yarım kalan geri yüklemeyi geri alır. |

`--verify` eklenirse kopya yalnızca denetlenir, hiçbir şey değişmez.

### Panel veritabanı bozulduysa

Belirtisi: panel açılmıyor, `npm run doctor` çıktısında "panel veritabanı sağlam" satırı HATA veriyor.

1. `npm run restore -- --latest` çalıştır. Panel durur, en yeni sağlam kopya yerine konur, panel yeniden açılır. Kopyalar şunlardır: `npm run backup` arşivleri, güncelleme öncesi kopyalar, her yedekte veri klasörüne bırakılan kopya ve varsayılan yedek deposundaki anlık görüntüler.
2. Bu sunucuda sağlam kopya yoksa `--repo` ile uzak depodan al.
3. Bozuk dosya silinmez; `/var/backups/atc-server/before-restore-…` klasöründe durur.

Kopyadan sonra panelde yapılan değişiklikler (yeni uygulama kaydı, ayar, kullanıcı) geri gelmez. Uygulamaların kendisi, dosyaları ve veritabanları bundan etkilenmez; çalışmaya devam ederler.

### Kesintiye karşı güvenceler

- Geri yükleme kaydı ve önceki hâlin kopyası, güvenilmeden önce diske yazılır (`fsync`); elektrik kesintisinden sonra `npm run restore -- --undo` yarım kalan işi geri alır.
- Veritabanı kopyalanmadan önce WAL aktarımının bittiği denetlenir; veritabanını hâlâ kullanan bir süreç varsa geri yükleme hiçbir şey değiştirmeden durur. Yerindeki veritabanı bozuksa bu denetim atlanır ve dosya olduğu gibi kenara alınır.

## Diskte yer azaldığında

Boş yer, diskin %5'inin (en az 512 MB, en çok 3 GB) altındaysa o diske yedek alınmaz; süren bir yedek bu payın yarısına gelince durdurulur. Eski yedekler, geri yükleme klasörleri ve dökümler bu durumda da silinebilir. Yarıda kalan bir yedeğin yazdıkları, ilk temizlikte silinir.

Aynı kural yüklemeler, dağıtımlar, imaj indirmeleri, başka diske kopyalama ve taşımalar ile panel güncellemesi için de geçerlidir. Boyutu baştan bilinen işlerin (yükleme, kopyalama, güncelleme) yeri başlarken ayrılır; boyutu bilinmeyenler (yedek, derleme, imaj indirme) çalışırken izlenir. Bu bir kota değildir: panelin dışındaki programlar diski yine doldurabilir, çok hızlı yazan bir iş de durana kadar payın bir bölümünü kullanabilir.
