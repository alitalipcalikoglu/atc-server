# Posta

**Posta** sayfası bu sunucuya isteğe bağlı bir posta sunucusu kurar: kendi alan adınızla posta kutuları, gönderme, alma, telefon ve bilgisayardan okuma (IMAP). Altında [docker-mailserver](https://github.com/docker-mailserver/docker-mailserver) çalışır. Kurulmayan sunucuda posta için hiçbir kapsayıcı çalışmaz ve hiçbir port açılmaz.

## Kurmadan önce

- **Sabit IP adresi** ve bir **alan adı** gerekir.
- **Docker** kurulu olmalıdır; yoksa sayfa kurmayı önerir.
- Boşta yaklaşık **160 MB bellek**, imaj için **1 GB disk** kullanır.
- **25, 465, 587 ve 993** numaralı portlar boş olmalı ve sunucu sağlayıcınızın güvenlik duvarında açılmalıdır. Sunucunun kendi posta programı (çoğunlukla Postfix) bu portları tutuyorsa sayfa onu kapatmayı önerir; **… programını kapat…** düğmesi programı durdurur ve açılışta başlamasını engeller, silmez. Portu başka bir program tutuyorsa panel söyler, onu siz durdurursunuz.
- Birçok sağlayıcı giden 25 numaralı portu kapalı tutar; doğrudan göndermek için açtırmanız gerekir.

## Kurulum

1. `mail.alanadiniz.com` gibi bir adı bu sunucunun IP adresine yönlendirin. Bu ad bir sitede kullanılamaz.
2. **Posta sunucusu kur…** düğmesine basın; sunucunun posta adını, ilk posta adresini ve parolasını (iki kez) girin. Parola saklanmaz, yalnız özeti tutulur.
3. Panel sertifikayı alır, imajı indirir ve sunucuyu başlatır.

Sertifika hemen alınamazsa sunucu **geçici, kendinden imzalı** bir sertifikayla açılır ve sayfa bunu yazar. Panel saatte bir bakar; gerçek sertifika gelince yeniden başlatmadan devreye girer.

Panele yüklediğiniz bir sertifika bu adı kapsıyorsa ancak herkesin tanıdığı bir kurumdan geliyorsa kullanılır. Cloudflare Origin ya da şirket içi bir kurumun sertifikasını posta programları kabul etmez; panel bu ad için ayrıca bir sertifika alır.

## Kutular

Kutu; adres, parola ve isteğe bağlı boyut sınırından oluşur. Liste, her kutunun ne kadar dolu olduğunu gösterir. Dolan kutuya yeni posta girmez. Son kutu silinemez, çünkü posta sunucusu en az bir kutuyla çalışır.

**Kutu silmek** içindeki postaları da siler. Postalar o anda silinemezse panel saatte bir yeniden dener; silinene kadar aynı adresle yeni kutu açılamaz, böylece yeni kutu eskisinin postalarıyla açılmaz.

### Telefon ve bilgisayardan bağlanma

Kutunun menüsündeki **Bağlantı bilgileri…** bunları gösterir. Posta uygulamasında IMAP hesabı ekleyin:

| Alan | Değer |
| --- | --- |
| Kullanıcı adı | tam posta adresi |
| Gelen sunucu (IMAP) | sunucunun posta adı, port 993, SSL/TLS |
| Giden sunucu (SMTP) | sunucunun posta adı, port 465, SSL/TLS (ya da 587, STARTTLS) |

## Takma adlar

Takma ad, kutusu olmayan bir adrestir. Gelen posta en çok 20 adrese iletilir; bunlar başka bir sağlayıcıda da olabilir. Hedef kutunun sahibi takma addan posta gönderebilir.

`postmaster@`, `abuse@` ve `mailreports@` adresleri her alan adında bulunmalıdır. Siz bir kutu ya da takma ad açmadıkça bu adreslerin postası alan adının ilk kutusuna gider.

## Alan adları

Sunucunun posta aldığı alan adlarıdır. Eklenen her alan adı için bir imza anahtarı (DKIM, RSA 2048) üretilir; özel anahtar panelde şifreli durur. Kutusu ya da takma adı olan alan adı silinmez.

Değişiklikler birkaç saniyede, sunucu yeniden başlamadan uygulanır. Tek istisna, eklenen ilk alan adını silmektir: sunucunun uyarıları ona gittiği için posta sunucusu yeniden başlar.

## DNS

**DNS** sekmesi her alan adı için gereken kayıtları, şu anki durumlarını ve değerlerini gösterir. Alan adınız panele bağlı DNS hesabındaysa **Kayıtları DNS'e yaz…** önce yapılacak değişiklikleri listeler, onaylayınca yazar. Biri reddedilirse yazılanlar geri alınır. Değişiklikler yazılmadan önce kaydedilir: sağlayıcı yarıda yanıt vermez olursa ya da panel kapanırsa eski kayıtlar bir saat içinde kendiliğinden geri konur, konamazsa panel adlarını söyler ve her saat yeniden dener. Bu arada başka birinin değiştirdiği kayda dokunulmaz; o da bildirilir. Başka bir sağlayıcıdaysa değerleri kopyalayıp elle eklersiniz.

| Kayıt | Ne işe yarar |
| --- | --- |
| Sunucu adresi (A) | Posta adı bu sunucuyu gösterir. Cloudflare vekili (turuncu bulut) kapalı olmalıdır. IPv6 kaydı istenmez, çünkü posta sunucusu yalnız IPv4 dinler. |
| MX | Gelen postanın teslim edileceği sunucu. |
| SPF | Bu alan adından kimin gönderebileceği. Var olan izinler korunur; birden çok SPF kaydı tek kayıtta birleştirilir. |
| DKIM | Gönderilen postanın imzasını doğrulayan açık anahtar. |
| DMARC | Adınıza gönderilen sahte postaya ne yapılacağı. Var olan kuralınıza dokunulmaz. SPF kaydınızda başka göndericiler varsa kural önce yalnız izler (`p=none`), yoksa sahte posta istenmeyenlere gider (`p=quarantine`). |
| MTA-STS | Size gelen postanın yalnız şifreli taşınması. Kural sayfasını panel yayımlar; gerçek sertifika gelene kadar deneme kipindedir. |
| TLS-RPT | Şifreli teslim başarısız olursa gelen raporlar. |
| Otomatik ayar | Thunderbird gibi uygulamalar bağlantı bilgilerini kendisi bulur. |

Raporlar `mailreports@` adresine, yani alan adının ilk kutusuna gelir. Alan adının postası başka bir sağlayıcıdaysa, MX kaydı değişince yeni posta bu sunucuya gelir; eski postalar taşınmaz.

## Gönderim

**Gönderim** sekmesi giden postanın yolunu belirler:

- **Doğrudan**: posta alıcının sunucusuna gider. Sağlayıcınızın giden 25 numaralı portu açmış olması gerekir.
- **Aktarma hizmeti**: bütün alan adlarının postası bir SMTP hizmetinden (Brevo, Amazon SES, Mailgun ve benzeri) geçer. 587, 2525 ya da 25 numaralı portla ve STARTTLS ile bağlanır; 465 desteklenmez. Parola panelde şifreli durur ve yalnız sertifikası o adrese ait olan sunucuya gönderilir. Hizmetin istediği DNS kayıtlarını da ekleyin.

**Deneme postası** seçtiğiniz kutudan gönderir ve karşı sunucunun yanıtını gösterir. Karşı sunucu postayı almazsa panel yanıtını okur; ne olduğunu, nedenini ve yapılacakları adım adım yazar. Örneğin Microsoft sunucunuzun adresini engelliyorsa başvuru formunun bağlantısı ve sunucuyu kiraladığınız şirkete gönderilecek metin hazır gelir. **Bekleyen postalar** kartında da her alıcının altında aynı açıklama vardır; karşı sunucunun kendi yanıtı **Ne yapmalıyım?** altında durur.

**Bekleyen postalar** henüz teslim edilemeyenleri ve nedenlerini gösterir. Sunucu beş gün boyunca kendisi yeniden dener; hepsini hemen denetebilir ya da silebilirsiniz.

Bu sunucudaki bir uygulama posta gönderecekse, kutunun **Bağlantı bilgileri…** penceresinde kopyalanacak ortam değişkenleri vardır.

## Teslim puanı

**Teslim puanı** sekmesi, postanızın karşı tarafta kabul görmesi için gereken ayarları 100 üzerinden puanlar: sunucu adının adresi, ters DNS (PTR), giden 25 numaralı port, sertifika, kara listeler, MX, SPF, DKIM, DMARC ve şifreleme kuralı. Her eksik **Yapılacaklar** kartında bir iştir: kaç puan kazandırdığı, nedeni, nerede yapılacağı, adımları ve kopyalanacak değerler yazar; en çok puan kazandıran iş en üsttedir. Panel her gece yeniden ölçer; **Şimdi denetle** ile hemen ölçebilirsiniz.

- Ters DNS'i yalnız sunucuyu kiraladığınız yer değiştirebilir; panel yazılacak değeri ve o şirkete gönderilecek destek talebinin metnini gösterir.
- Spamhaus, herkese açık DNS sunucularından gelen soruları yanıtlamaz. O durumda panel bunu "listede" saymaz, kendiniz bakmanız için bağlantı verir.
- Aktarma hizmeti kullanıyorsanız ters DNS, 25 numaralı port ve kara listeler hizmetin sorumluluğundadır ve tam puan alır.
- 100 puan teknik ayarların tam olduğunu gösterir; IP adresinizin geçmişi, alan adınızın yaşı ve yazdıklarınız da sonucu etkiler.

**Alıcıların raporları** kartı, Gmail gibi alıcıların gönderdiği DMARC raporlarının son 30 gününü özetler: kaç posta doğrulandı, doğrulanmayanlar hangi adresten çıktı. Raporlar `mailreports@` adresine gelir. Bu adresi başka bir sağlayıcıya yönlendirirseniz özet boş kalır. 1.68.4 öncesinde okunan raporlar içeriğiyle tanınır. Postası artık kutuda olmayanlar da 30 gün boyunca özette sayılır. 1.68.4 ya da 1.68.5 çalıştırdıysanız ve kutu ondan önce yedekten geri yüklendiyse o döneme ait tek tük rapor özette eksik kalabilir.

## Sunucu

Posta sunucusunun durumu, sertifikası, web posta, engellenen adresler ile kapatma ve kaldırma bu sekmededir.

### Web posta

**Sunucu** sekmesindeki **Web posta** kartı, kutuları tarayıcıdan açan Roundcube'u kurar. Panel posta sunucusunun adını ve bir adres (`webmail.alanadiniz`) önerir; adresi HTTPS ile açın, çünkü parolanız oradan geçer. Kutunun tam adresi ve parolasıyla girilir.

Kartın anahtarı web postayı kapatır ve açar; kutular ve posta programları etkilenmez. Güncelleme ve kaldırma, **Uygulama mağazası › Kurulu** sekmesindedir. Web posta, posta sunucusuna aynı sunucunun içinden bağlanır; bağlantı dışarı çıkmaz.

### Kapatma ve kaldırma

- **Kapatmak** kapsayıcıyı kaldırır ve portları kapatır. Kutular ve postalar durur. Gönderen sunucular postayı birkaç gün yeniden dener.
- **Kaldırmak** ayarları da siler. Kutuları ve postaları saklayabilir ya da birlikte silebilirsiniz; saklananlar yeniden kurunca geri gelir. Pencere, bu sunucuyu gösteren DNS kayıtlarını (adres, MX, SPF, DKIM, DMARC, şifreleme kuralı ve raporu, otomatik ayar) listeler ve onayınızla DNS sağlayıcısından siler. Başka bir sağlayıcıyı gösteren kayıtlara, SPF'teki diğer göndericilere ve bir sitenizin kullandığı adlara dokunulmaz. DMARC ve şifreleme raporu başka adreslere de gidiyorsa ya da kuralı panelin yazdığı kesin değilse yalnız bu sunucunun rapor adresi çıkarılır, kural kalır. 1.88.0'dan önce yazılan kuralların sahibi bilinmediğinden onlar da kalır. Sağlayıcı bir kaydı silmeyi reddederse ya da posta sunucusu kaldırılamazsa silinen kayıtlar geri yazılır; bu sırada panel kapanırsa ya da alan adına erişilemezse panel saatte bir yeniden dener. Kaydı o arada siz ya da başka biri değiştirdiyse sizinki kalır ve panel hangi kayıt olduğunu bildirir. Panelin erişemediği bir alan adındaki kayıtları elle silmeniz için gösterir.

Posta sunucusunun yığını (`atc-mail`) Docker sayfasında görünür, ama yalnız Posta sayfasından değiştirilir.

### Güvenlik

- Bir saat içinde on kez yanlış parola deneyen IP adresi bir saat engellenir; yineledikçe süre ikiye katlanır, en çok bir hafta olur. Engellenenler **Sunucu** sekmesindeki **Engellenen adresler** kartındadır; oradan kaldırabilirsiniz. Eski parolası kalmış bir telefon da böyle engellenebilir. Özel ağ adresleri engellenmez, çünkü web posta ve sunucudaki uygulamalar oradan bağlanır.
- Oturum açmadan kimse posta gönderemez; hiçbir ağ güvenilir sayılmaz.
- Bir hesap yalnız kendi adresinden gönderebilir.
- Sertifikanın özel anahtarı panele hiç gelmez; root ajan Caddy'den posta klasörüne kopyalar.

## Bildirimler

Panel on dakikada bir bakar ve şunları bildirir:

- Posta sunucusu açık olması gerekirken çalışmıyor ya da çalıştığı hâlde sağlık kontrolünden geçmiyor (art arda iki bakışta). "Yeniden çalışıyor" bildirimi ancak sağlık kontrolü geçince gelir.
- Sertifikanın bitmesine 7 günden az kaldı.
- Şifreleme politikası (MTA-STS) değişti. Politika sertifikayla birlikte değişir; alan adı bağlı DNS hesabındaysa panel DNS'teki numarayı da yeniler. Yenileyemezse bildirim kritiktir ve kayda yazacağınız değeri söyler: gönderen sunucular numara değişmeden yeni politikayı okumaz.
- Boyut sınırı olan bir kutu %90 doldu.
- Bir kutu son bir saatte 200 ya da daha çok alıcıya posta gönderdi. Bunu siz yapmadıysanız parolası çalınmış olabilir: parolayı değiştirin, **Gönderim** sekmesinden bekleyen postaları silin.
- En az üç posta dört saatten uzun süredir gönderilemiyor. Nedenleri **Gönderim** sekmesindeki kuyrukta yazar.

## Yedek ve geri yükleme

Gece yedeği kutuları, postaları ve ayarları kapsar. Bunun için planda Docker verilerinin yedeklenmesi açık olmalıdır (kurulumda açıktır). Geri yüklemek için **Yedekler › Anlık görüntüler** sekmesinde bir dosya yedeğini açın:

- **Docker › atc-mail**: posta sunucusunun tamamını (postalar, kutular, parolalar, imza anahtarları) o günkü hâline döndürür. Yedekten sonra gelen postalar ve yedekten sonra açılan kutu, takma ad ve alan adları gider.
- **Panel verileri › Posta kutuları**: yedekteki alan adlarını, kutuları, takma adları ve gönderim hizmetini bugünkülere ekler; aynı adrestekinin yerine yedekteki geçer. Yedekte olmayan kayıtlara ve bugünkü postalara dokunulmaz: yedekte gönderim hizmeti yoksa bugünkü kalır. Yanlışlıkla sildiğiniz bir kutunun adresi ve parolası böyle döner, içindeki postalar dönmez.

Bu sunucuda aynı alan adı duruyorsa bugünkü imza anahtarı korunur, çünkü DNS kaydınız onu gösterir. Başka bir sunucuya geri yüklüyorsanız sunucu adresi (A) kaydını yeni IP adresine çevirin.

- Geri yükleme sürerken posta sunucusunda başka değişiklik yapılamaz, DNS kayıtları yazılamaz ve kuyruğa dokunulamaz; panel bunu söyler. Süren bir kutu silme, DNS yazma ya da sertifika işi varsa önce onun bitmesi beklenir.
- Geri yükleme, posta sunucusu bu sunucunun dosyalarıyla açılıp sağlık denetiminden geçince biter. Açılamazsa her şey önceki durumuna döndürülür.
- Yedek başka bir sunucuya da geri yüklenebilir. İmza anahtarları ve gönderim servisinin parolası yeni panelin anahtarıyla yeniden şifrelenir.
