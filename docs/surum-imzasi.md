# Sürüm imzası

Her ATC Server sürüm paketi (`atc-server-<sürüm>.tar.gz`) yanında iki dosyayla yayınlanır:

- `.sha256`: paketin özeti.
- `.sig`: yayıncı imzası (OpenSSH `ssh-keygen -Y sign`).

Kurulum betiği (`install.sh`) ve panelin kendi güncellemesi ikisini de doğrular. Biri eksikse ya da tutmazsa paket kurulmaz. 1.29.0 ve öncesi imzasızdır; bu sürümler `install.sh --release` ile kurulamaz.

## Paketi kim imzalar

Paketi GitHub Actions oluşturur ve imzalar (`.github/workflows/release.yml`). Bir `v*` etiketi gönderildiğinde iş akışı sırayla şunları yapar:

1. Etiketin, `main` dalındaki bir commit'e ait olduğunu denetler.
2. O commit'in CI çalışmasının tüm adımlarıyla başarıyla bittiğini bekler. CI'dan geçmemiş commit imzalanmaz (`scripts/ci-passed.sh`).
3. Sürüm numarasını ve CHANGELOG bölümünü denetler.
4. Paketi oluşturur, SHA-256 özetini yazar ve etkin anahtarla imzalar.
5. İmzayı depodaki açık anahtar listesiyle doğrular ve sürümü yayınlar.

Özel anahtarlar yalnızca deponun GitHub Actions gizli değerlerinde durur. Hiçbir dosyaya ya da bilgisayara yazılmaz.

## Anahtar listesi

`install/release-signing.pub` dosyası her sürümle birlikte gelir ve iki anahtar listeler:

```
# active: RELEASE_SIGNING_KEY
atc-server-release namespaces="atc-server-release" ssh-ed25519 …
# next: RELEASE_SIGNING_KEY_NEXT
atc-server-release namespaces="atc-server-release" ssh-ed25519 …
```

- **active:** sürümleri imzalayan anahtar. Yorum satırı, özel yarısını tutan gizli değerin adını verir.
- **next:** yedek anahtar. Sunucular ona şimdiden güvenir ama henüz onunla imza atılmaz.

Bir kurulum, kendi sürümünün listesindeki her anahtara güvenir. İlk kurulumda `install.sh` içindeki kopya kullanılır; bir test bu kopyanın dosyayla aynı kalmasını sağlar.

## Anahtar değişimi

Etkin anahtar kaybolduysa, ele geçirildiyse ya da süresi dolduysa:

```
GH_TOKEN=… node scripts/release-key.mjs --rotate
```

Bu komut:

- yedek anahtarı etkin yapar;
- yeni bir yedek anahtar oluşturur ve özel yarısını, emekliye ayrılan anahtarın gizli değerinin üzerine yazar;
- emekliye ayrılan anahtarı listeden çıkarır;
- `install/release-signing.pub` ile `install.sh`'i günceller.

Değişiklik sıradan bir sürümle yayınlanır. Bu sürüm yeni etkin anahtarla, yani sunucuların zaten güvendiği eski yedek anahtarla imzalanır. Böylece:

- Bir önceki sürümdeki her sunucu bu sürümü sorunsuz kurar.
- Kurduktan sonra yalnızca yeni listeye güvenir; emekliye ayrılan anahtarla imzalanmış bir paketi artık kabul etmez.

Sunucular sürümden sürüme güncellendikçe anahtar zinciri hiç kopmaz.

Önemli noktalar:

- **Ele geçirilen anahtar:** Saldırgan, sunucular anahtar değişiminin yayınlandığı sürüme geçene kadar o anahtarla imza atabilir. Bu yüzden değişim hemen bir sürümle yayınlanmalıdır.
- **İki anahtarın birden kaybı:** Sunucular yeni anahtarlara kendiliğinden geçemez. Yeni `install.sh` elle çalıştırılmalıdır; bu betik yeni listeyi içinde taşır.
- **Çok eski sunucu:** Arada iki ya da daha fazla anahtar değişimi kaçırmış bir sunucu, en son sürüme doğrudan geçemez. Önce kaçırdığı her değişimden sonraki ilk sürüme güncellenir.

İlk kurulumda iki anahtarı birden oluşturmak için `--init`, yalnızca etkin anahtar varken yedek eklemek için `--add-next` kullanılır.
