# REST API

Panelin REST API'si betiklerin ve başka sistemlerin paneli anahtarla kullanmasını sağlar. Yazma istekleri panelin kendi işlemlerini çalıştırır: aynı denetimler, aynı işler, aynı denetim kayıtları. İkinci bir uygulama yoktur.

## Anahtar oluşturma

1. **Ayarlar › API** sekmesinde **Anahtar ekle…** düğmesine basın.
2. Bir ad verin (en çok 40 karakter; harf, rakam, boşluk, nokta, tire). Aynı adda iki anahtar olamaz.
3. Bölümler için izin seçin: **Yok**, **Okuma** ya da **Yazma**. En az bir bölümde okuma ya da yazma seçmelisiniz.
4. İsterseniz **Geçerlilik süresi** seçin: süresiz, 1, 7, 30, 90 ya da 365 gün.
5. İsterseniz **İzinli adresler** yazın: her satıra bir IP adresi ya da aralık (`203.0.113.10`, `10.0.0.0/8`), en çok 20 satır. Boşsa anahtar her adresten kullanılır; doluysa başka adresten gelen istek 403 alır.
6. **Anahtarı oluştur**'a basın. Anahtar `atc_` ile başlar ve **yalnız bu pencerede bir kez gösterilir**. Panel yalnız SHA-256 özetini ve ilk karakterlerini saklar; kaybederseniz anahtarı iptal edip yenisini oluşturun.

En çok 50 anahtar olabilir.

## İzinler

Her bölüm için okuma ve yazma ayrı verilir. Yazma, aynı bölümün okumasını da kapsar.

| Bölüm | Okuma | Yazma |
| --- | --- | --- |
| `server` | Sunucu bilgisi: sürüm, kullanım, açık uyarı sayısı, panel güncellemesinin durumu | Paneli güncelleme |
| `alerts` | Açık uyarılar | yok (yalnız okuma) |
| `sites` | Siteler | Statik siteyi Git kaynağından dağıtma |
| `apps` | Uygulamalar ve süreçleri | Dağıtma, başlatma, durdurma, yeniden başlatma, kesintisiz yenileme |
| `docker` | Kapsayıcılar | Kapsayıcıyı başlatma, durdurma, yeniden başlatma |
| `databases` | Veritabanlarının listesi; yedek tutan bir panel için günlükleri ve tam kopyaları. **Verinin tamamını okur** | Yedek sunucuya devretme, kendiliğinden devralma, tanıklık |
| `services` | Sistem servisleri | Servisi başlatma, durdurma, yeniden başlatma |
| `backups` | Yedek depoları ve son çalışmalar | Şimdi yedek alma |
| `jobs` | Bir işin durumu ve günlüğü | yok (yalnız okuma) |

Gereken izin yoksa istek 403 ve `{"error":"scope","needed":"…"}` döner. İzinler anahtar oluşturulurken verilir, sonradan değiştirilmez.

## İstek biçimi

- Taban yol `/api/v1`. Örnek: `https://panel.example.com/api/v1/sites`.
- Anahtar her istekte `Authorization: Bearer atc_...` başlığında gider. Tarayıcı oturumu çerezi kabul edilmez; CSRF gerekmez.
- İstek ve yanıt gövdesi JSON'dur. Gövde en çok 64 KB; fazlası 413 alır. Gövdedeki ve adresteki (`?limit=`, `?after=`) bilinmeyen alanlar reddedilir (400); sorgu alanı tanımlamayan bir uç noktaya sorgu alanı gönderilmez.
- Dağıtma ve yedek gibi uzun işler bir `jobId` döndürür; `GET /api/v1/jobs/{id}` ile durumu ve günlüğü okunur (`?after=` kaçıncı satırdan itibaren okunacağını verir). `notReady`, iş bittiğinde sağlık denetimi daha sonuçlanmamış servisleri, `warnings` ise iş başarıyla bitse de eksik kalanları sayar (geri yüklemede yerine gelmeyenler). `jobs:read` izni bütün işlerin günlüğünü okur; yalnız gereken anahtara verin. Yanıtı alamadan bağlantı koparsa isteği yinelemeden önce işlere bakın: aynı hedefte iş sürüyorsa yinelenen istek 409 alır, bittiyse yeni bir iş başlatır.
- Hata yanıtı `{"error": "..."}` biçimindedir. Geçersiz alanlar ayrıca `fieldErrors` içinde adlarıyla yazar. Kodlar: 400 (geçersiz ya da bilinmeyen alan), 401 (anahtar yok, geçersiz ya da süresi dolmuş), 403 (izin ya da adres), 404 (olmayan yol ya da kayıt), 405 (yol var ama bu yöntemle değil), 409 (aynı hedefte başka bir iş sürüyor ya da istek o durumda yapılamaz), 413 (gövde çok büyük), 429 (sınır aşıldı), 500 (panelin kendi hatası; ayrıntı panel günlüğünde), 502 (sunucu ajanına ulaşılamıyor), 503 (sunucu meşgul; `Retry-After` başlığı kaç saniye sonra yeniden denenebileceğini söyler), 504 (ajan zamanında yanıt vermedi). 409, 502, 503 ve 504 yanıtlarında `reason` alanı da bulunur: `conflict`, `unreachable`, `busy`, `timeout`. Gövde almayan bir uca gönderilen her alan 400 `invalid_body` ile reddedilir.
- `/apps` yanıtlarındaki `processKnown` alanı, süreç yöneticisinin (pm2) yanıt verip vermediğini söyler. `false` ise `process` alanı `null` gelir ama bu uygulamanın sürecinin olmadığı anlamına gelmez: durum okunamamıştır, kısa süre sonra yeniden sorun.
- Olmayan bir uygulama ya da site kimliğine yapılan istek, okuma da yazma da olsa 404 döner (izin varsa). Statik olmayan bir sitenin dağıtımı 409 ve `not_a_static_site` alır: öyle bir site kendi uygulaması olarak dağıtılır.
- `POST /server/update` paneli bulduğu en yeni sürüme geçirir; `version` alanı verilirse yalnız o sürüme. Yeni sürüm yoksa 409 `up_to_date`, en yeni sürüm başkaysa 409 `other_version` döner. Güncelleme süren işler bitince başlar ve panel bu sırada kısa süre yanıt vermez; sonucunu `GET /server/update` ile izleyin.
- Adresteki kimlik harf ya da rakamla başlar ve yalnız harf, rakam, `_`, `.`, `:`, `-` içerir; başka bir karakter 400 alır.

## Liste sayfalama

`/sites`, `/apps` ve `/containers` listeleri sayfalanır:

- `limit`: sayfadaki kayıt sayısı, 1 ile 500 arası, varsayılan 100.
- `offset`: baştan atlanacak kayıt sayısı, varsayılan 0.
- Yanıt gövdesi düz bir dizidir. Toplam kayıt sayısı `X-Total-Count` başlığında gelir; sonraki sayfa varsa `Link: <...>; rel="next"` başlığı onun adresini verir.

## Sınırlar

- Anahtar başına dakikada 120 istek. Aşılırsa 429 ve `retryAfter` (saniye) döner. Veritabanı günlüğünün parçaları (`GET /databases/{id}/log/{piece}`) bu sayıma girmez.
- Hatalı ya da eksik anahtarla bir adresten 20 deneme olursa o adres 15 dakika engellenir (429).
- Anahtarın son kullanımı (zaman ve adres) en çok dakikada bir yazılır.

## OpenAPI belgesi

`https://panel.example.com/api/v1/openapi.json` adresindeki OpenAPI 3.1 belgesi bütün uç noktaları, izinlerini ve şemalarını verir. Belge anahtarsız okunur; uç noktalar anahtar ister. **Ayarlar › API** sekmesindeki "API belgesi" kartı da uç noktaları, adres kopyalama ve örnek komutla birlikte listeler.

## Örnekler

Siteleri listeleyin (ilk 20 kayıt):

```bash
curl -s -H "Authorization: Bearer atc_..." \
  "https://panel.example.com/api/v1/sites?limit=20"
```

Bir uygulamayı Git kaynağından dağıtın ve işin durumuna bakın:

```bash
curl -s -X POST -H "Authorization: Bearer atc_..." \
  https://panel.example.com/api/v1/apps/APP_ID/deploy
# {"ok":true,"jobId":"..."}

curl -s -H "Authorization: Bearer atc_..." \
  https://panel.example.com/api/v1/jobs/JOB_ID
```

Şimdi yedek alın (yalnız belirli depolara):

```bash
curl -s -X POST -H "Authorization: Bearer atc_..." \
  -H "Content-Type: application/json" \
  -d '{"repos":["REPO_ID"]}' \
  https://panel.example.com/api/v1/backups/run
```

## Denetim günlüğü

API ile yapılan her değişiklik denetim günlüğüne **API: anahtar adı** aktörüyle yazılır (**Ayarlar › Denetim günlüğü**). Anahtarı hangi hesabın oluşturduğu, anahtarın oluşturulma kaydında yazar.

## İptal

Anahtarın menüsünden **İptal et…** anahtarı siler. Onu kullanan betikler hemen 401 almaya başlar; yaptığı işlerin denetim kayıtları kalır.
