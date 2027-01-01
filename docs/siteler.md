# Siteler

**Siteler** sayfası alan adlarını, sertifikaları, panelin kendi adresini ve önünüzdeki vekili yönetir. Siteleri Caddy sunar; Caddy'nin yapılandırmasını panel üretir, elle düzenlenmez. Bölümler sayfadaki sekmelerin sırasındadır.

## Siteler

### Alan adları

- **Hangi site yanıt verir.** Tam yazılmış ad her zaman joker addan önce gelir: bir sitede `*.ornek.com`, ötekinde `api.ornek.com` varsa `api.ornek.com` isteklerini ikinci site alır; sitelerin eklenme sırası sonucu değiştirmez.
- **Hiçbir siteye ait olmayan ad.** Sunucuya gelen ama hiçbir sitede yazılı olmayan bir ad 404 yanıtı alır; panelin giriş sayfası böyle bir adla açılmaz.
- **Türkçe ve başka alfabelerdeki adlar.** `çiçek.com` ya da `пример.рф` gibi adları yazıldığı gibi girebilirsiniz. Panel adı DNS'in ve sertifikaların kullandığı biçimde (`xn--iek-1lab.com`) saklar, listede ve formda okunur biçimiyle gösterir. İki biçim aynı addır.

### Derlenen statik siteler

Astro, Vite, Eleventy, VitePress ya da dışa aktarılan Next.js gibi araçlarla üretilen bir sitenin yayımlanacak dosyaları depoda durmaz; derlemeyle oluşur. Statik sitenin **Dağıtım** sekmesindeki **"Yayımlamadan önce derle"** anahtarı bunu panele bırakır. Her dağıtımda (elle, arşivle ya da push ile) sıra şöyledir:

1. Kaynak yeni bir sürüm klasörüne alınır.
2. Yazdığınız komutlar sırayla çalışır. Önerilen komutlar `npm ci --include=dev` ve `npm run build`; projede pnpm, yarn ya da bun kullanılıyorsa kurulum adımı onu tanır.
3. Çıktı klasörü (`dist`, `build`, `out`, `_site`…) sürümün kendisi olur; kaynak kod, `node_modules` ve `.env` silinir.
4. Site yeni sürüme geçer. Bir adım başarısız olursa yayındaki sürüme dokunulmaz.

Sunucuda bu site için sürekli çalışan bir uygulama kalmaz; dosyaları Caddy sunar. Eski sürüme dönmek derleme gerektirmez.

- **Derleme hesabı.** Komutlar sitenin kendi Linux hesabıyla (`site-<kimlik>`) çalışır. Bu hesap sertifikaları, panelin dosyalarını ve uygulamaların klasörlerini okuyamaz. Paket önbelleği `/srv/site-builds/<kimlik>` klasöründedir ve uygulamalarınki gibi sınırı aşınca gece temizlenir. Site silinince hesap da klasör de silinir.
- **Ortam değişkenleri** veritabanında şifreli saklanır. Derleme aracı onları sayfalara yazabilir (`VITE_…`, `PUBLIC_…`); yazılan değeri siteyi açan herkes görür.
- **Çıktı dışarı çıkamaz.** Çıktı klasörü ya da içindeki bir bağlantı sürümün dışını gösteriyorsa dağıtım durur.
- Sunucuda çalışan kodu olan projeler (API, sunucuda üretilen sayfalar) uygulama olarak kurulmalıdır.

### Kapalı ve yanıt vermeyen siteler

- **Kapatılan site 503 döner.** Devre dışı bıraktığınız sitenin adı başka bir siteye ya da panele düşmez; ziyaretçi 503 yanıtı alır. Kapalı site için ilk kez sertifika istenmez, eldeki yenilenir; HTTPS sitesinin geçerli bir sertifikası varsa yanıt HTTPS üzerinden de gelir, yoksa tarayıcı bağlantı hatası gösterir.
- **Hedef yanıt vermiyorsa.** Uygulama ya da hedef sunucu yanıt vermediğinde ziyaretçi boş bir hata yerine Türkçe ve İngilizce kısa bir sayfa görür (502, 503, 504). Hedef bu sunucudaki bir uygulamaysa Caddy yanıtı en çok 5 saniye bekler; uygulamanın yeniden başladığı kısa aralıkta istekler hata almaz.
- **Hedef adresi.** Hedef `127.0.0.1:3000` ya da `https://10.0.0.5:8443` biçiminde yazılır; kapı numarası 1 ile 65535 arasında olmalıdır. Site formu ve yol kuralları aynı denetimi yapar.

### Önbellek

Sitenin **Önbellek** sekmesi iki işi yapar.

**Saklama süreleri.** Tarayıcıların ve aradaki vekil sunucuların bir dosyayı ne kadar saklayacağını yola göre belirler. Her satırda bir ya da daha çok yol ve sonda süre bulunur; ilk uyan satır geçerlidir:

```
/assets/* 1y
*.png *.jpg *.woff2 7d
* 0
```

- Süre `s`, `m`, `h`, `d` ya da `y` ile yazılır, en çok bir yıldır. `0` her seferinde sunucuya sorar (dosya değişmediyse yeniden inmez), `off` hiç saklamaz.
- Kurallar yalnızca kendi `Cache-Control` başlığını göndermeyen başarılı yanıtlara eklenir. Çerez gönderen yanıtlara ve hata sayfalarına dokunulmaz.
- Parola, izinli adres listesi ya da VPN ile korunan sitelerde kopyayı yalnızca ziyaretçinin tarayıcısı saklar, aradaki vekil sunucular saklamaz. Uygulamaya giden isteklerde çerez ya da oturum bilgisi varsa yanıt için de aynısı geçerlidir.
- Tek sayfa uygulamalarında süre yalnızca gerçekten var olan dosyalara verilir; silinmiş bir dosyanın yerine dönen `index.html` saklanmaz.
- Verdiğiniz süre dolmadan bir tarayıcıdaki kopya geri alınamaz. Uzun süreyi yalnızca adı içeriğiyle birlikte değişen dosyalara verin.

**Cloudflare önbelleği.** Caddy ve panel kopya tutmaz; alan adınız Cloudflare vekilinden geçiyorsa kopyalar oradadır. **Önbelleği temizle…** yalnızca bu sitenin adlarını temizler, bölgedeki öteki sitelere dokunmaz. **Dağıtımdan sonra temizle** açıkken aynı iş başarılı her dağıtımdan sonra kendiliğinden yapılır; site bir uygulamaya bağlıysa uygulamanın dağıtımı sayılır. Temizleme başarısız olursa dağıtım başarılı kalır, neden denetim kaydına yazılır. Joker adlar (`*.ornek.com`) tek başına temizlenemez. Bunun için [DNS sağlayıcısı](ayarlar.md#dns) token'ında **Zone › Cache Purge › Purge** izni gerekir.

### Erişim günlüğü

Sitenin **Erişim günlüğü** sekmesi siteye gelen istekleri gösterir: zaman, yanıt kodu, istenen adres, ziyaretçinin IP adresi ve yanıtın süresi. Satırdaki düğme tarayıcıyı ve gelinen sayfayı da açar.

- Yanıta göre süzebilir (örneğin yalnız 5xx), adreste, IP'de, tarayıcıda ya da gelinen sayfada arayabilirsiniz. En yeni 500 eşleşme gösterilir. Süzgeç adres çubuğunda durur; bağlantıyı paylaşabilirsiniz.
- Kayıtlar 14 gün tutulur ve site başına en çok 110 MB yer kaplar. Eskiyen kayıtları panel her gece ayırır; az ziyaret alan sitede de süre aynıdır. **Günlüğü temizle…** hepsini, güvenlik duvarının bu istekler için yazdıklarıyla birlikte siler. Silinemeyen dosya kalırsa panel adını yazar.
- Çerezler, istek başlıkları ve parolalar yazılmaz. Adresteki ve gelinen sayfadaki `token`, `password`, `code` gibi değerlerin yerine `REDACTED` yazılır. Bir sırrı başka bir adla adreste taşıyan siteniz varsa **Adres sorgusunu da yaz** anahtarını kapatın: adresin `?` işaretinden sonraki bölümü hiç yazılmaz. Önceki kayıtlar değişmez.
- Günlük yeni ve eski her sitede açıktır. **İstekleri kaydet** kapatılınca kayıtlar silinir ve yeni istekler hiçbir yere yazılmaz. IP adresi kişisel veridir; gizlilik metninizde belirtin.
- Site bir vekilin arkasındaysa gerçek ziyaretçi adresi, vekile güvenildiğinde görünür: [Ön vekil](#ön-vekil).
- Dosyalar sunucuda `/var/log/caddy/site-<kimlik>.log` adındadır. Adı hiçbir siteye ait olmayan istekler ve panelin kendi istekleri `/var/log/caddy/access.log` dosyasındadır. O dosyaya da başlıklar ve çerezler yazılmaz; en çok 14 gün, 300 MB tutulur.

### Koruma

Sitenin **Koruma** sekmesinde iki ayar vardır: istek sınırı ve web uygulama güvenlik duvarı (WAF). İkisi de Caddy'nin bu özellikleri içeren bir derlemesiyle, **koruma bileşeniyle** çalışır. Bileşen bütün siteler için bir kez kurulur.

- **Kur…** yaklaşık 60 MB indirir ve Caddy'yi yeniden başlatır. Bütün siteler ve panel birkaç saniye yanıt vermez. Caddy'nin belleği yaklaşık 100 MB artar; sunucuda 256 MB boş bellek yoksa kurulum başlamaz. Yeni derleme açılmazsa panel eskisine döner.
- Yeni panel sürümü daha yeni bir derleme getirirse gece bakımında kurulur; yine birkaç saniyelik bir kesinti olur. **Ayarlar › Bağımlılıklar**'dan hemen de yenileyebilirsiniz.
- **Kaldır…** hiçbir sitede sınır ya da güvenlik duvarı açık değilken çalışır.
- **Koruma sessizce kalkmaz.** Bileşen çalışmıyorsa (yeni bir sunucuya geri yükleme, silinmiş ya da değişmiş dosya) istek sınırı olan ve **Engelle** seçili siteler korumasız açılmaz: 503 döner. **Yalnızca izle** seçili siteler ve kuralı olmayanlar çalışmayı sürdürür. "Çalışmayan site koruması" bildirimi gelir, panel bileşeni hemen ve olmazsa her gece yeniden kurmayı dener.
- Panel bileşenin çalıştığına ayar dosyasından değil, çalışan Caddy'nin kendisine bakarak karar verir. Bileşenin dosyası Caddy çalışırken silinirse koruma sürer, siteler açık kalır; panel yine bildirir ve dosyayı yerine koyar.

#### İstek sınırı

Her satıra bir yol ve sınır yazılır. Yollar [önbellek kurallarındaki](#önbellek) gibidir.

| Satır | Anlamı |
|---|---|
| `/login 10/1m` | Giriş sayfasına dakikada 10 istek |
| `/api/* 100/10s` | API'ye 10 saniyede 100 istek |
| `* 600/1m` | Bütün siteye dakikada 600 istek |

- Bir istek uyduğu bütün satırlarda sayılır. Bir satır en çok 1000 istek ve 1 saat olabilir.
- Sınırı aşan ziyaretçi, süre dolana kadar 429 kodunu, `Retry-After` başlığını ve kısa bir açıklama sayfasını alır.
- Ziyaretçiler IP adresiyle ayrılır; IPv6'da /64 ağı sayılır. Bir ofisin bütün çalışanları tek adresten çıkabilir: bütün siteye konan sınırı geniş tutun. Site bir vekilin arkasındaysa önce [vekile güvenin](#ön-vekil), yoksa bütün ziyaretçiler tek kişi sayılır.
- Bir sayfa resimleri ve betikleriyle birlikte onlarca istek gönderir.

#### Web uygulama güvenlik duvarı

SQL enjeksiyonu, XSS ve komut çalıştırma gibi bilinen saldırıları OWASP CRS kurallarıyla (birinci düzey) tanır. Bir ön süzgeçtir; uygulamayı güncel tutmanın yerini almaz.

- **Yalnızca izle** şüpheli istekleri yazar ama geçirir. Birkaç gün böyle çalıştırın, **Bulgular** düğmesiyle takılanlara bakın.
- **Engelle** saldırı sayılan isteği 403 koduyla ve kısa bir sayfayla geri çevirir.
- Sıradan bir istek takılıyorsa erişim günlüğünde isteğin ayrıntısını açın ve yazan kural numarasını **Atlanan kurallar** alanına ekleyin. Atlanan kural bütün sitede çalışmaz.
- Yazı düzenleyen uygulamalar biçimli yazıyı ve kod parçalarını sıradan iş olarak gönderir; **Engelle** seçiliyken yazılar kaydedilemez. Böyle bir uygulamada düzenleyicinin yollarını **Denetlenmeyen yollar** alanına yazın. WordPress için: `/wp-admin/*` ve `/wp-json/*`. Güvenlik duvarı bu yollara hiç bakmaz, sitenin kalanını denetlemeyi sürdürür; istek sınırı onlarda da geçerlidir.
- İsteğin adresine, başlıklarına ve gövdesinin ilk 128 KB'ına bakılır; gerisi denetlenmeden geçer. Yanıtlara ve resim, arşiv gibi ham dosyalara bakılmaz.
- Bulgular `/var/log/caddy/waf.log` dosyasında en çok 14 gün, 20 MB tutulur. Satırda kuralın numarası ve adı vardır; isteğin takılan parçası, bir parola olabileceği için yazılmaz. Dosyayı yalnız root ve Caddy okur. Sitenin erişim günlüğü kapalıysa bulgular sekmede görünmez.

### Yanıt başlıkları

Bir sitenin **Erişim ve yönlendirme** sekmesinde yazdığınız yanıt başlıkları uygulamanın gönderdiği aynı adlı başlığın yerine geçer. Aynı adı birden çok satıra yazarsanız değerler tek başlıkta birleştirilir. Tek değer alan başlıklar (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options` gibi) ikinci kez yazılamaz; kayıt, hangi satırın fazla olduğunu söyler.

Yönlendirmede yolun sonundaki `*`, altındaki her adresi kapsar. Hedef de `/*` ile bitiyorsa geri kalan yol oraya taşınır: `/eski/* /yeni/*` kuralı `/eski/a/b` adresini `/yeni/a/b` adresine gönderir. Adresin soru işaretinden sonraki kısmı (`?sayfa=2`) da taşınır. Hedefte `*` yalnız bu biçimde kullanılır.

### Site parolası

Bir sitenin **Erişim ve yönlendirme** sekmesinde verilen parola tarayıcının kendi kullanıcı adı ve parola penceresiyle (HTTP Basic) sorulur. Parola argon2id özeti olarak saklanır ve **panel tarafından denetlenir**: Caddy siteden bir şey sunmadan önce panele sorar.

- Aynı anda tek parola özeti hesaplanır; 8 istek en çok 5 saniye sırada bekler, fazlası 503 ve `Retry-After` alır. Doğru parolayı göndermiş bir tarayıcının sonraki istekleri yeniden hesap gerektirmez.
- Bir adres bir sitede 15 dakikada 10 yanlış parola gönderirse o sitede 15 dakika hiç bakılmadan reddedilir (429); doğru parola kilidi kaldırmaz, süre dolunca açılır. IPv6'da adres yerine /64 ağı sayılır (giriş, API anahtarı ve kurulum anahtarı sınırlarında da); aynı anda gelen aynı yanlış parola tek deneme sayılır.
- Bir siteye 15 dakikada gelen yanlış parola sayısı **Bildirimler › Kurallar**'daki hatalı giriş eşiğine ulaşırsa "Site parolası denemeleri" bildirimi gönderilir; en çok deneyen adresleri yazar.
- Parola korumalı siteler **panel çalışmıyorken açılmaz** (502): parola sorulamadığı için içerik de sunulmaz. Panelin güncellenmesi sırasında birkaç saniye böyledir.
- Panel kaldırılırken siteler bırakılırsa parolalar korunur: kaldırma betiği Caddy'nin yapılandırmasını, parolaları Caddy'nin kendisi denetleyecek biçimde çevirir. Panelin tuttuğu sınırlar (sıra, kilit, bildirim) panelle birlikte gider.

### Yayınlanmayan ve kapatılan adresler

- **Noktayla başlayan dosyalar yayınlanmaz.** Statik sitelerde ve statik uygulamalarda adı noktayla başlayan her dosya ve klasör (`.env`, `.env.production`, `.npmrc`, `.git`, `.htpasswd`…) hangi derinlikte olursa olsun 404 döner. Tek istisna en üstteki `.well-known` klasörüdür (sertifika doğrulaması, `security.txt`, uygulama bağlantıları); onun altında da noktalı adlar gizlidir.
- **Statik sitede adresler.** `/hakkimizda` adresi, o adda bir dosya yoksa `hakkimizda.html` dosyasını açar. Bulunmayan bir adres, sitenin en üst klasöründe `404.html` varsa o sayfayla (404 koduyla) yanıtlanır. Tek sayfa uygulaması seçeneği açıkken bulunmayan her adres `index.html` ile açılır.
- **Bir site panelin kendi portuna yönlendirilemez.** Hedefi bu sunucunun yerel adreslerinden biri ile panelin portu olan site, yol ve kapsayıcı yönlendirmeleri kaydedilmez (`127.0.0.1`, `localhost`, sunucunun kendi adresleri ve bunların `127.1`, `0x7f.0.0.1` gibi yazımları dahil). Yoksa panelin giriş sayfası o sitenin adıyla herkese açılır, panelin "Yalnız VPN" kısıtı aşılırdı.
- **Okunamayan site kuralı siteyi kapatır.** Bir sitenin kayıtlı erişim kuralları (parola, adres kısıtı, yönlendirmeler) okunamıyorsa site korumasız açılmaz: 503 döner, **Siteler** listesi ve sitenin sayfası bunu yazar. Kuralları yeniden kaydetmek siteyi açar.

### Yapılandırma yüklemesi

- **Sıra.** Bir site kaydedildiğinde panel önce sertifika dosyalarını yazar, sonra yapılandırmayı yükler, kullanılmayan dosyaları en son siler. Yüklenen yapılandırma hiçbir zaman olmayan bir dosyayı göstermez.
- **Caddy çalışmıyorsa** kayıt sırasında yapılandırma doğrulanır, dosyaya yazılır ve Caddy başlatılır.
- **Açılışta.** Panel açılırken yapılandırmayı yükleyemezse aralıkları uzatarak denemeyi sürdürür ve "Caddy yapılandırması yüklenemiyor" uyarısını verir; yükleme başarılı olunca uyarı kapanır.
- **Caddy'nin kabul etmediği site.** Caddy, daha önce kabul ettiği bir siteyi artık reddediyorsa (Caddy güncellemesinden ya da geri yüklemeden sonra olabilir) panel o siteyi bulur, 503 yanıtına alır ve adını veren bir uyarı açar; öteki siteler kaydedilmeye devam eder. Sitenin ayarlarını düzeltip kaydetmek siteyi açar. Reddedilen şey o an kaydettiğiniz değişiklikse hata hangi siteye ait olduğunu söyler ve değişiklik geri alınır.
- **Uzun bağlantılar.** Bir site kaydedilince açık WebSocket bağlantılarına 10 dakika tanınır, sonra kapanırlar ve istemci yeniden bağlanır. Süren indirme, yükleme ve canlı akışlar kesilmez, kendi sonlarına kadar sürer.
- **HTTP/3 kapalıdır.** Siteler HTTP/1.1 ve HTTP/2 ile sunulur; güvenlik duvarında 443/udp açılmaz.

## Sertifikalar

- **Yeni sitede.** Otomatik HTTPS ile eklenen sitede alan adı henüz bu sunucuya yönlenmemişse site, sertifika gelene kadar açılmaz. Caddy denemeyi kendisi sürdürür; ad yönlenince sertifika gelir. Sertifika gelmezse panel uyarı verir.
- **HTTPS açıldığında.** Çalışan bir sitede HTTPS'i düğmesinden ya da **Ayarlar** formundan açtığınızda panel sitenin her adı için sertifikanın gelmesini bekler ve sonucu işin günlüğüne yazar. Sertifika kuruluşu adı reddederse HTTPS yeniden kapatılır; site http üzerinden erişilir kalır. HTTPS'i zaten açık olan siteye yeni ad eklemek ötekileri etkilemez. Joker ad için DNS sağlayıcısı bağlı değilse iş hata verir. Aynı anda birden çok sitede HTTPS açarsanız istekler sıraya girer; bekleyen site kapatılmaz.
- **DNS sağlayıcısı bağlandığında ya da kaldırıldığında** panel Caddy yapılandırmasını hemen yeniden yükler; bekleyen joker sertifikalar o anda istenir.
- **Posta sunucusunun sertifikaları** listede "Posta" adıyla, kullanımda olarak görünür ve kullanılmayanlarla birlikte silinmez.
- **Panelin kendi aldığı sertifikalar.** DNS sağlayıcısı bağlıyken joker adların ve yalnız VPN'den erişilen sitelerin sertifikasını panel DNS üzerinden alır. Bu adlarda **Şimdi yenile…** de aynı yolu kullanır. Ada artık gerek kalmazsa (VPN kuralı kaldırıldı, site silindi) sertifika süresi dolana kadar saklanır ama kullanılmaz; herkese açılan sitenin sertifikasını yeniden Caddy alır.
- **Kullanılmayan sertifika.** Bir site silindiğinde ya da adı değiştiğinde panelin aldığı sertifika hemen silinmez; süresi dolana kadar saklanır. Ad geri gelirse yeni sertifika istenmez. Saklanan sertifikayı **Sertifikalar** sekmesinden kendiniz kaldırabilirsiniz.
- **Yenileme başarısız olursa** eski sertifika yerinde kalır. Panel ya da ajan yenilemenin ortasında yeniden başlarsa eski sertifika açılışta geri konur.

## Panel adresi

Panelin hangi adresten açıldığını belirler. Değişiklik paneli yeniden başlatır ve sizi yeni adrese götürür.

- **Alan adı**: önce bu sunucuya yönlenmelidir. Panel kaydetmeden önce adın nereye çıktığına bakar; başka bir adrese çıkıyorsa ya da kaydı yoksa değiştirmez ve nedenini yazar. Ad bir vekil sunucudan geçiyorsa **Yine de değiştir** ile sürdürebilirsiniz. Boş bırakılırsa panel sunucunun IP adresinden açılır.
- **Otomatik HTTPS**: alan adının sertifikası kendiliğinden alınır ve yenilenir. Düz http üzerinden açılmış oturumlar bu sırada kapanır.

Panelin düz http ile çalışmasının riskleri: [Panelin güvenliği](panel-guvenligi.md#düz-http-ile-çalışan-panel).

### Alan adı olmadan HTTPS

Hiçbir sertifika yetkilisi bir IP adresi için herkesin tanıdığı sertifika vermez; bu yüzden sertifikayı Caddy'nin sunucudaki kendi yetkilisi imzalar.

- **Tarayıcı uyarır.** Yetkiliyi tanımadığı için ilk açılışta "bağlantınız gizli değil" der; devam etmeyi seçersiniz. Bağlantı yine şifrelidir, ama uyarı varken karşıdaki sunucunun gerçekten sizinki olduğunu tarayıcı doğrulayamaz.
- **Uyarıyı kaldırmak için kök sertifikayı cihazınıza ekleyin.** **Siteler › Panel adresi › Kök sertifika › İndir** dosyayı (`atc-server-root.crt`) verir; işletim sisteminizin ya da tarayıcınızın güvenilir kök sertifikalarına eklersiniz. Kök sertifikanın anahtarı sunucudan çıkmaz. Paneli uygulama olarak kurmak ve tarayıcı bildirimleri de güvenilen bir sertifika ister.
- **Sertifika tek bir adres içindir**: seçeneği açarken paneli açtığınız adres (bulut sunucularında dışarıdan görünen adres). Sunucunun adresi değişirse ya da paneli başka bir adresinden açarsanız sekme bunu söyler; **Kaydet…** paneli o adrese taşır ve sertifikayı yeniden yazdırır.
- Sertifika birkaç saatliktir ve Caddy onu kendiliğinden yeniler; **Sertifikalar** sekmesinde görünmez, bitiş uyarısı da üretmez.
- **443 numaralı port dışarıdan erişilebilir olmalıdır** (sağlayıcının güvenlik duvarı dahil); kapalıysa panel açılmaz.
- Seçenek açıldığında **düz http üzerinden açılmış bütün oturumlar kapanır**: ağdan şifresiz geçmiş bir çerez HTTPS'te geçerli kalmaz.
- Sunucu yedekten başka bir makineye kurulursa Caddy'nin yetkilisi yeniden oluşur; kök sertifikayı yeniden indirip eklemeniz gerekir.

Panele ulaşamaz olursanız (443 kapalı, adres değişti) sunucuda şu komut paneli düz http'ye geri alır; siteler ve ayarlar yerinde kalır:

```bash
cd /opt/atc-server/current
sudo atc setup --no-ssl --yes
```

## Ön vekil

Ziyaretçiler Cloudflare ya da bir yük dengeleyici üzerinden geliyorsa **Siteler › Ön vekil** sekmesinde bunu belirtin. Böylece siteler, izin listeleri ve panelin giriş sınırları vekilin değil ziyaretçinin adresini görür. Güvenilen bir vekilin bildirdiği adres sorgusuz kabul edilir; bu yüzden yalnız gerçekten önünüzde duran vekile güvenin.

### Cloudflare

**Cloudflare'e güven** üç seçeneklidir:

| Seçenek | Ne yapar |
| --- | --- |
| Otomatik (varsayılan) | Panelin ve sitelerin alan adları yarım saatte bir ve her site değişikliğinde çözülür. Biri Cloudflare'in adresine çıkıyorsa Cloudflare'e güvenilir; hiçbiri çıkmıyorsa güvenilmez. |
| Her zaman | Cloudflare'in yayımladığı adreslere her durumda güvenilir. |
| Hiçbir zaman | Cloudflare'in bildirdiği adrese güvenilmez; siteler Cloudflare arkasındaysa bütün ziyaretçiler Cloudflare'in adresiyle görünür. |

- Cloudflare'in adres listesi haftada bir yenilenir.
- Önceki sürümlerde Cloudflare'e her kurulumda güvenilirdi. Güncellemeden sonra seçenek **Otomatik** olur; kullanılmakta olan bir sunucu, alan adları ilk kez çözülene kadar eskisi gibi güvenmeye devam eder. Ad sunucuları yanıt vermezse durum değişmez: bilinmeyen bir şey yüzünden güven ne verilir ne alınır.
- Sunucu Cloudflare arkasında değilken güvenilmemesinin nedeni: Cloudflare üzerinden istek gönderebilen herkes (kendi Cloudflare hesabı ya da Workers ile) sunucunuza Cloudflare'in adresinden ulaşır ve ziyaretçi adresini istediği gibi yazabilir.

**Cloudflare arkasındaki sunucuda da aynı açık vardır**: Cloudflare'in adresinden gelen istek sizin hesabınızdan mı geldi, başkasının hesabından mı, adresten anlaşılmaz. Sekme bu durumda "Cloudflare'in bildirdiği adres doğrulanmıyor" uyarısını gösterir. Kapatmak için:

1. Cloudflare'de SSL/TLS kipini **Full (strict)** yapın ve **Authenticated Origin Pulls**'u açın.
2. **Cloudflare istemci sertifikası › Zorunlu kıl…** ile yetkili sertifikasını (PEM) yapıştırın: Cloudflare'in Authenticated Origin Pulls belgesindeki yetkili ya da Cloudflare'e kendi istemci sertifikanızı yüklediyseniz onu imzalayan yetkili.

Bundan sonra Cloudflare'in adreslerinden gelen ve o yetkilinin imzaladığı sertifikayı göstermeyen bağlantılar TLS kurulurken reddedilir, aynı adreslerden gelen düz HTTP istekleri HTTPS'e yönlendirilir (bu yüzden **Flexible** kipi çalışmaz). Başka adreslerden gelen bağlantılar etkilenmez. Cloudflare'in ortak yetkilisi bütün Cloudflare müşterileri için aynıdır: yalnız sizin hesabınızı kabul etmek için Cloudflare'e kendi istemci sertifikanızı yükleyin ve burada onu imzalayan yetkiliyi verin. Yetkilinin süresi dolarsa sertifika istenmez ve sekme bunu yazar.

### Diğer vekiller ve okunan başlık

- **Diğer vekiller**: her satıra bir adres ya da ağ (`203.0.113.7`, `10.0.0.0/24`). Yalnız kendi yönettiğiniz vekilleri yazın; bu adreslerden gelen istekler ziyaretçinin adresini kendileri bildirir. `/8`'den geniş ağ kabul edilmez. Boşsa hiçbirine güvenilmez.
- **Yalnız `X-Forwarded-For` okunur**: başlık sondan başa doğru okunur, güvenilen vekiller atlanır. `CF-Connecting-IP` kullanılmaz; çünkü Cloudflare olmayan bir vekil bu başlığı ziyaretçiden geldiği gibi geçirebilir ve herkes adresini sahteleyebilirdi.
- Siteye ve panele zincir değil, yalnız ziyaretçinin adresi gider. Panele giden istekte Caddy, `APP_KEY`'den türetilen bir imzayı `x-atc-proxy` başlığında gönderir; bu imza yoksa `X-Forwarded-For` yok sayılır ve bağlantının kendi adresi kullanılır.
- VPN kısıtı her zaman bağlantının kendi adresine bakar ([VPN](vpn.md)).
- `/api/health` adresinin ayrıntılı yanıtı (`?deep=1`, `?usage=1`) yalnız sunucunun kendisinden ve panelin kendi portundan sorulduğunda verilir; bir vekilin "ziyaretçi 127.0.0.1" demesi yetmez.

### Caddy ayarları

**Siteler › Ön vekil** sekmesindeki **Caddy ayarları** bütün siteler için geçerlidir.

#### Sertifika e-postası

Adres verilmediğinde sertifikalar yalnızca Let's Encrypt'ten alınır. Bir adres yazdığınızda bu adres Let's Encrypt ve ZeroSSL hesaplarına bildirilir; Let's Encrypt sertifika veremediğinde (sınır aşımı, kesinti) ZeroSSL denenir. Var olan sertifikalar değişmez.

#### Özel istek başlıkları

Caddy, adında alt çizgi ya da nokta bulunan istek başlıklarını (`x_api_key`, `x.trace.id`) uygulamaya iletmeden atar. Uygulamanız böyle bir başlık bekliyorsa adını bu listeye yazın. Tire içeren adlar (`X-Api-Key`) her zaman iletilir ve listeye yazılmaz. Bilinmesi gereken iki sınır:

- Listede olmayan alt çizgili ve noktalı başlıklar sessizce atılır; istek reddedilmez.
- Bir isteğin başlıkları toplam 16 KiB'ı aşarsa (çoğunlukla çok büyük çerezler) istek 431 yanıtıyla reddedilir. Bu sınır panelden değiştirilemez.
