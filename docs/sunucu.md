# Sunucu sayfası

## Diskler

**Sunucu › Diskler** yerel disklerin doluluğunu, uygulamaların disk sınırlarını ve uzak diskleri gösterir.

### Uzak disk eklemek

SMB (Windows, NAS), NFS, SFTP, S3 uyumlu depolama ve WebDAV bağlanabilir. Disk `/mnt/<ad>` klasöründe görünür; ad sonradan değişmez.

1. **Uzak disk ekle** penceresinde türü seçip adresi ve giriş bilgilerini yazın. Gereken paketler ilk kullanımda kurulur.
2. Panel kaydetmeden önce bağlantıyı dener; kurulamazsa hiçbir şey değişmez.
3. Bu klasörü kullanan kapsayıcıları disk bağlandıktan sonra yeniden başlatın.

Bilmeniz gerekenler:

- **Veritabanı ve uygulama verisi için kullanmayın.** Ağ kesildiğinde veri bozulabilir. Yedek deposu ve arşiv için uygundur.
- **SFTP, S3 ve WebDAV'a yazılan dosya önce bu sunucuya iner**, sonra yüklenir. Büyük kopyalarda sunucunun diskinde de yer gerekir. Yükleme hızı diskin ayarlarından sınırlanabilir.
- **Kaldırmak** yalnız bağlantıyı ve kayıtlı giriş bilgilerini siler; uzaktaki dosyalar durur.
- Diski yedek deposu yapmak için: **Yedekler › Depolar**. Ayrıntılar: [Uzak diskteki depo](yedekleme.md#uzak-diskteki-depo).

### Uygulamaların disk sınırı

Sınır, uygulamanın kullanıcısına verilen disk kotasıdır; sınıra ulaşan uygulama yazamaz, ötekiler etkilenmez. İlk açılışta `/etc/fstab` dosyasına kota seçeneği eklenir. Docker kapsayıcıları bu sınırın dışındadır.

## Servisler, süreçler ve günlük

**Servisler** systemd servislerini, **Günlük** sistem günlüğünü gösterir. Panelin çalışması için gereken servisler buradan durdurulamaz.

## Ayarlar

| Ayar | Not |
| --- | --- |
| Ana makine adı | Yedekler eski adla da tanınır; ad panelden değişince eski ad kaydedilir. |
| Saat dilimi | Yedeklerin ve görevlerin saatleri yeni dilime göre çalışır. |
| DNS sunucuları | Yanlış bir adres sunucunun dışarıya ulaşmasını keser: kaydetmeden önce kontrol edin. |
| Takas alanı | Belleği az sunucularda güncelleme ve derleme için gerekir. |
| Bellek bitince koruma | Açık gelir. Boş bellek sunucunun belleğinin %4'üne inince (en az 48 MB, en çok 400 MB; boş takas alanı da sayılır) son bir dakikada en çok büyüyen kapsayıcı ya da uygulama sonlandırılır. Docker ya da pm2 onu yeniden başlatır; aynı kapsayıcı 10 dakikada üçüncü kez sonlandırılırsa durdurulur; durduğu denetlenir, durdurulamadıysa bildirim bunu söyler. Panelin yönettiği veritabanlarına yalnızca başka bir şey kalmadığında dokunulur. Her sonlandırma bildirilir. |
| Otomatik güvenlik güncellemeleri | İşletim sisteminin kendi düzeneğini açar; panelin güncellemesinden ayrıdır. |
| Yeniden başlatma, kapatma | Kapatılan sunucuyu panel açamaz; sağlayıcınızın paneli gerekir. |

### Bellek neden biter, ne yapmalı

Takas alanı olmayan bir sunucuda bellek bitince Linux çoğu zaman hiçbir süreci sonlandırmaz; çalışan programları diskten tekrar tekrar okur ve sunucu dakikalarca yanıt vermez. Deneme sunucusunda (8 GB) bir PDF uygulaması 1,5 saniyede 1,5 GB büyüyünce böyle oldu. Koruma açıkken aynı istek 1,3 saniyede kesildi ve panel bütün bu sırada yanıt verdi.

Bildirim geldiyse uygulamaya bellek sınırı koyun, sunucuya takas alanı ya da bellek ekleyin. Koruma bir güvenlik ağıdır: sonlandırılan uygulamanın o anda yaptığı iş yarıda kalır.

## DNS sağlayıcısı ve joker sertifika

**Ayarlar › DNS** sekmesine bir Cloudflare API token'ı eklenince panel, sitelerin DNS kayıtlarını kendisi açar ve `*.ornek.com` gibi joker sertifikaları alır.

1. Cloudflare'de **My Profile › API Tokens › Create Token** ile şu izinleri verin: **Zone › Zone › Read** ve **Zone › DNS › Edit**; yalnız gereken bölgeleri seçin. Sitelerin Cloudflare önbelleğini panelden temizlemek isterseniz **Zone › Cache Purge › Purge** iznini de ekleyin.
2. Token'ı panele yapıştırın. Panel her bölgenin kayıtlarına erişimi dener ve yalnız erişebildiklerini kullanır.

Token kaldırılırsa var olan kayıtlar ve sertifikalar durur, ama joker sertifikalar yenilenemez. Sertifikaların ayrıntıları: [Siteler ve sertifikalar](siteler.md#sertifikalar).
