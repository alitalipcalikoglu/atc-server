# Sürüm imzası

Her ATC Server sürüm paketi (`atc-server-<sürüm>.tar.gz`) yanında iki dosyayla yayınlanır:

- `.sha256`: paketin özeti.
- `.sig`: yayıncı imzası (OpenSSH `ssh-keygen -Y sign`).

Kurulum betiği (`install.sh`) ve panelin kendi güncellemesi ikisini de doğrular. Biri eksikse ya da tutmazsa paket kurulmaz. 1.29.0 ve öncesi imzasızdır; bu sürümler `install.sh --release` ile kurulamaz.

## Paketi kim imzalar

Paketi GitHub Actions oluşturur ve imzalar (`.github/workflows/release.yml`). Bir `v*` etiketi gönderildiğinde iş akışı sırayla şunları yapar:

1. Etiketin, `main` dalındaki bir commit'e ait olduğunu denetler.
2. O commit'in CI çalışmasının tüm adımlarıyla başarıyla bittiğini bekler. iPhone tarayıcı motoruyla (WebKit) koşan telefon testleri için de aynısını yapar. İkisinden birinden geçmemiş commit imzalanmaz (`scripts/ci-passed.sh`).
3. Sürüm numarasını ve CHANGELOG bölümünü denetler.
4. Paketi oluşturur, SHA-256 özetini yazar ve etkin anahtarla imzalar.
5. İmzayı depodaki açık anahtar listesiyle doğrular ve sürümü yayınlar.

Etkin anahtarın özel yarısı deponun `release` adlı GitHub ortamının (environment) gizli değerinde durur. Bu ortama yalnızca `v*` sürüm etiketleri girebilir; başka bir dalda çalışan bir iş akışı anahtarı okuyamaz.

Ortam ayrıca **onay** ister: iş akışı, deponun sahibi onaylamadan başlamaz ve anahtarı göremez. Yukarıdaki denetimler etiketlenen commit'in kendi dosyalarında durur; yazma yetkisini ele geçiren biri onları çıkarabilirdi. `scripts/release.sh --publish` onayı, kendi gönderdiği etiket için ve testlerin geçtiğini okuduktan sonra verir. Bu, yalnız depoya yazabilen çalınmış bir anahtara karşı korur; GitHub hesabının tamamını ele geçiren birine karşı korumaz.

Bu ayarlar GitHub'dadır, depoda değil. `scripts/release.sh` her etiketten önce `node scripts/release-guards.mjs` ile gerçek ayarları GitHub'dan okur ve şunlardan biri bozuksa sürüm çıkarmaz:

- onay isteniyor ve yöneticiler onayı atlayamıyor;
- ortama yalnız `v*` etiketleri giriyor, imza anahtarı yalnız o ortamda duruyor;
- sürüm etiketleri taşınamıyor ve silinemiyor, bu kuraldan kimse muaf değil;
- iş akışlarının anahtarı varsayılan olarak yalnız okuyabiliyor.

**Bilinen sınır:** etiketi gönderen, onu kendisi de onaylayabilir. GitHub'ın "Prevent self-review" ayarı bunu kapatır, ama onaylayacak ikinci bir hesap ister; tek hesapla hiçbir sürüm çıkarılamazdı. Betik bu sınırı her sürümde yazar. İkinci bir kişi ya da hesap eklenince ayarı açın.

Yedek anahtarın özel yarısı GitHub'da **durmaz**. Yayıncının kendi sakladığı bir dosyadadır (çevrimdışı bir disk ya da parola kasası). Böylece GitHub hesabını ele geçiren biri, anahtar değişiminden sonra kullanılacak anahtarı da ele geçirmiş olmaz.

## Hatalı bir sürümü geri çekme

Sağlık denetimini geçen ama zarar veren bir sürüm çıktıysa, sunuculara önerilmesini durdurmak için sürüm GitHub'da ön sürüm olarak işaretlenir:

```
gh release edit v1.2.3 --prerelease
gh release edit v1.2.2 --latest
```

- Paneller ön sürümleri önermez (ayarlarda açılmadıysa). Bir sonraki denetimde önceki sağlam sürümü en yeni olarak görürler.
- Kurulum komutu da GitHub'ın "latest" sürümünü indirdiği için yeni kurulumlar sağlam sürümle yapılır.
- O sürüme geçmiş sunucular kendiliğinden geri dönmez: düzeltme, daha yüksek numaralı yeni bir sürümle yayınlanır.
- Sürüm silinmez ve etiketi taşınmaz; imzalı paket olduğu gibi durur.

## Anahtar listesi

`install/release-signing.pub` dosyası her sürümle birlikte gelir ve iki anahtar listeler:

```
# active: RELEASE_SIGNING_KEY
atc-server-release namespaces="atc-server-release" ssh-ed25519 …
# next: RELEASE_SIGNING_KEY_NEXT
atc-server-release namespaces="atc-server-release" ssh-ed25519 …
```

- **active:** sürümleri imzalayan anahtar. Yorum satırı, özel yarısını tutan gizli değerin adını verir.
- **next:** yedek anahtar. Sunucular ona şimdiden güvenir ama henüz onunla imza atılmaz. Yorum satırındaki ad, anahtar etkin olduğunda yazılacağı gizli değerin adıdır.

Bir kurulum, kendi sürümünün listesindeki her anahtara güvenir. İlk kurulumda `install.sh` içindeki kopya kullanılır; bir test bu kopyanın dosyayla aynı kalmasını sağlar.

## Anahtar değişimi

Etkin anahtar kaybolduysa, ele geçirildiyse ya da süresi dolduysa:

```
node scripts/release-key.mjs --rotate --next-key <yedek anahtarın dosyası> --key-file <yeni yedeğin dosyası>
```

Bu komut:

- verdiğiniz dosyanın listedeki yedek anahtar olduğunu denetler, özel yarısını `release` ortamına yazar ve onu etkin yapar;
- yeni bir yedek anahtar oluşturup `--key-file` ile verdiğiniz yeni dosyaya yazar (yalnız sizin okuyabileceğiniz izinle, deponun dışına);
- emekliye ayrılan anahtarı listeden çıkarır ve sürüm yayınlandıktan sonra gizli değerini silecek komutu yazar;
- `install/release-signing.pub`, `install.sh`, `README.md` ve `docs/KURULUM.md` dosyalarını günceller.

Yedek anahtarın dosyası kaybolduysa ya da başkasının eline geçtiyse `--replace-next --key-file <yeni dosya>` etkin anahtara dokunmadan yeni bir yedek oluşturur.

Komut, yayınlanmış son sürümün anahtar listesine bakar: etkin olacak yedek anahtar o listede yoksa hiçbir şeyi değiştirmeden durur. Yani bir değişim yayınlanmadan ikincisi yapılamaz; yapılsaydı hiçbir sunucunun tanımadığı bir anahtar etkin olurdu. Sürüm yayınlanırken de imzalar bir önceki sürümün listesiyle ayrıca doğrulanır.

Değişiklik sıradan bir sürümle yayınlanır. Bu sürüm yeni etkin anahtarla, yani sunucuların zaten güvendiği eski yedek anahtarla imzalanır. Böylece:

- Bir önceki sürümdeki her sunucu bu sürümü sorunsuz kurar.
- Kurduktan sonra yalnızca yeni listeye güvenir; emekliye ayrılan anahtarla imzalanmış bir paketi artık kabul etmez.

Sunucular sürümden sürüme güncellendikçe anahtar zinciri hiç kopmaz.

Önemli noktalar:

- **Ele geçirilen anahtar:** Saldırgan, sunucular anahtar değişiminin yayınlandığı sürüme geçene kadar o anahtarla imza atabilir. Bu yüzden değişim hemen bir sürümle yayınlanmalıdır.
- **İki anahtarın birden kaybı:** Sunucular yeni anahtarlara kendiliğinden geçemez. Yeni `install.sh` elle çalıştırılmalıdır; bu betik yeni listeyi içinde taşır.
- **Çok eski sunucu:** Arada iki ya da daha fazla anahtar değişimi kaçırmış bir sunucu, en son sürümün imza anahtarına henüz güvenmez. Panelden güncelleme bunu kendiliğinden çözer (aşağıya bakın).

## Kaçırılmış anahtar değişimleri

Paneldeki **Güncellemeyi başlat** düğmesi en son sürümü kurmak ister. Sunucu o sürümün imza anahtarına güvenmiyorsa güncelleme durmaz, arada kalan sürümlerden geçer:

1. Depodaki sürüm listesinin tamamını okur (özel depoda panelde kayıtlı jetonla). 1.43.1 ve öncesi yalnızca son yüz sürümü okur; oradan en yeni `install.sh` ile elle geçilir.
2. Sunucunun sürümüyle hedef arasındaki sürümlerden, sunucunun güvendiği bir anahtarla imzalanmış en yenisini seçer. Taslaklar, ön sürümler (ayarlarda açılmadıysa) ve `.sha256` ya da `.sig` dosyası eksik sürümler seçilmez.
3. Bu ara sürümü sıradan bir güncelleme gibi kurar: SHA-256 ve imza denetimi, ön deneme, geçiş, sağlık denetimi, gerekirse geri dönüş.
4. Kurulan ara sürüm, bir sonraki anahtarı listesinde taşır. Güncelleme aynı denetimle sıradaki adıma geçer ve hedefe varana kadar sürer.

Her adım tam bir güncellemedir ve kendi başına doğrulanır. Güncelleme günlüğü hangi adımda olunduğunu gösterir (`1. adım: 1.3.0 -> 1.4.0`).

Bir adım başarısız olursa sunucu, o adımdan önceki çalışan sürümde kalır. **Güncellemeyi başlat** düğmesine yeniden basmak yürüyüşü o sürümden sürdürür; tamamlanmış adımlar tekrarlanmaz. Elektrik kesintisinden sonra da aynısı geçerlidir.

Arada güvenilen bir anahtarla imzalanmış hiçbir sürüm yoksa (örneğin iki anahtar birden kaybolduysa) hiçbir şey kurulmaz. Bu durumda yeni `install.sh` elle çalıştırılır.

Bu özellik, onu getiren sürümden itibaren çalışır. Daha eski bir sunucu bu sürüme kadar her anahtar değişiminden sonraki ilk sürüme tek tek güncellenir.

İlk kurulumda iki anahtarı birden oluşturmak için `--init`, yalnızca etkin anahtar varken yedek eklemek için `--add-next` kullanılır; ikisi de `--key-file` ister.

## Yayından önce ve sonra çalışan testler

- **Yayından önce, engelleyici:** Tüm CI (birim ve tarayıcı testleri, kurulum, güncelleme, geri dönüş, gerçek yedek ve geri yükleme). Biri kırmızıysa sürüm imzalanmaz. Yayını yapan sunucuda ayrıca kurulum ve boşta kaynak ölçümü yapılır.
- **Uzun testler, şu anda kapalı:** 2026-12-24'ten beri çalıştırılmıyor; yeniden açılana kadar bir sürüm bunlardan geçmiş sayılmaz. Açık olduklarında yayından sonra çalışır ve yayını durdurmazlar: beş işletim sisteminde iki mimaride kurulum, 1 GB bellekle bir saat yük, arm64 üzerinde gerçek yedek ve geri yükleme testleri, kısa yük testi ve 1 GB bellekle on dakika yük. Yaklaşık bir buçuk saat sürer; bir güvenlik düzeltmesi bunun için bekletilmez. Yük testi ile on dakikalık bellek testi ayrıca her gece çalışacak biçimde yazılmıştır.
- Sürüm notlarının sonundaki "Uzun testler" satırı, bu testler açıkken sonucu gösterir: önce "sürüyor", sonra "geçti" ya da "başarısız". Yalnızca not değişir, sürümün dosyaları değişmez.
- Uzun test başarısızsa nedeni bulunur ve sonraki sürümde düzeltilir ya da testin yanıldığı gösterilir. Sunucuyu durduran veya veri kaybettiren bir hata çıkarsa sürüm yukarıdaki yolla geri çekilir.
