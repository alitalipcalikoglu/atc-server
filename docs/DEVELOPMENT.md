# Geliştirme

ATC Server'ın kodunu değiştirenler içindir. Ürünün ne yaptığı öbür belgelerdedir.

## Kod nerede

| Klasör | İçinde ne var |
| --- | --- |
| `src/routes/(app)/<sayfa>` | Sayfalar. `+page.server.ts` okur ve form işlemlerini `src/lib/server` içindeki işlevlere verir. |
| `src/routes/api/v1` | REST API; sayfalarla aynı işlevleri çağırır. |
| `src/lib/components/ui` | shadcn-svelte bileşenleri; elle değiştirilmez. |
| `src/lib/components/app` | Panelin kendi bileşenleri (başlık, kart, tablo, onay penceresi…). |
| `src/lib/components/<konu>` | Birden çok sayfanın kullandığı konu bileşenleri: `account`, `apps`, `backup`, `disk`, `dns`, `docker`, `files`, `journal`, `notify`, `pwa`, `search`, `service`, `store`, `system`, `terminal`, `update`, `usage`, `vpn`, `walls`. |
| `server` | Paneli başlatan Node girişi (`server/index.mjs`): adres denetimi, gövde sınırı, ziyaretçinin adresi, uçbirimin WebSocket bağlantısı. Derlenmez; güvenlik buradan başlar. |
| `src/lib/server` | Panelin iş kuralları, konu başına bir klasör. Kökte yalnız herkesin kullandığı ayar, günlük ve şifreleme durur. |
| `src/lib/server/agent` | Ajana bağlanan istemci ve testlerde onun yerine yanıt verenler. |
| `src/lib/server/api` | REST API'nin anahtarları, sınırları ve belgesi. |
| `src/lib/server/platform` | Konusu olmayan ortak parçalar: işler, zamanlayıcı, sıralar, form ve hata yanıtları, denetim günlüğü. |
| `src/lib/server/panel` | Panelin kendisi: güncelleme, bakım, adres, arama, ana sayfa. |
| `src/lib/server/host` | Sunucu: dosyalar, diskler, hizmetler, görevler, uçbirim, ölçümler. |
| `src/lib/server/<konu>` | `apps`, `sites`, `docker`, `images` (depodaki Dockerfile'dan uygulama), `databases`, `backup`, `git`, `mail`, `depot` (yedek hizmeti), `servers`, `vpn`, `dns`, `notify`, `store`, `uptime`, `security`, `auth`, `caddy`, `walls` (uygulamaların nereye bağlanabileceği), `standby` (başka sunucudaki veritabanının yedeği ve devralma). |
| `src/lib/server/db` | Veritabanı şeması (`schema.ts`); geçişler `drizzle/` içindedir. |
| `src/lib/shared` | Panelin ve ajanın birlikte kullandığı saf kod. |
| `src/lib/*.ts` | Panel sunucusunun ve sayfaların birlikte kullandığı saf kod: türler, sabitler, kurallar. Sayfanın panele sorduğu istekler ayrı dosyadadır. |
| `src/lib/api-replies.ts` | Panelin kendi sayfalarına verdiği yanıtların türleri; uç nokta `satisfies` ile, sayfa `getJson` ile aynı satıra bağlıdır. |
| `src/lib/shared/agent/ops` | Ajanın yapabildiği her işlem: adı, parametre ve sonuç şeması. |
| `agent/src/ops` | O işlemlerin root yetkisiyle çalışan kısmı. |
| `agent/src/os` | Dağıtıma özgü her şey (paket yöneticisi, güvenlik duvarı, yollar). |
| `install`, `install.sh` | Kurulum, güncelleme ve kaldırma betikleri, systemd birimleri. |
| `caddy` | Panelin kendi Caddy derlemesinin kaynağı (istek sınırı ve WAF ile); `scripts/caddy-build.sh` derler, özetleri `src/lib/shared/caddy-filter.ts` içindedir. |
| `scripts` | `npm run` komutları, lint, sürüm ve bütün sistemi deneyen betikler. |
| `drizzle` | Veritabanı geçişleri; elle değiştirilmez. |
| `messages`, `project.inlang` | Arayüz metinleri, Türkçe ve İngilizce, ve onları derleyen aracın ayarı. |
| `static` | Olduğu gibi sunulan dosyalar: simgeler. |
| `docs` | Ürün belgeleri; `docs/decisions` içinde kararlar, `docs/research` içinde araştırmalar. `docs/en` belgelerin İngilizcesidir. |
| `.github` | GitHub Actions iş akışları. |
| `.vscode` | Editörün önerdiği eklentiler. |
| `e2e` | Sahte sunucuya karşı tarayıcı testleri; bulundukları makinede bir şey değiştirmez. |
| `e2e-real` | Gerçek Docker, restic, Caddy ve posta sunucusuyla testler; CI'da koşar. Mağaza uygulamalarının denemesi (`store-apps.store.spec.ts`) bir saatten uzundur: şablon ekleyince ya da değiştirince Actions sekmesinden **Store apps** iş akışını ya da `ATC_STORE_APPS=kimlik npx vitest run -c vitest.real.config.ts` komutunu elle çalıştırın. PHP'nin kurulumunu ya da sunuluşunu değiştirince **PHP versions** iş akışını başlatın: her sürüm beş sistemde ve iki işlemci türünde denenir (`scripts/os-test/php.sh`). |
| `e2e-live` | Kurulu bir sunucuda, yalnızca okuyan tarayıcı testleri. |

**Kim kimi yükler.** `db`, `agent` ve `platform` alt katmandır: konu klasörlerinden bir şey yüklemezler. Yalnızca uyarı vermek için `notify/events.ts` ile `notify/text.ts`, oturumdaki kullanıcı için `auth` kullanılır. Konu klasörleri birbirini yükleyebilir; dosyalar halka oluşturamaz (`import-cycle`). Klasörler katman değildir: birçoğu karşılıklı yüklenir, bir klasördeki değişiklik karşı klasöre de bakılarak yapılır. Karşılıklı çiftlerin sayısı `scripts/folder-pairs.mjs` içindedir ve yalnızca azalır (`folder-pair`). Sayfalar iş kuralı taşımaz.

Birim testi, sınadığı dosyanın yanındadır (`x.ts` → `x.spec.ts`, ajanda `x.test.ts`). `server/` ve `install/` dosyalarının testleri `scripts/` içindedir (`*.test.mjs`): bunlar derlenmeden, Node'un kendi test aracıyla koşar.

### Hangi iş nerede

| İş | Başladığı yer |
| --- | --- |
| Panelin açılışı, yarım kalan işlerin toparlanması | `src/lib/server/panel/boot.ts` |
| Her isteğin geçtiği oturum ve yetki denetimi | `src/lib/server/auth/handle-auth.ts` |
| Salt okunur hesabın ulaşabildiği yollar, sekmeler ve işlemler | `src/lib/access.ts` (yeni yol buraya yazılır, yoksa `access.spec.ts` düşer) |
| Uygulama dağıtımı ve sağlık denetimi geçmeyince kendiliğinden geri dönüş | `src/lib/server/apps/deploy.ts` (`runDeploy`, `bringBack`) |
| Kullanıcının eski sürüme dönmesi | `src/lib/server/apps/release-actions.ts` (`rollbackAction`) |
| Panel kapanınca yarıda kalan dağıtım | `src/lib/server/apps/deploy-recovery.ts` |
| Statik site dağıtımı | `src/lib/server/sites/site-deploy.ts` |
| Sitelerin erişim günlüğü | `src/lib/server/sites/visits.ts`, `agent/src/ops/caddy-access.ts` |
| Caddy yapılandırmasının üretilmesi ve yüklenmesi | `src/lib/server/caddy/config.ts`, `src/lib/server/caddy/load.ts` |
| Yedek alma | `src/lib/server/backup/backups.ts` |
| Yedekten geri yükleme | `src/lib/server/backup/restore-item.ts`; panelin kayıtları `src/lib/server/backup/restore-panel-parts.ts`, her birinin tanımı tablolarının sahibinin yanında (`*-restore.ts`) |
| Panelin güncellenmesi ve geri dönüşü | `src/lib/server/panel/updates.ts`, `install/update.sh`, `install/update-txn.sh` |
| Uyarılar ve gönderilmeleri | `src/lib/server/notify/events.ts` |
| Gece işleri | `src/lib/server/panel/maintenance.ts` |
| Onaylanmayan güvenlik duvarı ve SSH değişikliğinin geri alınması | `agent/src/undo.ts` |
| Menü ve arama | `src/routes/(app)/+layout.svelte`, `src/lib/search-pages.ts` |

## Komutlar

| `npm run …` | Ne yapar |
| --- | --- |
| `dev`, `preview` | Geliştirme sunucusu; derlenmiş panelin denemesi. |
| `build`, `build:agent` | Paneli ve ajanı derler; yalnız ajanı derler. |
| `check`, `check:watch` | Tür denetimi: panel ve ajan. |
| `lint`, `lint:changed` | Biçim, ESLint ve aşağıdaki kurallar. `lint` ESLint'i üç kümede yan yana çalıştırır, 6 GB'a kadar bellek ister; küçük makinede `lint:changed` parça parça çalışır. |
| `format` | Bütün dosyaları biçimler. |
| `test:unit`, `test:coverage` | Birim testleri; hangi satırların sınandığıyla birlikte. |
| `test:affected` | Yalnız değişikliğin etkilediği testler. |
| `test:e2e`, `test:budget` | Tarayıcı testleri; sayfanın indirdiği ve sorduğu şeylerin sınırları. |
| `test:e2e:remote` | Tarayıcı başka makinedeyse: `PW_HOST` testlerin, `PW_WS` tarayıcının adresidir. |
| `test:real` | Gerçek Docker, restic ve Caddy ile testler; root ve atılacak bir makine ister. |
| `test:live` | Kurulu bir sunucuda yalnızca okuyan testler. |
| `test:perf`, `budget` | Sorgu süreleri; kurulu panelin boştayken harcadığı bellek ve işlemci. |
| `test:os` | Kurulumu ve bütün işlemleri her dağıtımda dener; uzun sürer. |
| `screenshots` | Belgelerdeki ekran görüntülerini yeniden üretir. |
| `tour` | Kurulu bir panelde bütün arayüzü gezip ölçer; [aşağıda](#arayüz-turu) anlatılır. |
| `db:generate`, `db:migrate`, `db:push`, `db:studio` | drizzle-kit komutları; geçiş yalnız `db:generate` ile yapılır. |
| `setup`, `start`, `stop`, `logs`, `doctor`, `update`, `backup`, `restore`, `recover` | Kurulu sunucunun komutları; `sudo atc …` ile de çağrılır. |

Elle çalıştırılan iki uzun deneme daha vardır (Docker ve root gerekir). `scripts/os-test/disaster.sh` dolu bir sistemin yedeğini boş bir sisteme geri kurar, sonra iş ortasında ajanı, paneli, Docker'ı ve ağı keser. `scripts/os-test/scale.sh` 10, 100 ve 500 uygulamayla paneli ölçer.

## Arayüz turu

`npm run tour` kurulu bir paneli bir kullanıcı gibi gezer: menüdeki her sayfa, her sekme, düğmelerin ve satır menülerinin açtığı her pencere. Kendiliğinden hiç çalışmaz; ne sürüm denetiminin ne GitHub denetimlerinin parçasıdır.

```bash
TOUR_PASSWORD='…' npm run tour -- http://sunucu.example yonetici
```

Hesapta iki adımlı doğrulama açıksa o anki kod `TOUR_CODE` ile verilir. Sunucuda bir şey değişmez: yalnız "…" ile biten, yani pencere açan düğmelere basılır, okuma olmayan her istek tarayıcıda durdurulur, uçbirim bağlantısı kurulmaz. Uygulama, site ve veritabanı gibi kayıtların her türünden birer tanesine girilir.

Rapor `tour-report` klasöründe, tarihiyle açılan klasöre yazılır: anormal görünenler (hata, yavaşlık, taşma, kayma, tekrarlanan istek, büyük yanıt) ekran görüntüleriyle, adımların süreleri ve her API çağrısının sayısı, süresi, boyutu. Aynı sunucunun önceki turu varsa süreler onunla karşılaştırılır. Sınırlar `scripts/tour/verdict.mjs` içindedir.

## Root yetkisi isteyen yeni bir işlem

1. `src/lib/shared/agent/ops/<konu>.ts` içine adını, `.strict()` parametre şemasını ve sonuç şemasını yazın.
2. `agent/src/ops/<konu>.ts` içinde `defineOp` ile yapın. Hatayı `AgentError` ile, sabit kodlardan biriyle verir. Belirli bir kaynağı değiştiren işlem `agent/src/resource-lock.ts` tablosuna, değiştirmeyen aynı dosyanın testindeki listeye yazılır; ikisinde de olmayan işlem testi düşürür.
3. İşlemin nasıl çalışacağına aşağıdaki tabloyla karar verin; hiçbiri kendiliğinden sorulmaz.
4. Panelde `agent.call(…)` ile çağırın. Aynı kaynakta başka iş sürebiliyorsa [Sıralar ve kilitler](#sıralar-ve-kilitler) tablosundaki korumadan geçirin.
5. Tarayıcı testleri için sahte yanıtını ekleyin. Panelin kodu bunu bilmez, ajanı her zamanki gibi çağırır. Yanıtın yeri tuttuğu duruma göre seçilir:
   - Bir konunun durumunu tutan işlem (Docker, yedek, güvenlik, hizmetler) konunun `*-fake.ts` dosyasında yanıtlanır ve `src/lib/server/agent/stand-ins.ts` tablosuna yazılır.
   - Dosya ağacına, süreçlere, işlere ya da postaya bağlı işlem `e2e/fake-*.ts` dosyalarında yanıtlanır; ortak giriş `e2e/fake-ops.ts` dosyasıdır.
   - Birim testi iki kümenin tamamını `src/lib/server/agent/stand-ins-testing.ts` ile kullanır.
   Sahte yanıt da aynı şemayla denetlenir.
6. Ajanın testi işlemi `callOp` ile çağırır, panelin testi `agent` yerine küçük bir taklit alır.

| İşlem… | Yazılacağı yer (`agent/src` içinde) |
| --- | --- |
| bir kapsayıcıyı, imajı, birimi, yığını, uygulamayı ya da hizmeti değiştiriyor | `resource-lock.ts`, `resourcesOf`: hangi kaynağı tuttuğu |
| uzun süren bir okuma | `limiter.ts`, `HEAVY_OPS`: aynı anda en çok dördü koşar, ötekiler bekler |
| eski bir ajanın bıraktığı işle çakışabilir | `limiter.ts`, `LEFTOVER_CONFLICTS`: o iş bitene kadar reddedilir |
| çok bellek ya da işlemci harcıyor | `worker-process.ts`, `WORKER_OPS`: ayrı, sınırlı süreçte koşar; `memory-guard.ts`, `HUNGRY`: boş bellek yoksa başlamaz |
| diski dolduruyor | `disk-guard.ts`, `GROWING`: yer bitmeden durdurulur |
| kullanıcının verdiği yolu okuyor | `disk-alive.ts`, `USER_READS`: yanıt vermeyen diskte beklemez |

Güvenlik duvarı, SSH, fail2ban ve uzak disk işlemlerinin ajanda kilidi yoktur; sırayı panel tutar.

## Yeni bir veritabanı motoru ya da bildirim kanalı

- **Motor:** `src/lib/databases.ts` içindeki tabloya ve `src/lib/server/databases/engines/` klasörüne bir dosya ekleyin. Dosya `DatabaseEngine` sözleşmesindeki her soruyu yanıtlar; başka yerde motor adına bakılmaz.
- **Kanal:** Adını `src/lib/shared/notify.ts` içindeki `CHANNEL_KINDS` listesine ekleyin. Ayarların şeması `notify/channels/types.ts`, formu okuyan ve iletiyi gönderen bağdaştırıcı aynı klasörde kendi dosyasındadır.

Eksik bıraktığınız her yanıtı TypeScript derlemede gösterir.

## Yeni bir sayfa ya da pencere

1. Metinleri `messages/tr.json` ve `messages/en.json` dosyalarına ekleyin; terimler için [GLOSSARY.md](GLOSSARY.md).
2. Sayfa `PageHeader` ile başlar, konuları sekmelere ayrılır. Sayfadaki bir işi sunan pencere o sayfanın bileşenini kullanır, ikincisi yazılmaz.
3. Alanı olan her pencere kendi bileşenidir; alanlar bileşen açılırken özelliklerinden başlar. Bileşen pencere kapanınca yerinde kalıyorsa bütün alanlar tek bir nesnede durur ve her açılışta o nesne baştan kurulur (`form = start(…)`); alan alan sıfırlayan `$effect` yazılmaz, yeni alan orada unutulur. Yalnızca soran pencereler sayfanın `…Dialogs.svelte` dosyasında bir arada durur. İş başlatan pencere işi `onjob` ile verir.
4. Yeni veri gelene kadar eskisi yerinde kalır; pencere, sekme ve grafik yüklenirken boşalmaz, boyu değişmez.
5. Silen, durduran ya da yeniden başlatan her düğme onay penceresi açar. Pencere neyin kaybolacağını, neyin duracağını ve neyin kalacağını söyler.
6. Sayfanın yeri `src/routes/(app)/+layout.svelte` içindeki menüye, aranacağı sözcükler `src/lib/search-pages.ts` listesine, denetleneceği adres `e2e/pages.ts` listesine yazılır.
7. Sayfa 390 piksel genişlikte yana kaymaz; `e2e/sweep.ts` bunu bütün sayfalarda ölçer.
8. Yönetici işlemi denetim günlüğüne yazılır (`audit`).
9. Yeni sayfa ya da pencere `scripts/screenshots/shots.mjs` içindeki `SHOTS` listesine satırını alır.
10. Menüdeki her sayfanın `docs/` içinde bir belgesi, belgede her sekmenin aynı adla ve aynı sırada bir bölümü olur. Belgenin yeri `src/lib/docs-links.ts` ve `docs/README.md` listelerine yazılır; `docs-links.spec.ts` ikisini de menüyle karşılaştırır ve kırık bağlantı bırakmaz. Her belgenin `docs/en/` içinde İngilizcesi vardır; ikisinin başlıkları aynı düzende olmalıdır, bu yüzden ikisini birlikte değiştirin.

## Sıralar ve kilitler

Son sürümlerdeki hataların çoğu, aynı şey üzerinde aynı anda yapılan iki işten çıktı. Bu yüzden her şeyin tek bir koruması vardır. O şeye dokunan yeni iş aynı korumadan geçer; aynı şey için ikinci bir koruma yazılmaz.

| Ne | Koruma | İkinci iş | Kendi içinden çağrılırsa |
| --- | --- | --- | --- |
| Derleme, yedek, geri yükleme, büyük dosya işleri | ağır iş yerleri (`platform/heavy-jobs.ts`), aynı anda iki iş | bekler | ilk işin parçasıdır |
| Yedek alma ve yedekten geri yükleme | `besideNoBackup` (`backup/backup-gate.ts`) | bekler | ilk işin parçasıdır |
| Yedek deposu | `inTurn` (`backup/repo-turn.ts`) | bekler | **çağrılmaz**, kendini bekler |
| Posta sunucusunu tek başına isteyen iş | `holdMail` (`mail/turn.ts`) | reddedilir | ilk işin parçasıdır |
| Posta sunucusunda değişiklik | `inMailTurn` (`mail/turn.ts`) | bekler | **çağrılmaz**, kendini bekler |
| Uygulamanın süreçleri ve ziyaretçilerinin gittiği yer | `inAppTurn`, `appTurnLater`, `changeProcess` (`apps/app-turn.ts`) | bekler | ilk işin parçasıdır |
| Git deposunun kopyası | `mirrorTurns` (`git/git-access.ts`) | bekler | ilk işin parçasıdır |
| Veritabanı | `withDatabase`, `databaseJob`, `shareDatabase` (`databases/holds.ts`) | reddedilir; yedek bekler | ilk işin parçasıdır |
| Klasörler ve dosyalar | `claimRealPaths`, `withPaths` (`apps/path-claims.ts`) | reddedilir | **çağrılmaz** |
| Sitenin kuralları | `ruleTurns` (`sites/site-rules-actions.ts`) | bekler | **çağrılmaz** |
| Güvenilen vekil sunucular | `proxyTurn` (`sites/site-front-actions.ts`) | bekler | **çağrılmaz** |
| Caddy ayarları | `optionsTurn` (`sites/site-front-actions.ts`) | bekler | **çağrılmaz** |
| Panelin adresi | `addressTurn` (`panel/panel-domain.ts`) | bekler | **çağrılmaz** |
| Caddy'nin dosyaları ve yapılandırması | `caddyTurn` (`caddy/load.ts`) | bekler | **çağrılmaz** |
| Sertifika isteme | `certTurn` (`sites/certs.ts`) | bekler | **çağrılmaz** |
| Güvenlik duvarı ve VPN | `firewallTurn` (`security/security.ts`) | bekler | **çağrılmaz** |
| Uygulamaların nereye ulaşabileceği | `inTurn` (`walls/limits.ts`) | bekler | **çağrılmaz** |
| Kapsayıcı kayıt hesapları | `accountsTurn` (`docker/registry-accounts.ts`) | bekler | **çağrılmaz** |
| Zamanlanmış görevde değişiklik | `turns` (`host/task-actions.ts`) | bekler | **çağrılmaz** |
| Görevlerin zamanlayıcılarının yazılması | `turns` (`host/tasks.ts`, `syncTasks` içinde) | bekler | **çağrılmaz** |
| Görev kayıtlarını okuma | `collectTurn` (`host/task-runs.ts`) | bekler | **çağrılmaz** |

**Panel güncellenirken.** Güncelleme, süren iş kalmadığını gördüğü anda paneli yeni işe kapatır (`platform/new-work.ts`). O andan yeniden başlamaya kadar yeni iş, yükleme ve değişiklik reddedilir; zamanlanmış görevler bekler ve yeniden başladıktan sonra çalışır.

**Sıra.** Birden fazlasını isteyen iş, korumaları tablonun üstünden altına doğru alır; tersi yapılmaz. Aynı ikisini ters sırayla alan iki iş birbirini sonsuza kadar bekler. Tek ayrık durum yedekli geri yüklemedir: yerine koyacağı posta sunucusunu, uygulamaları, veritabanlarını ve klasörleri önce tutar, yedeğini sonra alır ve deponun sırasına o zaman girer. Deponun sırasını tutan başka hiçbir iş bunları beklemediği için kilitlenme olmaz: yedekler zaten `besideNoBackup` sırasındadır. Bir sıranın içinden başlatılıp beklenmeyen iş o sıraya sahip değildir, kendi sırasını alır.

Ajan, aynı kaynak üzerinde ikinci işlemi kendisi de reddeder (`agent/src/resource-lock.ts`). Bu son savunmadır: o reddi gören iş, panelin korumasından geçmemiş demektir. Hesap, yönetici yetkisi, SSH anahtarı ve SSH ayarı değiştiren işlemler reddedilmez, tek sıraya girer (`agent/src/ops/accounts-turn.ts`): her biri "girebilecek yönetici kalıyor mu" diye bakar ve bu bakış ancak tek başına doğrudur.

`src/lib/server/platform/turns.spec.ts`, bu tabloda olmayan bir koruma yazılınca hata verir ve sırayı gerçek korumalarla dener. `app-turn.spec.ts`, bir uygulamanın sürecini `changeProcess` dışında başlatan ya da durduran kodda hata verir.

## Testler

`npm run test:affected`, değişen dosyalardan içe aktarma zinciri boyunca hangi sayfaların etkilendiğini bulur ve yalnızca o sayfaları açan uçtan uca testleri, taramayı da yalnızca o sayfalar için koşar; birim testlerinden de değişen dosyalara bağlı olanları. `server/`, `install/`, `install.sh` ya da `scripts/` değişince `scripts/*.test.mjs` koşar; `caddy/` ve `e2e-real/` için yerelde test koşmaz, bunu söyler. Bir sürümden bu yana olanlar için: `node scripts/affected-tests.mjs --base v1.34.0 --run`. Ortak parçalar (kök düzen, `hooks.server.ts`, test altyapısı, yapı ayarları, arayüz takımı) değişince bütün testler koşar.

Her gönderimde GitHub Actions bütün testleri aynı anda çalışan işlere bölerek koşar: tarayıcı testleri 8 parçada, WebKit'teki telefon testleri 4 parçada (her makinede iki parça, her birinin kendi sunucusu ve veritabanı var: `scripts/e2e-side-by-side.mjs`), gerçek Docker ve yedek testleri 6 parçada; kurulum, güncelleme ve geri alma ayrı makinelerde. Dosyalar parçalara daha önce ölçülen sürelerine göre dağıtılır; ölçüleri `scripts/e2e-durations.mjs` ve `scripts/real-parts.mjs --measure` yeniler. Tarayıcıları `scripts/ci-browsers.sh` kurar: takılan indirmeyi, geride kalan `apt-get` ile birlikte sonlandırıp yeniden dener. Yaklaşık yedi dakika sürer ve yayın onları geçmeden çıkmaz. GitHub'ın bazı makinelerinde 443 portunu GitHub'ın kendi programı (`outbound-proxy`) tutar ve kurulum böyle bir makineyi haklı olarak reddeder; bir koşu yalnızca bu yüzden düştüyse `rerun-busy-port.yml` düşen işleri başka makinelerde en çok üç kez yeniden koşturur. Yük denemesi, 1 GB bellek denemesi ve öbür dağıtımlar uzun sürer: `nightly.yml` ve `os-matrix.yml` içindedir. İkisi 2026-12-24'ten beri GitHub'da kapalıdır; bir değişikliği onlarla denemek isterseniz önce açın (`gh workflow enable nightly.yml`).

Telefon görünümünde yerleşim dosyaları, bildirimler ve VPN bütünüyle, öbür testlerden `@phone` etiketliler koşar.

**Tür denetimi.** Ajan ve `src/lib/shared` `noUncheckedIndexedAccess` ile denetlenir, panel denetlenmez: panelde dizinin öğesi hemen her yerde uzunluk bakıldıktan ya da `map` içinde okunur, ayar yüzlerce yere gereksiz denetim ekletirdi. Kullanılmayan değişkenleri iki tarafta da ESLint bulur.

## Bir değişiklik ne zaman biter

- `npm run check`, `npm run lint` ve `npm run test:unit` geçer, etkilenen sayfaların uçtan uca testleri de.
- Bulunan her hatanın, düzeltme olmadan düşen bir testi vardır.
- Görünüş değiştiyse sayfaya 390 ve 1440 piksel genişlikte, koyu temada bakılır.
- `CHANGELOG.md` ve ilgili belge aynı commit içinde güncellenir. Kalıcı bir karar `docs/decisions` içinde o ayın dosyasına, her karar kendi satırında yazılır.
- Yeni tablo `backup-coverage.ts` dosyasına, yeni kurulan paket **Bağımlılıklar** listesine, yeni gece işi `maintenance.spec.ts` dosyasına eklenir; testler eksik olanı söyler.
- Geçişler yalnızca ileri gider: `npx drizzle-kit generate --name <ad>`. Panel onları açılışta uygular; yarıda kesilen geçiş veritabanını olduğu gibi bırakır.

## Kararlı sürümden önce

`nightly.yml` ve `os-matrix.yml` kapalı olduğu için her sürümde koşmaz. **Yalnız oturmuş sürümleri öner** seçeneğini kullanan sunuculara bir sürüm yedi gün sonra gider. Uzun süre kalacak bir sürüm için o yedi gün içinde şunlar yapılır; biri sorun bulursa sürüm ön sürüm yapılır (aşağıda) ve düzeltmesi yeni numarayla çıkar:

1. İki iş akışı tek tek açılır (`gh workflow enable <dosya>`), `gh workflow run <dosya> --ref v1.2.3` ile başlatılır, bitince yeniden kapatılır (`gh workflow disable <dosya>`).
2. `scripts/os-test/disaster.sh` ve `scripts/os-test/scale.sh` çalıştırılır. İlkinde `faults` bölümünün her satırı `OK` olmalıdır; ikincisinde bellek ve p95 değerleri `docs/decisions` içindeki son ölçümle karşılaştırılır.
3. Sürüm, dolu bir sunucuda en az 24 saat açık bırakılır. Başında ve sonunda panelin ve ajanın belleği, açık dosya sayısı, veritabanının boyutu ve sistem günlüğündeki hatalar yazılır; sürekli bir artış sorun sayılır.
4. AMD64 işlemcili gerçek bir sunucuda kurulum, güncelleme ve yedekten dönme bir kez denenir. Posta ya da DNS kodu değiştiyse gerçek bir alan adıyla gönderim, alım ve kayıt ekleme de denenir.

Yapılmayan adım, nedeniyle birlikte sürümün `docs/decisions` satırına yazılır.

## Sürüm çıkarma

1. Sürüm numarasını `package.json` ve `package-lock.json` içinde yükseltin, `CHANGELOG.md` dosyasına aynı sürümün başlığını ekleyin. `### Güvenlik` bölümü varsa "Güncelleyin." demelidir.
2. `main` dalına gönderin ve `ci.yml` ile `webkit.yml` bitene kadar bekleyin.
3. `scripts/release.sh --publish` etiketi gönderir. GitHub kaynağı ve iki işlemci için derlenmiş paketi (`scripts/prebuilt.sh`) SHA-256 özetleriyle yayınlar; testleri geçmemiş commit yayınlanmaz.

Zarar veren bir sürüm çıktıysa sunuculara önerilmesini durdurmak için onu ön sürüm yapın:

```
gh release edit v1.2.3 --prerelease
gh release edit v1.2.2 --latest
```

Paneller ve kurulum komutu bundan sonra önceki sürümü en yeni sayar. O sürüme geçmiş sunucular kendiliğinden geri dönmez; düzeltmeyi daha yüksek numaralı yeni bir sürümle yayınlayın. Sürümü silmeyin, etiketini taşımayın.

## Bağımlılıklar

`pins.yml` her gün sabitlenen Node, restic, rclone, Caddy ve WAF kurallarının sürümlerine ve bilinen açıklara, `outdated.yml` her hafta aralığımızın ulaşamadığı yeni ana sürümlere bakar. Düşen çalışma hatırlatmadır, yayını durdurmaz. Bilerek tutulanlar:

| Paket | Neden | Ne zaman kalkar |
| --- | --- | --- |
| `yaml` | Compose dosyasını Docker'dan önce bu paket okur ve güvenlik kararı ona göre verilir; okuma biçimini değiştiren bir sürüm fark edilmeden girmemelidir. | Kalkmaz; yükseltirken `compose-raw.spec.ts` ve `compose-risk.spec.ts` koşulur. |
| `typescript` | typescript-eslint 6.0'dan yenisini kabul etmiyor. | typescript-eslint yeni ana sürümü desteklediğinde. |
| `pm2 > js-yaml` | pm2'nin istediği eski sürümde bilinen bir açık var. | pm2 kendisi düzeltilmiş sürümü istediğinde. |
| `pm2 > semver` | pm2'nin istediği eski sürümde bilinen bir açık var. | pm2 kendisi düzeltilmiş sürümü istediğinde. |
| `pm2 > ws` | pm2'nin istediği eski sürümde bilinen bir açık var. | pm2 kendisi düzeltilmiş sürümü istediğinde. |
| `@esbuild-kit/core-utils > esbuild` | drizzle-kit'in yükleyicisi, açığı bilinen eski bir esbuild getiriyor. | drizzle-kit bu yükleyiciyi bıraktığında. |

Caddy derlemesini yükseltmek için: `caddy/` içinde `go get` ile modülleri yükseltin ve `go mod tidy` çalıştırın. `src/lib/shared/caddy-filter.ts` içinde derleme numarasını artırın, `release` değerine çıkacak sürümü yazın. `scripts/caddy-build.sh <klasör>` yeni özetleri söyler; onları da yazın. Yayın iş akışı dosyaları o sürüme ekler, `e2e-real/caddy-front.real.spec.ts` ile `caddy-filter.real.spec.ts` derlemeyi dener.

## Lint kuralları

`npm run lint` içindeki `scripts/dup-check.mjs` bu kuralları denetler; kurallar `scripts/lint/` içindedir, yeni kural `scripts/lint/rules.mjs` listesine de yazılır. Gereken bir istisna, satırın üstüne nedeniyle birlikte `dup-check: allow <kural>` yazılarak verilir.

| Kural | Neyi sağlar |
| --- | --- |
| `agent-imports` | Ajan panelden yalnızca `src/lib/shared` içindekini alır. |
| `server-imports` | Sunucunun okuduğu `src/lib/*.ts` dosyaları, aradaki dosyalar üzerinden de olsa, sayfa durumu (`*.svelte.ts`) ve bileşen içe aktarmaz. |
| `app-link` | Panel içi bağlantılar dil önekini kendisi koyan bileşenden geçer. |
| `bare-poll` | Sayfayı aralıkla yenileyen kod `visible.ts` kullanır; görünmeyen sekme sunucuyu yormaz. |
| `card-refresh` | Sunucuda değişen veriyi gösteren kartta yenileme düğmesi olur. |
| `checkbox-label` | Onay kutusu etiketiyle birlikte ortak bileşenden gelir. |
| `class-const` | Sınıf listesi sabitte tutulmaz, bileşen yapılır. |
| `confirm-native` | Tarayıcının `confirm` ve `alert` pencereleri kullanılmaz. |
| `cookie-options` | Çerezler tek yerden yazılır; `secure` ayarı unutulamaz. |
| `danger-direct` | Silen düğme onaysız iş yapmaz. |
| `dark-variant` | Renkler tema değişkeninden gelir, `dark:` ile iki kez yazılmaz. |
| `db-cast` | Veritabanı işlemi içinden çağrılan işlev `DbOrTx` alır. |
| `duplicate-key` | Bir metin anahtarı dosyada bir kez bulunur. |
| `early-load` | Az sunucunun kullandığı kitaplık ilk gerektiğinde yüklenir. |
| `error-message` | Hata metni `errMessage` ile alınır. |
| `fake-branch` | Panel kodu tarayıcı testinde çalışıp çalışmadığını sormaz; kalan yerler gerekçesiyle `scripts/fake-branches.mjs` içindedir ve sayıları yalnızca azalır. |
| `fake-import` | Tarayıcı testinin yerine geçen kodu (`*-fake.ts`) modülün başında yüklenmez, kullanıldığı yerde `import()` ile çağrılır; yoksa her panel onu açılışta belleğe alır. |
| `folder-pair` | Birbirini yükleyen konu klasörleri `scripts/folder-pairs.mjs` içindedir; yeni çift eklenmez, liste yalnızca kısalır. |
| `field-row` | Alanın yanındaki düğme, alanın kendi satırındadır. |
| `folder-direction` | `db`, `agent` ve `platform` klasörleri konu klasörlerinden bir şey yüklemez; herkesin kullandığı parça bir konuya bağlı kalmaz. |
| `glossary` | Metinlerde sözlükteki terimler kullanılır. |
| `guard-table` | Aynı anda çalışmayı önleyen her sıra bu belgedeki tabloda dosyasıyla yazılıdır. |
| `hand-sleep` | Bekleme `node:timers/promises` ile yazılır; panelin kapanmasını geciktirip geciktirmediği görünür. |
| `header-actions` | Kart başlığındaki düğmeler hep aynı türde ve sıradadır. |
| `hint-misuse` | Soru işareti yalnızca ek bilgi içindir; gerekli bilgi görünür yazılır. |
| `import-cycle` | Modüller birbirini halka hâlinde yüklemez. |
| `label-dash` | Etiket tire ya da eksi simgesiyle başlamaz. |
| `label-wrapper` | Alan etiketi elle yazılmaz. |
| `lonely-form` | Tek anahtarlı ayar form değil, değişince uygulanan anahtardır. |
| `long-file` | 500 satırı aşan kaynak dosyanın `scripts/long-files.mjs` içinde gerekçesi vardır; konusu birden çoksa bölünür. 800 satırı aşan için ne kadar uzayabileceği de yazılır. |
| `unit-state` | Bir systemd biriminin durumu tek dosyadan (`agent/src/os/units.ts`) sorulur. |
| `own-envelope` | İşlemi kimin yaptığı, işlem kaydı ve yanıtın biçimi tek dosyadan (`platform/action-kit.ts`) gelir. |
| `loose-rename` | Yarım yazılmış dosya kalmaması için dosya tek yardımcıyla yerine konur. |
| `lost-doc` | Üst üste iki açıklama yorumu olmaz; yorum anlattığı şeyin üstünde durur. |
| `menu-dots` | Satır menüsünde pencere açan seçenek "…" ile biter; bitmeyen hemen iş yapar. |
| `multi-primary` | Bir formda ve sayfa başlığında tek ana düğme olur. |
| `notice-literal` | Bildirim metni de çevrilen bir metindir. |
| `one-way-open` | Pencerenin açık olup olmadığı iki yönlü bağlanır; yoksa kapanan pencere bir daha açılmaz. |
| `op-table` | Ajanın işlem tablosu tarayıcıya gönderilmez. |
| `os-specific` | Tek dağıtıma özgü ad yalnızca `agent/src/os` içindedir. |
| `own-lookup` | Ad çözümleme tek yerden, süre sınırıyla yapılır. |
| `page-tabs` | Üç ya da daha çok konulu sayfa sekmelere ayrılır. |
| `palette-tone` | Renk tonu yerine tema değişkeni kullanılır. |
| `partial-agent` | Ajanın işlemlerini çalıştıran gerçek test hepsini yükler; dosya bölününce işlem kaybolmaz. |
| `process-turn` | Bir süreç yalnızca uygulamasının sırasında değişir (`changeProcess`). |
| `raw-action` | Satır düğmeleri `RowActions` ile gönderir. |
| `raw-action-url` | Form adresi `act()` ile yazılır; açık sekme korunur. |
| `raw-alert` | Uyarı kutusu `Notice` ya da `FormError` bileşenidir. |
| `raw-card` | Kart `SectionCard` bileşenidir. |
| `raw-element` | Bileşeni olan HTML öğesi doğrudan yazılmaz. |
| `raw-filter` | Liste süzgeci `RecordTable` içindedir. |
| `raw-muted` | Soluk metin `<Muted>` ile yazılır. |
| `raw-row-menu` | Satır menüsü ortak bileşendir. |
| `raw-submit` | Form `FormSubmit` ile gönderilir; düğme beklerken kapanır. |
| `raw-switch` | Anahtar ortak bileşendir. |
| `raw-table` | Tablo ortak bileşendir. |
| `raw-tabs` | Sekmeler `PageTabs` bileşenidir. |
| `record-key` | Bir kaydın sayfası `{#key}` ile sarılır; başka kayda geçince eskisinden bir şey kalmaz. |
| `record-table` | Kayıt listesi elle çizilmez. |
| `remove-checkbox` | Kaldırma, kaydet düğmesinin yanındaki bir kutu değil, ayrı bir işlemdir. |
| `report-tag` | Yorum nedeni söyler; okuyanın açamayacağı bir inceleme raporunu göstermez. |
| `search-address` | Listede arama adreste tutulur; bağlantı paylaşılabilir. |
| `signed-in` | Oturumdaki kullanıcı `signedIn()` ile alınır. |
| `small-control` | Dokunulan öğe 36 pikselden kısa olmaz. |
| `solid-danger` | Kırmızı zemindeki yazı koyu temada okunur. |
| `strict-input` | İstekle gelen her şey `.strict()` şemadan geçer. |
| `icon-twice` | Bir bileşende farklı iş yapan iki düğme aynı ikonu taşımaz. Yenile okları yalnız `RefreshButton` içindedir. |
| `tab-cards` | Bir sekmede en çok altı kart olur. |
| `test-twin` | Tarayıcı testlerinin ortak yardımcısı iki dosyada ayrı ayrı yazılmaz; `e2e/fixtures.ts` içindedir. |
| `text-white` | Vurgu renginin üstündeki yazı tema değişkeniyle yazılır. |
| `tiny-text` | Yazı 12 pikselden küçük olmaz. |
| `ui-literal` | Bileşende çevrilmemiş metin bulunmaz. |
| `undeclared-package` | Kullanılan paket `package.json` içinde yazılıdır. |
| `unnamed-field` | Her alanın görünen bir etiketi vardır. |
| `new-password` | Yeni parola `NewPasswordFields` ile iki kez sorulur; her parola yazılırken gösterilebilir. |
| `unused` | Kullanılmayan işlev, bileşen ve metin silinir. |
