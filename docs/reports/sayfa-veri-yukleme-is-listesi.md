# Sayfa veri yükleme raporu: iş listesi

**Durum (2026-12-16):** Liste yedi fazda uygulandı (commit'ler `6127dfa`, `f29a845`, `42b39e0`, `387d364`, `aca7274`, `075ccbf`, `b4bd481`). Ortak altyapı: `src/lib/server/platform/cache.ts` (kapsamlı bellek önbelleği) + `POST /api/refresh`; her `RefreshButton` önce kendi kapsamının önbelleklerini ezer, sonra veriyi yeniden çeker. Tamamlanmayan tek madde **Z3**: tarayıcı sekmesi kendi aboneliğini tanımak için uç nokta adresine ihtiyaç duyar; bu adres sayfa verisine konmaz (gizli belirteç taşır), bu yüzden `/api/push` çağrısı kalır. **O7** kısa yoldan yapıldı: dizin listesi 10 sn önbellekte, panelin her yazma işlemi (dosya eylemleri, yükleme, düzenleyici, dağıtımlar) ve "Yenile" düşürür. **Z2**'de iki zamanlayıcı korundu (ayrılma geç düşer), yalnızca kapsam daraltıldı.

Tarih: 2026-12-16. Kaynak: `sayfa-veri-yukleme-raporu.md`. Her iş tek başına bir commit olacak büyüklükte; "etki" kullanıcının gördüğü farkı, "ölçek" dokunulan dosyaları özetler.

Önceliklendirme ölçütü: sayfa açılışını saniyeler mertebesinde bekleten ya da **yanlış/bayat veri gösteren** işler güçlü; gereksiz ama ucuz çağrılar ve agent'taki sıralı döngüler orta; tasarruf küçük olan temizlikler zayıf.

## Güçlü (önce bunlar)

| # | İş | Neden kritik | Nasıl | Ölçek |
|---|---|---|---|---|
| G1 | Yedekler › Genel bakış: `restic.stats` için önbellek + iş kancasıyla geçersiz kılma | Her açılış ve her "Yenile" depoyu iki kez tarar (600 sn zaman aşımı); büyük depoda sayfa dakikalarca açılmaz | `backups.ts` içinde `{at, value}` önbelleği; `backupHooks.finished` ile sıfırla; kartta "N dk önce" | `backups.ts`, `backup-view.ts`, `OverviewTab.svelte`, 1 mesaj |
| G2 | Yedekler › Anlık görüntüler: listeyi önbelleğe al, süzgeci istemcide uygula | Her süzgeç tıklaması `restic snapshots`ı yeniden çalıştırır (300 sn) | `all` listesi tek çağrı; `FilterTabs` URL'yi değiştirmeye devam etsin ama loader aynı listeyi önbellekten versin; iş bitince sıfırla | `backup-view.ts`, `backups.ts` |
| G3 | Ana sayfa: güvenlik bulgularını 5 dk'lık kural döngüsünde hesapla, sayfa bellekten okusun | Her açılışta 3 agent çağrısı, fail2ban hapis başına sıralı komut; ana sayfa panelin en çok açılan sayfası | `rules.disks-services` içinde `findingsNow()` sonucu belleğe; `+page.server.ts` bellekten; `securityFindings` null ise kuralı tetikle | `rules.ts`, `security-view.ts`, `+page.server.ts` |
| G4 | Ana sayfa: üç sıralı `await`i `Promise.all` yap, kök disk için tüm diskleri çekme | Yükleme süresi toplam yerine en yavaş çağrı kadar olur | `system.disks` yerine `latestStats`e kök disk alanı ekle ya da `fs.statfs('/')`; `updatesSummary`, `selfUsage`, bulgular paralel | `+page.server.ts`, `metrics.ts` |
| G5 | Yedekler "Son yedekleme" kartı `lastRun('files')` ile | 30'luk pencere dolunca kart "hiç" der, ana sayfa ile çelişir (**yanlış veri**) | `backup-view.ts`'e `lastFiles` alanı; `OverviewTab` `data.runs.find` yerine onu kullanır | `backup-view.ts`, `OverviewTab.svelte` |
| G6 | Panel güncelleme ve bağımlılık durumunu `settings` tablosuna yaz | Yeniden başlatmadan sonra ana sayfa ve Ayarlar › Güncellemeler günlük 04:23 kontrolüne kadar "güncelleme yok" gösterir (**bayat veri**) | `peekUpdate()` sonucunu `setSetting('panel_update_state')` ile sakla, açılışta oku; `deps.status` için aynı | `updates.ts`, `update-view.ts`, `deps.ts` |
| G7 | Uygulama detayı › Dağıtım/Sürümler: `listDeploys` log'suz seçim + `lastCommit` tek sorgu | 10 000 satır log'larıyla okunup yalnızca bir alan kullanılıyor; büyük uygulamada sekme açılışı saniyeler sürer, bellek şişer | Drizzle `select({ … })` log hariç; `lastCommit` için `WHERE status='ok' AND commit IS NOT NULL LIMIT 1`; log'u `GET /api/apps/:id/deploys/:n/log` ile | `apps.ts`, `apps/[id]/+page.server.ts`, `ReleasesTab`, yeni API |
| G8 | Servisler › Güncellemeler sekmesi önbelleği kullansın | `apt list --upgradable` her açılışta 120 sn'ye kadar; ana sayfada aynı veri 10 dk önbellekte | `listUpdates(false)` önbellekten; "Yenile" `refresh:true` | `services/+page.server.ts`, `system.ts` |
| G9 | Docker: hacim `inUse` ve ağ adları için inspect döngülerini kaldır | Hacimler/Ayarlar sekmesi kapsayıcı başına sıralı inspect; kapsayıcılar sekmesi yalnızca ad listesi için ağ inspect döngüsü | `GET /containers/json?all=1` cevabındaki `Mounts` ile `inUse`; ağ adları `GET /networks` listesinden; kalan inspect'ler `Promise.all` | `agent/src/ops/docker.ts`, `docker-view.ts` |

## Orta

| # | İş | Neden | Nasıl | Ölçek |
|---|---|---|---|---|
| O1 | Güvenlik › Kullanıcılar: `ssh.keys.list` tek sefer, kullanıcılar arası paralel | Kullanıcı başına 3 agent çağrısı, biri tekrar; 10 kullanıcıda ~30 çağrı sıralı | `listShellUsers` anahtar listesini döndürsün, `usersView` yeniden çağırmasın; `Promise.all` | `security.ts`, `security-view.ts` |
| O2 | fail2ban hapislerini agent'ta paralel sorgula | Hapis başına 15 sn sınırı, 30 sn panel sınırı altında; 3+ hapiste zaman aşımı riski | `Promise.all(jails.map(status))` | `agent/src/ops/security.ts` |
| O3 | Ayarlar › Bakım: `logs.usage` ve `fs.du`yu paralel çalıştır; `du`da dosya sayımını isteğe bağlı yap | Sıralı iki uzun çağrı; `find` sonucu kullanılmıyor | `Promise.all`; `fs.du` paramına `countFiles?: boolean` | `settings/+page.server.ts`, `agent/src/ops/fs.ts`, `ops.ts` |
| O4 | Uygulama detayı › Sürümler: `fs.du` zaman aşımı ve paralellik | 15 sn varsayılan sınır büyük `node_modules`'ta boyutu `null` bırakır (**eksik veri**) | `timeoutMs: 120_000`; O3'teki `countFiles:false` | `release-dirs.ts` |
| O5 | Uygulamalar listesi: `pm2.list`/`runtime.list` sekmeye göre ve paralel; hesap sayıları tek sorgu | Hesaplar ve sürümler sekmeleri gereksiz pm2 çağrısı yapıyor; hesap başına tablo taraması | Sekme dallanması; `appsUsingAccount` yerine tek `listApps` + `Map` | `apps/+page.server.ts` |
| O6 | Servisler › İşlemler: sıralama kriterini agent'a taşı | pid/kullanıcı/komut sıralaması yalnızca ilk 100'ü yeniden sıralıyor (**eksik veri**) | `system.processes {sort}` → `ps --sort` | `agent/src/ops/services.ts`, `ops.ts`, `processes.ts` |
| O7 | Dosyalar: sayfalama ve sıralamayı tek listeden istemcide yap ya da agent'a taşı | Her sayfa/sıralama değişiminde tam dizin stat edilir | Kısa yol: `fs.list` sonucunu sayfa verisinde tut, `FileManager` istemcide sırala/sayfala; uzun yol: agent'ta `offset/limit` | `files-view.ts`, `FileManager.svelte` |
| O8 | Yedekler: `restic.status` yalnızca kullanan sekmelerde; `listDatabases` yerine `{id,name}` seçimi; çalıştırma listesinden `log` çıkar | Plan sekmesinde boş agent çağrısı; 30 satır log istemciye gidiyor | Sekme koşulu; `select({id,name})`; log için `GET /api/backups/runs/:id/log` | `backup-view.ts`, `backups.ts`, `RunLogDialog` |
| O9 | Docker › Yığınlar: compose metnini düzenleme açılınca çek | Her yığın için `fs.read` ve tüm metin sayfaya gömülü | `GET /api/docker/stacks/:id/compose`; liste yalnızca özet | `docker-view.ts`, `StacksTab`, yeni API |
| O10 | Docker kapsayıcı detayı: `listContainers` yerine yalnızca `inspect`; ağ listesi düzenleme penceresi açılınca | Her sekmede tam liste + ağ döngüsü | `docker/[id]/+page.server.ts`; `GET /api/docker/networks` | `docker/[id]`, yeni API |
| O11 | Sürüm listelerinde 200/50/100 sınırlarını arayüzde söyle | Kullanıcı eksik listeyi tam sanıyor (anlık görüntüler `--latest 200`, dökümler 50) | Tablo altına "ilk N gösteriliyor" satırı; dökümlerde toplam sayı | `SnapshotsTab`, `DumpsTab`, mesajlar |

## Zayıf

| # | İş | Neden | Nasıl | Ölçek |
|---|---|---|---|---|
| Z1 | Ana sayfa `openAlertCount` için `COUNT(*)` | Tüm açık olaylar JS'de sayılıyor; küçük tablo | `select({n: count()}) … where severity != 'info'` | `notification-view.ts` |
| Z2 | Terminal: `invalidateAll()` yerine `invalidate(REFRESH.terminal)`, tek çağrı | Her bağlantıda iki kez kök layout yenileniyor | `terminal/+page.svelte` | 1 dosya |
| Z3 | Bildirimler › Tarayıcı: açılışta `/api/push`u tekrar çekme | Aynı veri sunucu yükünde zaten var | `BrowserTab` ilk karşılaştırmayı `data.push` ile yapsın | 1 dosya |
| Z4 | Bildirimler: açık olayları SQL'de önem derecesine göre süz | JS süzgeci; küçük tablo | `openEvents(severity)` | `events.ts`, `notification-view.ts` |
| Z5 | Siteler: panel sekmesinde site/uygulama listelerini çekme; site detayında `listApps` yalnızca ayarlar | Ucuz DB sorguları | sekme koşulu | 2 dosya |
| Z6 | Ayarlar: oturum listesi yalnızca oturumlar sekmesinde | Ucuz DB sorgusu | sekme koşulu | 1 dosya |
| Z7 | Servisler › Journal: `journal.query` ve `logs.usage` paralel | Küçük kazanç (`--disk-usage` hızlı) | `Promise.all` | 1 dosya |
| Z8 | Uygulama detayı › Loglar: `pm2.list` ikinci çağrısını kaldır | Hafif tekrar | `appLogs`a hazır süreç listesini geçir | `app-runtime.ts` |
| Z9 | `GET /api/git/branches` için 60 sn önbellek | Depo değişince GitHub'a her seferinde gidiliyor; nadir | `accountRepos` ile aynı önbellek kalıbı | `git-accounts.ts` |
| Z10 | Yedekler `restic.stats`: iki komut yerine yalnızca `restore-size` (ham boyut gerekmiyorsa) | G1 ile yarıya iner; G1 yapılırsa etkisi küçülür | `agent/src/ops/restic.ts` | 1 dosya |

## Önerilen sıra

1. G5, G8, Z1 (küçük, yanlış/bayat veriyi düzeltir) tek commit.
2. G1 + G2 + O8 (yedekler sayfası) tek commit; sonrasında Z10'a gerek kalmayabilir.
3. G3 + G4 + G6 (ana sayfa ve güncelleme durumu kalıcılığı).
4. G7 + O4 + O5 (uygulamalar).
5. G9 + O9 + O10 (Docker, agent tarafı).
6. O1 + O2 (güvenlik), O3 (bakım), O6 + O7 (işlemler, dosyalar), O11.
7. Kalan zayıflar toplu bir temizlik commit'i.

Her adımda: ilgili sayfanın E2E'si + `check`/`lint`/vitest, VM'ye kurulum, 390/1440 ekran görüntüsü. Akış (streaming) kararı bu listeye alınmadı; G1–G3 yapıldıktan sonra hâlâ gerekiyorsa ayrı konuşulur.
