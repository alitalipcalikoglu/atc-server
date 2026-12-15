# Sayfa ve sekme açılışında çekilen veriler: inceleme raporu

Tarih: 2026-12-16. Kaynak: çalışma ağacındaki `+page.server.ts`, `src/lib/server/*-view.ts`, agent op'ları ve istemci tarafı `fetch`/SSE çağrıları. Satır numaraları o günkü ağaca göredir.

Her sayfa için üç soru cevaplanır: **Doğru mu** (gösterilen veri doğru kaynaktan mı geliyor), **Eksik mi** (gösterilmesi gereken bir şey atlanıyor ya da bayat mı), **Fazla mı** (sekmenin göstermediği bir şey çekiliyor mu). Sonunda genel öneriler ve bu raporla birlikte yapılan düzeltmeler var.

## Her sayfa için geçerli olanlar

- **Akış (streaming) yok.** Her yükleyici bütün işini `await` edip öyle döner; sekmedeki en yavaş çağrı bütün sayfayı bekletir. Birçok yükleyici çağrıları nesne literal'i içinde art arda `await` eder, bu da onları sıralı yapar.
- **Kök layout** (`src/routes/+layout.server.ts`) her sayfada `app_name` ayarını ve tarih/saat tercihlerini okur (iki küçük DB sorgusu). Yalnızca `invalidateAll()` ile yeniden çalışır.
- **Agent varsayılan zaman aşımı 15 sn** (`src/lib/server/agent/client.ts:16`).
- **Yenile düğmesi** (`RefreshButton`) ilgili `REFRESH` anahtarını geçersiz kılar, bu da sayfanın yükleyicisini **tamamen** yeniden çalıştırır (o sekmenin bütün agent çağrıları dahil). `JobDialog`, `UpdatesTab` ve birkaç yer `invalidateAll()` çağırır; bu kök layout'u da yeniler.
- **Tek genel sorgulama:** `JobTray` açılışta bir kez `GET /api/jobs` çeker; sonrasında yalnızca bir iş sürerken ya da tepsi açıkken 4 sn'de bir sorar (bellekteki iş listesi, ucuz).

## 1. Yedekler (`/backups`)

Sekmeler `overview` (varsayılan), `snapshots`, `plan`, `repository`; süzgeç `?tag=all|files|db`.

**Her sekmede çalışanlar:** `restic.status` (agent, `restic version`, 15 sn), `getRepo`, `getPlan`, `listDatabases` (tüm sütunlar, yalnızca ad/kimlik kullanılır).

### Genel bakış

| Veri | Kaynak | Önbellek | Gösteriliyor mu? | Not |
|---|---|---|---|---|
| restic kurulu/sürüm | `restic.status` | yok | evet | önce ve sıralı çalışır |
| depo, plan, sonraki çalışma | DB | yok | evet | |
| depo istatistiği (boyut, görüntü sayısı) | `restic.stats` (`backups.ts:603`), panel zaman aşımı 600 sn | **yok** | evet (kart) | agent iki `restic stats` komutunu **art arda** çalıştırır (`raw-data`, sonra `restore-size`), her biri 600 sn'ye kadar |
| son çalıştırmalar (30) | `listRuns(30)`, `log` sütunu dahil | yok | evet | `log` yalnızca ayrıntı penceresinde okunur |
| son yedek kartı | istemcide `runs.find(kind==='files')` | | evet | 30'luk pencereden türetilir (aşağıya bak) |

**Doğru mu:** Evet; ama "Son yedekleme" kartı 30 kayıtlık pencereden türetildiği için her yedek birkaç satır yazdığında (dosyalar + her veritabanı + saklama) en son `files` çalıştırması pencereden düşebilir ve kart "hiç" der; ana sayfa ise `lastRun('files')` ile doğru sonucu gösterir. **Eksik/bayat:** `restic.stats` önbelleksiz, her açılışta ve her yenilemede depo taranır. **Fazla:** `log` sütunu 30 satır için istemciye gider.

**Öneri:** "Son yedekleme" kartını `lastRun('files')` ile doldur (tek `LIMIT 1` sorgusu). `restic.stats` sonucunu son yedek/saklama/silme işinden sonra geçersiz kılınan bir önbellekte tut (iş kancaları zaten var: `backupHooks.finished`); sayfada "N dakika önce" göster. Çalıştırma listesinden `log`u çıkar, ayrıntı penceresi `GET /api/backups/runs/:id/log` ile çeksin.

### Anlık görüntüler

| Veri | Kaynak | Önbellek | Gösteriliyor mu? | Not |
|---|---|---|---|---|
| anlık görüntüler | `restic.snapshots --latest 200 [--tag]` (300 sn) | **yok** | evet | `--latest 200` grup başınadır (host+yol), küresel 200 değil; arayüz sınırı söylemiyor |
| geri yüklemeler | `listRestores()` (sınırsız) | yok | evet | bu raporla düzeltildi: önce 30'luk pencereden geliyordu, gece yedeklerinden sonra listeden düşüyordu |
| çalıştırmalar | `listRuns(30)` | yok | **hayır** | bu raporla kaldırıldı |

**Doğru mu:** Evet. **Eksik:** 200 sınırı görünmüyor; "Tümünü sil…" sayısı süzgeçli listeden geliyordu ama eylem süzgeçsiz siliyordu (bu raporla düzeltildi: eylem açık süzgeci uygular). **Fazla:** çalıştırma listesi boşuna çekiliyordu (kaldırıldı). **Yavaş:** `restic.snapshots` önbelleksiz; yenile düğmesi ve her süzgeç değişimi depoyu yeniden listeler.

**Öneri:** Süzgeç değişiminde depoyu yeniden listelemek yerine `all` listesini bir kez çekip istemcide süz (etiketler zaten satırda). Snapshot listesini de iş kancalarıyla geçersiz kılınan önbelleğe al. Liste 200'e ulaşırsa tabloya "ilk 200 gösteriliyor" notu koy.

### Plan ve Depo

Plan sekmesi `restic.status` çağırır ama kullanmaz (fazla; agent çağrısı). Depo sekmesi plan/seçim/sonraki çalışmaları da alır (ucuz, DB). **Öneri:** `restic.status`u yalnızca overview/snapshots/repository için çağır.

## 2. Panel ana sayfası (`/`)

Çağrılar sıralıdır: `system.disks` (15 sn) → `apt.updates` (önbellek 10 dk; ıskalarsa 120 sn) → `findingsNow` (güvenlik duvarı + SSH + fail2ban; fail2ban her hapis için ayrı komut, 30 sn) → (yeni) `system.selfUsage`.

| Veri | Kaynak | Önbellek | Not |
|---|---|---|---|
| çalışma süresi, yük, çekirdek | `latestStats()` (bellekteki örnek) | örnekleyici | doğru |
| kök disk | `system.disks` → `/` bulunur | yok | **fazla**: tüm bağlama noktaları okunur |
| güncellemeler | `updatesSummary()` | 10 dk | 10 dk bayat olabilir; sayfada yenile yok |
| yedek sorunları | `lastRun('files')` + plan + depo | yok | doğru |
| açık uyarı sayısı | `openEvents()` tüm satırlar → JS'de sayılır | yok | **fazla**: `COUNT(*)` yeter |
| panel güncellemesi | bellekteki son GitHub kontrolü | bellek | **bayat**: yeniden başlatmadan sonra günlük 04:23 kontrolüne ya da elle kontrole kadar boş |
| güvenlik bulguları | `findingsNow()` | **yok** | yalnızca sayı gösterilir, tüm kurallar çekilir; en yavaş parça |
| ATC Server'ın yükü | `system.selfUsage` (cgroup + `du`) | disk 5 dk, servisler canlı | yeni kart |

**Öneri:** `system.disks` yerine agent'a `fs.statfs('/')` benzeri tek çağrı ya da `latestStats`'a kök disk ekle. `openAlertCount()` için `SELECT COUNT(*) … WHERE severity != 'info'`. Güvenlik bulgularını 5 dakikalık kural döngüsüyle (`rules.disks-services`) hesaplayıp belleğe yaz; ana sayfa yalnızca bellekten okusun (bugün her açılışta 3 agent çağrısı). Panel güncelleme durumunu `settings` tablosuna yaz ki yeniden başlatma silmesin. Bağımsız çağrıları `Promise.all` ile paralel yap.

## 3. Sunucu (`/server`)

Sekmeler `overview`, `disks`, `settings`. Her sekme yalnızca gösterdiğini çeker (`system.info`, `system.disks`, `system.settings`). Overview istemcide SSE `/api/stats/stream` + `/api/stats/history` (DB) kullanır. **Doğru ve ölçülü.** Küçük fazlalık: `latestStats` her sekmede döner (bellek, ihmal edilebilir).

## 4. Servisler (`/services`, `/services/[name]`)

| Sekme | Veri | Not |
|---|---|---|
| services | `service.list` (tam liste) | doğru; sayfalama yok ama liste istemcide süzülüyor |
| processes | `system.processes` (CPU ya da bellek ile ilk 100) | **eksik**: pid/kullanıcı/komut sıralaması yalnızca o 100 satırı yeniden sıralar |
| journal | `journal.query` (100/500/2000 satır) sonra `logs.usage` | **sıralı**; `logs.usage` beklemeden paralel olabilir |
| updates | `apt.updates` **her açılışta** (120 sn) | ana sayfanın 10 dk önbelleğini atlar |

**Öneri:** Güncellemeler sekmesi de önbelleği kullansın, "Yenile" düğmesi `refresh:true` ile zorlasın. İşlemler sekmesinde sıralama kriterini agent'a geçir (`ps --sort`), 100 kaydı ona göre al. Journal'da iki çağrıyı `Promise.all`.

## 5. Terminal (`/terminal`)

`terminal.list` (3 sn) + `users.list` (15 sn) paralel. İstemci her bağlantı durumunda 300 ms ve 1500 ms sonra iki kez `invalidateAll()` çağırır; bu kök layout'u da yeniler. **Öneri:** `invalidate(REFRESH.terminal)` ve tek çağrı.

## 6. Dosyalar (`/files`, `/files/edit`)

`fs.stat` + `fs.list` (agent her girdiyi stat eder), tüm liste sıralanır, 200'lük sayfa kesilir. Büyük dizinlerde her sayfa/sıralama değişimi tam maliyeti öder. **Öneri:** `fs.list`e `sort/order/offset/limit` parametreleri ekle, sayfalama agent'ta olsun; ya da listeyi istemcide tutup sayfalamayı istemcide yap (200×N girdi için makul).

## 7. Siteler (`/sites`, `/sites/[id]`)

- `/sites`: panel sekmesinde de site ve uygulama listeleri çekilir (fazla, DB). Siteler sekmesinde `caddy.status` + `caddy.certs` (8 sn, paralel) her açılışta.
- `/sites/[id]`: `listApps()` her sekmede (yalnızca ayarlar kullanır). Sürüm satırları `log` sütunuyla okunup JS'de 32 KB'a kesilir.

**Öneri:** Sekmeye göre dallan; `listDeploys` için `log`suz bir seçim (`select` sütun listesi) ve ayrı `GET …/deploys/:id/log`.

## 8. Uygulamalar (`/apps`, `/apps/[id]`)

- `/apps`: `pm2.list` ve `runtime.list` her sekmede ve **sıralı** (`+page.server.ts:41-42`); hesaplar sekmesi her hesap için `listApps()` tarayıp sayar (N+1).
- `/apps/[id]`: deploy ve releases sekmeleri `listDeploys(id, 10_000)`u **log'larıyla** çeker; deploy sekmesi bundan yalnızca `lastCommit` üretir ve yalnızca ilk 20'ye bakar (eksik: 20 kayıt içinde başarılı dağıtım yoksa boş). Releases sekmesi her sürüm dizini için `fs.du` (15 sn varsayılan zaman aşımı; büyük `node_modules`'ta `null` kalır) ve agent ayrıca `find` ile dosya sayar (kullanılmıyor). Logs sekmesi `pm2.list`i iki kez çağırır.

**Öneri:** `pm2.list`/`runtime.list`i sekmeye göre ve `Promise.all` ile; hesap başına sayıyı tek `GROUP BY` ile; `lastCommit` için `WHERE status='ok' AND commit IS NOT NULL ORDER BY … LIMIT 1`; `listDeploys` log'suz seçim; `fs.du` için `timeoutMs: 120_000` ve `files` sayımını isteğe bağlı yap.

## 9. Docker (`/docker`, `/docker/[id]`)

- Kapsayıcılar sekmesi: `docker.status` → `docker.containers` + kapsayıcı başına `docker.stats` → **ağ listesi** (yalnızca oluşturma penceresinin ad listesi için; agent her ağı art arda inspect eder). Hepsi sıralı.
- Hacimler ve Ayarlar: agent `inUse` için **her kapsayıcıyı sırayla inspect eder** (`agent/src/ops/docker.ts:735-738`).
- Yığınlar: her compose dosyası tam metinle gönderilir.
- `/docker/[id]`: her sekmede tam kapsayıcı listesi (tek satırı bulmak için) + ağ inspect döngüsü.

**Öneri:** Ağ adlarını `GET /networks` çıktısından inspect'siz al (adlar orada var); hacim `inUse`u tek `GET /containers/json?all=1` cevabındaki `Mounts` alanından çıkar; inspect döngülerini `Promise.all`; `[id]` için `docker.container.inspect` yeter, listeye gerek yok; compose metnini düzenleme penceresi açılınca çek.

## 10. Veritabanları (`/databases`, `/databases/[id]`)

İki sayfa da tüm kapsayıcıları listeleyip içinden yönetilenleri bulur (fazla ama tek çağrı, kabul edilebilir). Dökümler sekmesi son 50 dökümü gösterir, toplamı söylemez (eksik). Oluşturma penceresi sürümleri `GET /api/databases/versions` ile Docker Hub'dan alır (1 saat önbellek). **Öneri:** `docker.containers`a `filters={"name":["atc-db-"]}` geçir; dökümlerde toplam sayı ve "daha fazla".

## 11. Güvenlik (`/security`)

Genel bakış güvenlik duvarı kurallarının ve fail2ban hapislerinin tamamını çekip yalnızca sayıları gösterir. Kullanıcılar sekmesi kullanıcı başına sıralı agent çağrıları yapar ve `ssh.keys.list`i **her kullanıcı için iki kez** çağırır. fail2ban hapisleri agent'ta sırayla sorgulanır. **Öneri:** `usersView` içinde `listShellUsers`in döndürdüğü anahtar sayısını/listesini yeniden kullan; kullanıcılar arası `Promise.all`; hapis sorgularını paralel; genel bakış için `security.summary` gibi yalnızca sayıları döndüren hafif bir op.

## 12. Bildirimler (`/notifications`)

Tamamı DB; sekmeye göre dallanıyor, hızlı. İki küçük nokta: tarayıcı sekmesi abonelikleri sunucu yükünde ve `onMount`'ta `/api/push` ile iki kez okur; açık olaylar önem derecesine göre JS'de süzülür (SQL'de olabilir). Son olaylar 50 ile sınırlı ve arayüz bunu söylüyor (doğru).

## 13. Ayarlar (`/settings`)

Oturumlar, hesap ve güvenlik verisi her sekmede yüklenir (DB, ucuz). Bakım sekmesi `logs.usage` (agent kapsayıcı başına sıralı inspect) ve ardından **sıralı** `fs.du` (geri yükleme dizini, 600 sn) çağırır. Bağımlılıklar sekmesi `deps.status` 90 sn'ye kadar. Güncellemeler sekmesi GitHub sonucunu yalnızca bellekten okur (yeniden başlatma sonrası boş). **Öneri:** `logs.usage` ve `fs.du`yu `Promise.all`; `deps.status`u günlük kuralla hesaplayıp belleğe/DB'ye yaz, sekme bellekten okusun ve "Yenile" zorlasın; GitHub kontrol sonucunu `settings`e yaz.

## 14. Giriş ve kurulum rotaları

Yalnızca DB okur (`isSetupDone`, çerez durumu); agent çağrısı yok. Doğru.

## 15. İstemciden çağrılan API'ler

| Rota | Nereden | İş | Önbellek |
|---|---|---|---|
| `GET /api/jobs` | JobTray (açılış + iş sürerken 4 sn) | bellek | |
| `GET /api/jobs/:id/stream` (SSE) | JobDialog, UpdatesTab | iş satırları | |
| `GET /api/stats/stream` (SSE), `/api/stats/history` | Sunucu › Genel bakış | örnekleyici, DB | |
| `GET /api/journal/stream`, `/api/apps/:id/logs/stream`, `/api/docker/:id/logs/stream` (SSE) | canlı mod açılınca | agent follow | |
| `GET /api/files/view`, `/api/files/list` | gömülü dosya yöneticisi, yol seçici | `fs.list` | yok |
| `GET /api/git/repos`, `/api/git/branches` | uygulama formu | GitHub | repos 60 sn, **branches yok** |
| `GET /api/git/device/:id` | hesap ekleme (2 sn) | bellek | |
| `GET /api/docker/search` | imaj alanı | Docker Hub (agent) | yok |
| `GET /api/databases/versions` | veritabanı ekle | Docker Hub | 1 saat |
| `GET /api/push` | Bildirimler › Tarayıcı (açılışta) | DB | |
| `GET /api/updates/:id` (2 sn), `/api/health` (3 sn) | güncelleme/yeniden başlatma sırasında | agent/sağlık | |

## Genel öneriler (öncelik sırasıyla)

1. **Önbellek + geçersiz kılma:** `restic.stats`, `restic.snapshots`, güvenlik bulguları, `deps.status`, `apt.updates` gibi pahalı sonuçlar için bellek önbelleği; ilgili iş bitince (`backupHooks`, `updateHooks`, deploy kancaları) ve "Yenile" ile geçersiz kıl. Sayfada "son güncelleme: N dk önce" göster.
2. **Paralellik:** sekme içindeki bağımsız çağrıları `Promise.all`; agent tarafındaki inspect/jail/kullanıcı döngülerini paralel yap.
3. **Sekmeye göre dallan:** `restic.status`, `pm2.list`, `runtime.list`, `listApps`, ağ listeleri yalnızca kullanan sekmede.
4. **Sütun seçimi:** `log` gibi büyük metin sütunlarını listelerde çekme; ayrıntı istendiğinde ayrı uç.
5. **Sayılar için sayım sorgusu:** `openAlertCount`, hesap başına uygulama sayısı, temizlenecek kayıt sayısı.
6. **Bayatlık görünür olsun:** 200/50/100 sınırlarını ve önbellek yaşını arayüzde söyle.
7. **Akış (opsiyonel):** SvelteKit yükleyicisinden pahalı parçayı `Promise` olarak döndürüp (`{ stats: repoStats() }`) sayfayı iskeletle açmak; tablo ve kartlar `{#await}` ile dolar. Bu, 600 sn'lik bekleme riskini sayfa düzeyinden kart düzeyine indirir.

## Bu raporla birlikte yapılan düzeltmeler

- Anlık görüntüler sekmesi çalıştırma listesini artık çekmiyor (`backup-view.ts`).
- Geri yüklemeler kartı 30'luk pencereden değil kendi sorgusundan geliyor (`listRestores`).
- "Geçmişi temizle…" onayı gerçek kayıt sayısını (`countClearableRuns`), "Tümünü sil…" açık süzgeci kullanıyor.
- Güvenlik güncellemesi uyarısı güncelleme biter bitmez çözülüyor (`updateHooks`).
- Ana sayfaya "ATC Server'ın yükü" kartı eklendi; disk ölçümü 5 dk önbellekte, servis ölçümleri canlı.
