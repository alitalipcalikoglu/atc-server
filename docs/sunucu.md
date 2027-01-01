# Sunucu

**Sunucu** sayfası makinenin kendisini gösterir ve yönetir. Bölümler sayfadaki sekmelerin sırasındadır.

## Genel bakış

İşlemci, bellek, disk ve ağ kullanımı canlı akar. Altındaki grafikler son 1 saati, 24 saati, 7 günü ya da 30 günü gösterir; ölçümler 30 günden uzun saklanıyorsa 90 gün ve 1 yıl da seçilir (**Ayarlar › Bakım**).

Panelin açılış sayfasındaki **Barındırılanlar** kartı uygulamalarınızın, izlenen adreslerin ve son yedeğin durumunu özetler; her satır kendi sayfasına götürür.

**ATC Server yükü** kartı panelin ve ajanın bu sunucuda ne kadar kaynak kullandığını yazar; barındırdığınız uygulamalar bu sayıya girmez.

## Diskler

**Sunucu › Diskler** yerel disklerin doluluğunu, uygulamaların disk sınırlarını ve uzak diskleri gösterir.

### Uzak disk eklemek

SMB (Windows, NAS), NFS, SFTP, S3 uyumlu depolama ve WebDAV bağlanabilir. Disk `/mnt/<ad>` klasöründe görünür; ad sonradan değişmez.

1. **Uzak disk ekle** penceresinde türü seçip adresi ve giriş bilgilerini yazın. Gereken paketler ilk kullanımda kurulur.
2. Panel kaydetmeden önce bağlantıyı dener; kurulamazsa hiçbir şey değişmez.
3. Panelden kurulan yığınlar, mağaza uygulamaları ve kapsayıcılar bu klasörü kullanamaz. Terminalden açtığınız bir kapsayıcı kullanıyorsa onu disk bağlandıktan sonra yeniden başlatın.

Bilmeniz gerekenler:

- **Veritabanı ve uygulama verisi için kullanmayın.** Ağ kesildiğinde veri bozulabilir. Yedek deposu ve arşiv için uygundur.
- **SFTP'de sunucunun kimliği sorulur.** İlk eklemede panel karşıdaki sunucunun parmak izini ve onu o sunucuda görmek için çalıştıracağınız komutu gösterir. Aynıysa yeniden gönderin; farklıysa eklemeyin, arada başka bir sunucu olabilir. Parmak izi sonradan değişirse disk bağlanmaz.
- **SFTP, S3 ve WebDAV'a yazılan dosya önce bu sunucuya iner**, sonra yüklenir. Büyük kopyalarda sunucunun diskinde de yer gerekir. Yükleme hızı diskin ayarlarından sınırlanabilir.
- **WebDAV ve S3 adresine** kullanıcı adı, parola ya da `?` ile başlayan bir ek yazılmaz: adres salt okunur hesaplara da görünür. Bunların kendi alanları vardır. Önceden böyle eklenmiş disk çalışmayı sürdürür, adresi gizli kısmı olmadan gösterilir. SMB, NFS ve SFTP sunucusu için IPv4 adresi ya da alan adı yazılır; IPv6 adresi yalnız S3 ve WebDAV adresinde köşeli ayraçla geçerlidir.
- **Kaldırmak** yalnız bağlantıyı ve kayıtlı giriş bilgilerini siler; uzaktaki dosyalar durur.
- Diski yedek deposu yapmak için: **Yedekler › Depolar**. Ayrıntılar: [Uzak diskteki depo](yedekleme.md#uzak-diskteki-depo).

### Uygulamaların disk sınırı

Sınır, uygulamanın kullanıcısına verilen disk kotasıdır; sınıra ulaşan uygulama yazamaz, ötekiler etkilenmez. İlk açılışta `/etc/fstab` dosyasına kota seçeneği eklenir. Docker kapsayıcıları bu sınırın dışındadır.

### Diskte yer azaldığında

Boş yer, diskin %5'inin (en az 512 MB, en çok 3 GB) altındaysa o diske yedek alınmaz; süren bir yedek bu payın yarısına gelince durdurulur. Eski yedekler, geri yükleme klasörleri ve dökümler bu durumda da silinebilir. Yarıda kalan bir yedeğin yazdıkları, ilk temizlikte silinir.

Aynı kural yüklemeler, dağıtımlar, imaj indirmeleri, başka diske kopyalama ve taşımalar ile panel güncellemesi için de geçerlidir. Boyutu baştan bilinen işlerin (yükleme, kopyalama, güncelleme) yeri başlarken ayrılır; boyutu bilinmeyenler (yedek, derleme, imaj indirme) çalışırken izlenir. Bu bir kota değildir: panelin dışındaki programlar diski yine doldurabilir, çok hızlı yazan bir iş de durana kadar payın bir bölümünü kullanabilir.

Koruma baytların yanında **dosya düğümlerine (inode)** de bakar: düğümleri bitmek üzere olan disk, boş alanı olsa da dolu sayılır, çünkü yeni dosya oluşturulamaz. Sunucu › Diskler tablosu düğüm doluluğunu gösterir; disk uyarısı hangisi daha doluysa onu bildirir.

Panelin uzak disklerine (SFTP, S3, WebDAV) yazılan dosyalar yüklenene kadar sunucunun kendi diskinde bekler (`/var/cache/atc-server/disks`). Bu yüzden uzak diske yapılan yükleme, kopya, arşivleme ve arşiv açmada sunucunun diski de izlenir; kopya, bağlantı yavaşsa yüklemeleri bekleyerek ilerler.

Yedek deposunun bulunduğu diskte temizliğin nasıl davrandığı: [Depo diski dolduğunda](yedekleme.md#depo-diski-dolduğunda).

## Zamanlanmış görevler

**Sunucu › Zamanlanmış görevler** belirli zamanlarda komut çalıştırır. Görevler systemd zamanlayıcısıdır: panel kapalıyken de çalışırlar.

- **Komut** `bash` ile çalışır, birden çok satır olabilir. Çıktının sonu geçmişte saklanır.
- **Uygulama seçilirse** görev o uygulamanın kullanıcısıyla, klasöründe ve ortam değişkenleriyle çalışır; uygulama silinince görev de silinir.
- **Kullanıcı**: mümkünse root yerine işe yetecek bir kullanıcı seçin.
- **Zaman** beş alanla yazılır (dakika, saat, gün, ay, haftanın günü) ve sunucunun saatine göredir. `30 2 * * 1-5` hafta içi 02.30 demektir.
- **Süre sınırını** aşan çalışma durdurulur ve başarısız sayılır.
- **Kaçan çalışma**: sunucu o saatte kapalıysa, ilgili seçenek açıkken görev sunucu açılınca bir kez çalışır.
- **Başarısızlık** bildirim gönderir; geçmişte çıkış kodu ve çıktı görünür.

### Elle yazılmış crontab satırları

Sayfa, sunucudaki crontab dosyalarında bulduğu satırları da gösterir. **Panele taşı** aynı zamanlamayla bir görev oluşturur ve eski satırı yorum satırına çevirir; komut iki kez çalışmaz.

### Görev çalışmıyorsa

1. Görevin menüsünden **Şimdi çalıştır…** ile deneyin ve çıktısına bakın.
2. Çıkış kodu 127 "komut bulunamadı" demektir: görev, oturum açtığınızdaki `PATH`'i kullanmaz. Komutun tam yolunu yazın.
3. Çıkış kodu 126 ya da "Permission denied": seçilen kullanıcının dosyaya izni yoktur.

### Uygulama görevleri

- Bir uygulamanın görevi, uygulamanın çalıştığı sürüm klasöründe, uygulamanın Node sürümü, `node_modules/.bin` yolu, portu, `NODE_ENV` değeri ve ortam değişkenleriyle çalışır. Değişkenler ya da ayarlar kaydedildiğinde görevler de güncellenir.
- Çalışan görev listede “Çalışıyor” rozetiyle görünür; satır menüsündeki “Çalışmayı durdur…” onu sonlandırır. Silinen görevin süren çalışması da durdurulur.
- Her görevin bellek tavanı belleğin yarısıdır (en az 512 MB). Bellek dolduğunda görev, yedekten ve panelden önce sonlandırılır.
- Bir görev yazılamazsa (klasörü yok, zamanı geçersiz) yalnızca o görev “Yazılamadı” olarak işaretlenir; ötekiler çalışmayı sürdürür.
- Zamanı geldiği hâlde çalışmayan ya da kaydı yazılamayan görev “görev başarısız” bildirimiyle söylenir.

## VPN

WireGuard tünelinin kurulduğu, cihazların eklendiği ve sitelerin, uygulamaların, panelin ya da SSH'nin yalnız VPN'e açıldığı sekmedir. Ayrı bir belgesi var: [WireGuard VPN](vpn.md).

## Servisler

Üç bölümü vardır:

- **Servisler**: systemd servisleri başlatılır, durdurulur, yeniden başlatılır ve açılışta başlayıp başlamayacağı seçilir. Panelin çalışması için gereken servisler (`atc-panel`, `atc-agent` ve benzerleri) buradan durdurulamaz.
- **Süreçler**: en çok kaynak kullanan süreçler. Liste kendiliğinden yenilenmez. Bir süreç önce kendisi kapanması istenerek (`TERM`), yanıt vermezse zorla (`KILL`) sonlandırılır; zorla sonlandırılan sürecin kaydetmediği veri kaybolur.
- **Paket güncellemeleri**: işletim sisteminin bekleyen paketleri. **Panelin kendi güncellemesi burada değildir**; o **Ayarlar › Güncellemeler** sekmesindedir ([Ayarlar](ayarlar.md#güncellemeler)). Yükseltme bazı servisleri yeniden başlatabilir; sunucunun yeniden başlatılması gerekiyorsa sayfa bunu yazar.

## Günlük

Sistem günlüğünü (journald) gösterir. Servis adı (`ssh.service`), önem derecesi ve "son açılıştan beri" ile süzülür. Süzgeçler sayfanın adresinde durur; bağlantıyı kopyalayan aynı görünümü açar. Günlüğü temizlemek bütün servislerin kayıtlarını siler, tek bir servis için yapılamaz. Ne kadar saklanacağı **Ayarlar › Bakım** sekmesindedir.

Uygulamaların ve kapsayıcıların kendi günlükleri burada değil, kendi sayfalarındadır.

## Ayarlar

Sunucunun ayarları üç bölümdedir: **Genel**, **Güncellemeler** ve **Bellek ve güç**. Panelin ayarları ayrıdır: [Ayarlar](ayarlar.md).

| Ayar | Not |
| --- | --- |
| Ana makine adı | Yedekler eski adla da tanınır; ad panelden değişince eski ad kaydedilir. |
| Saat dilimi | Yedeklerin ve görevlerin saatleri yeni dilime göre çalışır. |
| DNS sunucuları | Yanlış bir adres sunucunun dışarıya ulaşmasını keser: kaydetmeden önce kontrol edin. |
| Takas alanı | Belleği az sunucularda güncelleme ve derleme için gerekir. |
| Bellek bitince koruma | Açık gelir. Boş bellek sunucunun belleğinin %4'üne inince (en az 48 MB, en çok 400 MB; boş takas alanı da sayılır) son bir dakikada en çok büyüyen kapsayıcı ya da uygulama sonlandırılır. Docker ya da pm2 onu yeniden başlatır; büyüyüp duran aynı kapsayıcı 10 dakikada üçüncü kez sonlandırılırsa durdurulur; durduğu denetlenir, durdurulamadıysa bildirim bunu söyler. Veritabanlarına (panelin yönettiklerine ve MySQL, PostgreSQL, MongoDB, Redis gibi imajlardan açılanlara) yalnızca başka bir şey kalmadığında dokunulur. Her sonlandırma bildirilir. |
| Otomatik güvenlik güncellemeleri | İşletim sisteminin kendi düzeneğini açar; panelin güncellemesinden ayrıdır. |
| Yeniden başlatma, kapatma | Süren bir iş varsa (yedek, geri yükleme, paket yükseltmesi, dağıtım) pencere onu adıyla söyler ve yarıda kesmek için ayrıca onay ister. Kapatılan sunucuyu panel açamaz; sağlayıcınızın paneli gerekir. |

### Bellek neden biter, ne yapmalı

Takas alanı olmayan bir sunucuda bellek bitince Linux çoğu zaman hiçbir süreci sonlandırmaz; çalışan programları diskten tekrar tekrar okur ve sunucu dakikalarca yanıt vermez. Deneme sunucusunda (8 GB) bir PDF uygulaması 1,5 saniyede 1,5 GB büyüyünce böyle oldu. Koruma açıkken aynı istek 1,3 saniyede kesildi ve panel bütün bu sırada yanıt verdi.

Büyüyen bir derleme de görülür: çalışan uygulamalardan önce o sonlandırılır, siz yeniden başlatırsınız. Belleği alanın hangisi olduğu anlaşılamazsa koruma 10 dakikada en çok iki uygulama sonlandırır, sonra durur ve belleği başka bir şeyin aldığını bildirir. Sunucuya SSH ile girip kendiniz başlattığınız bir işi koruma sonlandıramaz.

Bildirim geldiyse uygulamaya bellek sınırı koyun, sunucuya takas alanı ya da bellek ekleyin. Koruma bir güvenlik ağıdır: sonlandırılan uygulamanın o anda yaptığı iş yarıda kalır.
