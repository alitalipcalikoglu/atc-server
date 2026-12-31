# Terim sözlüğü

Panelin arayüzünde ve belgelerinde aynı kavram için hep aynı Türkçe terim kullanılır. Bu tablo `messages/tr.json` içindeki kullanıma göredir; yeni metin yazarken "Terim" sütunundakini kullan, "Kullanılmayan" sütunundakilerden kaçın.

| Terim | Anlamı | Kullanılmayan |
| --- | --- | --- |
| site | Caddy'nin bir alan adı için sunduğu web sitesi. Türleri: Statik, Proxy, Uygulama, Docker. | web sitesi (kendi başına), vhost |
| uygulama | **Uygulamalar** sayfasında yönetilen, süreç olarak çalışan program (Node.js, Python, PHP…). | app |
| mağaza uygulaması | Uygulama mağazasından kurulan, Docker Compose yığını olarak çalışan uygulama. | eklenti, paket |
| kapsayıcı | Docker'ın çalıştırdığı yalıtılmış süreç. | konteyner, container |
| yığın | Tek bir compose dosyasıyla yönetilen kapsayıcılar grubu. | stack, proje |
| birim | Docker'da kapsayıcı verisini tutan adlandırılmış depolama. | volume, hacim |
| imaj | Kapsayıcının oluşturulduğu paket. | image, görüntü |
| depodan uygulama | Bir Git deposundaki Dockerfile'dan bu sunucuda derlenen, tek kapsayıcılı yığın (**Docker › Yığınlar › Depodan oluştur…**). | derlenen yığın, image app |
| imaj deposu | İmajların indirildiği yer (Docker Hub, ghcr.io…) ve ona ait hesap. | registry |
| depo | Yedeklerin saklandığı yer ("yedek deposu") ya da kaynak kodun durduğu yer ("Git deposu"). Önüne türünü yaz. | repo, repository |
| yedek | Bir yedekleme çalışmasının sonucu. Eylem için **yedekleme** denir. | backup (kendi başına) |
| anlık görüntü | Bir yedek deposundaki bir yedeğin tek kaydı (Yedekler › Anlık görüntüler). | snapshot |
| geri yükleme | Yedekten veri ya da ayar geri getirme. | restore, geri getirme |
| sürüm | Bir yazılımın ya da bir dağıtımın sürümü (panel sürümü, uygulama sürümü). | release, versiyon |
| dağıtım | Yeni kodun yayına alınması; eylem için **dağıt**. | deploy, deployment |
| otomatik dağıtım | Git'e gönderim olunca kendiliğinden dağıtım. | autodeploy |
| geri alma | Önceki sürüme dönme (dağıtımdan sonra). | rollback |
| ön vekil | Panelin ya da sitelerin önündeki Cloudflare ya da yük dengeleyici (**Siteler › Ön vekil**). | önde proxy, front proxy |
| Proxy (site türü) | Siteyi başka bir adrese ileten site türü; arayüzde "Proxy" yazar. | — |
| alan adı | `panel.example.com` gibi ad. | domain |
| sertifika | HTTPS için TLS sertifikası. | cert |
| joker sertifika | `*.example.com` kapsayan sertifika; DNS sağlayıcısı üzerinden alınır. | wildcard sertifika |
| kök sertifika | Caddy'nin sunucudaki kendi yetkilisinin sertifikası; alan adı olmadan HTTPS'te panelin sertifikasını imzalar ve cihaza güvenilir olarak eklenir (**Siteler › Panel adresi**). | root CA, ana sertifika, CA sertifikası |
| Cloudflare istemci sertifikası | Cloudflare'in sunucuya bağlanırken gösterdiği sertifika (Authenticated Origin Pulls); **Siteler › Ön vekil** sekmesinde zorunlu kılınır. | origin pull sertifikası, mTLS sertifikası |
| site parolası | Bir sitenin **Erişim ve yönlendirme** sekmesinde verilen, tarayıcının sorduğu kullanıcı adı ve parola. | basic auth, şifre koruması |
| DNS sağlayıcısı | Alan adının DNS kayıtlarını tutan hizmet (Cloudflare, DigitalOcean, Hetzner). | DNS provider |
| görev | **Zamanlanmış görev**: belli zamanlarda çalışan komut (cron). | cron işi |
| iş | Panelin arka planda yürüttüğü işlem (kurulum, yedek, dağıtım); iş penceresinde izlenir. | job |
| servis | systemd servisi (`atc-panel`, `caddy`…). | hizmet |
| süreç | Çalışan program örneği (pm2 süreçleri, sunucu süreçleri). | proses |
| ajan | Root yetkisiyle çalışan, panelle konuşan servis (`atc-agent`). | agent |
| panel | ATC Server'ın web arayüzü. | arayüz sunucusu |
| sunucu | Panelin kurulu olduğu makine. | makine (kendi başına) |
| ana makine adı | Sunucunun adı. | hostname |
| güvenlik duvarı | ufw ile yönetilen port kuralları. | firewall |
| kural | Güvenlik duvarı, VPN erişimi, bildirim ya da site yolu kuralı; önüne türünü yaz. | policy |
| yasak | fail2ban'ın bir adresi engellemesi. | ban |
| deneme süresi | SSH ya da güvenlik duvarı değişikliğinin, **Değişikliği koru** ile onaylanmazsa geri alındığı süre. | onay süresi, geri sayım, rollback süresi |
| salt okunur | Her şeyi değil, durumları gören ve hiçbir şeyi değiştiremeyen hesap rolü. | izleyici, görüntüleyici |
| oturum | Panele ya da terminale açılmış giriş. | session |
| iki adımlı doğrulama | Parolaya ek, kimlik doğrulayıcı uygulamadaki kod. | iki aşamalı doğrulama, 2FA |
| geçiş anahtarı | Parola yerine cihazın kilidiyle girmeyi sağlayan, cihazda duran anahtar (WebAuthn). | passkey, geçiş kodu |
| kurtarma kodu | İki adımlı doğrulama için tek kullanımlık yedek kod. | yedek kod |
| parola | Hesabın giriş parolası. | şifre |
| anahtar | SSH, API, dağıtım ya da WireGuard anahtarı; önüne türünü yaz. | key (kendi başına) |
| API anahtarı | REST API'ye erişen, `atc_` ile başlayan anahtar (**Ayarlar › API**). | API token'ı |
| token | Üçüncü tarafın verdiği erişim belirteci (Cloudflare API token'ı, Git hesabı token'ı). | belirteç |
| denetim günlüğü | Paneldeki her değişikliğin kaydı (**Ayarlar › Denetim günlüğü**). | audit log, işlem geçmişi |
| günlük | Bir servisin ya da uygulamanın çıktısı (log, journal). | log |
| bildirim kanalı | Bildirimin gönderildiği yer: e-posta, Telegram, webhook, ntfy, tarayıcı. | bildirim hedefi |
| bildirim kuralı | Hangi olayın hangi kanala gideceğini belirleyen kural. | alarm kuralı |
| izleme | Sitelerin ve adreslerin ayakta olup olmadığının denetimi (menüde **İzleme**). | uptime (menüde) |
| sağlık denetimi | Uygulamanın dağıtımdan sonra yanıt verip vermediğine bakan denetim. | health check |
| VPN cihazı | WireGuard'a bağlanan telefon ya da bilgisayar (**Sunucu › VPN › Cihazlar**). | peer, istemci |
| bağlantı adresi | VPN cihazlarının sunucuya ulaştığı genel IP ya da alan adı. | endpoint |
| şablon | Mağazada bir uygulamanın kurulum tarifi (`app.json` ve `compose.yaml`). | template |
| uzak disk | Panelden bağlanan SMB, NFS, SFTP, S3 uyumlu ya da WebDAV depolama. | ağ diski, mount |
| yeniden başlat | Servisi ya da süreci durdurup başlatmak. | restart |
| yeniden yükle | Servisi durdurmadan yapılandırmayı yeniden okutmak. | reload |
| dosya düğümü | Dosya sisteminin her dosya için tuttuğu kayıt (inode). Sayısı disk hazırlanırken belirlenir; bitince boş alan olsa da dosya oluşturulamaz. | inode (kendi başına), indeks düğümü |
| derleme önbelleği | Docker'ın imaj derlerken ara katmanları tuttuğu yer. | build cache, yapı önbelleği |
| paket önbelleği | npm, pnpm, yarn ve bun'un indirdiği paketleri uygulama klasöründe tuttuğu yer. | cache klasörü |
| depo kopyası | Bağlı bir Git hesabındaki deponun sunucudaki kopyası; dağıtımlar ondan klonlar. | ayna, mirror |
| yedek hizmeti | Bir panelin öteki sunucuların yedeklerini kendi diskinde saklaması (**Yedekler › Yedek hizmeti**). | depo hizmeti, backup server |
| bağlantı kodu | Yedek hizmetinin bir sunucu için ürettiği tek satır; öteki panele yapıştırılınca depo eklenir. | davet kodu |
