# Ayarlar

Panelin kendi ayarları. Sunucunun saati, belleği, ağı ve yeniden başlatılması **Sunucu › Ayarlar** sekmesindedir ([Sunucu](sunucu.md#ayarlar)). Bölümler sayfadaki sekmelerin sırasındadır.

## Genel

- **Uygulama**: panelin kenar çubuğunda ve sayfa başlıklarında görünen adı.
- **Tarih ve saat**: paneldeki her tarihin zaman dilimi ve biçimi. Bütün tarayıcılar için geçerlidir; sunucunun kendi saatini değiştirmez.

## Hesap

Kullanıcı adı ve parola burada değişir. Parolayı değiştirmek için şimdiki parola gerekir. Parola en az 12 karakter olmalıdır.

Parolayı unuttuysanız sunucuda root yetkisiyle sıfırlanır: [Kurulum, Panele yeniden girme](KURULUM.md#12-panele-yeniden-girme).

## Giriş güvenliği

### İki adımlı doğrulama

İki adımlı doğrulama isteğe bağlıdır: **Ayarlar › Giriş güvenliği** sekmesinde kimlik doğrulayıcı uygulamayı (TOTP) etkinleştirirsiniz. Etkinleştirince 10 kurtarma kodu gösterilir; her kod bir kez kullanılır ve bir daha gösterilmez. Kodları yenileyince kalanlar geçersiz olur. İkinci adımda 5 dakika içinde 5 hatalı kod girilirse bir süre beklenir. Bir günde 20 hatalı kod girilirse kod girişi 12 saat kilitlenir; panel yeniden başlasa da kilit sürer. Parola ya da iki adımlı doğrulama değişince yarım kalmış girişler geçersiz olur. Doğrulamayı etkinleştirince bu oturum dışındaki bütün oturumlar kapanır.

### Geçiş anahtarları

Geçiş anahtarıyla panele parola yazmadan, cihazınızın kilidiyle (parmak izi, yüz ya da PIN) girersiniz. **Ayarlar › Giriş güvenliği** sekmesinde **Geçiş anahtarı ekle** düğmesine basın ve cihazınızın sorusunu onaylayın. Sonraki girişte **Geçiş anahtarıyla gir** düğmesi çıkar.

- Panel bir alan adıyla ve HTTPS üzerinden açılmış olmalıdır; IP adresinde tarayıcılar geçiş anahtarı vermez. Anahtar yalnız eklendiği alan adında çalışır: panelin adresini değiştirirseniz yenisini ekleyin.
- Cihaz sizi kendisi doğruladığı için iki adımlı doğrulama kodu ayrıca sorulmaz.
- Parolayla giriş açık kalır. Parolayı buradan değiştirmek geçiş anahtarlarını silmez; `sudo atc recover password` hesabın hepsini siler.
- Bir hesapta en çok 20 geçiş anahtarı olur. Eklenince [bildirim](bildirimler.md#kurallar) gider.

### Oturumlar

**Ayarlar › Giriş güvenliği** sekmesinde açık oturumlar cihaz, adres ve son etkinlikle listelenir; tek tek ya da hepsi (bu oturum hariç) sonlandırılır. Hesaba daha önce hiç girilmemiş bir adresten girilince, parola değişince, iki adımlı doğrulama kapatılınca ve API anahtarı oluşturulunca [bildirim](bildirimler.md#kurallar) gider.

- **Oturum süresi**: panel bu süre boyunca hiç kullanılmazsa yeniden giriş istenir. Seçenekler 1, 7, 30, 120 gün ya da süresiz; varsayılan 30 gün. Seçim açık oturumlara da uygulanır.
- **Açık oturum sınırı**: kullanıcı başına 1 ile 50 arası, varsayılan 5. Sınır aşılınca en uzun süredir kullanılmayan oturum kapanır; yeni giriş her zaman açık kalır. Sınırı düşürmek açık oturumları hemen kapatmaz; sonraki girişte uygulanır.

Yanlış parola denemelerinde ne olduğu: [Panelin güvenliği, Kilitler](panel-guvenligi.md#kilitler).

## Kullanıcılar

Panele girebilen hesaplar burada durur. **Kullanıcı davet et…** bir ad ve rol ister, sonra bir bağlantı gösterir. Bağlantıyı kişiye siz iletirsiniz; açan kişi kendi parolasını belirler ve panele girer. Bağlantı 72 saat geçerlidir, bir kez kullanılır ve bir daha gösterilmez. Kaybolursa aynı adı yeniden davet edin; önceki bağlantı geçersiz olur. **Bekleyen davetler** listesinden daveti geri çekebilirsiniz.

| Rol | Ne yapabilir |
| --- | --- |
| **Yönetici** | Her şeyi görür ve değiştirir. Panel root yetkisiyle çalıştığı için sunucunun da yöneticisidir; bu rolü yalnız tam güvendiğiniz kişiye verin. |
| **Salt okunur** | Durumları, grafikleri ve listeleri görür, kendi adını, parolasını ve iki adımlı girişini yönetir. Başka hiçbir şeyi değiştiremez. |

Salt okunur hesabın gördükleri: Panel, Sunucu (Genel bakış, Diskler, Servisler), Öteki sunucular, Siteler ve sertifikaları, İzleme, uygulamaların durumu ve sürümleri, Docker listeleri, veritabanlarının durumu ve dökümlerinin listesi, yedeklerin durumu, bildirim olayları.

Göremedikleri: terminal, dosyalar, günlükler, ortam değişkenleri, bağlantı parolaları, veritabanındaki kayıtlar, Güvenlik, Posta, Uygulama mağazası, denetim günlüğü ve ayarlar. Günlükler de kapalıdır, çünkü uygulamalar parolaları ve kişisel bilgileri günlüğe yazabilir.

- Rolü değişen hesabın oturumları kapanır. Salt okunur olan hesabın API anahtarları ve gönderdiği davetler silinir.
- **Oturumlarını kapat…** hesabı silmeden her yerden çıkarır; açık terminalleri de kapanır.
- Silinen hesabın API anahtarları da silinir. Yaptıkları [denetim günlüğünde](#denetim-günlüğü) adıyla kalır.
- Kendi rolünüzü değiştiremez, kendi hesabınızı silemezsiniz. Böylece panelde her zaman bir yönetici kalır.
- Bir davet, rol değişikliği ya da hesap silme bildirilir: kimin, hangi adresten yaptığı yazar.
- Bir uygulamanın ya da sitenin ayarı siz düzenlerken değiştiyse kaydınız geri çevrilir ve panel bunu söyler. Sayfayı yenileyip değişikliğinizi yeniden yapın.
- En çok 50 hesap ve davet olabilir. Oturum süresi ve oturum sayısı ayarları bütün hesaplar için geçerlidir.

## Bakım

Panelin biriktirdiği kayıtların ve dosyaların ne kadar tutulacağını belirler. Temizlik her gün, bu sekmede yazan saatte (sunucu saatiyle) yapılır; **Temizle…** düğmeleri beklemeden yapar.

| Bölüm | Neyi sınırlar |
| --- | --- |
| Kayıtlar | Olaylar, gönderimler, denetim günlüğü, giriş denemeleri, yedek çalışmaları, sunucu ölçümleri ve izleme geçmişi. Açık uyarılar ve bekleyen gönderimler süresi dolsa da silinmez. Denetim günlüğü en az 30 gün tutulur. |
| Günlükler | Uygulama günlükleri, kapsayıcı günlükleri ve sistem günlüğü. |
| Sürümler | Her uygulama ve site için saklanan sürüm sayısı ve uygulamaların paket önbelleği. Daha çok sürüm, daha eskiye dönebilmek ve daha çok disk demektir. |
| Günlük işlerin saati | Temizliğin ve yeni sürüm aramasının saati. |

**Disk kullanımı** kartı günlüklerin, açılmış yedeklerin ve yedekleme önbelleğinin bugünkü boyutunu gösterir. Açılmış yedeklerin ve önbelleğin temizlenmesi depodaki yedeklere dokunmaz.

## Bağımlılıklar

Panelin dayandığı yazılımları (Caddy, Docker, restic ve benzerleri) kurulu sürümleri ve bilinen en yeni sürümleriyle listeler. Birini güncellemek yalnız o paketi yükseltir; servisi kısa süre yeniden başlayabilir. Panel, ajan, Node ve pm2 burada ayrı ayrı güncellenmez: **Güncellemeler** sekmesinden birlikte gelirler. Caddy koruma derlemesi yalnız bir sitede [koruma](siteler.md#koruma) kurulduysa listelenir ve geceleri kendiliğinden de yenilenir.

## Güncellemeler

Panelin kendi sürümü. İşletim sisteminin paketleri burada değil, **Sunucu › Servisler** sekmesinin **Paket güncellemeleri** bölümündedir ([Sunucu](sunucu.md#servisler)).

- **Güncelleme** paneli yeniden başlatır; panel yaklaşık bir dakika erişilemez, açık terminal oturumları kopar. Siteler, uygulamalar ve kapsayıcılar çalışmayı sürdürür. Yeni sürüm sağlık denetiminden geçemezse önceki sürüm kendiliğinden geri gelir. O sırada süren bir yedek, dağıtım ya da başka bir iş varsa pencere bunları gösterir; güncelleme bu işlerin bitmesini bekler. Beklemeden başlatırsanız işler yarıda kesilir.
- **Kurulu sürümler**: son 3 sürüm diskte durur, birine dönebilirsiniz. Ayarlarınız ve verileriniz korunur.
- **Güncelleme kaynağı**: yeni sürümlerin arandığı GitHub deposu. Erişim anahtarı yalnız özel depo için gerekir. Otomatik denetim açıkken panel her gün bakar ve yeni sürüm bulursa bildirim gönderir; kendiliğinden kurmaz.
- **Yalnız oturmuş sürümleri öner** açıkken bir sürüm, yayınlanmasının üstünden yedi gün geçince önerilir. Böylece içindeki hataların çoğu o güne dek bulunmuş olur. Güvenlik düzeltmesi içeren sürümler beklemeden önerilir.

Komut satırından güncelleme: [Kurulum](KURULUM.md#9-güncelleme-ve-yeniden-kurulum).

## DNS

**Ayarlar › DNS** sekmesine DNS hesabınız eklenince panel, sitelerin DNS kayıtlarını kendisi açar ve `*.ornek.com` gibi joker sertifikaları alır. Aynı ya da farklı sağlayıcılardan 20 hesaba kadar ekleyebilirsiniz; her alan adı, bulunduğu hesapta yönetilir.

1. **Hesap ekle…** düğmesine basın, sağlayıcıyı seçin ve orada bir token oluşturun:

| Sağlayıcı | Token nerede oluşturulur, hangi izinler verilir |
|---|---|
| Cloudflare | **My Profile › API Tokens › Create Token**, izinler **Zone › Zone › Read** ve **Zone › DNS › Edit**; yalnız gereken bölgeleri seçin. Sitelerin Cloudflare önbelleğini panelden temizlemek isterseniz **Zone › Cache Purge › Purge** iznini de ekleyin. |
| DigitalOcean | **API › Tokens › Generate New Token**, **Custom Scopes** altında `domain` için `read`, `create`, `update` ve `delete`. |
| Hetzner | Hetzner Console'da alan adlarının projesinde **Security › API Tokens**, izin **Read & Write**. Token aynı projedeki sunucuları da yönetebilir; alan adlarını ayrı bir projede tutun. Eski DNS Console'un token'ları çalışmaz. |

2. Token'ı panele yapıştırın. Panel her bölgenin kayıtlarına erişimi dener ve yalnız erişebildiklerini kullanır.

- Ad isteğe bağlıdır; müşterilerinizin hesaplarını ayırt etmenize yarar.
- Aynı alan adı iki hesapta varsa kayıtlar, kaydına erişebilen ilk hesapta açılır; liste bunu yazar. Öbür hesabı kullanmak için ilkinin token'ında o bölgeyi kapatın ve **Bağlantıyı dene** deyin.
- Bir hesap yanıt vermezse yalnız onun alan adları etkilenir.
- Önbellek temizleme yalnız Cloudflare'dedir.

Hesap kaldırılırsa var olan kayıtlar ve sertifikalar durur, ama o hesaptaki alan adlarının joker sertifikaları yenilenemez. Sertifikaların ayrıntıları: [Siteler ve sertifikalar](siteler.md#sertifikalar).

## API

Betiklerin ve başka sistemlerin kullandığı anahtarlar bu sekmede açılır. Ayrı bir belgesi var: [REST API](api.md).

## Denetim günlüğü

**Ayarlar › Denetim günlüğü** panelden yapılan her değişikliği gösterir: kim, ne zaman, hangi bölümde, hangi işlemi, hangi hedefe ve hangi adresten. API anahtarıyla yapılanlar "API: anahtar adı" olarak yazılır ([API](api.md)).

Tarih süzgecindeki günler, panelin saat dilimine göredir.

- Kayıtlar düzenlenemez. **Ayarlar › Bakım**'daki saklama süresi dolunca silinir (varsayılan 365 gün, 30 ile 3650 arası).
- Bölüm, kim, sonuç, tarih aralığı ve arama metniyle süzülür.
- **CSV indir** süzgeçteki kayıtları en yeni önce indirir; en çok 100.000 kayıt. Daha büyük bir günlük için süzgeci daraltın.
- Anahtarlar, parolalar ve gizli değerler günlüğe yazılmaz. Sayfada satır içi gösterilen dosyalar yazılmaz, indirilenler yazılır.

### Yazılamayan satırlar

Veritabanı bir satırı kabul etmezse (disk doluysa) yapılan işlem geçerlidir. Satır panelin sistem günlüğüne düşer, bellekte bekler ve veritabanı kabul edince sırayla yazılır; sayısı bu sekmenin üstünde yazar. 1000'den çok satır beklerse en eskileri bırakılır ve kaç satırın bırakıldığı günlüğe yazılır. Panel o arada yeniden başlarsa bekleyen satırlar yalnız sistem günlüğünde kalır.

### Dışarıdaki bir günlük sunucusuna gönderme

Sunucuda root yetkisi olan biri panelin veritabanındaki kayıtları silebilir. **Dışarıdaki bir günlük sunucusuna gönderme** satırındaki **Ayarla…** ile her satır, yazıldıktan hemen sonra başka bir sunucuya da gider.

| Yöntem | Ne gönderilir |
| --- | --- |
| Syslog | RFC 5424 iletileri; her ileti kendi uzunluğuyla başlar (octet counting). TLS açıkken varsayılan port 6514'tür. rsyslog'da `imtcp`, syslog-ng'de `syslog()` kaynağı bunu okur. İletinin metni JSON'dur. |
| HTTPS ile JSON | Satırların JSON dizisi `POST` edilir; sunucu token isterse `Authorization: Bearer` olarak gider. 200-299 dışındaki yanıt başarısız sayılır. |

- Her satırda numara (`id`), satırın kendi işareti (`uid`), zaman, sunucunun adı ve kimliği (`serverId`), kim, işlem, hedef, ayrıntı, adres ve başarısız olup olmadığı bulunur.
- Satırları `uid` ile ayırın. Panelin eski bir yedeği geri yüklenince numaralar eski yerinden sayılır, `uid` yinelenmez. Aynı adlı iki sunucuyu `serverId` ayırır; panel başka bir makineye taşınınca değişir.
- Kaydetmeden önce bir deneme satırı gönderilir; ulaşmazsa ayar değişmez. Önceki satırlar gönderilmez, onlar için CSV indirin.
- Ayarlı token boş bırakılarak silinmez: **Token'ı kaldır** düğmesini kullanın. Gönderim durmaz, kaldığı yerden token olmadan sürer.
- Günlük sunucusuna ulaşılamazsa satırlar bekler, panel her dakika yeniden dener ve kaldığı yerden sırayla gönderir. On beş dakika ulaşılamazsa [bildirim](bildirimler.md) gider. Yanıtı kaybolan satırlar ikinci kez gelebilir; `uid` değerleri aynıdır.
- Syslog alıcıdan onay istemez: panel satırın karşıya geçtiğini bilir, diske yazıldığını bilemez. Bunun önemli olduğu yerde **HTTPS ile JSON** kullanın.
- Bekleyen satırlar saklama süresi dolsa da silinmez. Günlük 500.000 satırlık üst sınırına ulaşırsa en eskiler silinir; kaç satırın gönderilemeden silindiği bu satırda yazar ve bildirimle söylenir.
- TLS kapalıyken yalnız özel ağdaki bir sunucu kabul edilir. Kendi yetkilinizin imzaladığı sertifika için yetkilinin sertifikasını pencereye yapıştırın.
