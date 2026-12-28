# ATC Server

[English](README.en.md)

[![Son sürüm](https://img.shields.io/github/v/release/alitalipcalikoglu/atc-server?label=s%C3%BCr%C3%BCm)](https://github.com/alitalipcalikoglu/atc-server/releases/latest)
[![Lisans: MIT](https://img.shields.io/badge/lisans-MIT-blue)](LICENSE)

Ubuntu ve Debian sunucular için tarayıcıdan yönetilen kontrol paneli. Tek komutla kurulur; siteler, Node, PHP ve Docker uygulamaları, veritabanları, güvenlik duvarı ve SSH, yedekler, bildirimler ve panelin kendi güncellemeleri web arayüzünden yönetilir. Arayüz Türkçe ve İngilizcedir; telefonda da çalışır.

![Panel ana sayfası](docs/ekran-goruntuleri/panel.webp)

| | |
| --- | --- |
| ![Siteler](docs/ekran-goruntuleri/siteler.webp) | ![Uygulama ayrıntısı](docs/ekran-goruntuleri/uygulama.webp) |
| ![Docker](docs/ekran-goruntuleri/docker.webp) | ![Yedeğin içindekiler](docs/ekran-goruntuleri/yedekler-icindekiler.webp) |

Bütün sayfalar ve pencereler: [ekran görüntüleri](docs/ekran-goruntuleri/README.md).

## Özellikler

| Sayfa | Neler yapılır |
| --- | --- |
| **Sunucu** | Canlı işlemci, bellek, disk ve ağ kullanımı; uzak disk bağlama (SMB, NFS, SFTP, S3, WebDAV); saat, dil, DNS, takas alanı ve otomatik güvenlik yamaları; zamanlanmış görevler (uygulamanın ortamında çalışan komutlar, çalışma geçmişi ve çıktısı, başarısızlıkta bildirim, mevcut crontab satırlarını panele taşıma) |
| **Sunucu › Servisler** | systemd servisleri, süreçler, sistem günlüğü, paket güncellemeleri |
| **Terminal ve Dosyalar** | Her sayfada menüden açılan pencereler: tarayıcıda kabuk; dosya yükleme, düzenleme, kopyalama, taşıma, arşivleme |
| **Öteki sunucular** | Bağladığınız sunucuların kullanımı ve uyarıları tek listede; yanıt vermeyen sunucu için bildirim; yeni sunucuya SSH ile kurulum |
| **Siteler** | Statik site (istenirse kaynağından derlenerek), ters vekil ya da uygulama yayınlama; otomatik HTTPS, sertifika takibi, joker alan adı (`*.alan.com`) için DNS doğrulamalı sertifika, eski sürüme dönme; alan adlarının DNS kayıtlarını görme ve sağlayıcıda bu sunucuya yönlendirme, site silinirken bu kayıtları da silme (Cloudflare); www yönlendirmesi, özel yönlendirmeler, parola koruması, IP izin listesi, bakım sayfası, yanıt başlıkları, tarayıcı önbellek süreleri ve Cloudflare önbelleğini temizleme (istenirse her dağıtımdan sonra); erişim günlüğü, istek sınırı ve web uygulama güvenlik duvarı (OWASP kuralları); yol yönlendirme (`/api` başka bir uygulamaya), kendi sertifikanı yükleme, Cloudflare ve yük dengeleyici arkasında gerçek ziyaretçi adresi |
| **İzleme** | Site, uygulama ya da herhangi bir açık adres için erişilebilirlik kontrolü: aralık (1 dakikadan 24 saate), beklenen durum kodu, aranan metin, kaç başarısızlıkta çökmüş sayılacağı; yanıt süresi grafiği, çalışma oranı, çökünce ve düzelince bildirim |
| **Uygulamalar** | Node ve PHP uygulamaları: GitHub, GitLab ya da Gitea hesabından, Git adresinden ya da arşivden dağıtım; monorepo alt klasörü, alt modüller ve Git LFS; push gelince otomatik dağıtım (GitHub, GitLab, Gitea); npm, pnpm, Yarn ve Bun; uygulama başına Node ya da PHP sürümü (7.4–8.6, Composer ve WordPress kurulumu ile), ortam değişkenleri, canlı günlük; işlemci ve bellek geçmişi, bellek sınırına yaklaşınca uyarı |
| **Docker** | Kapsayıcılar, imajlar, birimler, ağlar ve Compose yığınları; Dockerfile'ı olan bir Git deposundan uygulama (sunucuda derleme, push ile dağıtım, önceki imaja dönme); imaj arama, konsol, günlük; kapsayıcı başına işlemci ve bellek geçmişi |
| **Veritabanları** | PostgreSQL, MySQL, MariaDB, MongoDB, Redis ve Valkey: kurma, bağlantı bilgisi, kayıtları görüp düzenleme ve sorgu çalıştırma, yedek alma ve geri yükleme |
| **Güvenlik** | Güvenlik duvarı, SSH ayarları, Fail2ban, kullanıcılar ve anahtarlar, bulgu listesi |
| **VPN** | WireGuard (Sunucu › VPN): kurulum, cihaz ekleme (QR kodu ve yapılandırma dosyası), bağlantı durumu, son el sıkışma ve trafik; bir siteyi, uygulamayı, paneli, SSH'yi ya da bir portu yalnız seçili cihazlara açma (Caddy, güvenlik duvarı ve Docker portları birlikte kapanır, VPN kapalıyken kimseye açılmaz); VPN içi özel DNS |
| **Yedekler** | Zamanlanmış yedek (restic), birden çok depo; bir siteyi, uygulamayı, veritabanını ya da Docker yığınını yedekten tek tıkla yerine geri yükleme |
| **Bildirimler** | E-posta, Telegram, ntfy, webhook ve tarayıcı bildirimi |
| **Ayarlar** | Hesap, iki adımlı doğrulama, oturumlar, birden çok kullanıcı ve salt okunur rol, bakım, panel güncellemeleri; DNS sağlayıcı (Cloudflare API token'ı); denetim günlüğü (kim, ne zaman, ne yaptı; süzgeç ve CSV) |
| **Uygulama mağazası** | 51 hazır uygulama (WordPress, Ghost, Nextcloud, Immich, Paperless-ngx, Vaultwarden, Keycloak, n8n, Grafana, Metabase, Umami, Gitea, Forgejo, BookStack, Vikunja, Jellyfin ve diğerleri) birkaç soruyla Docker Compose yığını olarak kurulur: parolalar üretilir (bir kez gösterilir), istenirse alan adıyla HTTPS sitesi açılır, veriler Docker yedeğine girer. Şablonun yeni sürümüne önce yedek alarak güncelleme, verili ya da verisiz kaldırma. Panelden kendi şablonlarınızı yazma (canlı önizleme) ya da **kaynaktan ekleme**: Docker Hub bağlantısı, imaj adı, herhangi bir herkese açık Git deposu ya da compose dosyası adresi verilir; panel soruları, web portunu ve birimleri çıkarır, kaynaktaki yeni sürümleri her gece denetler ve farkı gösterip onayınızla alır. Kurulu uygulamaların imajlarındaki yenilikler de her gece denetlenir |
| **REST API** | `/api/v1`: sunucu, siteler, uygulamalar (dağıt, başlat, durdur), kapsayıcılar, yedekler ve işler; bölüm bazında okuma/yazma izinli, süreli ve IP kısıtlı anahtarlar (Ayarlar › API); OpenAPI 3.1 belgesi `/api/v1/openapi.json` |

Uzun işler (yedek, dağıtım, kopyalama) arka planda düşük öncelikle çalışır; siteler ve panel bu sırada yanıt vermeye devam eder.

## Gereksinimler

- [Desteklenen bir işletim sistemi](#desteklenen-işletim-sistemleri) (amd64 / arm64), root erişimi
- En az 1 GB RAM, 10 GB disk
- Dışarıdan erişim için 80 ve 443 portları açık. Bu iki port sunucuda boş olmalıdır: panel, çalışan bir nginx ya da Apache ile yan yana kurulmaz
- İsteğe bağlı: sunucuya yönlendirilmiş bir alan adı (otomatik HTTPS için)

## Desteklenen işletim sistemleri

Listede yalnızca sıfırdan kurulumu denenmiş sürümler vardır; başka bir sistemde kurulum hiçbir şeye dokunmadan durur.

| İşletim sistemi | Denendiği ortam | Son deneme |
| --- | --- | --- |
| Ubuntu 22.04 LTS | Sanal sunucu (arm64) ve temiz sistem (amd64, arm64) | 23.12.2026 |
| Ubuntu 24.04 LTS | Temiz sistem (kapsayıcı), amd64 ve arm64 | 23.12.2026 |
| Ubuntu 26.04 LTS | Temiz sistem (kapsayıcı), amd64 ve arm64 | 23.12.2026 |
| Debian 12 | Temiz sistem (kapsayıcı), amd64 ve arm64 | 23.12.2026 |
| Debian 13 | Temiz sistem (kapsayıcı), amd64 ve arm64 | 23.12.2026 |

Deneme (`npm run test:os`) her sistemde aynıdır ve panelin kendi formlarını kullanır:

- **Sistem:** kurulum, güvenlik duvarı, SSH portu, otomatik yamalar, dil, kullanıcılar, fail2ban, paket güncelleme, Docker kurulumu.
- **Siteler ve uygulamalar:** zip ile yayınlama, eski sürüme dönme, durdurma ve başlatma; GitHub'daki açık projelerin değiştirilmeden kurulması (düz HTML, Express, SvelteKit, Next.js, pnpm ile Nuxt, Astro).
- **Veriler:** PostgreSQL, MySQL, MariaDB, MongoDB, Redis ve Valkey'de yedek alıp geri yükleme; Docker yığını ve birimi; yedek deposundan dosya ve veritabanı geri alma; değişen ya da silinen site, uygulama, veritabanı ve Docker yığınını yedekten yerine geri yükleme.
- **Yeniden başlatma:** sistem kapanıp açılınca hepsinin kendiliğinden gelmesi, ardından silinince geride bir şey kalmaması.

Kapsayıcıda denenemeyenler yalnızca Ubuntu 22.04 sanal sunucusunda denenmiştir: DNS ayarı, takas alanı, diskler ve uzak diskler. Temiz sistem denemeleri iki mimaride de yapılır (son tam koşu: 1.62.2); amd64 bir sanal ya da fiziksel sunucuda uzun süreli deneme yapılmamıştır.

## Kurulum

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh | sudo bash
```

Betik paketleri, izole bir Node çalışma zamanını, Caddy'yi ve systemd servislerini kurar. Bu tek satır soru sormaz: panel `http://<sunucu-ip>` adresinde açılır, alan adı sonradan panelden verilir. Betiği indirip `sudo bash install.sh` ile çalıştırırsanız sonunda panel portunu, alan adını, SSL'i ve yedek zamanını sorar (Enter = varsayılan). Bittiğinde panel adresi ve tek kullanımlık kurulum anahtarı ekrana yazılır.

Alan adıyla:

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh \
  | sudo bash -s -- --domain panel.ornek.com --ssl --yes
```

Belirli bir sürüm için `--release vX.Y.Z` (en az v1.30.0: önceki sürümler imzasızdır ve kurulmaz), yerel bir kopyadan kurmak için `sudo ./install.sh --from /yol/kopya` kullanılır. Yeniden çalıştırmak güvenlidir: uygulama güncellenir, `/etc/atc-server` altındaki yapılandırma korunur.

### Kurmadan önce doğrulama

Yukarıdaki tek satır, indirilen betiği hemen çalıştırır. Betiğin yayıncının imzaladığı sürüm olduğunu önce görmek isterseniz, her sürümle yayınlanan `install.sh`'i, SHA-256 özetini ve imzasını kullanın:

1. Betiği, özetini ve imzasını indirip özeti denetleyin:

```bash
mkdir -p ~/atc-kurulum && cd ~/atc-kurulum
adres=https://github.com/alitalipcalikoglu/atc-server/releases/latest/download
curl -fsSL -O "$adres/install.sh" -O "$adres/install.sh.sha256sum" -O "$adres/install.sh.sig"
sha256sum -c install.sh.sha256sum
```

2. Yayıncı anahtarlarını yazın (bu liste her sürümün `install/release-signing.pub` dosyasıyla aynıdır):

<!-- release-signers -->

```bash
cat > allowed_signers <<'EOF'
# active: RELEASE_SIGNING_KEY
atc-server-release namespaces="atc-server-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII8WX5bpylTJV5YnRm5V1PtXW85qERRM8aPgcVo+MnDc
# next: RELEASE_SIGNING_KEY_NEXT
atc-server-release namespaces="atc-server-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMvglg1IR57AMhWdAN2aRKPktewCeXMrVEarE8LNRwQs
EOF
```

<!-- /release-signers -->

3. İmzayı doğrulayın. `Good "atc-server-release" signature` yazmalıdır; başka bir şey yazarsa betiği çalıştırmayın:

```bash
ssh-keygen -Y verify -f allowed_signers -I atc-server-release -n atc-server-release \
  -s install.sh.sig < install.sh
```

4. Doğrulanan betiği çalıştırın (seçenekler aynıdır, örneğin `--domain panel.ornek.com --ssl --yes`):

```bash
sudo bash install.sh
```

Betik çalışırken indirdiği sürüm paketini de aynı anahtarlarla doğrular. Ayrıntılar: [Sürüm imzası](docs/surum-imzasi.md).

Adım adım anlatım, güvenlik duvarı ve sorun giderme: [docs/KURULUM.md](docs/KURULUM.md).

## İlk açılış

1. Tarayıcıda `https://alan-adiniz/setup` (alan adı yoksa `http://<sunucu-ip>/setup`) açın.
2. Kurulum anahtarını girin, yönetici hesabını oluşturun; panel açılır.
3. Önerilir: **Ayarlar → Giriş güvenliği**'ten iki adımlı doğrulamayı (TOTP) etkinleştirin ve kurtarma kodlarını saklayın.

Alan adını sonradan da verebilirsiniz: **Siteler → Panel adresi** sekmesi Caddy'yi günceller ve paneli yeni adrese taşır.

## Güncelleme

**Ayarlar → Güncellemeler** GitHub sürümlerini denetler; tek tıkla güncelleme yapılır, sağlık kontrolü başarısız olursa önceki sürüme kendiliğinden dönülür. Son üç sürüm diskte tutulur; istenirse bir öncekine dönülebilir.

Terminalden: aynı kurulum komutunu yeniden çalıştırmak yeterlidir.

## Belgeler

Belgeler panelin menüsüyle aynı sıradadır; tamamı: [docs/README.md](docs/README.md).

| | |
| --- | --- |
| Başlarken | [Kurulum](docs/KURULUM.md) · [Panelin güvenliği](docs/panel-guvenligi.md) |
| Araçlar | [Terminal](docs/terminal.md) · [Dosyalar](docs/dosyalar.md) |
| Sunucu | [Sunucu](docs/sunucu.md) · [VPN](docs/vpn.md) · [Güvenlik](docs/guvenlik.md) |
| Barındırma | [Öteki sunucular](docs/sunucular.md) · [Siteler](docs/siteler.md) · [Uygulamalar](docs/uygulamalar.md) · [Docker](docs/docker.md) · [Uygulama mağazası](docs/magaza.md) · [Veritabanları](docs/veritabanlari.md) · [Posta](docs/posta.md) |
| Gözetim ve yedek | [İzleme](docs/izleme.md) · [Bildirimler](docs/bildirimler.md) · [Yedekler](docs/yedekleme.md) |
| Panel | [Ayarlar](docs/ayarlar.md) · [REST API](docs/api.md) · [Sürüm imzası](docs/surum-imzasi.md) |
| Başvuru | [Terim sözlüğü](docs/GLOSSARY.md) · [Yeni işletim sistemi](docs/YENI-ISLETIM-SISTEMI.md) |

## Mimari

- **Panel:** SvelteKit uygulaması, yetkisiz `atc-panel` kullanıcısıyla çalışır (`atc-panel.service`).
- **Ajan:** root yetkili küçük bir servis (`atc-agent.service`); panel ile Unix soketi üzerinden konuşur, her istek şemayla doğrulanır.
- **Caddy:** panel ve siteler için ters vekil, otomatik HTTPS.
- Dosyalar: uygulama `/opt/atc-server`, yapılandırma `/etc/atc-server`, veri `/var/lib/atc-server`, siteler ve uygulamalar `/srv`.

## Geliştirme

Node 26 veya üstü gerekir.

```bash
npm install
npm run dev          # http://localhost:5173
npm run check        # tür denetimi (panel ve ajan)
npm run lint         # prettier + eslint + dup-check
npm run test:unit    # birim testleri
npm run test:affected  # yalnızca değişikliğin etkilediği testler
npx playwright test  # bütün uçtan uca testler
```

Kodun düzeni, yeni bir işlem ya da sayfa ekleme, lint kuralları, sıralar ve sürüm çıkarma: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Başka bir işletim sistemine uyarlama: [docs/YENI-ISLETIM-SISTEMI.md](docs/YENI-ISLETIM-SISTEMI.md).

Değişiklikler için [CHANGELOG.md](CHANGELOG.md), plan için [plan.md](plan.md), durum için [project_state.md](project_state.md), kararlar için [docs/decisions](docs/decisions) sayfalarına bakın.

## Lisans

MIT. Ayrıntı için [LICENSE](LICENSE) dosyasına bakın. Kullanılan yazılımlar ve lisansları: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Hata bildirmek için [sorun açın](https://github.com/alitalipcalikoglu/atc-server/issues/new/choose). Güvenlik açığını herkese açık yazmayın: [SECURITY.md](SECURITY.md).
