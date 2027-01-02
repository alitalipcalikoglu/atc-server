# Öteki sunucular

**Öteki sunucular** penceresi, menünün üstünde **Dosyalar** simgesinden sonra gelen simgeyle her sayfadan açılır ve birden çok sunucunuzu tek yerden gösterir: hangisi yanıt veriyor, işlemci, bellek ve disk ne kadar dolu, açık uyarı var mı.

Her sunucunun kendi paneli vardır ve tek başına çalışır. Bu panel ötekilere sorar; onlarda bir şey değiştirebilmesi, öteki panelin verdiği anahtarın iznine bağlıdır. Yalnız okuma izni olan anahtarla hiçbir şey değiştiremez. Biri kapanırsa öbürleri etkilenmez. Bir sunucuda iş yapmak için satırındaki bağlantı düğmesi o sunucunun panelini yeni sekmede açar; orada kendi hesabınızla girersiniz.

## Yeni sunucuya kurmak

Boş bir sunucunuz varsa paneli oraya bu panel kurar. Sunucu, panelin desteklediği bir işletim sistemiyle çalışmalı ve bu sunucudan SSH ile erişilebilmelidir.

1. **Sunucu ekle…** düğmesine basın ve **Panel kurulu değil** seçeneğini seçin.
2. Ad, sunucu adresi, SSH portu ve kullanıcıyı yazın. Kullanıcı `root` olmalı ya da sudo'yu parola sormadan kullanabilmelidir. Girişi parolayla ya da özel anahtarla yaparsınız.
3. **Panelin alan adı** isteğe bağlıdır. Yazarsanız alan adı şimdiden o sunucuya yönelmiş olmalıdır; panel `https` ile açılır. Yazmazsanız panel `http://<sunucu adresi>` üzerinden izlenir ve bunu ayrıca kabul etmeniz gerekir.
4. **Devam et** düğmesine basın. Pencere, sunucunun gösterdiği anahtarın parmak izini yazar. Aynı parmak izini sunucu sağlayıcınızın konsolunda da görmelisiniz; pencere bunun komutunu verir. Farklıysa kurmayın: bağlandığınız sunucu sizin olmayabilir. Parola ya da özel anahtar, siz onaylamadan hiçbir yere gönderilmez.
5. **Parmak izi doğru, kur** düğmesine basın. Kurulum birkaç dakika sürer ve günlüğü pencerede akar.

Bitince sunucu listede **İlk hesap açılmadı** rozetiyle görünür. Satır menüsündeki **İlk hesabı aç…** kurulum anahtarını ve kurulum sayfasının bağlantısını verir. İlk hesap açılınca anahtarın buradaki kopyası silinir.

- Parola, özel anahtar ve anahtarın parolası saklanmaz; günlüğe de yazılmaz.
- Kurulan sürüm, bu panelin sürümüyle aynıdır. Sunucu, sürümü GitHub'dan kendisi indirir; bu yüzden internete çıkabilmelidir. Güncelleme ayarlarınızda özel bir depo yazıyorsa sunucu onu indiremez, çünkü GitHub erişim anahtarınız oraya gönderilmez.
- Kurulumu her aşamada iptal edebilirsiniz: öteki sunucuda oluşturulan anahtar silinir, sunucu listeye girmez. Kurulan panel yerinde kalır.
- Aynı makineye aynı anda tek kurulum yapılır; adres farklı yazılmış olsa da makine SSH anahtarından tanınır.
- Kurulum yarıda kalırsa aynı bilgilerle yeniden başlatın. Panel kurulmuşsa baştan kurulmaz, yalnızca listeye eklenir.
- 80 ya da 443 portunu başka bir program kullanıyorsa kurulum hiçbir şeyi değiştirmeden durur ve nedenini yazar.

## Kurulu bir sunucuyu eklemek

Öteki sunucuda panel kurulu ve 1.77.0 ya da daha yeni olmalıdır.

1. Öteki panelde **Ayarlar › API** sekmesinde **Anahtar ekle…** düğmesine basın. İzlemek için **Sunucu** ve **Uyarılar** bölümlerine **Okuma** verin, öbür bölümleri **Yok** bırakın. O sunucuyu buradan da yönetecekseniz [aşağıdaki](#sunucuları-buradan-yönetmek) izinleri ekleyin. **İzinli adresler** alanına bu sunucunun adresini yazarsanız anahtar başka yerden kullanılamaz.
2. Bu panelde **Sunucu ekle…** düğmesine basın; **Panel kurulu** seçiliyken ad, panel adresi ve anahtarı girin.

Anahtarı terminalden de oluşturabilirsiniz: öteki sunucuda `sudo atc pair <bu sunucunun adı>` adresi ve anahtarı yazar. `sudo atc pair --remove <ad>` bu anahtarı siler. Bu anahtar yalnız izlemeye yeter.

Bağlantı kaydetmeden önce denenir. Yanıt gelmezse ya da anahtarın izni eksikse nedeni alanın altında yazar.

- Adres `https://` ile başlamalıdır. `http://` adresinde anahtar ağda açık metin olarak gider; bunu yalnızca VPN ya da yerel ağ için kabul edin.
- Anahtar şifrelenmiş olarak saklanır ve bir daha gösterilmez. Adresi değiştirirseniz anahtarı yeniden girmeniz gerekir.
- **Grup** isteğe bağlıdır. Aynı grubu yazdığınız sunucular listede yan yana durur ve birlikte güncellenebilir.
- En çok 50 sunucu eklenir. Aynı sunucu iki kez eklenemez.

## İzleme ve bildirimler

Her sunucuya dakikada bir sorulur. Üç kez üst üste yanıt gelmezse bildirim gönderilir. Sunucu anahtarı kabul etmezse ya da adreste başka bir sunucu varsa bildirim ilk bakışta gelir ve nedeni başlığında yazar. Sunucu yeniden doğru yanıt verince bildirim kapanır. Bu panelin DNS'i çalışmıyorsa öteki sunucular suçlanmaz.

Öteki sunucunun kendi uyarıları (disk, servis, yedek) burada yalnızca görünür. Bildirimleri o sunucunun paneli kendi kanallarına gönderir.

**Ayrıntılar…** son yanıtı gösterir: panel sürümü, çalışma süresi, yük, kullanım ve açık uyarılar. Yanıt vermeyen sunucuda bunlar son yanıtın alındığı ana aittir.

Son deneme başarısız olduysa ya da son yanıt beş dakikadan eskiyse durum **Şu an doğrulanamıyor** olarak görünür. Üç deneme art arda başarısız olunca **Yanıt vermiyor** yazar ve bildirim gider.

## Sunucuları buradan yönetmek

Öteki panelde oluşturduğunuz anahtarın izinleri, buradan ne yapılabileceğini belirler:

| Buradan yapılan | Anahtarın izni |
| --- | --- |
| Paneli güncelleme | **Sunucu**: Yazma |
| Uygulamaları görme; başlatma, durdurma, yeniden başlatma | **Uygulamalar**: Okuma; Yazma |
| Kapsayıcıları görme; başlatma, durdurma, yeniden başlatma | **Docker**: Okuma; Yazma |
| Sistem servislerini görme; başlatma, durdurma, yeniden başlatma | **Servisler**: Okuma; Yazma |
| [Veritabanının yedeğini burada tutma ve devralma](veritabanlari.md#yedek-sunucu-ve-devralma) | **Veritabanları**: Yazma |

Bir anahtarın izinleri sonradan değişmez. Daha önce eklediğiniz bir sunucu için öteki panelde yeni bir anahtar oluşturun ve satır menüsündeki **Düzenle…** penceresine yazın.

Yazma izni olan anahtarlar bu panelde durduğu için buraya giren biri öteki sunucuları da yönetebilir. Yalnız kullanacağınız izinleri verin ve anahtarın **İzinli adresler** alanına bu sunucunun adresini yazın.

**Uygulama ve servisler…** (satır menüsünde) öteki sunucuda o anda nelerin çalıştığını gösterir. Öteki sunucunun sürümü 1.96.0 ya da daha yeni olmalıdır. Başlatıp durdurduklarınız o sunucunun denetim günlüğüne anahtarın adıyla yazılır.

**Panelleri güncelle…** yeni sürüm bekleyen sunucuları sırayla günceller:

1. Önce listedeki ilk sunucu tek başına güncellenir. O sunucudaki işlerin bitmesi beklenir.
2. Yeni sürüm bir dakika izlenir. Panel yanıt veriyorsa, sürüm doğruysa ve yeni bir kritik uyarı açılmadıysa sıradakilere geçilir; kaçının aynı anda güncelleneceğini siz seçersiniz.
3. Bir sunucuda güncelleme başarısız olur, eski sürüme döner, on dakika yanıt alınamaz ya da yeni bir kritik uyarı açılırsa sıradakilere başlanmaz. Aynı anda güncellenenler kendi güncellemesini bitirir.

Bütün sunucular ilkinin geçtiği sürüme geçer; arada daha yeni bir sürüm yayımlanırsa iş durur. İşi iptal etmek yeni sunucuya başlanmasını önler, bir sunucuda başlamış olan güncelleme orada sürer. Bu sunucunun paneli listeye girmez; onu **Ayarlar › Güncellemeler** sekmesinden güncelleyin.

## Listeden çıkarmak

**Listeden çıkar…** izlemeyi bitirir ve kayıtlı anahtarı siler. Burada bir veritabanının yedeği o sunucuya bağlıysa önce yedeği kaldırmanız istenir. Öteki sunucuda hiçbir şey değişmez; anahtarı oradaki **Ayarlar › API** sekmesinden ayrıca iptal edin.
