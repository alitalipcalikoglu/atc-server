# Siteler ve sertifikalar

Bu belge **Siteler** sayfasındaki sitelerin ziyaretçiye nasıl sunulduğunu ve sertifikaların nasıl yönetildiğini anlatır. Siteleri Caddy sunar; Caddy'nin yapılandırmasını panel üretir, elle düzenlenmez.

## Alan adları

- **Hangi site yanıt verir.** Tam yazılmış ad her zaman joker addan önce gelir: bir sitede `*.ornek.com`, ötekinde `api.ornek.com` varsa `api.ornek.com` isteklerini ikinci site alır; sitelerin eklenme sırası sonucu değiştirmez.
- **Hiçbir siteye ait olmayan ad.** Sunucuya gelen ama hiçbir sitede yazılı olmayan bir ad 404 yanıtı alır; panelin giriş sayfası böyle bir adla açılmaz.
- **Türkçe ve başka alfabelerdeki adlar.** `çiçek.com` ya da `пример.рф` gibi adları yazıldığı gibi girebilirsiniz. Panel adı DNS'in ve sertifikaların kullandığı biçimde (`xn--iek-1lab.com`) saklar, listede ve formda okunur biçimiyle gösterir. İki biçim aynı addır.

## Derlenen statik siteler

Astro, Vite, Eleventy, VitePress ya da dışa aktarılan Next.js gibi araçlarla üretilen bir sitenin yayımlanacak dosyaları depoda durmaz; derlemeyle oluşur. Statik sitenin **Dağıtım** sekmesindeki **"Yayımlamadan önce derle"** anahtarı bunu panele bırakır. Her dağıtımda (elle, arşivle ya da push ile) sıra şöyledir:

1. Kaynak yeni bir sürüm klasörüne alınır.
2. Yazdığınız komutlar sırayla çalışır. Önerilen komutlar `npm ci --include=dev` ve `npm run build`; projede pnpm, yarn ya da bun kullanılıyorsa kurulum adımı onu tanır.
3. Çıktı klasörü (`dist`, `build`, `out`, `_site`…) sürümün kendisi olur; kaynak kod, `node_modules` ve `.env` silinir.
4. Site yeni sürüme geçer. Bir adım başarısız olursa yayındaki sürüme dokunulmaz.

Sunucuda bu site için sürekli çalışan bir uygulama kalmaz; dosyaları Caddy sunar. Eski sürüme dönmek derleme gerektirmez.

- **Derleme hesabı.** Komutlar sitenin kendi Linux hesabıyla (`site-<kimlik>`) çalışır. Bu hesap sertifikaları, panelin dosyalarını ve uygulamaların klasörlerini okuyamaz. Paket önbelleği `/srv/site-builds/<kimlik>` klasöründedir. Site silinince hesap da klasör de silinir.
- **Ortam değişkenleri** veritabanında şifreli saklanır. Derleme aracı onları sayfalara yazabilir (`VITE_…`, `PUBLIC_…`); yazılan değeri siteyi açan herkes görür.
- **Çıktı dışarı çıkamaz.** Çıktı klasörü ya da içindeki bir bağlantı sürümün dışını gösteriyorsa dağıtım durur.
- Sunucuda çalışan kodu olan projeler (API, sunucuda üretilen sayfalar) uygulama olarak kurulmalıdır.

## Kapalı ve yanıt vermeyen siteler

- **Kapatılan site 503 döner.** Devre dışı bıraktığınız sitenin adı başka bir siteye ya da panele düşmez; ziyaretçi 503 yanıtı alır. Kapalı site için sertifika istenmez.
- **Hedef yanıt vermiyorsa.** Uygulama ya da hedef sunucu yanıt vermediğinde ziyaretçi boş bir hata yerine Türkçe ve İngilizce kısa bir sayfa görür (502, 503, 504). Hedef bu sunucudaki bir uygulamaysa Caddy yanıtı en çok 5 saniye bekler; uygulamanın yeniden başladığı kısa aralıkta istekler hata almaz.
- **Hedef adresi.** Hedef `127.0.0.1:3000` ya da `https://10.0.0.5:8443` biçiminde yazılır; kapı numarası 1 ile 65535 arasında olmalıdır. Site formu ve yol kuralları aynı denetimi yapar.

## Önbellek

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

**Cloudflare önbelleği.** Caddy ve panel kopya tutmaz; alan adınız Cloudflare vekilinden geçiyorsa kopyalar oradadır. **Önbelleği temizle…** yalnızca bu sitenin adlarını temizler, bölgedeki öteki sitelere dokunmaz. **Dağıtımdan sonra temizle** açıkken aynı iş başarılı her dağıtımdan sonra kendiliğinden yapılır; site bir uygulamaya bağlıysa uygulamanın dağıtımı sayılır. Temizleme başarısız olursa dağıtım başarılı kalır, neden denetim kaydına yazılır. Joker adlar (`*.ornek.com`) tek başına temizlenemez. Bunun için [DNS sağlayıcısı](sunucu.md#dns-sağlayıcısı-ve-joker-sertifika) token'ında **Zone › Cache Purge › Purge** izni gerekir.

## Yanıt başlıkları

Bir sitenin **Erişim ve yönlendirme** sekmesinde yazdığınız yanıt başlıkları uygulamanın gönderdiği aynı adlı başlığın yerine geçer. Aynı adı birden çok satıra yazarsanız değerler tek başlıkta birleştirilir. Tek değer alan başlıklar (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options` gibi) ikinci kez yazılamaz; kayıt, hangi satırın fazla olduğunu söyler.

## Caddy ayarları

**Siteler › Ön vekil** sekmesindeki **Caddy ayarları** bütün siteler için geçerlidir.

### Sertifika e-postası

Adres verilmediğinde sertifikalar yalnızca Let's Encrypt'ten alınır. Bir adres yazdığınızda bu adres Let's Encrypt ve ZeroSSL hesaplarına bildirilir; Let's Encrypt sertifika veremediğinde (sınır aşımı, kesinti) ZeroSSL denenir. Var olan sertifikalar değişmez.

### Özel istek başlıkları

Caddy, adında alt çizgi ya da nokta bulunan istek başlıklarını (`x_api_key`, `x.trace.id`) uygulamaya iletmeden atar. Uygulamanız böyle bir başlık bekliyorsa adını bu listeye yazın. Tire içeren adlar (`X-Api-Key`) her zaman iletilir ve listeye yazılmaz. Bilinmesi gereken iki sınır:

- Listede olmayan alt çizgili ve noktalı başlıklar sessizce atılır; istek reddedilmez.
- Bir isteğin başlıkları toplam 16 KiB'ı aşarsa (çoğunlukla çok büyük çerezler) istek 431 yanıtıyla reddedilir. Bu sınır panelden değiştirilemez.

## Sertifikalar

- **Yeni sitede.** Otomatik HTTPS ile eklenen sitede alan adı henüz bu sunucuya yönlenmemişse site, sertifika gelene kadar açılmaz. Caddy denemeyi kendisi sürdürür; ad yönlenince sertifika gelir. Sertifika gelmezse panel uyarı verir.
- **HTTPS açıldığında.** Çalışan bir sitede HTTPS'i düğmesinden ya da **Ayarlar** formundan açtığınızda panel sitenin her adı için sertifikanın gelmesini bekler ve sonucu işin günlüğüne yazar. Sertifika kuruluşu adı reddederse HTTPS yeniden kapatılır; site http üzerinden erişilir kalır. HTTPS'i zaten açık olan siteye yeni ad eklemek ötekileri etkilemez. Joker ad için DNS sağlayıcısı bağlı değilse iş hata verir. Aynı anda birden çok sitede HTTPS açarsanız istekler sıraya girer; bekleyen site kapatılmaz.
- **DNS sağlayıcısı bağlandığında ya da kaldırıldığında** panel Caddy yapılandırmasını hemen yeniden yükler; bekleyen joker sertifikalar o anda istenir.
- **Posta sunucusunun sertifikaları** listede "Posta" adıyla, kullanımda olarak görünür ve kullanılmayanlarla birlikte silinmez.
- **Panelin kendi aldığı sertifikalar.** DNS sağlayıcısı bağlıyken joker adların ve yalnız VPN'den erişilen sitelerin sertifikasını panel DNS üzerinden alır. Bu adlarda "Sertifikayı yenile" de aynı yolu kullanır.
- **Kullanılmayan sertifika.** Bir site silindiğinde ya da adı değiştiğinde panelin aldığı sertifika hemen silinmez; süresi dolana kadar saklanır. Ad geri gelirse yeni sertifika istenmez. Saklanan sertifikayı **Sertifikalar** sekmesinden kendiniz kaldırabilirsiniz.
- **Yenileme başarısız olursa** eski sertifika yerinde kalır. Panel ya da ajan yenilemenin ortasında yeniden başlarsa eski sertifika açılışta geri konur.

## Yapılandırma yüklemesi

- **Sıra.** Bir site kaydedildiğinde panel önce sertifika dosyalarını yazar, sonra yapılandırmayı yükler, kullanılmayan dosyaları en son siler. Yüklenen yapılandırma hiçbir zaman olmayan bir dosyayı göstermez.
- **Caddy çalışmıyorsa** kayıt sırasında yapılandırma doğrulanır, dosyaya yazılır ve Caddy başlatılır.
- **Açılışta.** Panel açılırken yapılandırmayı yükleyemezse aralıkları uzatarak denemeyi sürdürür ve "Caddy yapılandırması yüklenemiyor" uyarısını verir; yükleme başarılı olunca uyarı kapanır.
- **Caddy'nin kabul etmediği site.** Caddy, daha önce kabul ettiği bir siteyi artık reddediyorsa (Caddy güncellemesinden ya da geri yüklemeden sonra olabilir) panel o siteyi bulur, 503 yanıtına alır ve adını veren bir uyarı açar; öteki siteler kaydedilmeye devam eder. Sitenin ayarlarını düzeltip kaydetmek siteyi açar. Reddedilen şey o an kaydettiğiniz değişiklikse hata hangi siteye ait olduğunu söyler ve değişiklik geri alınır.
- **Uzun bağlantılar.** Her yüklemeden sonra eski bağlantılara 10 dakika tanınır. 10 dakikadan uzun süren bir indirme, yükleme ya da WebSocket bağlantısı, o sırada bir site kaydedilirse kesilir; istemci yeniden bağlanır.
- **HTTP/3 kapalıdır.** Siteler HTTP/1.1 ve HTTP/2 ile sunulur; güvenlik duvarında 443/udp açılmaz.
