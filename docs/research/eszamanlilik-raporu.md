# Eşzamanlılık, bekletme ve yarış durumları raporu

Tarih: 2026-12-19, güncelleme 2026-12-20 · Kapsam: panel (`src/`) ve root ajan (`agent/src/`), sürüm 1.29.0'a giden kod.

Bu rapor dört soruyu cevaplar:

1. Hangi iş isteğin içinde (anında), hangisi arka planda yapılıyor?
2. Hangi iş makineyi ya da gelen istekleri bekletiyor, kilitliyor?
3. Hangisi senkron, hangisi asenkron?
4. İki işin araya girmesiyle (yarış durumu) bozulabilecek yerler nereler, hangisi korunuyor ve testli, hangisi açık?

Sonunda iyileştirme seçenekleri maliyet, artı, eksi, fayda ve zararlarıyla değerlendirilir.

## 1. Kısa özet

- **Panel**, tek bir Node süreci, yani tek bir olay döngüsü (event loop). Bir istek ya da zamanlanmış görev olay döngüsünü tutarsa, o sırada gelen her istek bekler. Bu yüzden asıl ölçüt şudur: hiçbir iş olay döngüsünü uzun süre tutmamalı.
- **Ajan**, root olarak çalışan ayrı bir Node süreci. Panel ona Unix soket üzerinden iş (op) gönderir. Ağır komutlar (derleme, restic, dosya kopyalama) ajanın da dışında çalışır. Bunlar ayrı bir systemd dilimindeki (slice) işçi süreçlerdir; `nice 19`, `ionice` boşta sınıfı (`-c3`), düşük IO ağırlığı ve bellek sınırıyla başlatılır.
- **Veritabanı**, SQLite. better-sqlite3 ile senkron çalışır, WAL kipindedir. Sorgular kısa olduğu için senkron olması bir sorun değil. Uzun sürebilecek silmeler artık parça parça yapılıyor ve parçalar arasında olay döngüsüne sıra veriliyor.
- **Uzun işler** (dağıtım, yedek, geri yükleme, imaj çekme, kurulum) "iş" (job) olarak arka planda çalışır. İstek hemen döner, sayfa işin günlüğünü canlı izler.
- **İstek içinde uzun bekleyen işlem kalmadı (1.29.0).** VPN uygulama, uygulama ve site silme, bağımlılık denetimi ve sistem dili artık arka plan işi. 1,5 saniyede bitenler hemen cevaplanıyor, uzun sürenler iş penceresinde izleniyor ve durdurulabiliyor (Bölüm 6, 7.1).
- **Yarış durumları:** 21 aday incelendi. Orta olasılıklı ve korumasız olanların tamamı bu çalışmada düzeltildi ve her birine regresyon testi eklendi. Açık kalanlar düşük olasılıklı; Bölüm 5.3'te gerekçeleriyle listelendi.

## 2. Senkron ve asenkron: neyin neyi beklettiği

| Tür | Olay döngüsünü tutar mı? | Gelen istekleri bekletir mi? | Örnek |
|---|---|---|---|
| Senkron SQLite sorgusu | Evet, sorgu süresince | Evet, çok kısa (ms) | Her sayfa okuması, her kayıt |
| Senkron dosya işlemi (`*Sync`) | Evet | Evet, çok kısa | Yedek arşivi klasörü açma (`mkdirSync`), görünüm kopyası |
| `await agent.call(...)` | Hayır | Yalnızca o isteği | Servis durdurma, güvenlik duvarı kuralı |
| İş (`startJob`) | Hayır | Hayır, istek hemen döner | Dağıtım, yedek, imaj çekme |
| Zamanlanmış görev | Senkron kısımları kadar | Senkron kısımları kadar | Gece bakımı, kural denetimleri |
| Ajan işçi süreci | Ajan döngüsünü tutmaz | Hayır | Derleme, restic, `fs.transfer` |

Kural: `await` edilen iş, beklerken başka istekleri engellemez. Engelleyen yalnızca `await`'siz uzun hesaplama ve büyük senkron sorgulardır.

## 3. Anında (istek içinde) yapılan ve arka planda yapılan işler

### 3.1 Arka plan işleri (job)

İşlerin hepsi `startJob` ile başlar. Günlükleri veritabanına yazılır, sayfa canlı izler ve panel yeniden başlarsa yarım kalan iş "kesildi" olarak kapanır. "Tekil" işaretli türden aynı anda yalnızca bir iş çalışabilir; ikincisi reddedilir.

**Dağıtım ve uygulamalar**

| İş türü | Tekil | Ağır |
|---|---|---|
| `deploy:app:<id>`, `deploy:site:<id>` | evet | evet |
| `app.script:<id>` | evet | hayır |
| `runtime.install` | evet | hayır |

**Yedekler**

| İş türü | Tekil | Ağır |
|---|---|---|
| `backup.run`, `backup.restore`, `backup.restore-item`, `backup.check`, `backup.pull-dump` | evet | evet |
| `backup.forget`, `backup.wipe`, `restic.install` | evet | hayır |

**Veritabanları:** `db.provision`, `db.update`, `db.password`, `db.dump`, `db.restore` (her biri `:<id>` ile). Hepsi tekil, hiçbiri ağır değil.

**Docker ve mağaza**

| İş türü | Tekil | Ağır |
|---|---|---|
| `docker.pull:<imaj>` | hayır | evet |
| `docker.stack:<ad>`, `docker.create`, `docker.recreate` | evet | evet |
| `store.install:<yığın>`, `store.update:<yığın>` | evet | evet |
| `docker.install` | evet | hayır |

**Sertifikalar:** `caddy.cert:<alan>` ve `dns.cert:<ad>`. Tekil, ağır değil.

**Sistem:** `apt.upgrade` tekil ve ağır. `system.swap`, `quota.enable`, `fail2ban.install`, `vpn.install`, `remotedisk.apply`, `rclone.install` tekil, ağır değil.

**Dosya yöneticisi:** `files.copy`, `files.move`, `files.extract`, `files.compress` ağır; `files.delete` ve `files.perms` ağır değil. Bu türler tekil değil, ama artık **yol sahipliği** var: aynı yolda (ya da biri ötekinin içinde olan yollarda) aynı anda iki iş çalışamaz.

Ağır işler için iki kural geçerli:

- Aynı anda en fazla 2 ağır iş çalışır; sonrakiler sırayla bekler.
- Bir ağır işin içinden başlatılan iş sıra beklemez. Örneğin mağaza güncellemesinin önce aldığı yedek; beklese, iki iş birbirini bekleyip kilitlenebilirdi.

Dosya işlemleri (`quickOrJob`) karma çalışır: iş 1,5 saniyede biterse cevap istek içinde gelir, bitmezse sayfa işi izlemeye geçer.

### 3.2 Zamanlanmış görevler

Görevler dakikalık bir saatle çalışır. Önceki çalışması sürmekte olan bir görev o dakika atlanır. Panel kapalıyken ya da olay döngüsü tutulduğu için kaçırılan dakikalar, son 6 saate kadar telafi edilir: her görev bir kez, gecikmeli olarak çalışır.

| Görev | Zaman |
|---|---|
| Yedek ve yedek denetimi | Kullanıcının ayarı |
| Gece bakımı (kayıt budama, veritabanı bakımı, günlük sınırları) | 04:45 |
| Panel güncelleme denetimi | 04:23 |
| Mağaza imaj denetimi | 04:41 |
| Görev geçmişi budama | 03:17 |
| Wildcard sertifika denetimi | 6 saatte bir |
| Sertifika ve güncelleme kuralları | Saatte bir |
| Uygulama diski, disk ve servis kuralları | 5 dakikada bir |
| Bildirim kuyruğu, uygulama kullanımı, erişilebilirlik denetimleri, görev çıktıları, iş kuyruğu yeniden deneme, ajan ve uzak disk kuralları | Her dakika |

### 3.3 Sürekli çalışan döngüler

**Panel**

- Kaynak ölçümü: 5 sn'de bir. Makine yoğunsa ve canlı grafik açık değilse 15 sn'de bir. Bir sonraki ölçüm, önceki bittikten sonra zamanlanır; ölçümler üst üste binmez.
- Kapsayıcı sitelerin eşlenmesi: 5 sn'de bir.
- Önbellek süpürmesi: 60 sn'de bir.
- İş günlüklerinin yazılması: 300 ms'de bir.
- Olay döngüsü gecikme ölçümü: dakikada bir özet.

**Canlı akışlar (SSE)**

- `/api/live` için ajan tarafında tek bir akış açılır ve tüm sekmeler onu paylaşır. Son sekme kapanınca akış 30 sn daha açık kalır.
- İş günlüğü, journal ve kapsayıcı/uygulama günlük akışları istek başına bir ajan akışı açar.
- Yetişemeyen bir istemcinin kuyruğu 256 KB'ı geçince akışı kapatılır. Böylece yavaş bir istemci panelin belleğini şişiremez.

**Ajan**

- Yarım kalan yüklemelerin süpürülmesi: 60 sn'de bir.
- Bağlantısı kopmuş terminal oturumlarının toplanması: 30 sn'de bir.

### 3.4 İstek içinde (anında) yapılan işler

Çoğu düğme işlemi istek içinde ajanı çağırır ve sonucu bekler: servis başlatma/durdurma, güvenlik duvarı kuralı, SSH ayarı, kullanıcı işlemleri ve site kaydetme (Caddy yükleme dahil). Bunlar saniyeler sürer.

Uzun sürebilenler Bölüm 6'da listelendi.

## 4. Bekletme ve kilitlenme kaynakları

### 4.1 Olay döngüsünü tutabilecek işler (panel)

| İş | Ne zaman | Süre | Durum |
|---|---|---|---|
| Büyük silmeler (denetim kaydı, metrik, kullanım, erişilebilirlik örnekleri, görev geçmişi, giriş denemeleri, bildirimler) | Gece bakımı, her dakika | Eskiden birikime göre saniyeler | **Çözüldü:** 2000 satırlık parçalar, aralarda sıra veriliyor (`deleteInChunks`, testli) |
| Eski dağıtım kayıtlarının silinmesi | Gece bakımı | Birikime göre | **Çözüldü:** parçalı |
| Metrik ortalaması (`rollup`) | Dakikada bir | Panel günlerce kapalı kaldıysa büyük | **Çözüldü:** satırlar her seferinde yeniden kopyalanmıyor; okuma, adım başına en fazla 60 dakikalık (yaklaşık 720 satır) parçalarla yapılıyor, her parça kendi transaction\'ında |
| `VACUUM` (tam) | İlk gece bir kez, dosya 256 MB'tan küçükse | 10 MB dosyada < 1 sn | Bilerek tek sefer. Sonrasında parça parça `incremental_vacuum` |
| `quick_check` | Pazar gecesi | Dosya boyutuna bağlı, 10 MB'ta < 100 ms | Kabul edildi (öneri 7.3) |
| WAL `checkpoint(TRUNCATE)` | Her gece | Kısa | Kabul edildi |
| Caddy yapılandırmasının üretilmesi | Her site değişikliği | ms düzeyi | Kabul edildi |
| 30 günlük grafik okumaları | Sayfa açılınca | Seri başına yaklaşık 2880 nokta | **Çözüldü (1.44.1):** saatlik ortalama SQLite içinde (`GROUP BY`), seri başına 720 nokta |

Ölçüm: Sunucu sayfasındaki yeni "ATC Server" kartı, panelin ve ajanın son dakikadaki olay döngüsü gecikmesini (%99 ve en yüksek değer) gösteriyor. Bir gerileme artık gözle görülebilir.

### 4.2 Olay döngüsünü tutabilecek işler (ajan)

- İstek yolunda senkron dosya işlemi yok.
- Ağır okumalar (dizin listeleme, disk kullanımı, Docker listeleri, restic listeleri, paket listeleri) aynı anda en fazla 4 tane çalışır. 64 bekleyenden sonra yeni istek hemen "meşgul" cevabı alır, böylece kuyruk birikmez (`Limiter`, testli).
- Kopyalama, taşıma, arşivleme, restic ve derlemeler ayrı işçi süreçlerinde çalışır.
- Büyük komut çıktılarının ayrıştırılması (docker JSON, journal) ajan döngüsünde yapılır. Çıktılar sınırlı olduğu için kabul edildi.

### 4.3 Kasıtlı kilitler ve sıralar (koruma mekanizmaları)

| Mekanizma | Neyi korur | Test |
|---|---|---|
| `caddyTurn` (`oneAtATime`) | Sertifika dosyalarının yazılması ile Caddy'nin yüklenmesi araya girmesin | `one-at-a-time.spec.ts` |
| `firewallTurn` (yeni) | VPN uygulaması ve güvenlik duvarı değişiklikleri sırayla yapılsın | `vpn/apply.spec.ts`, `firewall-turn.spec.ts` |
| Tekil işler | Aynı türden ikinci iş reddedilir | `jobs.spec.ts` |
| Ağır iş sırası (2) | Disk ve işlemci aynı anda en fazla iki ağır işle yüklensin | `jobs.spec.ts` |
| Yol sahipliği (yeni) | Aynı yolda iki dosya işi çalışmasın | `path-claims.spec.ts` |
| Yedek deposu sırası (`inTurn`) | Bir depoda aynı anda tek restic işlemi | `backups.spec.ts` (yeni test) |
| restic `flock` | Ajan yeniden başlasa bile depo kilidi kalsın | Ajan testi |
| Zamanlayıcı "çalışıyor" bayrağı | Bir görev kendisiyle üst üste binmesin | `cron.spec.ts` |
| Ajan `Limiter` | Ağır okumalar sınırlı ve sıralı | `limiter.test.ts` |
| `Cached` önbellek | Aynı anahtar için tek yükleme; geçersiz kılınmış yüklemenin sonucu saklanmaz | `cache.spec.ts` |
| Erişilebilirlik `inFlight` | Aynı denetim aynı anda iki kez çalışmasın | `uptime.spec.ts` |
| Canlı olay birleştirme | 150 ms içindeki değişiklikler tek olay olsun | `live.spec.ts` |
| Sayfa verisi iptali | Terk edilen sayfanın istekleri ve ajan işleri durur | `nav-abort.spec.ts`, E2E |

## 5. Yarış durumları envanteri

Olasılık ölçeği: D = düşük, O = orta. "Bu çalışmada" sütunu, 2026-12-19'daki faz 45 çalışmasında ne yapıldığını gösterir.

### 5.1 Bu çalışmada düzeltilenler (hepsi regresyon testli)

| # | Yer | Araya giren işler | Ne oluyordu | Olasılık | Test |
|---|---|---|---|---|---|
| 1 | VPN uygulama | Ayar kaydı ile cihaz ekleme aynı anda | İki `vpn.apply` üst üste biniyordu. Eski bilgiyle başlayan en son bitince yeni cihaz wg0'dan düşüyordu | O | `vpn/apply.spec.ts` |
| 2 | Güvenlik duvarı kuralı silme | Kural silme ile VPN'in kuralları yeniden yazması | Numara kaydığı için başka bir kural silinebiliyordu | D–O | `firewall-turn.spec.ts`, `security-actions.spec.ts` |
| 3 | Uygulama silme | Silme ile süren dağıtım ya da betik | Dağıtım silinen klasöre yazmaya devam ediyor, yarım dosyalar kalıyordu | O | `app-scripts.spec.ts` |
| 4 | Site silme | Silme ile süren site dağıtımı | 3 ile aynı | D–O | `app-scripts.spec.ts` |
| 5 | Mağaza uygulaması kaldırma | Kaldırma ile süren kurulum ya da güncelleme | Kayıt ve dosyalar işin altından siliniyordu | D | `store.spec.ts` |
| 6 | Dosya yöneticisi | Aynı yolda kopyalama ile silme, iki taşıma… | Yarım sonuçlar | O | `path-claims.spec.ts` |
| 7 | Canlı güncelleme (istemci) | Sekmenin kendi yenilemesi ile başka oturumun değişikliği | Kendi işleminden sonraki 1,5 sn içinde gelen başka oturum değişikliği "yankı" sanılıp atılıyordu; sayfa eski kalıyordu | O | `live-echo.spec.ts`, `live.spec.ts` |
| 8 | Yedek deposu kaldırma | Kaldırma ile süren yedek ya da geri yükleme | İş, panelin unuttuğu bir depoda sürüyordu | D | `backups.spec.ts` |
| 9 | Cloudflare bölgelerini yenileme | Yenileme ile anahtar kaldırma ya da değiştirme | Kaldırılan anahtar geri geliyordu | D | `dns.spec.ts` |
| 10 | Erişilebilirlik saat sınırı | Saat başında biten denetim ile saatlik özet | Ölçüm kayboluyordu | O | `uptime.spec.ts` |
| 11 | Zamanlanmış görev | Panelin yeniden başlaması ile görevin dakikası | Gece görevi o gün hiç çalışmıyordu | O | `cron.spec.ts` |
| 13 | Canlı yenileme ile pencere dışındaki form | Sekmede bir form alanı doldurulurken gelen değişiklik | Sayfa verisi formun altından değişebiliyordu; artık odak bir form alanındayken yenileme erteleniyor | O | `live-echo.spec.ts` |
| 12 | Caddy uygulaması (1.26.0) | İki site değişikliği aynı anda | "atc-certs/….crt no such file" hatası | O | `one-at-a-time.spec.ts` |

### 5.2 Zaten korunanlar

- **Dağıtım ile geri alma:** aynı uygulama için ikisi aynı tekil türü paylaşır; ikincisi reddedilir.
- **Git push ile gelen dağıtımlar:** biri sürerken yeni gelen sıraya alınır.
- **Zamanlanmış yedek ile elle başlatılan yedek:** ikisi aynı tekil türdedir. Zamanlanmış olan, elle başlatılan sürüyorsa günlüğe not düşüp atlanır.
- **Docker yığını işlemleri:** başlatma, durdurma, güncelleme ve silme aynı yığın için tek tür olduğundan sıralıdır.
- **Önbellek:** geçersiz kılınırken dolmakta olan bir yüklemenin sonucu saklanmaz (`cache.spec.ts`).
- **Ayarların okunup yazılması:** araya `await` girmeden okunup yazılan ayarlar güvenlidir, çünkü tek iş parçacığında araya hiçbir şey giremez. Örnekler: VPN ayarları, budama tarihleri, bildirim kuralı bayrakları.
- **Ağır iş sayacı:** sayaç senkron güncellenir ve boşalan yer doğrudan sıradakine geçer. İki test bunu doğrular.

### 5.3 Açık kalanlar (düşük olasılık; gerekçeli)

| # | Yer | Ne olabilir | Neden şimdilik bırakıldı | Önerilen çözüm |
|---|---|---|---|---|
| A | İlk sertifika başarısız olunca sitenin TLS'ini kapatma (`certs.ts`) | Arada değiştirilen alan adlarının HTTPS'i kapanabilirdi | **Kapandı (1.44.0):** HTTPS yalnızca istenen alan adları hâlâ aynıysa kapatılıyor | — |
| B | Caddy hatasında sitenin eski hâline döndürülmesi (`putSiteBack`) | Sıra beklerken yapılan başka bir düzenleme ezilebilirdi | **Kapandı (1.44.0):** satır, yalnızca hâlâ başarısız işlemin yazdığı hâldeyse (`updatedAt`) geri alınıyor | — |
| C | Docker sayfasından kapsayıcı işlemi ile aynı kapsayıcının yığın işlemi | Biri ötekinin yaptığını bozabilir | **Kapandı (1.29.0):** ajan kaynak kilidi, ikinci komutu "meşgul" diye reddediyor | — |
| D | Ajan tarafında aynı servise ya da pm2 uygulamasına iki işlem | Son gelen kazanırdı | **Kapandı (1.29.0):** aynı kilit | — |
| E | Dosya düzenleyicide aynı dosyayı iki sekmede kaydetme | Son kaydeden kazanırdı | **Kapandı (1.45.0):** kayıt, okunan sürüm belirteciyle (düğüm, nanosaniye zamanı, boyut) karşılaştırılıyor; aynı yola yazmalar ajanda sıraya giriyor | — |
| F | Mağaza kaldırma ve uygulama silmede çok adımlı veritabanı işi | Panel tam o anda durursa yarım kayıt kalabilirdi | **Kapandı (1.44.0):** ilgili satırlar tek transaction'da siliniyor | — |
| G | Kapsayıcı siteleri eşleme bayrağı (`container-sites.ts`) | Eski bir yükleme yeni değişikliği "uygulandı" sayabilirdi | **Kapandı (1.44.0):** bayrak yerine değişiklik sayacı (`LoadTracker`) | — |

## 6. İstek içinde uzun bekleyen işlemler

1.29.0'dan itibaren aşağıdaki işlemler arka plan işi. İstek en fazla 1,5 saniye bekler: iş o sürede biterse sonuç hemen döner, bitmezse iş penceresi o işle açılır.

| İşlem | Eski en uzun bekleme | Şimdi |
|---|---|---|
| VPN uygula | 180 sn | İş `vpn.apply`, durdurulabilir; kurulum ve cihaz eklemede başarısızlık geri alınıyor |
| Uygulama silme | Sınırsız | İş `app.delete`, durdurulabilir; durdurulursa kayıt kalır, silme yeniden çalıştırılabilir |
| Site silme | 120 sn | İş `site.delete`; silinirken dağıtım başlatılamaz |
| Bağımlılık denetimi | 360 sn | İş `deps.check` |
| Sistem dili | 360 sn | İş `system.locale` |
| Güvenlik duvarı açma/kapama, SSH ayarı | 120 sn | Değişmedi: normalde 1–2 sn, güvenlik duvarı sırasında |

## 7. İyileştirme seçenekleri

### 7.1 İstek içindeki uzun işlemleri işe çevirmek

Kapsam: uygulama ve site silme, bağımlılık yenileme, sistem dili, VPN uygulama.

- **Maliyet:** Orta. İşlem başına yarım gün; desen hazır (`startAudited` ve iş günlüğü penceresi).
- **Artı:** Kullanıcı ilerlemeyi görür. Tarayıcı kapansa da iş sürer. Ters vekil (proxy) zaman aşımına takılmaz.
- **Eksi:** Kısa sürenler için bir pencere daha açılır. `quickOrJob` deseniyle hızlı bitenler yine anında cevaplanabilir.
- **Fayda:** Yüksek. En çok uygulama silmede: büyük klasörlerde istek zaman aşımına düşebiliyor.
- **Zarar:** Yok denecek kadar az. Ek kaynak kullanımı yok.
- **Öneri:** Önce uygulama silme, sonra bağımlılık yenileme.
- **Durum: yapıldı (1.29.0).** Beş işlemin beşi de iş oldu; `handOver` deseni hızlı bitenleri anında cevaplıyor.

### 7.2 SQLite'ı ayrı bir iş parçacığına (worker thread) almak

- **Maliyet:** Yüksek. Tüm veri erişimi asenkron olur; yüzlerce çağrı değişir.
- **Artı:** Büyük bir sorgu bile olay döngüsünü tutmaz.
- **Eksi:** Her sorguya iş parçacıkları arası gidip gelme maliyeti eklenir. Bugünkü sorguların çoğu 1 ms'nin altında, bu yüzden toplam gecikme artar. Karmaşıklık ve bellek de artar.
- **Fayda:** Düşük. Ölçümde %99 olay döngüsü gecikmesi yük altında da onlarca ms; büyük silmeler zaten parçalı.
- **Zarar:** Orta. Yeni yarış türleri getirir, çünkü artık sorgular arasına başka işler girebilir.
- **Öneri:** Yapılmasın. "ATC Server" kartındaki gecikme ölçümü izlensin.

### 7.3 Gece bakımındaki tam taramaları (quick_check) ayrı süreçte yapmak

- **Maliyet:** Düşük–orta. `quick_check` kısa ömürlü bir alt süreçte salt okunur bağlantıyla çalışır.
- **Artı:** Çok büyük bir veritabanında bile panel donmaz.
- **Eksi:** Pazar gecesi birkaç saniyelik ek bellek kullanımı.
- **Fayda:** Bugün düşük (10 MB'ta < 100 ms). Veri büyüdükçe artar.
- **Zarar:** Yok.
- **Öneri:** Veritabanı 500 MB'ı geçerse ya da "ATC Server" kartında gece gecikme görülürse yapılsın.
- **Durum: yapıldı (1.29.0).** Ayrı süreç yerine ayrı iş parçacığı (worker thread) seçildi: aynı better-sqlite3 modülü, ek bağımlılık yok, salt okunur bağlantı. Tam VACUUM da geceden panel açılışına alındı (isteklere cevap vermeden önce, yalnızca 256 MB'a kadar). Checkpoint ve boş sayfa iadesi süreleri ölçülüp "ATC Server" kartında gösteriliyor.

### 7.4 Ajan tarafında kaynak başına kilit

Kapsam: servis, kapsayıcı ve pm2 adı başına sıra.

- **Maliyet:** Orta. Ajanda zaten anahtar başına bir `oneAtATime` var; servis, Docker ve pm2 işlemlerine uygulanır.
- **Artı:** 5.3'teki C ve D maddeleri kapanır; kaynak, panel dışındaki istemcilerden (REST API) gelen eşzamanlı isteklere karşı da korunur.
- **Eksi:** Aynı servise art arda iki tıklama sırayla çalışır ve biraz bekler.
- **Fayda:** Orta. REST API yaygınlaştıkça artar.
- **Zarar:** Kilitlenme riski: bir işlem aynı kaynağa ikinci kez kilit isterse. Kilitler yalnızca en dış op'ta alınırsa yok.
- **Durum: yapıldı (1.29.0).** Beklemek yerine reddetme seçildi: ikinci komut "<kaynak> meşgul" hatası alıyor, böylece kilit beklerken birikme ve kilitlenme olmuyor. Kilit yalnızca en dış op'ta alınıyor.

### 7.5 Canlı yenilemeyi form düzenlenirken ertelemek (yapıldı)

Bu çalışmada yapıldı (5.1, satır 13). Maliyeti çok düşüktü: pencere kontrolünün yanına "odak bir form alanında mı" kontrolü eklendi. Kullanıcı formda dururken liste en fazla birkaç saniye geç güncelleniyor; başka bir zararı yok.

### 7.6 Uzun aralıklı okumalarda veriyi SQL içinde seyreltmek

Kapsam: 30 günlük grafikler ve metrik ortalaması.

- **Maliyet:** Düşük. Kullanım geçmişinde kullanılan `GROUP BY` deseni metriklere de uygulanır.
- **Artı:** Bellek ve aktarılan veri azalır. Günlerce kapalı kalan bir panelin ilk ortalaması sınırlı parçalarla yapılır.
- **Eksi:** Yok denecek kadar az.
- **Fayda:** Düşük–orta. Uzun kapalı kalmalar ve çok kayıtlı sunucular için.
- **Zarar:** Yok.

### 7.7 Çok süreçli panel (cluster)

- **Maliyet:** Yüksek.
- **Artı:** Birden çok çekirdek kullanılır.
- **Eksi:** SQLite tek yazara uygundur. Bellekteki durumlar (işler, canlı akış, önbellek, ağır iş sırası, kilitler) süreçler arasında paylaşılamaz; hepsi yeniden tasarlanmak zorunda kalır. Bellek kullanımı süreç sayısıyla katlanır.
- **Fayda:** Bir kontrol paneli için düşük. Tek süreç saniyede yüzlerce isteği p95 < 100 ms ile karşılıyor (yük testi).
- **Zarar:** Yüksek. "Az kaynak" hedefine aykırı.
- **Öneri:** Yapılmasın.

### 7.8 Ayarlar için iyimser kilit (sürüm numarası)

- **Maliyet:** Orta. Ayar satırına sürüm eklenir; okuyup `await` sonrası yazan yerler sürüm karşılaştırır.
- **Artı:** 5.3'teki A ve B maddeleri ile genel "son yazan kazanır" sorunu kapanır.
- **Eksi:** Çakışmada kullanıcıya "başka biri değiştirdi, yeniden deneyin" mesajı gösterilir.
- **Fayda:** Düşük. Panelde aynı anda çok yönetici nadir.
- **Zarar:** Yok.

## 8. Ölçümler

- 2 dakikalık yük testi, demo VM (arm64), 8 işçi ve 4 akışla:
  - toplam 20 640 istek, hiç hata yok;
  - sayfalar: p50 13 ms, p95 89 ms, p99 125 ms;
  - REST API: p99 22 ms.
- Boşta: panel yaklaşık 60 MB anonim bellek kullanıyor, işlemcinin %0,2–0,4'ünü; ajan yaklaşık 45–50 MB ve %0,5.

### 8.1 Senaryolara ayrılmış 30 dakikalık yük testi (2026-12-20, 1.29.0 adayı)

Demo VM (arm64), 8 işçi, 6 akış. Geçerli istekler, hatalı istekler (yanlış anahtar, aşırı büyük gövde) ve ikisi karışık ayrı senaryolarda; hatalı istekler ayrı istemci adresinden. Gecikmeler yalnızca başarılı cevaplardan.

| Grup | İstek | p50 | p95 | p99 | Beklenmeyen cevap |
|---|---|---|---|---|---|
| Geçerli sayfa | 78 594 | 11 ms | 93 ms | 125 ms | %0 |
| Geçerli REST API | 64 536 | 4 ms | 77 ms | 93 ms | %0 |
| Karışık senaryoda sayfa | 16 303 | 8 ms | 66 ms | 85 ms | %0 |
| Karışık senaryoda API | 12 994 | 2 ms | 50 ms | 60 ms | %0 |
| Canlı akış (SSE) | 615 | 3 ms | 15 ms | 35 ms | %0 |
| Hatalı anahtar (toplam) | 61 885 | 1 ms | 6 ms | 12 ms | beklenen 401/429 |
| Aşırı büyük gövde (toplam) | 62 308 | 1–2 ms | 7 ms | 13–15 ms | beklenen 413/429 |

Toplam 296 620 istek; 124 116'sı hatalı trafiğin hız sınırına takılması (beklenen). Geçerli trafik hiç 429 almadı: hız sınırı yalnızca saldırgan adresi engelledi.

### 8.2 Ajan bellek artışı: sızıntı mı ısınma mı (2026-12-20)

GitHub Actions'taki 5 dakikalık testte ajanın RSS'i 28,8 MB arttı. 30 dakikalık testte RSS, anonim bellek ve JavaScript heap'i ayrı ayrı izlendi (dönem ortancaları):

| Dönem | Ajan RSS | Ajan anonim | Ajan heap | Panel RSS |
|---|---|---|---|---|
| 0–3 dk | 155 MB | 102 MB | 24 MB | 317 MB |
| 3–10 dk | 136 MB | 84 MB | 23 MB | 307 MB |
| 10–20 dk | 153 MB | 101 MB | 24 MB | 322 MB |
| 20–30 dk | 153 MB | 101 MB | 22 MB | 326 MB |

**Sonuç: ısınma, sızıntı değil.** RSS ilk 1–3 dakikada 110 MB'tan yaklaşık 155 MB'a çıkıyor (V8'in yeni nesil alanları, malloc arenaları, kodun derlenmesi), sonra 136–158 MB arasında gidip geliyor. Heap 20–33 MB arasında dalgalanıyor ve büyümüyor; RSS'in bir kısmını işletim sistemi bellek baskısı olmadıkça geri almıyor. Yük testi artık belleği ilk 3 dakikanın sonrasında değerlendiriyor ve ajan heap'i büyürse sızıntı sayıyor. Son karar 24 ve 72 saatlik testlerden sonra verilecek.

### 8.3 Uzun testler

- 24 ve 72 saatlik uzun koşuların sonuçları `docs/research/uzun-yuk-testi.md` dosyasına yazılacak.
- Gerçek bir amd64 sunucuda uzun test: **yapılmadı (sunucu yok).** amd64'te kurulum, güncelleme, gerçek geri yükleme ve 5 dakikalık yük testi her gönderimde GitHub Actions'ta çalışıyor.

### 8.4 25 saatlik yük testi (2027-01-01, 1.93.11)

Canlı deneme sunucusu (arm64, 11 işlemci, 32 GB bellek, 43 kapsayıcı), 8 işçi, 8 akış, dosya aktarımı ve terminal; toplam 9 896 732 istek.

| Ölçüm | Sonuç | Sınır |
|---|---|---|
| Panelin anonim belleği (saat ortancası) | 2. saatte 260 MB, 7. saatte 278 MB, 25. saatte 282 MB | artmamalı |
| Ajanın anonim belleği | 2. saatte 246 MB, 25. saatte 254 MB | artmamalı |
| Ajanın en düşük heap'i | 25 MB'tan 31 MB'a | artmamalı |
| Geçerli sayfa p95 / API p95 | 194 ms / 568 ms | 800 ms |
| On saniyelik dilimlerin p95'i | **1128 ms** | 800 ms |
| 5xx yanıt | **6** (hepsi ilk 30 dakikada, iki donma anında) | 0 |
| Dosya aktarımı | 65 447 başarılı, **25 başarısız** | 0 |
| Terminal | 27 585 başarılı, **1 yanıtsız** | 0 |

- **Test kendi ölçütüne göre kaldı.** Bellek sızıntısı görülmedi; süreçler hiç yeniden başlamadı.
- **Donma.** 00:19 ve 00:26'da bütün istekler 20–30 saniye bekledi. İkisi de aynı bilgisayardaki başka bir makinede tarayıcı testleri koşarken oldu; neden olarak olası, kanıtlanmış değil.
- **Bulunan hata.** 25 aktarım donma bittikten sonra, 27 saniye içinde başarısız oldu: geciken disk yanıtı gelmişti ama ajan diski 30 saniye "yanıt vermiyor" saymayı sürdürüyordu. 1.95.2'de düzeltildi.
- **Gecikme.** 10–13. saatlerde hiçbir dilim 500 ms'yi geçmedi. Yavaş dilimler ilk beş saatte ve 21., 23., 24. saatlerde toplandı. Aynı bilgisayardaki öbür işlerin payı ayrılamadı; kesin sonuç için başka iş yapmayan bir sunucuda yeniden ölçmek gerekir.
- **Veritabanı** 48 MB'tan 79 MB'a çıktı. En büyük pay testin kendi dosya ve terminal kayıtlarınındır (saatte yaklaşık 6 000 satır); denetim günlüğü varsayılan olarak 365 gün sonra silinir.

## 9. Faz 47: kalan yarış ve tutarlılık açıkları (2026-12-20)

Kullanıcının 15 maddelik incelemesinden. Her biri regresyon testli.

| Konu | Sorun | Çözüm |
|---|---|---|
| Zamanlanmış yedek ve doğrulama | İş sıraya girince "başarılı" yazılıyordu | `untilDone`: iş bitince yazılır; başarısızlık ve başlayamama "başarısız" |
| Ayarı değişen görev | Yeni görev nesnesi eskinin "çalışıyor" bayrağını kopyalıyordu; bayrak hiç inmiyordu | Çalışan iş ada göre ayrı tutuluyor; biten çalıştırma yalnızca kendi kaydını siliyor |
| Kurtarma sırasında ikinci kesinti | "interrupted" işaretlenen görev bir sonraki açılışta bulunmuyordu | Ele alınmamış "interrupted" kayıtlar her açılışta yeniden okunuyor; bildirilen kayıt "failed" oluyor |
| Ağır iş iptali | Sıraya girmeden iptal edilen işin sinyali kaçırılıyordu | İş başlamadan ve yuva alındıktan sonra sinyal denetleniyor |
| Docker kilidi | Ad, kısa ve tam kimlik ayrı kilitti; yığın ve kapsayıcı birbirini görmüyordu | Kimlik tam ID'ye çözülüyor; yığın paylaşımlı/özel kilit |
| Önbellek | Bitmemiş yüklemelerin sayısı sınırsızdı | Önbellek başına 8, toplam 64 |
| İş günlüğü | Yalnızca satır sayısı sınırlıydı | Satır 2 KiB, iş 256 KiB |
| DNS zaman aşımı | Zaman aşımı yalnızca HTTP isteğini kapsıyordu | Çözümleme ve istek tek bir süreden harcıyor |
| VPN | Bazı değişikliklerde geri alma yoktu; geri alma yalnızca veritabanını düzeltiyordu | Her değişiklik kendi satırını geri koyuyor, ardından önceki durum sunucuya yeniden uygulanıyor |
| Komut satırı kurulum | Sağlık denetimi kurulumu durdurmuyordu | Ön deneme (veritabanı kopyası, ayrı port), sonra sağlık denetimi ve otomatik geri dönüş |
| Komut satırı geri yükleme | Mevcut veritabanı siliniyordu | Kenara kopya, atomik değiştirme, hata ve kesintide geri alma (`--undo`) |
| Sürüm paketi | İmza yoktu; SHA-256 yoksa kurulum sürüyordu | Kurulum SHA-256 olmadan durur (imza denetimi 1.91.0'da, imzalama 1.91.1'de kaldırıldı) |

## 10. Faz 48: ikinci inceleme (2026-12-20)

| Konu | Sorun | Çözüm |
|---|---|---|
| İmza anahtarı | Tek anahtar; değişince sunucular yeni sürümleri reddederdi | Etkin + yedek anahtar listesi, `--rotate` ile zincir kopmadan geçiş (1.91.0'da imzayla kalktı) |
| Yayın iş akışı | CI'dan bağımsız imzalıyordu | `main` üzerinde ve CI'ı başarılı commit şartı (imzalama 1.91.1'de kalktı) |
| Kurulum ara adımları | Geçişten sonra birim, ayar, servis ya da Caddy hatası geri dönmeden durduruyordu | EXIT tuzağı: her hatada önceki sürüm, ayarlar, birimler ve gerekirse veritabanı |
| Sağlık denetimi | Yalnızca panel ve SQLite | Ajan sürümü, `system.info`, Caddy (`?deep=1`, yalnızca loopback) |
| Geri yükleme kaydı | Yazılamazsa panel kapalı kalıyordu; sağlıksız geri almada siliniyordu | Panel yeniden açılır; kayıt yalnızca sağlıklı geri almada silinir |
| Ortak kilit | Kurulum, güncelleme ve geri yükleme aynı anda çalışabiliyordu | `/run/lock/atc-server-admin.lock` (flock); alt süreç kilidi devralır |
| VPN geri alma | Eski işlemin geri alması daha yeni değişikliği ezebiliyordu | Karşılaştır-ve-yaz: yalnızca kendi yazdığı değer duruyorsa geri koyar |
| Yarım VPN kurulumu | Sunucudaki WireGuard artığı kalıyordu | Panelde VPN yokken sunucuda bir parça varsa `vpn.remove`; açılışta da |
| DNS | Zaman aşımına uğrayan çözümleme iş parçacığını tutmaya devam ediyordu | En fazla 2 eşzamanlı çözümleme, ad başına tek çözümleme, 64 bekleme sınırı |

## 11. Faz 49: kilitler, taşma ve dev klasörler (2026-12-20)

| Konu | Sorun | Çözüm |
|---|---|---|
| Dosya yolu kilitleri (49af) | Yollar metin olarak karşılaştırılıyordu; sembolik bağlantı ya da `//` ile aynı klasöre giden iki işlem çakışmıyordu | Ajanın `fs.realpath` işlemi: yol hem yazıldığı hâliyle hem diskteki gerçek yeriyle kilitlenir (olmayan yol: en yakın var olan üst klasörün gerçek yolu + kalan kısım). Ajana ulaşılamazsa yazılan yol yine kilitlenir |
| Dolu önbellek ve kuyruklar (49ag) | Aynı anda çok fazla okuma (önbellek), dolu ağır iş sırası ya da ajanın dolu ağır işlem sırası sayfada 500 ya da "ajan çalışmıyor" olarak görünüyordu | Ortak `BusyError`/`isBusy` (`src/lib/server/busy.ts`): sayfa ve API cevabı 503 + `Retry-After: 5`, metin çevrili "birkaç saniye sonra yeniden deneyin"; Dosyalar sayfası bu durumda hata metnini gösterir. SSE kuyruğu taşınca akış zaten kapanıyor ve tarayıcı yeniden bağlanınca kaçırdıklarını alıyor (değişmedi) |
| Terminal çıktısı (49ah) | Yavaş tarayıcı için `ws.send` sınırsız biriktiriyordu; ajan da okunmayan çıktıyı soket tamponunda biriktiriyordu | Uçtan uca geri basınç: `ws.bufferedAmount` 1 MB'ı geçince panel ajan soketini okumayı durdurur, 256 KB'ın altına inince sürdürür; ajan, okunmamış çıktı 1 MB'ı geçince pty'yi duraklatır (`pty.pause()`), soket boşalınca sürdürür. 60 sn hiç okumayan ya da 8 MB'ı aşan bağlantı `1013 terminal client too slow` ile kapanır; kabuk açık kalır, yeniden bağlanınca son çıktı gelir |
| Terminal ajan istemcisi (49ai) | İstek zaman aşımı ve çerçeve boyu sınırı yoktu | 15 sn zaman aşımı (`terminal.attach` hariç; çıktı duraklatılmışken giriş çağrılarına durma süresi kadar ek süre), zaman aşımında `agent.cancel`; 1 MB'ı (`MAX_FRAME_BYTES`) aşan satırda bağlantı kesilir |
| Çift "terminal aç" (49aj) | Aynı bağlantıda ikinci istek, ilki bitmeden ikinci kabuk açıyordu | Bağlantı başına "açılıyor" bayrağı; ikinci istek yok sayılır (ilkinin `opened` cevabı aynı bağlantıya gider) |
| SSE keepalive (49ak) | Keepalive kuyruk sınırına bakmadan yazılıyordu | Kuyruk doluyken keepalive eklenmez (bekleyen veri bağlantıyı zaten canlı tutar); art arda iki keepalive anında da doluysa akış kapanır |
| Dev klasör listesi (49al) | Sayfalama vardı ama önce bütün adlar belleğe okunuyordu | `fs.opendir` ile akış. 20.000 öğeye kadar eskisi gibi tam sıralı; daha büyük klasör diskteki sırasıyla sayfalanır (bellekte yalnızca sayfa; toplam sayı akış sırasında sayılır), arayüz "sıralanmadan gösteriliyor" notu gösterir. Sıralama penceresi bilinçli seçim: ada göre ilk sayfayı doğru sıralamak için bile her adın okunup karşılaştırılması gerekir; boyut/tarih için her öğeye `lstat` gerekir |

**Ölçüm** (`npm run test:perf`, `agent/src/ops/fs-list.perf.ts`; geliştirme VM'i, aarch64, 4 çekirdek, ext4; bellek: işlem süresince örneklenen en yüksek artış, toplanmamış çöp dahil):

| Dosya sayısı | İşlem | Süre | Heap artışı | RSS artışı |
|---|---|---|---|---|
| 300.000 | ilk sayfa (200) | 260 ms | 15,2 MB | 18,3 MB |
| 300.000 | son sayfa | 224 ms | 14,6 MB | 2,3 MB |
| 300.000 | eski yol: `readdir` ile bütün adlar (yalnızca okuma, sıralama hariç) | 162 ms | 27,6 MB | 42,1 MB |
| 500.000 | ilk sayfa (200) | 414 ms | 5,3 MB | 2,4 MB |
| 500.000 | son sayfa | 424 ms | 8,4 MB | 5,1 MB |
| 500.000 | eski yol: `readdir` ile bütün adlar | 299 ms | 45,9 MB | 84,5 MB |

Akışla okuma, dosya sayısıyla büyüyen belleği kaldırır (heap artışı çöp toplayıcının zamanlamasına göre 5–15 MB arasında oynar, dosya sayısıyla büyümez); süre dosya sayısıyla doğrusal kalır (her sayfa toplamı saymak için klasörü baştan sona okur). Eski `fs.list` bunlara ek olarak her ad için bir nesne dizisi kurup sıralıyordu.

## 12. Faz 49: çok hedefli çalışma süresi denetimi ve bildirim teslimi (2026-12-20)

### 12.1 500 hedefle çalışma süresi denetimi

Test: `src/lib/server/uptime-load.spec.ts`. 500 denetim, yerel sahte bir HTTP sunucusuna gerçek yoklama yoluyla (`safeFetch`, sabitlenmiş bağlantı, zaman aşımları) istek atar. Sunucu aynı anda açık istek sayısını sayar. Bellek her turdan önce tam çöp toplamadan sonra okunur. Ölçüm ARM64 geliştirme makinesinde, Node 26.

| Senaryo | Havuz | Tur süresi | Aynı anda en fazla istek | Tutulan heap artışı | RSS artışı |
|---|---|---|---|---|---|
| 500 hedef, 20 ms yanıt, 5 tur | Sabit 6 (önce) | 2,1–2,4 sn | 6 | +3,3 MB, turdan tura sabit | +52–58 MB, 2. turdan sonra sabit |
| 500 hedef, 20 ms yanıt, 5 tur | 6–24, kuyruğa göre (sonra) | 1,0–1,2 sn | 24 | +1,3–3,5 MB, turdan tura sabit | +54–57 MB, 2. turdan sonra sabit |
| Yanıt vermeyen 120 hedef, 1 sn zaman aşımı | Sabit 6 (önce) | 20,1 sn | 6 | | |
| Yanıt vermeyen 500 hedef, 0,5 sn zaman aşımı | 6–24 (sonra) | 13,6 sn | 24 | | |

RSS artışının çoğu ilk turda olur; sonraki turlarda belirgin artış yoktur. Her turdan sonra açık bağlantı, zamanlayıcı ya da bekleyen ad çözümlemesi kalmaz; test bunu da denetler.

**Bulunan sorun.** Denetim havuzu sabit 6 işçiydi. Yanıt vermeyen bir hedef, işçiyi zaman aşımı boyunca tutar. 500 hedefin hepsi yanıt vermezse bir tur 500 / 6 × zaman aşımı sürer: varsayılan 10 saniyeyle yaklaşık 14 dakika. Bu durumda dakikalık bir denetim 14 dakikada bir çalışırdı ve bir kesinti çok geç fark edilirdi.

**Çözüm.** Havuz kuyruk uzunluğuyla büyür: bekleyen ya da çalışan her 5 denetim için bir işçi, en az 6, en fazla 24 (`uptimePoolSize`). Az sayıda denetimde davranış değişmez. Uçuştaki bir yoklama bir soket ve birkaç kilobayt bellek tutar; 24 işçi bu yüzden ucuzdur. Üst sınır, ad çözümleme bekleme sınırının (64) altında kalır. Böylece kalabalık bir tur, "çok fazla ad çözümleniyor" hatasıyla yanlış "yanıt vermiyor" uyarısı üretmez. 500 yanıtsız hedefle tur süresi 500 / 24 × zaman aşımına iner (varsayılan 10 saniyeyle yaklaşık 3,5 dakika). 10 saniyelik değerler hesaptır, ölçülmedi. Test IP adresi kullanır; gerçek alan adlarında aynı anda en fazla 2 ad çözümlenir, yavaş bir DNS sunucusu turu uzatabilir.

### 12.2 Bildirim kanalları

| Konu | Sorun | Çözüm |
|---|---|---|
| Kanallar sırayla gönderiliyordu | Yavaş bir SMTP sunucusu ya da webhook, diğer bütün kanalları bekletiyordu | Aynı anda en fazla 4 gönderim, gönderim başına 90 sn üst süre; bir kanalın kendi bildirimleri sırayla. Genel kilit yerine kanal başına kilit; zamanlanmış görev gönderimleri beklemez, böylece takılan kanal sonraki turları durdurmaz |
| Teslim kimliği | `X-ATC-Delivery` her denemede yeni bir UUID'ydi; alıcı tekrarı ayıramıyordu | Kimlik ilk denemeden önce kayda yazılır (`delivery_id`); her deneme aynı bildirimleri aynı kimlikle gönderir; e-postada `Message-ID` olarak da gider. Teslim en az bir kezdir (`docs/bildirimler.md`) |
| SMTP port 25 | STARTTLS zorunlu değildi | Her portta STARTTLS zorunlu; kullanıcı adı olmayan kanal için açıkça seçilen "şifresiz gönder" istisnası; giriş hiçbir zaman düz metin değil; sertifika her zaman doğrulanır, en az TLS 1.2 |

## 13. Faz 49: veritabanının büyüme eğrisi (2026-12-20)

`npm run test:perf` (`src/lib/server/db-growth.perf.ts`): tablolar, varsayılan aralıklar ve saklama süreleriyle ulaşacakları kararlı boyuta doldurulur, sonra sayfaların sorguları ölçülür. Geliştirme VM'i, aarch64, 4 çekirdek.

| Ölçek | Uygulama/kapsayıcı | Uptime denetimi | Satır | Dosya | Bütün denetimlerin çalışma yüzdesi | Bir denetimin 30 günlük geçmişi | Bir uygulamanın 7 günlük kullanımı |
|---|---|---|---|---|---|---|---|
| Küçük | 20 | 20 | 147 bin | 23 MB | 9 ms | 2,2 ms | 0,7 ms |
| Orta | 200 | 200 | 1,4 milyon | 220 MB | 97 ms | 1,6 ms | 0,8 ms |
| Büyük | 1000 | 500 | 6,4 milyon | 1,03 GB | 308 ms | 1,8 ms | 1,4 ms |

- Boyut, hedef sayısıyla doğrusal büyür (uygulama ve denetim başına yaklaşık 1 MB) ve saklama süresi dolunca sabit kalır.
- Tek bir hedefin geçmişini okuyan sorgular veritabanı büyüdükçe yavaşlamaz: dizin üzerinden yalnızca o hedefin satırları okunur.
- Bütün denetimleri birden özetleyen sorgu denetim sayısıyla büyür. 500 denetimde 0,3 saniyedir; bu ölçekte İzleme sayfasının en ağır sorgusudur.
- Uzun koşu (`scripts/soak.mjs`) artık dosya ve WAL boyutunu, sorgu süresini ve iki sürecin olay döngüsü gecikmesini de izler. 24 ve 72 saatlik koşular kullanıcı onayı bekliyor.

## 14. 1.45.0'dan sonra değişenler (2026-12-25)

Yukarıdaki bölümler yazıldıkları günü anlatır. Sonraki sürümlerde değişenler:

| Sürüm | Konu | Bugünkü durum |
|---|---|---|
| 1.50.0–1.51.0 | Büyük yanıtlar | Ajanın bir yanıtı en çok 1 MiB'dır. Anlık görüntü listesi restic yazarken okunur ve parça parça gönderilir; bütünü bellekte tutulmaz. |
| 1.56.0 | Parola özeti sırası | Bilinen adreslerden gelen girişlerin kendi sırası vardır; saldırı altındaki sıra onları bekletmez. |
| 1.60.0–1.61.0 | Dolan disk | Diski dolduran işler payın altında reddedilir, yarısında durdurulur. Süren işlerin yazacağı yer birlikte hesaplanır. |
| 1.62.0 | Yanıt vermeyen disk | Ağ diskleri ayrı süreçle sorulur; disk başına tek açık soru vardır, dosya işleri beklemez. |
| 1.62.5 | Uzun paket işleri | Paket güncellemesi ajandan bağımsız bir systemd biriminde sürer; ajan yeniden başlarsa panel işe yeniden bağlanır. Sınırı aşan bir yanıt yalnız kendi isteğini düşürür. |
| 1.62.17 | Boştaki yük | Boşta ölçüm 15 saniyede birdir ve dakikada bir yazılır. Docker olayları ve günlükler ayrı süreç açılmadan izlenir. |
| 1.62.18 | Servis işlemleri | Başlatma ve durdurma systemd'ye bırakılıp izlenir; 75 saniyeyi aşan iş "sürüyor" diye bildirilir, başarısız sayılmaz. |

## 15. Yüzlerce mağaza uygulaması (2026-12-31)

Gerçek Docker ve Caddy ile, küçük bir uygulama mağazadan 200 kez kuruldu (arm64, 32 GB bellek). Her satır beş denemenin ortancasıdır; kurulumlar beşer beşer yapıldı.

| İş | 10 uygulama | 50 | 100 | 200 |
|---|---|---|---|---|
| Kurulu uygulamalar listesi | 8 ms | 43 ms | 57 ms | 103 ms |
| Sitelerin kapsayıcı adreslerini bulma | 24 ms | 109 ms | 194 ms | 369 ms |
| Uygulamanın adresini değiştirme | 11,2 sn | 11,4 sn | 11,7 sn | 16,9 sn |
| Uygulamayı güncelleme (yedeksiz) | 14,7 sn | 15,4 sn | 15,2 sn | 17,9 sn |

- Listeler uygulama sayısıyla doğru orantılı büyür. İlk okuma daha uzundur: 200 uygulamada yarım saniye.
- Adres değişikliği ve güncellemede sürenin 10 saniyesi kapsayıcının ayakta kalıp kalmadığını izlemektir.
- Güncelleme öncesi yedek yalnız o uygulamayı ve panelin kayıtlarını kapsar. 43 kapsayıcılı bir sunucudaki son sekiz güncellemede 4 ile 7 saniye sürdü; süre uygulama sayısına değil, o uygulamanın verisine bağlıdır.
- **Bulunan hata:** Docker kendi ayarıyla yaklaşık 30 ağa yer verir, sonraki uygulama kurulamaz. Panelin kurduğu Docker'a daha çok adres aralığı yazıldı; denemede 200'den çok ağ açıldı.
