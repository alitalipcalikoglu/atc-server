# Veritabanları

**Veritabanları** sayfası PostgreSQL, MariaDB, Redis ve Valkey kurar ve yönetir. Her veritabanı kendi Docker kapsayıcısında, kendi biriminde çalışır; bu yüzden önce Docker kurulu olmalıdır (**Docker** sayfası kurar).

## Kurulum ve bağlantı

**Yeni veritabanı…** motoru, sürümü, veritabanı adını ve kullanıcı adını sorar. Parolayı panel üretir.

- **Aynı sunucudaki uygulama** `127.0.0.1` ve veritabanının portuyla bağlanır. Bunun için **Sunucudan erişim** açık olmalıdır.
- **Docker'daki uygulama** kapsayıcının adıyla bağlanır; port açılması gerekmez.
- **Dışarıya açılmaz.** Port yalnız `127.0.0.1` üzerindedir. Kendi bilgisayarınızdan bağlanmak için SSH tüneli kullanın: `ssh -L 5432:127.0.0.1:<port> kullanici@sunucu`.

Bağlantı dizesi ve parola **Genel bakış** sekmesindeki bağlantı kartındadır. **Bellek sınırı** aşılırsa sistem kapsayıcıyı kapatır ve kapsayıcı yeniden başlar; panel sunucunun belleğine göre bir değer önerir.

## Yedek alma ve geri yükleme

**Yedekler** sekmesindeki **Yedek al…** veritabanı çalışırken döküm alır. Gece yedeği de her veritabanının dökümünü ayrıca depoya yazar ([Yedekleme](yedekleme.md)).

| İşlem | Ne olur |
| --- | --- |
| **Geri yükle…** | Yedek mevcut verinin yerine geçer. Yedekten sonraki değişiklikler ve sonradan açılmış tablolar gider. |
| **Yeni veritabanına geri yükle…** | Yerindeki veritabanına dokunulmaz; yedek ayrı bir veritabanında açılır. Bir yedeği denemenin güvenli yoludur. |
| Yedek dosyası yükleme | Başka bir sunucudan aldığınız dökümü listeye ekler; sonra geri yüklersiniz. |

Bir yüklemenin yarıda kalması hâlinde ne olduğu motora göre değişir: [Veritabanı yedeğini yerine yükleme](yedekleme.md#veritabanı-yedeğini-yerine-yükleme-veritabanları--yedekler).

## Sürüm değiştirmek

- **Aynı sürümün güncel imajı**: önce yedek alınır, sonra veritabanı aynı verilerle yeniden başlar.
- **Başka sürüme geçir…**: yedek alınır ve seçilen sürümle yeni bir birime yüklenir. Ad, port, parola ve bağlantı bilgileri değişmez; bu sırada bağlı uygulamalar veritabanına erişemez. Önce **Yeni veritabanına geri yükle…** ile yeni sürümü denemek en güvenlisidir.

## Sık karşılaşılanlar

- **"Kurulum tamamlanmadı"**: imaj indirilemediği için kapsayıcı hiç oluşturulamamıştır, içinde veri yoktur. Karttaki **Kurulumu yeniden dene…** aynı ad, port ve parolayla sürdürür.
- **"Kapsayıcı bulunamadı"**: kapsayıcı panelin dışında silinmiştir. Verisi birimde duruyorsa karttaki düğme kapsayıcıyı aynı birim, port ve parolayla yeniden kurar.
- **Parola yenilenemiyor**: PostgreSQL ve MariaDB parolası yalnızca veritabanı çalışırken değişir; önce başlatın.
- **Parola yenilendikten sonra uygulama bağlanamıyor**: eski parola hemen geçersiz olur. Yeni bağlantı dizesini uygulamanın ortam değişkenlerine yazıp uygulamayı yeniden başlatın.
- **Silme** kapsayıcıyı, birimi ve sunucudaki dökümleri kaldırır; geri alınamaz. Yedek deposundaki kopyalar saklama kuralı silene kadar durur. Docker kapsayıcıyı ya da birimi silemezse veritabanı listede kalır; **Docker silemese de kaydı sil** seçeneği kaydı ve dökümleri yine de kaldırır, geride kalanı sunucuda kendin silersin.
