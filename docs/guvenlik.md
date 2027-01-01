# Güvenlik

**Güvenlik** sayfası sunucunun kapılarını yönetir: güvenlik duvarı, SSH, Linux kullanıcıları ve fail2ban. Panelin kendi girişi ve yetkisi ayrı belgelerdedir: [Ayarlar, Giriş güvenliği](ayarlar.md#giriş-güvenliği) ve [Panelin güvenliği](panel-guvenligi.md).

## Genel bakış

**Bulgular** kartı sunucunun şu an açık bıraktığı riskleri önem derecesiyle (Yüksek ya da Orta) listeler; her biri ilgili sekmede düzeltilir:

- Panel düz http ile çalışıyor ([Düz http ile çalışan panel](panel-guvenligi.md#düz-http-ile-çalışan-panel)); **Siteler › Panel adresi** sekmesinde düzeltilir.
- Güvenlik duvarı kapalı ya da kurulu değil.
- Docker portları güvenlik duvarını atlıyor (kapsayıcı portları tüm adreslere açık; Docker bunları kurallardan önce geçirir). Panelin kurduğu yığınlarda adres yazılmamış port (`8080:80`) kendiliğinden yalnız `127.0.0.1` üzerinde açılır; bulgu, `0.0.0.0:8080:80` gibi bilerek her adrese açılan ya da panel dışından başlatılan kapsayıcılar içindir. Kapatmak için compose dosyasında portun başına `127.0.0.1:` yazın ve yığını yeniden dağıtın.
- Docker'ın açık portları okunamadı (Docker yanıt vermiyor): dışarı açık kapsayıcı olup olmadığı bilinmiyor; bulgu, Docker yeniden yanıt verince kendiliğinden kalkar.
- Yalnız VPN'den açılan portların koruması eksik (kural etkin değil ya da güvenlik duvarı kapalı; portlar **Sunucu › VPN** sekmesinde yazar).
- Yalnız VPN'den açılan portların koruması denetlenemedi (güvenlik duvarının ya da Docker'ın çalışan kuralları okunamadı).
- SSH parola girişi açık; root parolayla girebiliyor.
- SSH ayarlarında ya da güvenlik duvarında bir değişiklik deneme süresinde, onay bekliyor ([Deneme süresi](#deneme-süresi)).
- fail2ban kurulu değil ya da çalışmıyor.

Bulgu yoksa "Her şey yolunda" yazar. Bulgu sayısı panelin ana sayfasında da görünür.

### Deneme süresi

Sizi sunucunun dışında bırakabilecek bir değişiklik hemen uygulanır ama kalıcı olmaz: sayfanın üstünde kalan süreyi gösteren bir uyarı çıkar. Yeni ayarlarla sunucuya ve panele ulaşabildiğinizi gördükten sonra **Değişikliği koru** ile onaylarsınız. Süre dolana kadar onaylanmazsa sunucu, değişiklikten önceki ayarlara kendiliğinden döner; böylece sağlayıcının güvenlik duvarında açık olmayan bir SSH portu ya da panele giden yolu kapatan bir kural, sunucuya erişimi kalıcı olarak kesemez.

| Değişiklik | Süre |
| --- | --- |
| SSH portu, parola ile girişin kapatılması, root girişinin daraltılması | 10 dakika |
| Güvenlik duvarının açılması, Engelle kuralı eklenmesi, İzin ver ya da Sınırla kuralının silinmesi | 5 dakika |

- Erişimi genişleten değişiklikler (parola girişini açmak, izin kuralı eklemek, güvenlik duvarını kapatmak) deneme süresine girmez.
- Deneme süresindeyken yapılan yeni değişiklikler süreyi yeniden başlatır; onaylanmazlarsa hepsi birlikte geri alınır ve en son onaylanan duruma dönülür.
- **Önceki ayarlara dön…** süreyi beklemeden geri alır.
- Geri dönüşü sunucunun kendi zamanlayıcısı yapar (`systemctl list-timers 'atc-undo-*'`): panel ya da sunucu servisi o sırada çalışmıyor olsa da gerçekleşir; sunucu bu sırada yeniden başlarsa açılışta tamamlanır. Geri dönüş olduğunda panel bir bildirim gönderir (**Bildirimler** sayfasında "Geri alınan güvenlik değişikliği") ve ilgili sekmede bir gün boyunca yazar.
- SSH yalnız VPN'den açıksa geri dönüşte VPN koruması da eski porta döner.
- SSH portunu değiştirip onayladıktan sonra panelin eski port için açtığı güvenlik duvarı kuralı silinir. Kendi eklediğiniz kurallara dokunulmaz.
- Yedekten geri yüklenen SSH ve güvenlik duvarı ayarları da deneme süresine girer; iş günlüğü bunu yazar.
- Panel kaldırılırken bekleyen bir deneme süresi varsa sonlandırılır: o andaki ayarlar kalır, sonradan geri dönülmez ([Kaldırma](KURULUM.md)).
- Geri alınan yalnız SSH'nin panelin yazdığı ayarları ile güvenlik duvarının kuralları ve açık ya da kapalı durumudur; kullanıcılar, anahtarlar ve fail2ban ayarları deneme süresine girmez (onlar için kaydetmeden önceki kilitlenme denetimleri geçerlidir).

## Güvenlik duvarı

Güvenlik duvarı `ufw` ile yönetilir.

- Açıkken gelen bağlantılar varsayılan olarak reddedilir; yalnız kurallar geçer. Açarken SSH portuna ve panelin 80/443 portlarına otomatik izin verilir; mevcut SSH oturumları kopmaz.
- Kural: port (tek, liste ya da aralık), protokol, işlem (İzin ver, Engelle, Sınırla), isteğe bağlı kaynak adresi ve not. **Sınırla** aynı adresten 30 saniyede 6'dan fazla bağlantıyı engeller.
- **Kuralın yeri.** Güvenlik duvarı uyan ilk kuralı uygular. Yeni kural, aynı portları ve adresleri kapsayıp tersini söyleyen ilk kuralın önüne konur: `8000:9000` açıkken eklenen `8080` engeli işler. Yeni kuralın yalnız bir bölümüne ters düşen daha dar bir kural (`8080` izinliyken `8000:9000` engeli) önde kalır ve panel bunu yazar.
- **Kilitlenme denetimleri**: SSH portları okunamıyorsa güvenlik duvarı açılmaz. Elle eklenmiş bir kural SSH'yi herkese kapatıyorsa güvenlik duvarı açılmaz ve silinecek kural gösterilir. SSH portuna izin veren kuralı silerken uyarı çıkar.
- Güvenlik duvarını açmak, engelleyen bir kural eklemek ve izin veren bir kuralı silmek [deneme süresine](#deneme-süresi) girer: onaylanmazsa güvenlik duvarı önceki kurallarına ve durumuna döner. Deneme sürerken eklediğiniz öteki kurallar da kalkar; bildirim hangilerinin kalktığını yazar. SSH o sırada başka bir porta taşındıysa yeni portun izni korunur. Deneme sürerken güvenlik duvarını kapatırsanız deneme biter ve duvar kapalı kalır. Yarıda kalan bir değişiklik hemen geri alınır.
- Güvenlik duvarı kapatılırsa bütün portlar açık kalır; kurallar saklanır ama uygulanmaz. Yalnız VPN'e açılan bir port varken ([VPN](vpn.md)) panel güvenlik duvarını kapatmaz.

## SSH

SSH portu, root girişi (Açık, Yalnızca anahtar, Kapalı) ve parola ile giriş ayarlanır. Kaydedince sshd yeniden yüklenir; açık oturumlar kopmaz.

- Portu değiştirmek, parola ile girişi kapatmak ve root girişini daraltmak [deneme süresine](#deneme-süresi) girer. Açık SSH oturumunuzu kapatmadan yeni ayarlarla ikinci bir oturum açın; açılıyorsa değişikliği koruyun. Onaylanmazsa SSH önceki ayarlarıyla yeniden yüklenir.
- Port değişince güvenlik duvarına yeni port için izin kuralı eklenir. sshd başka portları da dinliyorsa (başka ayar dosyalarından) liste gösterilir; buradaki değişiklik onları kapatmaz.
- Reddedilen kaydetmeler: "Yalnızca anahtar" için root'un anahtarı yoksa; parola girişini kapatmak için anahtarı olan bir sudo kullanıcısı yoksa; değişiklikten sonra SSH ile girebilen yönetici kalmayacaksa; başka bir sshd ayar dosyası bu ayarın önüne geçiyorsa.
- sshd yeni ayarlarla başlamazsa önceki ayarlar geri yüklenir ve SSH onlarla açılır. Onlarla da açılmazsa sayfa bunu söyler: o anda sunucuya SSH ile girilemez. Oturumu kapatmadan Terminal sayfasında `systemctl status ssh` ile nedenine bakın; düzelttikten sonra `systemctl reset-failed ssh ssh.socket` ve `systemctl restart ssh` SSH'yi geri getirir.
- Ayarlar art arda kaydedilebilir: systemd'nin "on saniyede beş başlatma" sınırı panelin kendi yeniden başlatmalarında sayılmaz.

## Kullanıcılar

Sunucuya oturum açabilen kabuk kullanıcıları listelenir: sudo yetkisi ve SSH anahtar sayısı. Buradan kullanıcı eklenir, parolası değiştirilir, sudo verilir ya da alınır, SSH açık anahtarı eklenir ve silinir (panelin "Anahtar ekle…" penceresi anahtar üretme adımlarını da gösterir). Bu kullanıcı olmadan SSH ile girebilen yönetici kalmayacaksa sudo alma, anahtar silme ve kullanıcı silme reddedilir.

- "SSH ile girebilen" sayılmak için hesabın kabulü gerçekten mümkün olmalıdır: süresi dolmuş hesap, SSH ayarlarının dışarıda bıraktığı hesap (`AllowUsers`, `DenyGroups` ve benzerleri) ve anahtar dosyası SSH'nin kabul etmediği izinlerde duran hesap sayılmaz.
- Kullanıcı silinirken önce girişi kapatılır ve süreçleri sonlandırılır. Silme yarıda kalırsa hesap önceki giriş durumuna döner; dönemezse sayfa hesabın kapalı kaldığını yazar.

## fail2ban

fail2ban kurulu değilse buradan kurulur. Kurulunca SSH için etkinleşir; hata sayısı, süre, yasak süresi ve yok sayılan adresler (en çok 50) ayarlanır. Yasaklı adresler listelenir; elle yasaklanır ve yasak kaldırılır. Yasak süresi `-1` ise kalıcıdır. Kapalı fail2ban'ın ayarları kaydedilir ve denetlenir, hizmet başlatılmaz. Kendi adresinizi yasaklamayın.
