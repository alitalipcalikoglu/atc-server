# Geliştirme

ATC Server'ın kodunu değiştirenler içindir. Ürünün ne yaptığı öbür belgelerdedir.

## Kod nerede

| Klasör | İçinde ne var |
| --- | --- |
| `src/routes/(app)/<sayfa>` | Sayfalar. `+page.server.ts` okur ve form işlemlerini `src/lib/server` içindeki işlevlere verir. |
| `src/routes/api/v1` | REST API; sayfalarla aynı işlevleri çağırır. |
| `src/lib/components/ui` | shadcn-svelte bileşenleri; elle değiştirilmez. |
| `src/lib/components/app` | Panelin kendi bileşenleri (başlık, kart, tablo, onay penceresi…). |
| `src/lib/server` | Panelin iş kuralları, konu başına bir klasör. Kökte yalnız herkesin kullandığı ayar, günlük ve şifreleme durur. |
| `src/lib/server/platform` | Konusu olmayan ortak parçalar: işler, zamanlayıcı, sıralar, form ve hata yanıtları, denetim günlüğü. |
| `src/lib/server/panel` | Panelin kendisi: güncelleme, bakım, adres, arama, ana sayfa. |
| `src/lib/server/host` | Sunucu: dosyalar, diskler, hizmetler, görevler, uçbirim, ölçümler. |
| `src/lib/server/<konu>` | `apps`, `sites`, `docker`, `databases`, `backup`, `git`, `mail`, `vpn`, `dns`, `notify`, `store`, `uptime`, `security`, `auth`, `caddy`. |
| `src/lib/server/db` | Veritabanı şeması (`schema.ts`); geçişler `drizzle/` içindedir. |
| `src/lib/shared` | Panelin ve ajanın birlikte kullandığı saf kod. |
| `src/lib/*.ts` | Panel sunucusunun ve sayfaların birlikte kullandığı saf kod: türler, sabitler, kurallar. Sayfanın panele sorduğu istekler ayrı dosyadadır. |
| `src/lib/api-replies.ts` | Panelin kendi sayfalarına verdiği yanıtların türleri; uç nokta `satisfies` ile, sayfa `getJson` ile aynı satıra bağlıdır. |
| `src/lib/shared/agent/ops` | Ajanın yapabildiği her işlem: adı, parametre ve sonuç şeması. |
| `agent/src/ops` | O işlemlerin root yetkisiyle çalışan kısmı. |
| `agent/src/os` | Dağıtıma özgü her şey (paket yöneticisi, güvenlik duvarı, yollar). |
| `messages` | Arayüz metinleri, Türkçe ve İngilizce. |
| `e2e` | Sahte sunucuya karşı tarayıcı testleri; bulundukları makinede bir şey değiştirmez. |
| `e2e-real` | Gerçek Docker, restic, Caddy ve posta sunucusuyla testler; CI'da koşar. |

Birim testi, sınadığı dosyanın yanındadır (`x.ts` → `x.spec.ts`, ajanda `x.test.ts`). `server/` ve `install/` dosyalarının testleri `scripts/` içindedir (`*.test.mjs`): bunlar derlenmeden, Node'un kendi test aracıyla koşar.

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
| uzun süren bir okuma | `limiter.ts`, `HEAVY_OPS`: sırayla koşar |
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
3. Alanı olan her pencere kendi bileşenidir; alanlar bileşen açılırken özelliklerinden başlar, sıfırlayan `$effect` yazılmaz. Yalnızca soran pencereler sayfanın `…Dialogs.svelte` dosyasında bir arada durur. İş başlatan pencere işi `onjob` ile verir.
4. Yeni veri gelene kadar eskisi yerinde kalır; pencere, sekme ve grafik yüklenirken boşalmaz, boyu değişmez.
5. Silen, durduran ya da yeniden başlatan her düğme onay penceresi açar. Pencere neyin kaybolacağını, neyin duracağını ve neyin kalacağını söyler.
6. Sayfa 390 piksel genişlikte yana kaymaz; `e2e/sweep.e2e.ts` bunu bütün sayfalarda ölçer.
7. Yönetici işlemi denetim günlüğüne yazılır (`audit`).
8. Yeni sayfa ya da pencere `scripts/screenshots/shoot.mjs` içindeki `SHOTS` listesine satırını alır.

## Sıralar ve kilitler

Son sürümlerdeki hataların çoğu, aynı şey üzerinde aynı anda yapılan iki işten çıktı. Bu yüzden her şeyin tek bir koruması vardır. O şeye dokunan yeni iş aynı korumadan geçer; aynı şey için ikinci bir koruma yazılmaz.

| Ne | Koruma | İkinci iş | Kendi içinden çağrılırsa |
| --- | --- | --- | --- |
| Derleme, yedek, geri yükleme, büyük dosya işleri | ağır iş yerleri (`platform/jobs.ts`), aynı anda iki iş | bekler | ilk işin parçasıdır |
| Yedek alma ve yedekten geri yükleme | `besideNoBackup` (`backup/backup-gate.ts`) | bekler | ilk işin parçasıdır |
| Yedek deposu | `inTurn` (`backup/backup-runs.ts`) | bekler | **çağrılmaz**, kendini bekler |
| Posta sunucusunu tek başına isteyen iş | `holdMail` (`mail/turn.ts`) | reddedilir | ilk işin parçasıdır |
| Posta sunucusunda değişiklik | `inMailTurn` (`mail/turn.ts`) | bekler | **çağrılmaz**, kendini bekler |
| Uygulamanın süreçleri ve ziyaretçilerinin gittiği yer | `inAppTurn`, `appTurnLater`, `changeProcess` (`apps/app-turn.ts`) | bekler | ilk işin parçasıdır |
| Git deposunun kopyası | `mirrorTurns` (`git/git-access.ts`) | bekler | ilk işin parçasıdır |
| Veritabanı | `withDatabase`, `databaseJob`, `shareDatabase` (`databases/holds.ts`) | reddedilir; yedek bekler | ilk işin parçasıdır |
| Sitenin kuralları | `ruleTurns` (`sites/site-rules-actions.ts`) | bekler | **çağrılmaz** |
| Güvenilen vekil sunucular | `proxyTurn` (`sites/site-front-actions.ts`) | bekler | **çağrılmaz** |
| Caddy ayarları | `optionsTurn` (`sites/site-front-actions.ts`) | bekler | **çağrılmaz** |
| Panelin adresi | `addressTurn` (`panel/panel-domain.ts`) | bekler | **çağrılmaz** |
| Caddy'nin dosyaları ve yapılandırması | `caddyTurn` (`caddy/load.ts`) | bekler | **çağrılmaz** |
| Sertifika isteme | `certTurn` (`sites/certs.ts`) | bekler | **çağrılmaz** |
| Güvenlik duvarı ve VPN | `firewallTurn` (`security/security.ts`) | bekler | **çağrılmaz** |
| Kapsayıcı kayıt hesapları | `accountsTurn` (`docker/registry-accounts.ts`) | bekler | **çağrılmaz** |
| Görev kayıtlarını okuma | `collectTurn` (`host/task-runs.ts`) | bekler | **çağrılmaz** |

**Sıra.** Birden fazlasını isteyen iş, korumaları tablonun üstünden altına doğru alır; tersi yapılmaz. Aynı ikisini ters sırayla alan iki iş birbirini sonsuza kadar bekler. Bir sıranın içinden başlatılıp beklenmeyen iş o sıraya sahip değildir, kendi sırasını alır.

Ajan, aynı kaynak üzerinde ikinci işlemi kendisi de reddeder (`agent/src/resource-lock.ts`). Bu son savunmadır: o reddi gören iş, panelin korumasından geçmemiş demektir.

`src/lib/server/platform/turns.spec.ts`, bu tabloda olmayan bir koruma yazılınca hata verir ve sırayı gerçek korumalarla dener. `app-turn.spec.ts`, bir uygulamanın sürecini `changeProcess` dışında başlatan ya da durduran kodda hata verir.

## Testler

`npm run test:affected`, değişen dosyalardan içe aktarma zinciri boyunca hangi sayfaların etkilendiğini bulur ve yalnızca o sayfaları açan uçtan uca testleri, taramayı da yalnızca o sayfalar için koşar; birim testlerinden de değişen dosyalara bağlı olanları. Bir sürümden bu yana olanlar için: `node scripts/affected-tests.mjs --base v1.34.0 --run`. Ortak parçalar (kök düzen, `hooks.server.ts`, test altyapısı, yapı ayarları, arayüz takımı) değişince bütün testler koşar.

Her gönderimde GitHub Actions bütün testleri aynı anda çalışan işlere bölerek koşar: tarayıcı testleri 6 parçada; kurulum, güncelleme, geri alma ve yedekten dönüş ayrı makinelerde. Yaklaşık on dakika sürer ve yayın onları geçmeden çıkmaz. Yük denemesi, 1 GB bellek denemesi ve öbür dağıtımlar uzun sürer: `nightly.yml` ve `os-matrix.yml` içindedir, yayını bekletmez.

Telefon görünümünde yerleşim dosyaları, bildirimler ve VPN bütünüyle, öbür testlerden `@phone` etiketliler koşar.

## Bir değişiklik ne zaman biter

- `npm run check`, `npm run lint` ve `npm run test:unit` geçer, etkilenen sayfaların uçtan uca testleri de.
- Bulunan her hatanın, düzeltme olmadan düşen bir testi vardır.
- Görünüş değiştiyse sayfaya 390 ve 1440 piksel genişlikte, koyu temada bakılır.
- `CHANGELOG.md` ve ilgili belge aynı commit içinde güncellenir. Kalıcı bir karar `project_state.md` karar kaydına, her karar kendi satırında yazılır.
- Yeni tablo `backup-coverage.ts` dosyasına, yeni kurulan paket **Bağımlılıklar** listesine, yeni gece işi `maintenance.spec.ts` dosyasına eklenir; testler eksik olanı söyler.
- Geçişler yalnızca ileri gider: `npx drizzle-kit generate --name <ad>`. Panel onları açılışta uygular; yarıda kesilen geçiş veritabanını olduğu gibi bırakır.

## Sürüm çıkarma

1. Sürüm numarasını `package.json` ve `package-lock.json` içinde yükseltin, `CHANGELOG.md` dosyasına aynı sürümün başlığını ekleyin. `### Güvenlik` bölümü varsa "Güncelleyin." demelidir.
2. `main` dalına gönderin ve `ci.yml` ile `webkit.yml` bitene kadar bekleyin.
3. `scripts/release.sh --publish` etiketi gönderir. Paketi GitHub derler, yalnızca oradaki anahtarla imzalar ve yayınlar; testleri geçmemiş commit yayınlanmaz. İmza için [surum-imzasi.md](surum-imzasi.md).

## Bağımlılıklar

`pins.yml` her gün sabitlenen Node, restic ve rclone sürümlerine ve bilinen açıklara, `outdated.yml` her hafta aralığımızın ulaşamadığı yeni ana sürümlere bakar. Düşen çalışma hatırlatmadır, yayını durdurmaz. Bilerek tutulanlar:

| Paket | Neden | Ne zaman kalkar |
| --- | --- | --- |
| `test-twin` | Tarayıcı testlerinin ortak yardımcısı iki dosyada ayrı ayrı yazılmaz; `e2e/fixtures.ts` içindedir. |
| `yaml` | Compose dosyasını Docker'dan önce bu paket okur ve güvenlik kararı ona göre verilir; okuma biçimini değiştiren bir sürüm fark edilmeden girmemelidir. | Kalkmaz; yükseltirken `compose-raw.spec.ts` ve `compose-risk.spec.ts` koşulur. |
| `typescript` | typescript-eslint 6.0'dan yenisini kabul etmiyor. | typescript-eslint yeni ana sürümü desteklediğinde. |
| `pm2 > semver` | pm2'nin istediği eski sürümde bilinen bir açık var. | pm2 kendisi düzeltilmiş sürümü istediğinde. |
| `@esbuild-kit/core-utils > esbuild` | drizzle-kit'in yükleyicisi, açığı bilinen eski bir esbuild getiriyor. | drizzle-kit bu yükleyiciyi bıraktığında. |

## Lint kuralları

`npm run lint` içindeki `scripts/dup-check.mjs` bu kuralları denetler. Gereken bir istisna, satırın üstüne nedeniyle birlikte `dup-check: allow <kural>` yazılarak verilir.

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
| `field-row` | Alanın yanındaki düğme, alanın kendi satırındadır. |
| `glossary` | Metinlerde sözlükteki terimler kullanılır. |
| `header-actions` | Kart başlığındaki düğmeler hep aynı türde ve sıradadır. |
| `hint-misuse` | Soru işareti yalnızca ek bilgi içindir; gerekli bilgi görünür yazılır. |
| `import-cycle` | Modüller birbirini halka hâlinde yüklemez. |
| `label-dash` | Etiket tire ya da eksi simgesiyle başlamaz. |
| `label-wrapper` | Alan etiketi elle yazılmaz. |
| `lonely-form` | Tek anahtarlı ayar form değil, değişince uygulanan anahtardır. |
| `long-file` | 500 satırı aşan kaynak dosyanın `scripts/long-files.mjs` içinde gerekçesi vardır; konusu birden çoksa bölünür. |
| `loose-rename` | Yarım yazılmış dosya kalmaması için dosya tek yardımcıyla yerine konur. |
| `lost-doc` | Üst üste iki açıklama yorumu olmaz; yorum anlattığı şeyin üstünde durur. |
| `multi-primary` | Bir formda ve sayfa başlığında tek ana düğme olur. |
| `notice-literal` | Bildirim metni de çevrilen bir metindir. |
| `one-way-open` | Pencerenin açık olup olmadığı iki yönlü bağlanır; yoksa kapanan pencere bir daha açılmaz. |
| `op-table` | Ajanın işlem tablosu tarayıcıya gönderilmez. |
| `os-specific` | Tek dağıtıma özgü ad yalnızca `agent/src/os` içindedir. |
| `own-lookup` | Ad çözümleme tek yerden, süre sınırıyla yapılır. |
| `page-tabs` | Üç ya da daha çok konulu sayfa sekmelere ayrılır. |
| `palette-tone` | Renk tonu yerine tema değişkeni kullanılır. |
| `partial-agent` | Ajanın işlemlerini çalıştıran gerçek test hepsini yükler; dosya bölününce işlem kaybolmaz. |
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
| `search-address` | Listede arama adreste tutulur; bağlantı paylaşılabilir. |
| `signed-in` | Oturumdaki kullanıcı `signedIn()` ile alınır. |
| `small-control` | Dokunulan öğe 36 pikselden kısa olmaz. |
| `solid-danger` | Kırmızı zemindeki yazı koyu temada okunur. |
| `strict-input` | İstekle gelen her şey `.strict()` şemadan geçer. |
| `tab-cards` | Bir sekmede en çok altı kart olur. |
| `text-white` | Vurgu renginin üstündeki yazı tema değişkeniyle yazılır. |
| `tiny-text` | Yazı 12 pikselden küçük olmaz. |
| `ui-literal` | Bileşende çevrilmemiş metin bulunmaz. |
| `undeclared-package` | Kullanılan paket `package.json` içinde yazılıdır. |
| `unnamed-field` | Her alanın görünen bir etiketi vardır. |
| `unused` | Kullanılmayan işlev, bileşen ve metin silinir. |
