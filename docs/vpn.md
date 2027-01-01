# WireGuard VPN

Panel, sunucuya WireGuard tüneli kurar ve cihazlarını yönetir. VPN'i **Sunucu › VPN** sekmesinde bulursunuz. Bu sayfa kurulumu, cihazları, bağlantı adresini ve paneli ya da SSH'yi yalnız VPN'e açmayı anlatır.

## Ne yapar

- Sunucuda `wg0` arayüzü açılır. Cihazlar yalnız VPN ağına bu tünelden ulaşır; internet trafikleri kendi bağlantılarından gider (cihaz dosyasındaki `AllowedIPs` yalnız VPN alt ağıdır).
- Tünel UDP üzerinden çalışır. Varsayılan port 51820, varsayılan alt ağ `10.88.0.0/24`.
- İsterseniz siteleri, uygulamaları, paneli, SSH'yi ya da tek bir portu yalnız VPN cihazlarına açarsınız (aşağıda).

## Kurulum

1. **Sunucu › VPN** sekmesinde **WireGuard'ı kur…** düğmesine basın. `wireguard-tools` ve `dnsmasq-base` paketleri kurulur; sunucudaki hiçbir servis yeniden başlatılmaz ve hiçbir port açılmaz.
2. **VPN'i kur…** ile şunları girin:
   - **UDP portu**: 1 ile 65535 arası.
   - **Alt ağ**: özel bir IPv4 ağı, `/16` ile `/29` arası. Sunucunun başka bir ağıyla çakışmamalı. Kurulumdan sonra değişmez.
   - **Bağlantı adresi**: cihazların sunucuya ulaştığı genel IP adresi ya da alan adı.
   - **Özel DNS**: açıksa cihazlar adları sunucunun VPN adresinden sorar (aşağıda).
3. Kurulum sırasında sunucunun anahtar çifti üretilir; özel anahtar `APP_KEY` ile şifreli saklanır. Güvenlik duvarı açıksa VPN portu için bir izin kuralı eklenir.

Bu işlemlerin hepsi denetim günlüğüne yazılır; anahtarlar yazılmaz.

Sunucuda panelin kurmadığı bir `wg0` bağlantısı varsa panel ona dokunmaz ve VPN kurmaz; sekme bunu söyler. Panelin kendi dosyası `# Written by ATC Server` satırıyla başlar. Panelin VPN'ini kullanmak için var olan bağlantıyı başka bir ada taşıyın ya da kaldırın.

## Cihazlar

Telefon ya da bilgisayar bir cihazdır.

- **Cihaz ekle…**: bir ad verin (en çok 40 karakter; harf, rakam, boşluk, nokta, tire, alt çizgi). En çok 250 cihaz eklenir. Cihaza VPN ağında bir adres ve bir anahtar çifti verilir.
- Cihazın özel anahtarı sunucuda **saklanmaz**. Yapılandırma dosyası ve QR kodu yalnız cihaz eklenirken ya da yeni anahtar verilirken, **bir kez** gösterilir. Telefonda WireGuard uygulamasında Tünel ekle › QR kodu tara; bilgisayarda dosyayı indirip uygulamaya tünel olarak ekleyin. Pencereyi kapatınca dosyayı bir daha göremezsiniz.
- **Yeni anahtar ver…**: eski dosya hemen geçersiz olur, yenisi bir kez gösterilir. Kayıp cihaz ya da sızan dosya için kullanın.
- **Devre dışı bırak…** / **Etkinleştir…**: cihaz silinmeden bağlantısı kesilir ya da geri gelir; aynı dosya geçerli kalır.
- **Sil…**: cihazın anahtarı silinir, bir daha bağlanamaz ve erişim kurallarından çıkarılır.
- Tabloda her cihazın durumu, son el sıkışma zamanı ve toplam trafiği görünür. Bir cihaz son el sıkışmadan sonra 180 saniye içinde "Bağlı" sayılır. Son bağlantı ve toplam trafik 5 dakikada bir örneklenip saklanır.

## Bağlantı adresi

WireGuard, doğrudan sunucuya UDP gönderir. Bu yüzden adres şunlardan biri olamaz ve panel kaydetmez:

- **Cloudflare proxy'sine çıkan alan adı** (turuncu bulut açık): Cloudflare UDP trafiğini sunucuya geçirmez. Cihaz hiçbir şey demeden "bağlı değil" kalır. Panel Cloudflare'in yayımladığı aralıklara bakar.
- **Özel (yerel ağ) adres**: internetten ulaşılamaz.
- **Çözülmeyen alan adı**.

Sunucunun genel IP adresini ya da proxy'si kapalı (yalnızca DNS) bir alan adı girin. Panel adresi önerir.

## Port ve adres değişikliği

**VPN ayarları…** ile port, bağlantı adresi ve özel DNS değişir. Port ya da adres değişince cihazlardaki dosyalar eskir: her cihaza yeni anahtar verip dosyasını yeniden yükleyin.

Panel ya da SSH için "Yalnız VPN" kuralı varken **VPN portu değiştirilemez**, çünkü cihazlardaki dosyalar eski portu taşır ve kimse bağlanamaz hâle gelirdi. Önce o kuralları kaldırın. VPN'i tamamen kaldırmak serbesttir; kuralları da kaldırır.

## Özel DNS

Açıkken cihazlar adları sunucunun VPN adresinden sorar. Yalnız VPN'den açılan sitelerin adları sunucuya, diğerleri sunucunun çözücüsüne gider. `ornek.com` yalnız VPN'den açılıyorsa `magaza.ornek.com` bundan etkilenmez; altındaki bütün adlar ancak `*.ornek.com` eklenirse sunucuya gider. Bu adların genel IPv6 kaydı cihazlara verilmez. Herkese açık DNS kaydı olmayan iç adlar da böylece çalışır. Kartta durum "Çalışıyor", "Açık, çalışmıyor" ya da "Kapalı" diye görünür.

## Yalnız VPN'den erişim

**Yalnız VPN'den erişim** tablosunda (ve site ile uygulama ayarlarındaki "VPN erişimi" kartında) bir hedef seçersiniz: site, uygulama, panel, SSH ya da port. Hedefe yalnız seçtiğiniz cihazlar (ya da "Tüm cihazlar") ulaşır.

- Siteler ve uygulamalar için Caddy diğer herkese 403 döndürür; doğrudan port da güvenlik duvarında VPN dışına kapanır.
- SSH'nin portu ile 80 ve 443 **Port** türüyle kapatılamaz: panel bunların yerine **SSH**, **Panel** ya da **Site** türünü seçmenizi ister. O türler, kuralın sizi dışarıda bırakıp bırakmayacağına bakar. Daha önce eklenmiş böyle bir kural da son cihazın silinmesini engeller.
- Bir kapsayıcının yayınladığı port Docker'ın kendi yolundan geçer ve güvenlik duvarını atlar. Panel bu yüzden her Yalnız VPN portunu (site, uygulama, SSH ve port kuralları) Docker tarafında da kapatır; portu sonradan yayınlamaya başlayan kapsayıcı da kapalı kalır.
- Panel yalnız VPN'e açıkken GitHub gibi depo sunucuları da panele ulaşamaz: otomatik dağıtım çağrısı gelmez. Panel dalın son commit'ine saatte bir kendisi bakar ve yenisini dağıtır; beklemek istemezseniz elle dağıtın.
- Panel, kuralların gerçekten etkin olduğunu güvenlik duvarının ve Docker'ın çalışan kurallarından, IPv4 ve IPv6 için ayrı ayrı okur. Paketlerin bu kurallara gerçekten ulaştığına, daha önce gelen bir kuralın portu açıp açmadığına da bakar. Bir port açık kaldıysa ya da kurallar okunamadıysa VPN sekmesi ve **Güvenlik › Bulgular** bunu yazar; izinli bir cihazın giremediği portlar VPN sekmesinde görünür. VPN'i ya da güvenlik duvarını değiştiren bir işlem bitince aynı denetim yapılır ve sorun varsa işlemin sonucunda yazar. Docker tarafındaki kuralı sunucu kendiliğinden yeniden kurar; güvenlik duvarındakiler VPN ayarları yeniden kaydedilince yeniden kurulur.
- Güvenlik duvarında aynı porta herkesi alan bir kuralınız varsa Yalnız VPN kuralı onun üstünde durur ve portu kapatır. Sizin kuralınız silinmez; Yalnız VPN kuralını kaldırınca yeniden geçerli olur.
- Kural kaydedilebilmesi için **güvenlik duvarı açık** olmalı (**Güvenlik › Güvenlik duvarı**). Yalnız VPN'e açık bir port varken panel güvenlik duvarını kapatmaz ve o portları yazar; önce kuralları kaldırın. Duvar panelin dışından kapatılırsa bu portlar herkese açık kalır ve öyle gösterilir. Duvar açıkken kuralları başka bir program silerse panel yarım saat içinde yeniden koyar ve denetim günlüğüne yazar.
- VPN kapalıyken izin listesi kimseyle eşleşmez: hedef herkese kapalı kalır, internete açılmaz.
- Bir uygulamanın kuralı, onu sunan sitenin yolları için de geçerlidir.

### Kendini dışarıda bırakmama

- **Panel** kuralı yalnız bu sayfayı izinli bir cihazdan, VPN üzerinden açmışsanız kaydedilir.
- **SSH** kuralı için sayfayı izinli bir cihazdan VPN üzerinden açmış olmanız ya da izinli bir cihazın şu an bağlı olması gerekir. Sunucunun SSH portları okunamazsa (`sshd -T`) kural kaydedilmez; yanlış port korunmasın diye hiçbir şey değişmez.
- Panel ya da SSH, yalnız VPN'e açıkken **son izinli cihazı** silemez, devre dışı bırakamaz, yeni anahtar veremez ve VPN'i kapatamazsınız. Önce o kuralı kaldırmanız istenir.
- Kimsenin zaten giremediği bir sunucuda bu denetimler bir şeyi reddetmez.

Yine de dışarıda kalırsanız sunucuda `sudo atc recover open-access` komutu panel ve SSH için "Yalnız VPN" kuralını kaldırır; bkz. [Kurulum, Panele yeniden girme](KURULUM.md#12-panele-yeniden-girme).

## Bağlanamayan cihazlar

Bir cihaz hiç bağlanmadıysa panel, VPN portuna ait güvenlik duvarı kuralının paket sayacına bakıp bir satır yazar:

| Sayaç | Anlamı | Ne yapılır |
| --- | --- | --- |
| Hiç paket yok | Paketler sunucuya varmıyor: sağlayıcının güvenlik duvarı (bulut panelindeki güvenlik grubu gibi) portu kapatıyor ya da cihazdaki adres yanlış. | Sağlayıcıda `port/udp`'yi açın; cihazdaki uç nokta adresini denetleyin. |
| Paket var, el sıkışma yok | Paketler geliyor ama anahtarlar uyuşmuyor: cihazdaki yapılandırma eski. | Cihaza yeni anahtar verin, yeni QR kodunu okutun. |

## Yedek ve geri yükleme

VPN, yedeğin **Panel verileri** parçalarından biridir (izleme, görevler, DNS ve kendi şablonlarınızla birlikte). Yedek VPN ayarlarını, cihazları ve erişim kurallarını taşır; cihazların özel anahtarları sunucuda olmadığı için yedekte de yoktur.

Geri yüklerken:

- **Panel ve SSH kuralları alınmaz**: kilitlenme riski yüzünden. Bunları sonra elle ekleyin.
- Bu sunucuda VPN zaten kuruluysa onun adresi ve portu korunur.
- Yedekteki VPN'in sunucu anahtarı bu sunucunun anahtarından farklıysa cihazlar alınmaz.
- Başka bir sunucuya taşıdıktan sonra cihazlardaki sunucu adresini yeni sunucuya göre düzeltmeniz gerekir (Yedekler sayfasındaki geri yükleme sonrası uyarısı bunu hatırlatır).
- Kayıtlar yazıldıktan sonra WireGuard yeni hâli uygulayamazsa kayıtlar eski hâline döner.

Ayrıntı: [Yedekleme ve geri yükleme](yedekleme.md).
