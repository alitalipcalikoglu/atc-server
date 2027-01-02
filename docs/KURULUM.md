# Sıfır sunucuya kurulum

Bu belge, yeni açılmış bir Ubuntu ya da Debian sunucusuna ATC Server'ın baştan sona kurulumunu anlatır. Komutların tamamı sunucuda çalıştırılır. Süre: yaklaşık 5 dakika.

## 1. Gereksinimler

- Ubuntu 22.04, 24.04, 26.04 ya da Debian 12, 13; amd64 ya da arm64 (Hetzner, DigitalOcean, AWS, Oracle, ev sunucusu fark etmez)
- root erişimi ya da `sudo` yetkili bir kullanıcı
- En az 1 GB RAM, 10 GB disk
- Dışarıdan erişim için 22, 80 ve 443 portları açık (sağlayıcının güvenlik grubu / bulut güvenlik duvarı dahil)
- Önerilen: sunucuya yönlendirilmiş bir alan adı, örneğin `panel.ornek.com`

Alan adı olmadan da kurulabilir; panel o zaman `http://<sunucu-ip>` üzerinden çalışır. Alan adı ile Caddy otomatik HTTPS sertifikası alır, oturum çerezleri güvenli olur ve telefonlarda panel uygulama olarak ana ekrana eklenebilir.

**Düz http'nin riski**: parolanız ve oturum çereziniz ağ üzerinden şifrelenmeden gider; tarayıcı oturum çerezini aynı adresin bütün portlarına gönderdiği için sunucuda barındırdığınız bir uygulama da onu görebilir. Panel bu kipte oturumu açıldığı adrese bağlar ve **Güvenlik** sayfasında yüksek önemde uyarır; internete açık bir sunucuda alan adı verin ya da kurulumdan sonra **Siteler → Panel adresi** sekmesinde alan adı olmadan HTTPS'i açın (sertifikayı Caddy kendisi imzalar, tarayıcı ilk açılışta uyarır). Ayrıntı: [Panelin güvenliği, Düz http ile çalışan panel](panel-guvenligi.md#düz-http-ile-çalışan-panel).

## 2. Alan adını hazırla (önerilen)

DNS sağlayıcınızda sunucunun genel IP'sine bir **A kaydı** açın:

| Tür | Ad | Değer |
| --- | --- | --- |
| A | `panel` | `<sunucu-ip>` |

Kayıt yayılmadan (`dig +short panel.ornek.com` sunucu IP'sini döndürmeden) kuruluma geçmeyin; aksi halde sertifika alınamaz.

## 3. Sunucuya bağlan

```bash
ssh root@<sunucu-ip>
```

Sağlayıcı root yerine başka bir kullanıcı verdiyse (`ubuntu`, `admin`…) aynı şekilde bağlanın; aşağıdaki komutlar zaten `sudo` ile çalışır.

## 4. Kur

Alan adı ile, sorusuz:

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh \
  | sudo bash -s -- --domain panel.ornek.com --ssl --yes
```

Alan adı olmadan:

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh | sudo bash
```

### Betiği önce okumak

Yukarıdaki tek satır, indirilen betiği hemen çalıştırır. Önce okumak isterseniz son sürümle yayınlanan betiği ve SHA-256 özetini indirin, özeti denetleyin, betiği okuyup dosyadan çalıştırın (seçenekler aynıdır, örneğin `--domain panel.ornek.com --ssl --yes`):

```bash
mkdir -p ~/atc-kurulum && cd ~/atc-kurulum
adres=https://github.com/alitalipcalikoglu/atc-server/releases/latest/download
curl -fsSL -O "$adres/install.sh" -O "$adres/install.sh.sha256sum"
sha256sum -c install.sh.sha256sum
less install.sh
sudo bash install.sh
```

Özet, dosyanın eksiksiz indiğini gösterir. Betik, indirdiği sürüm paketinin özetini de kendisi denetler.

Betik indirilip dosyadan çalıştırıldığında (`sudo bash install.sh`) ve `--yes` verilmediğinde sonunda kısa bir görüşme yapar (Enter = varsayılan): panel portu, alan adı, SSL, gece yedeği saati. `curl … | sudo bash` biçiminde soru sorulmaz; verilmeyen her değer varsayılanıyla kurulur.

İlk kurulumda betik hiçbir şeyi değiştirmeden önce üç şeye bakar:

- **80 ve 443 boş mu?** Başka bir program (nginx, Apache, bir Docker kapsayıcısı) dinliyorsa adını söyler ve durur. Programı durdurup açılışta başlamasını kapatın (`sudo systemctl disable --now nginx`), sonra yeniden deneyin.
- **Kendi yapılandırması olan bir Caddy var mı?** Panel Caddy'yi kendi yapılandırmasıyla çalıştırır; `/etc/caddy/Caddyfile` içindeki siteler yayından kalkar, dosya silinmez. Siteleri panelde yeniden ekleyecekseniz komutu `--replace-caddy` ile çalıştırın.
- **Güvenlik duvarını `iptables-persistent` mi yönetiyor?** Panel ufw kullanır; ikisi birlikte kurulamaz. Betik durur ve kurallarınıza dokunmaz. Kuralları kaydedin (`sudo sh -c 'iptables-save > /root/iptables.txt'`), paketi kaldırın (`sudo apt-get remove iptables-persistent netfilter-persistent`), yeniden deneyin; gereken portları kurulumdan sonra panelin **Güvenlik** bölümünden açın.

Betik sırasıyla şunları yapar:

1. Sistem paketlerini kurar (curl, git, build araçları, rsync…).
2. `/opt/atc-server/runtime` altına izole bir Node sürümü indirir; sistemin Node'u kullanılmaz.
3. Caddy'yi kurar ve paneli 80/443'te yayınlar.
4. En son GitHub sürümünü (`atc-server-<sürüm>.tar.gz`) indirir. Paketin SHA-256 özetini doğrular, tutarsa `/opt/atc-server/releases/<sürüm>` altına açar. Özeti olmayan ya da tutmayan paket kurulmaz.
5. `atc-panel` ve `atc-agent` systemd servislerini kurar ve başlatır; panel `127.0.0.1:3900`'de ve kendi soketinde (`/run/atc-panel/panel.sock`), ajan root yetkisiyle bir unix soketinde çalışır. Ajan her açılışında iki şeyi daha yerine koyar: panelin bellek tavanını sunucunun belleğine göre yazar (`atc-panel.service.d/atc-memory.conf`) ve `atc-watchdog.timer` zamanlayıcısını başlatır. Zamanlayıcı dakikada bir panele ve ajana küçük bir soru sorar; üç dakika üst üste yanıt alamadığı süreci sonlandırır, systemd onu yeniden başlatır ve panel bunu bildirir.
6. Yapılandırmayı `/etc/atc-server/` altına yazar, veritabanı göçlerini çalıştırır.
7. Sağlık kontrolü yapar ve ekrana **panel adresini ve tek kullanımlık kurulum anahtarını** yazar.

Çıktının sonu şuna benzer:

```
OK   atc-panel.service çalışıyor
OK   ajan soketi /run/atc-server/agent.sock
OK   panel sağlığı :3900  ({"ok":true,"version":"<sürüm>",...})

Kurulum sihirbazı: https://panel.ornek.com/setup
Kurulum anahtarı: XXXXXXXXXXXXXXXXXXXXXXXX
```

Anahtarı bir yere kopyalayın. Kaçırdıysanız tekrar yazdırabilirsiniz:

```bash
sudo atc setup --print-setup-token
```

Adres `http://` ile başlıyorsa bağlantı şifresizdir ve ilk parolanız ağda açık gider. Çıktı, sayfayı SSH tünelinden açan komutu da yazar; alan adınız yoksa kurulumu oradan yapın. Adres bir iç ağ adresiyse (AWS, Oracle ve Google Cloud'da böyledir) yerine sunucunun genel IP adresini yazın. Güvenlik duvarı kapalıysa ya da 80 ve 443 kapalıysa `UYARI` satırı bunu söyler.

Seçenekler: `--lang en` kurucunun ve kurulumdan sonra `atc` komutlarının dilini İngilizce yapar (varsayılan `tr`; sonradan `sudo atc setup --lang en --yes` ya da `--lang tr` ile değişir, panelin dilini etkilemez), `--replace-caddy` sunucudaki Caddy'nin kendi yapılandırmasını bırakmasını onaylar, `--port N` panelin iç portu (varsayılan 3900; Caddy panele soketinden ulaşır), `--release vX.Y.Z` belirli bir sürüm, `--database <kopya>` eski bir sürüme dönerken panelin veritabanını da o güncellemeden önceki kopyaya döndürür ([Güncellemeden sonra önceki sürüme dönmek](#güncellemeden-sonra-önceki-sürüme-dönmek)), `--no-ssl` alan adı var ama sertifika istenmiyor, `--ssl` (alan adı verilmeden) panel `https://<sunucu-ip>` adresinden Caddy'nin kendi imzaladığı sertifikayla açılır, `--token-file <dosya>` GitHub'a bu dosyadaki belirteçle bağlanır (`ATC_GITHUB_TOKEN` ortam değişkeni de olur; yalnız okuma izni yeter), `--repo sahip/ad` sürümü başka bir depodan alır, `--from <klasör>` sürüm indirmek yerine o klasördeki kaynağı kurar. `ATC_NODE_VERSION` ortam değişkeni kurucunun denediğinden başka bir Node sürümü ister; gerekmedikçe kullanmayın. Hepsi: `sudo bash install.sh --help`.

## 5. Güvenlik duvarı

Sunucuda `ufw` etkinse web portlarını açın:

```bash
sudo ufw allow 80,443/tcp comment 'web (atc)'
sudo ufw status
```

`ufw` etkin değilse kurulumdan sonra paneldeki **Güvenlik › Güvenlik duvarı** sekmesinden açın; SSH ve web portları açık kalır. Kapalı bırakırsanız uygulamaların kendi portları da internetten açılır ve oradan giren sitenin parolasına, IP listesine ve saldırı korumasına takılmaz. Bulut sağlayıcısının kendi güvenlik duvarında da 22, 80 ve 443 açık olmalı.

## 6. İlk açılış

1. Tarayıcıda `https://panel.ornek.com/setup` açın (alan adı yoksa `http://<sunucu-ip>/setup`).
2. Kurulum anahtarını girin.
3. Yönetici kullanıcı adını ve parolasını belirleyin; kurulum biter ve panel açılır.
4. İsteğe bağlı ama önerilir: **Ayarlar → Giriş güvenliği**'ten iki adımlı doğrulamayı (TOTP) etkinleştirin: QR kodu Google Authenticator, 1Password, Authy gibi bir uygulamaya okutun, kodu doğrulayın ve gösterilen kurtarma kodlarını kaydedin; telefonu kaybederseniz bunlarla girersiniz.

Kurulum anahtarı ilk kullanımdan sonra geçersiz olur; `/setup` sayfası kapanır.

## 7. Kontrol

```bash
curl -s https://panel.ornek.com/api/health
systemctl status atc-panel atc-agent --no-pager
```

Sağlık yanıtı `{"ok":true,"version":"<sürüm>","db":"ok","setup":"done",...}` olmalı, iki servis de `active (running)`.

## 8. Sonraki adımlar

- **Panel → Sunucu**: CPU, bellek, disk ve servis durumu.
- **Güvenlik**: güvenlik duvarı, SSH ayarları, fail2ban, yetkili anahtarlar.
- **Siteler**: alan adı, statik site ya da ters vekil; panelin kendi adresini sonradan değiştirmek için **Siteler → Panel adresi**. Orada `http://` ile gelenlerin HTTPS'e gönderilmesi (varsayılan açık) ve www'lu ile www'suz adın birbirine yönlendirilmesi (root → www ya da www → root) de seçilir; aynı iki seçenek her sitenin **Erişim ve yönlendirme › Yönlendirmeler** penceresinde de vardır.
- **Cloudflare ya da yük dengeleyici**: Cloudflare kendiliğinden tanınır (alan adlarınız Cloudflare'in adresine çıkıyorsa); başka bir vekili **Siteler → Ön vekil** sekmesinde belirtin, yoksa bütün ziyaretçiler aynı adresten geliyor görünür. Cloudflare'de SSL/TLS kipini **Full (strict)** yapın: **Flexible** kipi sunucuya http ile bağlanır ve otomatik HTTPS'i açık sitelerde sonsuz yönlendirmeye yol açar. Aynı sekmede Cloudflare'in istemci sertifikasını zorunlu kılabilirsiniz ([Siteler, Ön vekil](siteler.md#ön-vekil)).
- **Kendi sertifikanız**: **Siteler → Sertifikalar → Kendi sertifikanızı yükleyin…**; panel onu yenilemez, bitmeden uyarır.
- **Özel imajlar**: deponun giriş bilgisini **Docker → Ayarlar → Şifreli depo hesapları** kartına ekleyin.
- **Uygulamalar**: uygulamaları Git deposundan, bağlı bir Git hesabından ya da arşivden dağıtın; **Git hesapları** sekmesinden GitHub, GitLab ya da Gitea hesabı ekleyin.
- **Yedekler**: gece yedeğinin saati kurulumda sorulur ve sonradan **Yedekler** sayfasındaki **Zamanlama** bölümünden değiştirilir (orada bir kez kaydedildikten sonra kurulum bu soruyu sormaz); yedeklerin saklanacağı diskler ve geri yükleme buradan yönetilir. Yeni disk **Sunucu › Diskler** sayfasından eklenir, sonra **Yedekler › Depolar**'da seçilir. Yedeklerin sonuçları ve sınırları: [yedekleme.md](yedekleme.md).
- **Ayarlar → Güncellemeler**: yeni sürüm çıktığında tek tıkla güncelleme; sağlık kontrolü geçmezse önceki sürüme otomatik dönülür.

## 9. Güncelleme ve yeniden kurulum

Aynı kurulum komutunu tekrar çalıştırmak güvenlidir: uygulama son sürüme güncellenir, `/etc/atc-server` ve `/var/lib/atc-server` korunur. Normal güncellemeyi panelden yapmak yeterlidir. Panele girilemiyorsa `sudo atc update` aynı işi komut satırından yapar: sürümü **Ayarlar → Güncellemeler**'de seçili depodan, kayıtlı belirteçle ve oradaki bekleme ayarına uyarak indirir, özetini doğrular ve yeni sürümün kendi kurucusuyla kurar. Ayar okunamazsa bunu yazar ve varsayılan depodaki en yeni sürümü kurar.

Kurulum ve güncelleme, çalışan sürümü korur:

- Yeni sürüm önce veritabanının bir kopyasıyla ayrı bir portta denenir. Açılmazsa etkin sürüm hiç değişmez.
- Geçişten sonraki adımlardan biri başarısız olursa önceki sürüme, önceki ayarlara ve gerekirse güncelleme öncesi veritabanına dönülür. Bu adımlar systemd birimleri, yapılandırma, servislerin yeniden başlatılması ve Caddy'dir.
- Sağlık denetiminde panelin yanında root ajanının aynı sürümle cevap vermesi, temel bir yönetim işlemini yapabilmesi ve Caddy'nin çalışması da aranır.
- Geçişten hemen önce diske bir güncelleme kaydı yazılır: önceki sürüm, yeni sürüm, yapılandırmanın ve Caddy ayarının kopyası, veritabanı kopyasının yeri (`/var/lib/atc-server/.update`). Güncelleme bitince kayıt silinir.
- Güncelleme ortasında elektrik kesilir ya da sunucu çökerse, açılışta `atc-update-recover` servisi panel, ajan ve Caddy'den önce çalışır ve kaydı okur. Yeni sürüm sağlık denetiminden geçmemişse önceki sürüme, onun birimlerine, ayarlarına ve gerekirse güncelleme öncesi veritabanına döner. Geçmişse yalnızca kalan temizliği yapar ve yeni sürümde kalır. Yarım kalmış paket klasörleri de silinir. Ne yapıldığı `journalctl -u atc-update-recover` ile görülür.

Kurulum ve güncelleme sunucuyu ve üzerindeki uygulamaları da korur:

- Sürüm, işlemcinize göre (amd64 ya da arm64) derlenmiş olarak indirilir; sunucuda derleme yapılmaz. Sunucuya uymazsa ya da `ATC_BUILD=1` ile istenirse aynı paketteki kaynaktan sunucuda derlenir. 1.93.0'dan önceki sürümler her zaman sunucuda derlenir; aşağıdaki iki madde derleme yapılan durumlar içindir.
- Derleme düşük işlemci ve disk önceliğiyle çalışır; bellek daralırsa çekirdek önce derlemeyi sonlandırır, uygulamaları ve veritabanlarını değil. Derleme bir saatte bitmezse durdurulur ve çalışan sürüm değişmez (`ATC_BUILD_SECONDS` ile süre değiştirilebilir).
- Derleme, çalışan her şeyin yanında yaklaşık 700 MB bellek ister. Boş bellek ile takas alanının toplamı 1,5 GB'ın altındaysa kurucu derleme süresince geçici bir takas dosyası açar (`/opt/atc-server/.build-swap`, 512 MB'lık adımlarla) ve derleme bitince kaldırır. 1 GB bellekli, bir uygulama, bir veritabanı ve Docker çalıştıran deneme sisteminde ölçüldü: takas alanı olmadan derleme saniyeler içinde sonlandırılıyor, 1 GB takas alanıyla güncelleme 48 saniyede bitiyor ve uygulama kesintisiz yanıt veriyor. Kapsayıcı içinde (LXC, OpenVZ) çalışan sunucularda takas dosyası açılamaz; orada boş bellek 1,75 GB'ın altındaysa güncelleme hiç başlatılmaz ve panel ne kadar bellek gerektiğini söyler. Bir uygulamayı durdurun ya da sunucuya bellek ekleyin, sonra yeniden deneyin.
- Panel, kapsayıcı içinde çalışan sunucunun kendi bellek sınırını gösterir, üzerinde durduğu makinenin belleğini değil. Sınıra yaklaşıldığında uygulama derlemeleri ve yeni kapsayıcılar da başlatılmaz; durdurma, silme ve geri dönme her zaman yapılabilir.
- Kurulum başlamadan disklerde yeterli yer aranır ve derleme boyunca izlenir; yer biterse kurulum durur, yarım kalan klasörler silinir.
- Sistem paketlerine yalnızca eksik olan varsa dokunulur. Başka bir paket işlemi sürüyorsa (örneğin günlük güvenlik yamaları) iki dakikaya kadar beklenir. Yanıt vermeyen bir paket deposu güncellemeyi durdurmaz.
- Panelin Node'u sürümle birlikte değişir: yeni Node yeni sürümün yanında hazırlanır, geçiş anında devreye girer; önceki sürüme dönülürse o sürümün Node'una da dönülür. Hiçbir sürümün kullanmadığı Node klasörleri sonraki güncellemede silinir.
- Yarıda kesilen bir kurulumun bıraktığı geçici klasörler ve dosyalar sonraki kurulumda temizlenir.
- İndirmeler bağlantı kurulamadığında ya da veri gelmediğinde bir dakika içinde bırakılır ve üç kez yeniden denenir.
- Panel, GitHub belirteci tanımlı değilken sürüm dosyalarını herkese açık indirme adreslerinden alır; GitHub'ın saatlik istek sınırı dolduysa sınırın ne zaman kalkacağını söyler.

Kurulum, güncelleme ve `atc restore` aynı anda yalnızca bir tane çalışır. Panelden verilen ikinci bir güncelleme, önceki sürüme geçiş ya da sürüm silme de bu sırada reddedilir. İkincisi "başka bir kurulum, güncelleme ya da geri yükleme sürüyor" diyerek hemen durur.

## 10. Önemli yollar

| Yol | İçerik |
| --- | --- |
| `/opt/atc-server/current` | Çalışan sürüm (son üç sürüm `releases/` altında tutulur) |
| `/opt/atc-server/runtime` | Panelin kendi Node'u (`node` bağlantısı çalışan sürümün Node klasörünü gösterir) |
| `/etc/atc-server/panel.env`, `agent.env` | Yapılandırma; elle düzenlenmez, kurulum betiği yazar |
| `/var/lib/atc-server` | Veritabanı, yüklemeler |
| `/var/backups/atc-restic` | Yedeklerin varsayılan deposu (restic); başka depolar **Yedekler › Depolar**'da görünür |
| `/var/backups/atc-server` | Panelin kendi kopyaları: `atc backup` çıktıları ve geri yüklemeden önceki durum |
| `/run/atc-server/agent.sock` | Panel ile ajan arasındaki soket |
| `/usr/local/sbin/atc` | Komut satırı: `sudo atc doctor`, `logs`, `backup`, `restore`, `recover`, `pair`, `setup`, `update`, `uninstall`. Kurulu sürümün betiklerini panelin kendi Node'uyla çalıştırır; sunucuda ayrıca Node ya da npm gerekmez. `atc help` komutları listeler. `atc logs --panel` ya da `--agent` yalnız birinin günlüğünü izler; `atc setup --backup-cron "0 3 * * *" --yes` gece yedeğinin saatini yazar ve paneli yeniden başlatır; yedek planı panelden bir kez kaydedildiyse etkisi yoktur, saati orada değiştirin. |
| `/var/lib/atc-server/.update` | Süren bir güncellemenin kaydı; güncelleme bitince silinir |

## 11. Sorun giderme

```bash
sudo journalctl -u atc-panel -n 100 --no-pager
sudo journalctl -u atc-agent -n 100 --no-pager
sudo journalctl -u caddy -n 50 --no-pager
```

- **Sertifika alınamadı**: aşağıdaki [Sertifika alınamıyorsa](#sertifika-alınamıyorsa) adımları.
- **Sayfa açılıyor ama form gönderimi 403 veriyor**: panele kurulumda verilen adresten farklı bir adresle giriliyordur. **Siteler → Panel adresi** ile adresi düzeltin ya da kurulumu doğru `--domain` ile tekrar çalıştırın.
- **Panel hiç açılmıyor**: aşağıdaki [Panel açılmıyorsa](#panel-açılmıyorsa) adımları.
- **`/setup` açılmıyor**: kurulum tamamlanmıştır; giriş sayfasını kullanın.
- **Panele girilemiyor (parola, iki adımlı giriş, kilit, VPN)**: aşağıdaki [Panele yeniden girme](#12-panele-yeniden-girme) bölümü.
- **Alan adı olmadan HTTPS açıldıktan sonra panel açılmıyor**: 443 numaralı port dışarıdan kapalıdır ya da sunucunun adresi değişmiştir. Portu açın; olmuyorsa `sudo atc setup --no-ssl --yes` paneli düz http'ye geri alır ([Siteler](siteler.md#alan-adı-olmadan-https)).
- **Giriş yaptıktan kısa süre sonra yeniden giriş isteniyor (alan adsız panel)**: düz http kipinde oturum açıldığı adrese bağlıdır; bağlantınızın adresi değişince yeniden giriş istenir. HTTPS'te bu bağ yoktur.
- **TOTP cihazı kaybı**: giriş ekranında kurtarma kodlarından birini kullanın, sonra **Ayarlar → Giriş güvenliği**'ten iki adımlı doğrulamayı kapatıp yeniden etkinleştirin.

### Kurulum betiği durduysa

Betik nedenini `HATA:` satırında yazar. Düzelttikten sonra aynı komutu yeniden çalıştırın; kaldığı yerden değil baştan başlar, yaptıklarını bozmaz.

| İletide geçen | Nedeni | Ne yapılır |
| --- | --- | --- |
| systemd çalışmıyor | WSL ya da systemd'siz bir kapsayıcı | Gerçek ya da sanal bir sunucuya kurun |
| portunu başka bir program kullanıyor | 80, 443 ya da panelin portu dolu | O programı durdurun; panelin portu için `--port <n>` verin |
| sürüm bilgisi alınamadı | GitHub'a ulaşılamıyor ya da adresinizin saatlik istek sınırı doldu (403) | Bir saat sonra deneyin ya da `--token-file` ile bir belirteç verin |
| SHA-256 uyuşmuyor | İndirme bozuk ya da değiştirilmiş | Yeniden deneyin; yinelenirse kurmayın ve bildirin |
| diskte yer yok, bellek yetmediği için sonlandırıldı | Derlemeye yer kalmadı | Yer açın, bellek ya da takas alanı ekleyin |
| panel sağlıklı açılmadı | Servis başladı ama yanıt vermedi | `sudo atc doctor`, sonra aşağıdaki adımlar |

### Panel açılmıyorsa

Panelin kapalı olması sitelerinizi ve uygulamalarınızı durdurmaz. Sırayla:

1. `sudo atc doctor` çalıştırın; hangi parçanın HATA verdiğini söyler. Denetledikleri: panel ve ajan servisleri, Caddy, kuruluysa Docker, panelin başarısız birimleri, disklerde boş yer ve boş dosya düğümü (inode), yarım kalmış güncelleme ya da geri yükleme, veritabanının sağlamlığı, Node sürümü ve panelin ajanla birlikte gerçekten çalışıp çalışmadığı.
2. `systemctl status atc-panel atc-agent caddy` ile hangisinin durduğuna bakın. Duran servisi `sudo systemctl restart <servis>` ile başlatın; yine düşüyorsa nedeni yukarıdaki `journalctl` komutlarında yazar.
3. Sunucu içinden `curl -s http://127.0.0.1:3900/api/health` yanıt veriyorsa panel çalışıyordur; sorun Caddy'de, DNS'te ya da güvenlik duvarındadır.
4. `df -h` ile diske bakın. Panel, disk dolsa da açılmaya, girişe ve temizliğe yetecek yeri önceden ayırır (`panel.db-room` dosyası bunun içindir, silmeyin); o da bittiyse yer açıp paneli yeniden başlatın. Neyin yer kapladığını ana sayfadaki **Disk** kutusu gösterir.
5. Günlükte `Invalid configuration` yazıyorsa `/etc/atc-server/panel.env` dosyasındaki o satırı düzeltin.
6. Veritabanı satırı HATA veriyorsa: [Panel veritabanı bozulduysa](yedekleme.md#panel-veritabanı-bozulduysa).

### Güncellemeden sonra önceki sürüme dönmek

Güncelleme sağlık denetiminden geçmezse önceki sürüme kendiliğinden dönülür. Yeni sürüm açılıyor ama bir işiniz onda çalışmıyorsa:

- **Panel açılıyorsa**: **Ayarlar → Güncellemeler** sekmesindeki **Kurulu sürümler** kartından eski sürüme dönün.
- **Panel açılmıyorsa**, komut satırından:

```bash
ls /opt/atc-server/releases
sudo bash /opt/atc-server/current/install/update.sh --id elle --switch /opt/atc-server/releases/<klasör>
tail -n 30 /var/log/atc-server/update-elle.log
```

Geçişten sonra sağlık denetimi yapılır; geçmezse bıraktığınız sürüme dönülür. Daha yeni bir sürüme geçerken panel durdurulur ve veritabanının kopyası alınır; geri dönülürse veritabanı da o hâline döner. Eski bir sürüme geçerken veritabanı olduğu gibi kalır: eski sürümün okuyamayacağı bir değişiklik varsa geçiş hiçbir şeye dokunmadan reddedilir; günlük nedenini ve çalıştırılacak komutu yazar. Komut aynıdır, sonunda güncellemeden önceki kopya da vardır:

```bash
sudo bash /opt/atc-server/current/install/update.sh --id elle --switch /opt/atc-server/releases/<klasör> \
  --database /var/backups/atc-server/pre-update-….db
```

Panel durur, kopya yerine konur ve eski sürüm onunla başlar. **Panelin o kopyadan sonra kaydettikleri gider** (eklenen site kayıtları, ayarlar, geçmiş); sitelerin, uygulamaların ve veritabanlarının kendisine dokunulmaz. Bırakılan veritabanı aynı klasörde yeni bir `pre-update-….db` olarak durur. Kopyayı `atc restore` ile ayrıca geri yüklemeyin: çalışan yeni sürüm onu açılışta yeniden değiştirir.

Diskte son üç sürüm durur. Daha eskisine kurulum komutuyla dönülür: `--release vX.Y.Z`. O sürüm de veritabanını okuyamıyorsa kurucu derlemeden önce durur ve eklenecek `--database` seçeneğini yazar.

### Ajan açılmıyorsa

Belirtisi: panel açılır ama Sunucu, Siteler ve Uygulamalar sayfaları ajana ulaşılamadığını söyler. Siteler, uygulamalar ve veritabanları bu sırada çalışmaya devam eder.

1. `systemctl status atc-agent --no-pager` ve `sudo journalctl -u atc-agent -n 50 --no-pager` nedeni gösterir.
2. `sudo systemctl restart atc-agent` ile yeniden başlatın.
3. `ls -l /run/atc-server/agent.sock` soketi göstermelidir. `sudo atc doctor` panelin ajanla gerçekten konuşup konuşmadığını da dener.
4. Güncellemeden hemen sonra başladıysa önceki sürüme dönün (yukarıdaki bölüm).
5. Dosyalar eksik ya da değişmişse kurulum komutunu yeniden çalıştırın: ayarlar ve veriler korunur, birimler ve program yeniden yazılır.

### Sertifika alınamıyorsa

1. **Ad bu sunucuya geliyor mu?** `dig +short panel.ornek.com` sunucunun genel adresini vermelidir. Sunucunun IPv6 adresi yoksa ada AAAA kaydı koymayın: sertifika kuruluşu önce IPv6'yı dener.
2. **80 ve 443 dışarıdan açık mı?** Sunucudaki güvenlik duvarına ve sağlayıcınınkine bakın. Başka bir ağdan `curl -I http://panel.ornek.com` yanıt almalıdır.
3. **Neden reddedildi?** `sudo journalctl -u caddy -n 100 --no-pager | grep -i -E 'acme|certificate'`. `rateLimited` yazıyorsa aynı ad için çok fazla istek yapılmıştır; süre dolmadan yeniden denemek bekleme süresini uzatır.
4. **Cloudflare arkasındaysa** SSL/TLS kipi **Full (strict)** olmalıdır ya da sertifika DNS sağlayıcısı üzerinden alınmalıdır (**Ayarlar → DNS**).
5. Nedeni giderdikten sonra site için **Siteler → Sertifikalar** sekmesindeki **Yeniden dene** düğmesine basın; panelin kendi adı için `sudo systemctl restart caddy` yeterlidir.

Bu sırada panele girmek için `sudo atc setup --no-ssl --yes` paneli düz http ile açar; sertifika sorunu çözülünce `sudo atc setup --ssl --yes` ile geri alın.

### Bir anahtar ya da parola kaybolduysa

| Kaybolan | Ne olur | Ne yapılır |
| --- | --- | --- |
| Panel parolası, iki adımlı giriş cihazı | Panele girilemez | [Panele yeniden girme](#12-panele-yeniden-girme) |
| `APP_KEY` (`/etc/atc-server/panel.env`) | Panelde kayıtlı parolalar, belirteçler ve ortam değişkenleri okunamaz | Yedek arşivlerinin ve depolardaki yedeklerin içinde bu dosya da vardır: `sudo atc restore --latest` anahtarı gizli değerleri açan en yeni kopyayı seçer, veritabanını ve ayarları birlikte getirir. `atc setup`, veritabanında gizli değer varken anahtarsız bir yapılandırmaya yeni anahtar yazmaz ve bu yolu gösterir. Yedek de yoksa anahtar geri üretilemez: `sudo atc setup --new-key` yeni bir anahtar yazar, kayıtlı her gizli değer yeniden girilir. |
| Yedek deposunun parolası | Depodaki yedekler açılamaz; parola kırılamaz ve sıfırlanamaz | Panel, parola kayıtlıyken yedek almayı ve geri yüklemeyi sürdürür ama parolayı göstermez. Panel çalışırken bildiğiniz bir parolayla yeni bir depo oluşturun ve hemen yedek alın. |

Bu yüzden depo parolasını ve en az bir yedeği sunucunun dışında saklayın.

## 12. Panele yeniden girme

Panele giremeyen ama sunucuda root yetkisi olan kişi için. SSH ile ya da sağlayıcının web konsolundan sunucuya girip şu komutları çalıştırın:

```bash
sudo atc recover password
```

| Komut | Ne yapar |
| --- | --- |
| `password [kullanıcı]` | Yeni parolayı sorar ve kaydeder. Yazılan parola ekranda görünmez; kullanıcının açık oturumları kapanır, geçiş anahtarları silinir. |
| `disable-2fa [kullanıcı]` | İki adımlı girişi kapatır. Girdikten sonra **Ayarlar → Giriş güvenliği**'ten yeniden kurun. |
| `unlock` | Yanlış parola ve doğrulama kodu denemelerinden sonra oluşan kilitleri kaldırır. |
| `open-access` | Panel ve SSH için "Yalnız VPN" kuralını kaldırır. Öteki VPN kuralları kalır. |
| `new-key` | Şifreleme anahtarını (`APP_KEY`) değiştirir ve veritabanındaki bütün gizli değerleri yeni anahtarla yeniden şifreler. Panel bu sırada birkaç saniye kapalıdır, oturumlar açık kalır. |

Her komut sonunda panel yeniden başlar ve yapılan iş denetim günlüğüne yazılır. Kullanıcı adı yalnızca birden çok panel kullanıcısı varsa gerekir. Yeni parola panelin kendi kurallarından geçer (en az 12 karakter, yaygın bir parola ya da kullanıcı adını içeren bir parola olamaz). Komutlar kurulum, güncelleme ve geri yüklemeyle aynı anda çalışmaz; biri sürüyorsa hemen durur.

`open-access`, kuralı kaldırdıktan sonra panelin gerçekten açıldığına Caddy üzerinden bakar; SSH portlarını da her çalıştırılışında güvenlik duvarında yeniden açar. Panel hâlâ kapalıysa "kaldırıldı" demez, nedenini yazar.

Anahtar değişikliği elektrik kesintisi gibi bir nedenle yarıda kalırsa panelin bir sonraki açılışı onu kendiliğinden tamamlar (aynı komutu yeniden çalıştırmak da tamamlar); `atc doctor` yarım kalan bir değişikliği gösterir. Eski yedek arşivleri ve depolardaki yedekler eski anahtarı kendi içinde taşır ve açılmaya devam eder; sunucudaki yalnızca veritabanı olan kopyalar (güncelleme öncesi kopyalar, gece yedeğinin kopyası) yeni anahtarla yeniden yazılır. Anahtar başkasının eline geçtiyse yalnız anahtarı değil, panelde kayıtlı parola ve belirteçleri de değiştirin.

SSH de yalnız VPN'e açıksa ve VPN çalışmıyorsa sunucuya sağlayıcının web konsolundan (VNC, seri konsol) girilir.

## 13. Kaldırma

```bash
sudo atc uninstall
```

Betik önce ne yapacağını yazar ve onay ister. Hiçbir klasörü silmez; kurulum komutunu yeniden çalıştırınca panel aynı yerden devam eder. `--stop-hosting` ile kaldırılan uzak diskler de yeniden kurulumdan sonra ajanın ilk açılışında kendiliğinden yeniden bağlanır.

| Seçenek | Ne yapar |
| --- | --- |
| (seçeneksiz) | Yalnız paneli ve ajanını kaldırır. Siteler, uygulamalar, zamanlanmış görevler ve VPN çalışmaya devam eder. |
| `--stop-hosting` | Ayrıca panelden kurulan uygulamaları, görevleri ve uzak disk bağlantılarını durdurur, Caddy'yi kendi yapılandırmasına döndürür. Sonunda elle silebileceğiniz klasörleri listeler. |

İki durumda da kapsayıcılara, sunucu kullanıcılarına, yedeklere, SSH ve güvenlik duvarı ayarlarına, WireGuard tüneline dokunulmaz. Onay bekleyen bir SSH ya da güvenlik duvarı değişikliği ([deneme süresi](guvenlik.md)) varsa betik onu sonlandırır ve bunu yazar: o andaki ayarlar kalır, önceki ayarlara dönülmez.

**Yalnız VPN'den açılan portlar kapalı kalır.** Güvenlik duvarındaki kurallar yerinde durur; betik sonunda bunları, her birini silen komutla birlikte yazar. Bir kapsayıcının yayınladığı port güvenlik duvarını atladığı için ayrıca Docker tarafında kapatılır ve o kurallar sunucu yeniden başlayınca silinir. Panel varken ajan bunları yeniden kurar; kaldırmadan sonra bu işi betiğin bıraktığı küçük `atc-vpn-guards` birimi yapar (kuralları `/etc/atc-vpn-guards` klasöründen okur, Docker başlamadan önce kurar). Betik hangi portların böyle korunduğunu ve birimi kaldıran komutu yazar. Paneli yeniden kurduğunuzda ajan işi geri alır ve birimi kendisi kaldırır.

Yedek deposuna parola verdiyseniz yedekler onsuz açılamaz. `/var/lib/atc-server` klasörünü silmeden önce parolanın sizde kayıtlı olduğundan emin olun: panel onu bu klasördeki veritabanında tutar.

### Tam silme

Sunucuyu başkasına verecekseniz ya da sıfırdan kuracaksanız her şeyi elle silin. Bu komutlar **geri alınamaz**: siteler, uygulama dosyaları, veritabanları ve bu sunucudaki yedekler gider. Önce ihtiyacınız olan yedeğin başka bir yerde olduğundan emin olun. Panelden kurulan veritabanları ve mağaza uygulamaları kapsayıcıdır; `docker` satırları sunucudaki bütün kapsayıcıları ve birimlerini siler.

```bash
sudo atc uninstall --stop-hosting
sudo docker ps -aq | xargs -r sudo docker rm -f
sudo docker volume ls -q | xargs -r sudo docker volume rm
sudo rm -rf /opt/atc-server /etc/atc-server /etc/atc-vpn-guards /var/lib/atc-server /var/lib/atc-walls /var/lib/atc-rewind \
  /var/log/atc-server /var/cache/atc-server /var/backups/atc-server /var/backups/atc-restic \
  /root/.pm2 /etc/caddy/atc-certs /var/lib/caddy \
  /srv/apps /srv/sites /srv/site-builds /srv/stacks /srv/atc-git /etc/caddy/atc.json \
  /var/log/caddy
sudo userdel atc-panel; sudo userdel atc-build
```

`/var/backups/atc-restic` panelin kendi yedek deposudur ve parolası yoktur: içinde bütün gizli değerlerin anahtarı, panelin veritabanı, veritabanı dökümleri ve dosyalar vardır. **Yedekler** sayfasından bu sunucuda başka bir klasöre depo kurduysanız ya da bu sunucu başka panellerin yedeklerini saklıyorsa o klasörleri de ayrıca silin. `/etc/caddy/atc-certs` ile `/var/lib/caddy` sertifikaların özel anahtarlarını tutar.

Uygulamaların ve derlenen sitelerin sunucu hesapları kalır; `getent passwd | grep -E '/srv/(apps|site-builds)'` ile görüp `sudo userdel <ad>` ile silebilirsiniz. PHP kurduysanız kaldırmadan önce **Uygulamalar › Sürümler** sekmesinden sürümleri kaldırın; paketleri, deposu ve nginx de gider. Caddy ve Docker paketlerini istemiyorsanız `sudo apt purge caddy docker-ce docker-ce-cli containerd.io` kaldırır. Uzaktaki yedek deposuna dokunulmaz.
