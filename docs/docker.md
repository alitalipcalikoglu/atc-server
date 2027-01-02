# Docker

**Docker** sayfası sunucudaki kapsayıcıları, imajları, birimleri, ağları ve Compose yığınlarını yönetir. Docker kurulu değilse sayfa kurmayı önerir: resmi paket deposu eklenir, var olan servisler ve dosyalar değişmez.

Hazır bir uygulama kuracaksanız [Uygulama mağazası](magaza.md), PostgreSQL, MySQL, MariaDB, MongoDB, Redis ya da Valkey kuracaksanız [Veritabanları](veritabanlari.md) sayfası daha az iş ister; ikisi de kapsayıcı kurar ve burada da görünür.

## Kapsayıcılar

Sunucudaki bütün kapsayıcılar listelenir; panelin yönettikleri etiketlidir. Kapsayıcıya basınca günlükleri, ortam değişkenleri, bağlı siteler ve konsol açılır.

- **Kapsayıcı oluştur…** imajı gerekirse indirir ve kapsayıcıyı panelin `atc` ağında başlatır. Yayınlanan portlar yalnız sunucunun kendisinden (`127.0.0.1`) erişilir; dışarı açmak için menüden **Site ekle…** ile bir alan adı bağlayın.
- **Düzenle…** kapsayıcıyı aynı adla ve imaj adını değiştirmediyseniz çalışan imajıyla yeniden oluşturur. **Güncellemeleri indir ve uygula…** da aynısını imajın güncel hâliyle yapar. İkisinde de birimlerdeki veriler korunur, kapsayıcının kendi içine yazılanlar silinir; bu yüzden kalıcı veriyi her zaman bir birimde tutun.
- **Bellek sınırı** boşsa sınırsızdır. Sınırı aşan kapsayıcıyı sistem kapatır.
- Veritabanı kapsayıcıları **Veritabanları** sayfasından yönetilir.

## İmajlar

**İmaj çek…** Docker Hub'dan ya da adını yazdığınız imaj deposundan indirir. Bir kapsayıcının kullandığı imaj silinemez.

## Birimler

Kapsayıcıların kalıcı verileri birimlerdedir. Birim silmek içindeki veriyi geri dönüşsüz siler; bir kapsayıcının kullandığı birim silinemez. Yedeğe hangi birimlerin girdiği: [Yedekleme](yedekleme.md#bir-yedeğin-parçaları).

## Ağlar

Aynı ağdaki kapsayıcılar birbirine adlarıyla ulaşır. Dışarıya çıkışı kapalı bir ağ da açılabilir. Docker bir ağı yerinde değiştiremez: düzenlemek, ağı silip yeni ayarlarla yeniden oluşturur ve bağlı kapsayıcı varken yapılamaz. Durmuş kapsayıcı da bağlı sayılır: ağı silinirse bir daha başlayamaz. Yerleşik ağlar ve panelin `atc` ağı silinemez.

Her yığının ve mağaza uygulamasının kendi ağı vardır. Docker kendi ayarıyla yaklaşık otuz ağa yer verir; panelin kurduğu Docker'da beş yüzden çok ağa yer vardır. 1.93.10 ve öncesiyle kurulmuş bir sunucuda bu, Docker bir kez yeniden başlatılınca geçerli olur. Docker panelden önce kurulduysa ya da ayar dosyasını siz değiştirdiyseniz aralıkları `/etc/docker/daemon.json` dosyasına `default-address-pools` ile siz eklersiniz.

## Yığınlar

Yığın, bir Docker Compose dosyasıyla tanımlanan bir ya da daha çok kapsayıcıdır. **Yığın oluştur…** penceresine dosyayı yapıştırırsınız; panel denetler, sunucuya yazar ve başlatır.

- **Adres yazılmamış port** (`8080:80`) yalnız `127.0.0.1` üzerinde açılır. Her adrese açmak için `0.0.0.0:8080:80` yazın; Docker bu portu güvenlik duvarından önce geçirir.
- **Reddedilenler**: kapsayıcıya sunucuda root yetkisi veren ayarlar. `privileged`, sunucunun ağı (`network_mode: host`), Docker soketi (`docker.sock`) ve yığının klasörü dışındaki klasörleri bağlamak bunlardandır.
- **Başka dosyalardan alınan ayarlar** (`include`, `extends`, `env_file`, `label_file`) da aynı denetimden geçer. Panel dosyaları bir kez okur ve Compose'a denetlediği hâllerini verir; dosya başlatma sırasında değişse de denetlenmiş hâli kullanılır.
- **Başlatma ne zaman bitmiş sayılır**: panel servisleri izler. Dosyadaki bir servisin kapsayıcısı eksikse, başlamadıysa ya da ayakta kalmıyorsa iş hatayla biter. Servisler çalışıyor ama bir sağlık denetimi iki dakikada sonuçlanmadıysa iş **Bitti, hazır değil** olarak görünür ve o servislerin adını yazar; hiçbir şey geri alınmaz.
- **Kendiliğinden kapanan servis**: bir servis hatasız kapanırsa ve dosya onun hep açık kalacağını söylemiyorsa iş başarılı biter, günlükte servisin adı yazar. Hep açık kalması gereken bir servise `restart: unless-stopped` ya da bir sağlık denetimi ekleyin; o zaman kapanması hata sayılır.
- **Ağ erişimi…** yığının bu sunucudaki hangi veritabanlarına ve yığınlara, internette ve ağınızda nereye bağlanabileceğini sınırlar: [Sunucudaki servisler](uygulamalar.md#sunucudaki-servisler) ve [Çıkış trafiği](uygulamalar.md#çıkış-trafiği).
- **Güncellemeleri indir ve uygula…** yalnız imajı değişen kapsayıcıları yeniden oluşturur.
- **Durdur…** kapsayıcıları kaldırır; dosya ve birimler kalır, **Başlat…** ile geri gelir. **Sil…** dosyayı da kaldırır. Birimlerdeki veriler ancak ayrıca seçerseniz silinir.

## Depodan uygulama

Kökünde ya da bir alt klasöründe `Dockerfile` bulunan bir Git deposundan uygulama kurabilirsiniz. **Yığınlar** sekmesindeki dal simgesi **Depodan oluştur…** penceresini açar: ad, depo, Dockerfile'ın yeri ve uygulamanın dinlediği port yeter. Panel depoyu indirir, imajı bu sunucuda derler ve kapsayıcıyı başlatır. Node ya da PHP ile yazılmış bir projeyi Dockerfile olmadan çalıştırmak için [Uygulamalar](uygulamalar.md) sayfasını kullanın.

### Python ve Go: Dockerfile gerekmez

Dockerfile'ı olmayan bir Python ya da Go projesi için panel bir tane yazar. Yazdığı dosya dağıtım günlüğünde görünür; değiştirmek isterseniz oradan depoya kopyalayın. Depoda `Dockerfile` varsa her zaman o kullanılır.

| | Nasıl tanınır | Nasıl kurulur ve başlatılır |
| --- | --- | --- |
| Python | `requirements.txt`, `pyproject.toml`, `Pipfile` ya da `manage.py` | Paketler projenin aracıyla kurulur (pip, uv, Poetry, Pipenv). `Procfile` içindeki `web:` satırı varsa o çalışır; yoksa Django, FastAPI, Starlette, Litestar, Quart, Flask ve Streamlit tanınır, hiçbiri değilse kökteki `main.py`, `app.py`, `server.py`, `application.py`, `run.py` ya da `api.py` dosyalarından ilk bulunan çalıştırılır. Django'da her başlangıçta önce `migrate` çalışır. |
| Go | `go.mod` | Kökteki program, yoksa `cmd/` içindeki derlenir. |

- Uygulama `PORT` değişkenindeki portu ve `0.0.0.0` adresini dinlemelidir. Tanınan çatılar için panel bunu kendisi ayarlar.
- Python sürümü `.python-version`, `runtime.txt` ya da projenin istediği aralıktan alınır; hiçbiri yoksa 3.13 kullanılır.
- Program kapsayıcıda root olarak değil, kendi hesabıyla çalışır; kalıcı klasörlere yazabilir. SQLite dosyası gibi verileri kalıcı bir klasöre koyun.
- `cmd/` içinde birden çok Go programı varsa modülün adını taşıyan, o da yoksa `server`, `web`, `api` ya da `app` adlı olan seçilir.

Uygulama yığınlar listesinde görünür; adına basınca kendi sayfası açılır.

- **Dağıtım**: depo ve dal, **Git'ten dağıt…** düğmesi, push ile [otomatik dağıtım](uygulamalar.md#otomatik-dağıtımı-kurmak) ve uygulamaya giden siteler. Bağlı hesabı olmayan özel bir depo için panel anahtar üretir; anahtarı depoya salt okunur dağıtım anahtarı olarak ekleyip dağıtımı başlatın.
- **Sürümler**: her dağıtım bir imajdır. **Geri al…** eski imajı yeniden derlemeden, o sürümün çalıştığı ayarlarla başlatır. Kayıtlı ayarlar değişmez, sonraki dağıtımda geçerli olur. Kaç imajın tutulacağını Ayarlar › Bakım'daki **Saklanan sürüm** değeri belirler; çalışan imaj hiç silinmez.
- **Ayarlar**: klasör, Dockerfile yolu, port, bellek sınırı, sağlık denetimi yolu, ortam değişkenleri, kalıcı klasörler ve ağlar. Değişiklik sonraki dağıtımda geçerli olur. **İmajı da yedeğe koy** seçeneği sonraki yedekten başlayarak geçerlidir.

Bilmeniz gerekenler:

- **Derleme sırasında** eski kapsayıcı çalışmayı sürdürür. Derleme biterse kapsayıcı yenisiyle değişir ve uygulama birkaç saniye yanıt vermez. Yeni kapsayıcı kapanırsa ya da sağlık denetimi yolu 60 saniye içinde 200–399 koduyla yanıt vermezse önceki imaj, kendi ayarlarıyla geri gelir ve aynı denetimden geçer. Dağıtım sırasında panel ya da sunucu kapanırsa panel açılınca yarım kalan dağıtımı temizler, gerekiyorsa önceki sürümü geri getirir ve bildirir. Olağan bir dağıtımda önceki sürüm geri getirilemezse de aynı sıraya girer. Geri getirme başarısız olursa 1, 2, 4 ve 8 dakika arayla dört kez daha denenir; hiçbiri olmazsa bir saat sonra baştan başlar. Uygulama düzelince, yeni bir dağıtım başarılı olunca ya da yığını siz değiştirince denemeler biter.
- **Veriler:** kapsayıcının içine yazılan her şey dağıtımda silinir. Uygulamanın veri yazdığı klasörleri **Kalıcı klasörler** alanına yazın; her biri bir birim olur ve yedeğe girer.
- **Port:** uygulama `0.0.0.0` adresini dinlemelidir. Panel seçtiğiniz portu `PORT` değişkeniyle de verir. Port sunucunun dışına açılmaz; alan adını **Site ekle…** ile bağlayın.
- **Veritabanı:** uygulama `atc` ağındaysa paneldeki veritabanlarına adlarıyla ulaşır; ağ varsayılan olarak seçilidir.
- **Değişkenler** yalnız çalışan kapsayıcıya verilir. Dockerfile içindeki `ARG` ve `RUN --mount=type=secret` için değer gönderilmez.
- **Güvenlik:** Dockerfile komutları derleme kapsayıcısında çalışır; bellek ve işlemci sınırı öteki arka plan işleriyle ortaktır. Yine de yalnız güvendiğiniz depoları kurun.
- **Yedekten geri yükleme:** yedek, uygulamanın ayarlarını ve verisini taşır; imajı yalnız **İmajı da yedeğe koy** açıksa taşır. Açıkken **tam kurtarma**, kapalıyken **yaklaşık kurtarma** elde edersiniz; yedeğin içeriği sayfası her uygulama için hangisi olduğunu yazar.
  - Seçenek açıksa geri yükleme o gün çalışan imajın aynısını yedekten getirir. Aynılık imajın adına değil içeriğine bakılarak denetlenir: sunucuda aynı adı başka bir imaj taşıyorsa ona dokunulmaz, yedekteki yeni bir sürüm adıyla gelir. Her yeni sürüm yedekte imajın boyutu kadar yer tutabilir. Yedek başka bir işlemci mimarisinden geliyorsa imaj yeniden derlenir.
  - Kapalıysa ve imaj sunucuda yoksa imaj, yedekteki commit'ten, o günkü Dockerfile yolu ve taban imajlarla yeniden derlenir; bu yüzden depoya erişilebilmelidir. Dockerfile derleme sırasında internetten paket indiriyorsa paketler bugünkü sürümleriyle gelebilir. Yani bu yol birebir aynı imajı güvence altına almaz.
  - O commit depoda ya da taban imajlardan biri kayıt deposunda artık yoksa geri yükleme başlamadan durur. **Gerekirse daha yeni sürümü kullan** açıksa bugünkü hâliyle, yeni bir sürüm adıyla derlenir; panel bunu bildirir.
  - Taban imajları sabitlemek Docker'ın BuildKit derleyicisini (buildx eklentisi) ister. Eklenti yoksa panel hangi taban imajların kullanıldığını bilemez: imaj aynı commit'ten, bugünkü taban imajlarla ve yeni bir sürüm adıyla derlenir ve bildirilir. Taban imajları kayıtlı bir sürüm eklentisiz sunucuda derlenmez, hata nedeni yazar.
- Bu yığının compose dosyasını panel yazar; dosya elle düzenlenmez ve **Güncellemeleri indir ve uygula…** gösterilmez. Taban imajın yenisi her dağıtımda alınır.

## Ayarlar

- **Docker servisi**: sürüm, durum ve Docker yeniden başlarken kapsayıcıların çalışmayı sürdürüp sürdürmediği. Docker'ın ayar dosyası panelden önce yazıldıysa panel ona dokunmaz ve eklenecek satırı gösterir.
- **Şifreli depo hesapları**: giriş isteyen imaj depolarının hesapları. İmaj indirirken, yığınlarda ve güncelleme denetiminde kullanılır. Hesabın parolası yerine yalnız okuma yetkili bir erişim anahtarı girin. Docker Hub hesabı indirme sınırını da yükseltir.
- **Temizlik**: etiketsiz ya da kullanılmayan imajları, derleme önbelleğini, durmuş kapsayıcıları ya da kullanılmayan birimleri siler; **Tümü** hepsini birlikte siler. Kullanılmayan birimi silmek içindeki veriyi de siler; pencere silinecek birimlerin adlarını yazar. Durmuş bir kapsayıcının birimi, kapsayıcı silinse de bu temizlikte kalır. İçinde veritabanı verisi olan adsız birimler (PostgreSQL, MySQL, MongoDB, SQLite, Redis ve benzerleri) ile içeriği okunamayan ya da taranamayacak kadar büyük olan birimler de kalır; pencere sayılarını yazar, gereksiz olanı **Birimler** listesinden silersiniz. Pencere açıldıktan sonra silinecekler değişirse hiçbir şey silinmez, güncel liste yeniden gösterilir. İmajlar tek tek, pencerede sayılan listeye göre silinir. Derleme önbelleğini Docker parça parça sildirmez: o an kullanılmayan kayıtların tamamı gider, pencere bunu ayrıca yazar. Adsız birimlerin içine bakmak en çok 45 saniye sürer; bitmezse kalanlar okunamadı sayılır ve silinmez, pencereyi kapatmak okumayı durdurur. Docker'ın silmeyi reddettiği öğeler nedenleriyle listelenir. İmajların boyutu iki sayıyla yazılıyorsa ilki kesin boşalacak yerdir; aradaki fark, imajların paylaştığı katmanlardır. Panelin derlediği uygulama sürümlerinin imajları ve panelin veritabanları korunur.
