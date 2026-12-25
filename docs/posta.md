# Posta sunucusu

**Posta** sayfası bu sunucuya isteğe bağlı bir posta sunucusu kurar: kendi alan adınızla posta kutuları, gönderme, alma, telefon ve bilgisayardan okuma (IMAP). Altında [docker-mailserver](https://github.com/docker-mailserver/docker-mailserver) çalışır. Kurulmayan sunucuda posta için hiçbir kapsayıcı çalışmaz ve hiçbir port açılmaz.

## Kurmadan önce

- **Sabit IP adresi** ve bir **alan adı** gerekir.
- **Docker** kurulu olmalıdır; yoksa sayfa kurmayı önerir.
- Boşta yaklaşık **160 MB bellek**, imaj için **1 GB disk** kullanır.
- **25, 465, 587 ve 993** numaralı portlar boş olmalı ve sunucu sağlayıcınızın güvenlik duvarında açılmalıdır. Panel, portu başka bir program kullanıyorsa söyler.
- Birçok sağlayıcı giden 25 numaralı portu kapalı tutar; doğrudan göndermek için açtırmanız gerekir.

## Kurulum

1. `mail.alanadiniz.com` gibi bir adı bu sunucunun IP adresine yönlendirin. Bu ad bir sitede kullanılamaz.
2. **Posta sunucusu kur…** düğmesine basın; sunucunun posta adını, ilk posta adresini ve parolasını girin. Parola saklanmaz, yalnız özeti tutulur.
3. Panel sertifikayı alır, imajı indirir ve sunucuyu başlatır.

Sertifika hemen alınamazsa sunucu **geçici, kendinden imzalı** bir sertifikayla açılır ve sayfa bunu yazar. Panel saatte bir bakar; gerçek sertifika gelince yeniden başlatmadan devreye girer.

## Alan adları, kutular, takma adlar

- **Alan adları**: sunucunun posta aldığı alan adları. Eklenen her alan adı için bir imza anahtarı (DKIM, RSA 2048) üretilir; özel anahtar panelde şifreli durur. Kutusu ya da takma adı olan alan adı silinmez.
- **Kutular**: adres, parola ve isteğe bağlı boyut sınırı. Dolan kutuya yeni posta girmez. Kutu silinince içindeki postalar da diskten silinir. Son kutu silinemez, çünkü posta sunucusu en az bir kutuyla çalışır.
- **Takma adlar**: kutusu olmayan adresler. Gelen posta en çok 20 adrese iletilir; bunlar başka bir sağlayıcıda da olabilir. Hedef kutunun sahibi takma addan posta gönderebilir.
- `postmaster@` ve `abuse@` adresleri her alan adında bulunmalıdır. Siz bir kutu ya da takma ad açmadıkça bu adreslerin postası alan adının ilk kutusuna gider.

Değişiklikler birkaç saniyede, sunucu yeniden başlamadan uygulanır. Tek istisna, eklenen ilk alan adını silmektir: sunucunun uyarıları ona gittiği için posta sunucusu yeniden başlar.

## Telefon ve bilgisayardan bağlanma

Kutunun menüsündeki **Bağlantı bilgileri…** bunları gösterir. Posta uygulamasında IMAP hesabı ekleyin:

| Alan | Değer |
| --- | --- |
| Kullanıcı adı | tam posta adresi |
| Gelen sunucu (IMAP) | sunucunun posta adı, port 993, SSL/TLS |
| Giden sunucu (SMTP) | sunucunun posta adı, port 465, SSL/TLS (ya da 587, STARTTLS) |

## Açma, kapatma, kaldırma

- **Kapatmak** kapsayıcıyı kaldırır ve portları kapatır. Kutular ve postalar durur. Gönderen sunucular postayı birkaç gün yeniden dener.
- **Kaldırmak** ayarları da siler. Kutuları ve postaları saklayabilir ya da birlikte silebilirsiniz; saklananlar yeniden kurunca geri gelir.

Posta sunucusunun yığını (`atc-mail`) Docker sayfasında görünür, ama yalnız Posta sayfasından değiştirilir.

## Güvenlik

- Oturum açmadan kimse posta gönderemez; hiçbir ağ güvenilir sayılmaz.
- Bir hesap yalnız kendi adresinden gönderebilir.
- Sertifikanın özel anahtarı panele hiç gelmez; root ajan Caddy'den posta klasörüne kopyalar.
