# ATC Server — Proje durumu

## Şu anki durum

- Sürüm: `package.json` içindeki numara; ne değiştiği [CHANGELOG.md](CHANGELOG.md) içindedir.
- Yapılacaklar: aşağıdaki tablonun "bitti" ya da "tamam" yazmayan satırları.
- Bekletilenler (sahibinin kararı, 2026-12-24): öbür dağıtımların testi (`os-matrix.yml`), gece çalışan uzun denemeler (`nightly.yml`), sürümden önce ekran görüntüsü çekimi ve gerçek amd64 sunucu denemesi.
- Kararlar: [docs/decisions/](docs/decisions/), ay başına bir dosya.

## Fazlar

| # | Faz | Durum |
|---|---|---|
| 0 | Araştırma + iskelet | tamam (2026-12-14) |
| 1 | Kurulum + kimlik | tamam (2026-12-14) |
| 2 | İzleme | tamam (2026-12-14) |
| 3 | Servisler ve sistem | tamam (2026-12-14) |
| 4 | Terminal + dosyalar | tamam (2026-12-14) |
| 5 | Caddy + alan adları | tamam (2026-12-14) |
| 6 | Node uygulamaları (pm2) | tamam (2026-12-14) |
| 7 | Statik siteler | tamam (2026-12-14) |
| 8 | Docker | tamam (2026-12-14) |
| 9 | Veritabanları | tamam (2026-12-14) |
| 10 | Güvenlik duvarı ve erişim | tamam (2026-12-14) |
| 11 | Yedekler | tamam (2026-12-14) |
| 12 | Bildirimler | tamam (2026-12-14) |
| 13 | Kendini güncelleme + sürüm | tamam (2026-12-14, v1.0.0) |
| 14 | Git hesapları + esnek başlangıç | tamam (2026-12-15) |
| 15 | Geri bildirim taraması + Docker yönetimi + sunucu ayarları | tamam (2026-12-15) |
| 16 | Ortak tablo | tamam (v1.3.2) |
| 17 | Sunucu kimliği + yama kayıtları | tamam |
| 18 | Sertifika yönetimi | tamam |
| 19 | Uzak diskler | tamam |
| 20 | Tekrar eden kod → komponent | tamam |
| 21 | Sunucu ayarları, yeni kartlar | tamam |
| 22 | Arka plan işçileri + çoklu yedek deposu | tamam |
| 23 | İşletim sistemi katmanı | tamam |
| 24 | Debian + yeni Ubuntu | tamam |
| 25 | Yedekten yerine geri yükleme | tamam |
| 26 | Docker: site bağlama + imaj güncelleme | tamam |
| 26b | Güvenlik sıkılaştırma | tamam |
| 27 | Depoyu tanıyan uygulama kurulumu | tamam |
| 28 | Uygulama disk sınırı | tamam |
| 29 | PWA | tamam (v1.18.0) |
| 30 | Sayfa yerine pencere | tamam (v1.17.0) |
| 31 | İç işler (faz tablosu, performans bütçesi) | tamam (2026-12-18) |
| 32 | Git push ile otomatik dağıtım | tamam (2026-12-19) |
| 33 | Erişilebilirlik izleme | tamam (2026-12-19) |
| 34 | Denetim günlüğü ekranı | tamam (2026-12-19) |
| 35 | Uygulama başına kaynak geçmişi | tamam (2026-12-19) |
| 36 | Site ayarları | tamam (2026-12-19) |
| 37 | Zamanlanmış görevler | tamam (2026-12-19) |
| 38 | DNS sağlayıcı + joker sertifika | tamam (2026-12-19), 1.20.0 |
| 39 | Docker kaynak geçmişi | tamam (2026-12-19), 1.20.0 |
| 43 | Performans | bitti (2026-12-19): 43a–43o; 43m: günlükte `content-visibility`, tablolar zaten sayfalı |
| 40 | WireGuard VPN + site/uygulama bazında VPN erişimi | bitti (2026-12-19): 40a–40e; VM'de gerçek el sıkışma, özel DNS ve yalnız-VPN port denendi |
| 41 | REST API ve API anahtarları | bitti (2026-12-19): Ayarlar › API; `/api/v1`, 18 uç nokta, OpenAPI 3.1 |
| 42 | Uygulama mağazası | bitti (2026-12-19): `/store`: 6 yerleşik şablon, kurulu/güncelle/kaldır, şablonlarım, kataloglar |
| 44 | Canlı durum etiketleri | bitti (2026-12-19) |
| 45 | Dayanıklılık ve kaynak verimliliği | bitti (2026-12-20, 1.28.0 ve 1.29.0): 45a–n, p 1.28.0 ile yayınlandı (yarış durumu düzeltmeleri ve `docs/research/eszamanlilik-raporu.md` dahil); 45o: 46k'ye taşındı (24 saatlik koşu 12. dakikada durduruldu, faz 46 kodu üzerinde yeniden başlayacak); AMD64 uzun test yapılmadı (sunucu yok) |
| 46 | Dayanıklılık 2 | 46a–j bitti (2026-12-20, 1.29.0 ile yayınlanıyor; 30 dk yük testi geçti, ajan RSS artışı ısınma: heap düz, `docs/research/eszamanlilik-raporu.md` 8.2); 46k: 24 ve 72 saatlik VM koşuları 1.29.0 üzerinde kullanıcı onayını bekliyor; AMD64 uzun test yapılmadı (sunucu yok) |
| 47 | Dayanıklılık 3 | bitti (2026-12-20, 1.30.0, ilk imzalı sürüm): 47a–o; 24/72 saatlik koşular kullanıcı onayını bekliyor |
| 48 | Dayanıklılık 4 | bitti (2026-12-20, 1.31.0): 48a–i; kurulum geri alma denetimi 6 senaryo, budama hatası ve ilk kurulum hatası bulunup düzeltildi |
| 49 | Dayanıklılık 5 | bitti (2026-12-20, 1.32.0): 49a–v (VPN port korumaları, Docker kilitleri ve tutarlılık, dağıtım sağlık denetimi ve kurtarma, mağaza Compose güvenliği ve güncelleme, yedek sonuçlarının üç durumu, geri yükleme dayanıklılığı, veritabanı bakımı, kuyruk ve yol kilitleri, terminal ve akış sınırları, bildirim kanalları, yayın zinciri, giriş sınırı ve istemci adresi; 49a–av) |
| 50 | Sabit metin ve değerler | bitti (2026-12-20, 1.33.0): sabit metinlerin çevirisi; sabit değer taramasındaki 6 düzeltme ve 6 yeni ayar |
| 51 | Güvenlik ve veri kaybı düzeltmeleri | bitti (2026-12-20, 1.33.1): uygulama ve site yalıtımı, kapsayıcı değiştirme, PostgreSQL verisinin yeri, ortam dosyası, özetle geri yükleme; gerçek pm2/Docker testleri `e2e-real/` |
| 52 | Dışarıda kalmama | bitti (2026-12-20, 1.33.2): güvenlik duvarı, SSH ve VPN kilitlenme denetimleri, giriş kilidi, root ile geri dönüş komutu |
| 53 | Sessiz bozulma ve test ağı | bitti (2026-12-20, 1.34.0): çökme, yedek, DNS ve kapalı kalma bildirimleri, dış gözetim, sessiz saat, ölçülmeyen süre, iptal edilebilen gönderim, bütün sayfaları gezen tarama |
| 54 | Dağıtım güvenliği | bitti (2026-12-20, 1.35.0): geçişten önceki hatada çalışan sürüme dokunulmaz, durdurma, kalıcı kurtarma kaydı, dağıtımdan önce veritabanı yedeği, süreç ayarlarının her başlatmada uygulanması |
| 55 | Veritabanı ve yedek | bitti (2026-12-21, 1.36.0) |
| 56 | Sunucu taşıma ve kaldırma | bitti (2026-12-21, 1.37.0) |
| 57 | Her projeyi kurabilme | bitti (2026-12-21, 1.38.0) |
| 58 | Şifreli depolar ve sitelerin önü | bitti (2026-12-21, 1.40.0) |
| 59 | Arayüz ve belge bağlantıları | bitti (2026-12-21, 1.41.0) |
| 60 | Dayanıklılık incelemesi | bitti (2026-12-21, 1.39.0) |
| 61 | Geri yükleme ve kapsayıcı değişiminin kurtarılması | bitti (2026-12-21, 1.41.1, 1.42.0, 1.44.0) |
| 62 | Gizli dosya yolları, eşzamanlılık raporu E | bitti (2026-12-21, 1.45.0) |
| 63 | Geri alma adımları | bitti (2026-12-21, 1.46.0) |
| 64 | Yedek setleri | bitti (2026-12-22, 1.47.0) |
| 65 | Saklama ve parça listeleri | bitti (2026-12-22, 1.48.0) |
| 66 | Docker geri alma | bitti (2026-12-22, 1.49.0) |
| 67 | Büyük yanıtlar, yığın geri alma | bitti (2026-12-22, 1.50.0) |
| 68 | Anlık görüntü listesinin akışı | bitti (2026-12-22, 1.51.0) |
| 69 | Compose okuyucu | bitti (2026-12-22, 1.52.0) |
| 70 | Proje analizi, birinci bölüm | bitti (2026-12-22, 1.53.0) |
| 71 | Proje analizi, ikinci bölüm | bitti (2026-12-22, 1.54.0) |
| 72 | Beş işletim sistemi CI'da | bitti (2026-12-22, 1.55.0) |
| 73 | Sekizinci inceleme: giriş korumaları | bitti (2026-12-22, 1.56.0) |
| 74 | Dokuzuncu inceleme | bitti (2026-12-22, 1.57.0) |
| 75 | Onuncu inceleme | bitti (2026-12-22, 1.58.0) |
| 76 | On birinci inceleme: başıboş işçiler | bitti (2026-12-22, 1.59.0) |
| 77 | Dolan diske karşı koruma | bitti (2026-12-23, 1.60.0) |
| 78 | Disk payı, dolu diskte açılış | bitti (2026-12-23, 1.61.0) |
| 79 | Yanıt vermeyen diskler | bitti (2026-12-23, 1.62.0) |
| 80 | SSH servisinin başlatma sınırı | bitti (2026-12-23, 1.62.1) |
| 81 | Acil düzeltmeler | bitti (2026-12-23, 1.62.2) |
| 82 | Güvenlik sertleştirmesi: sunucu, ajan ve ağ | bitti (2026-12-24, 1.62.3) |
| 83 | Güvenlik sertleştirmesi: web yüzü, vekil ve dış girdiler | bitti (2026-12-24, 1.62.4) |
| 84 | Kesinti ve çökme dayanıklılığı | bitti (2026-12-24, 1.62.5) |
| 85 | Yedekleme ve geri yükleme doğruluğu | bitti (2026-12-24, 1.62.6) |
| 86 | Veritabanı geri yükleme ve yedek akışlarının kesinti dayanıklılığı | bitti (2026-12-24, 1.62.7) |
| 87 | Disk: sınırsız büyüyenler ve yazma güvenliği | bitti (2026-12-24, 1.62.8) |
| 88 | Barındırılan uygulamalar: dağıtım, görevler, günlükler | bitti (2026-12-24, 1.62.9) |
| 89 | Caddy, siteler ve sertifikalar | bitti (2026-12-24, 1.62.10) |
| 90 | Güncelleme ve kurulum sağlamlığı | bitti (2026-12-24, 1.62.11) |
| 91 | Kurtarma betikleri ve komut satırı | bitti (2026-12-24, 1.62.12) |
| 92 | Docker, yönetilen veritabanları ve ağ | bitti (2026-12-24, 1.62.13) |
| 93 | Mağaza, yığınlar ve Compose denetimi | bitti (2026-12-24, 1.62.14) |
| 94 | Sessizce yutulan hatalar: panel | bitti (2026-12-24, 1.62.15) |
| 95 | Sessizce yutulan hatalar: ajan | bitti (2026-12-24, 1.62.16) |
| 96 | Boşta kaynak ve bellek verimi | bitti (2026-12-24, 1.62.17) |
| 97 | Ajan işlemleri ve API: doğruluk ve sınırlar | bitti (2026-12-24, 1.62.18) |
| 98 | Gözlem ve bildirimler | bitti (2026-12-24, 1.62.19) |
| 99 | Ön yüz hızı ve tarayıcı tarafı | bitti (2026-12-24, 1.62.20) |
| 100 | Arayüz kuralları | bitti (2026-12-24, 1.62.20) |
| 101 | Test boşlukları | 32 bulgunun 26'sı bitti (1.62.21–1.62.27); kalan 6'sı kapalı duran beş sistem ve gece testlerini ya da uzun koşuları bekliyor |
| 102 | Kod temizliği ve mimari | bitti (2026-12-25; 1.62.28, 1.62.29; acik-isler-12 bir 1.95.1le) |
| 103 | Belgeler | bitti (2026-12-25, 1.62.29) |
| 104 | Kesintisiz uygulama dağıtımı | bitti (2026-12-25) |
| 105 | Derlenen statik siteler | bitti (2026-12-25) |
| 106 | Önbellek yönetimi | bitti (2026-12-25) |
| 107 | Posta: kurulum, açma ve kapatma | bitti (2026-12-25) |
| 108 | Posta: alan adları, kutular, takma adlar | bitti (2026-12-25) |
| 109 | Posta: DNS kayıtları | bitti (2026-12-26) |
| 110 | Posta: gönderim | bitti (2026-12-26) |
| 111 | Posta: teslim puanı | bitti (2026-12-26) |
| 112 | Posta: web posta | bitti (2026-12-26) |
| 113 | Posta: izleme, yedek, gerçek deneme | kod ve canlı deneme bitti (2026-12-26, 1.67.0); sahibinin sunucusu ve gerçek alan adıyla deneme sahibini bekliyor |
| 114 | Bellek bitince koruma | bitti (2026-12-26, 1.68.0) |
| 115 | v1.68.3 incelemesi: posta kayıtları, kesintisiz dağıtım, bellek koruması | bitti (2026-12-26, 1.68.4) |
| 116 | v1.68.4 incelemesi: posta geri yüklemesi, geçici kopyalar, portu dinleyen süreç | bitti (2026-12-26, 1.68.4) |
| 117 | v1.68.5 incelemesi: sertifika ve DNS yazımı, uygulama başına sıra, posta sağlığı, eski raporlar | bitti (2026-12-26, 1.68.6) |
| 118 | v1.68.6 incelemesi: süreç değiştiren bütün işler, posta sunucusunu kaldırma, Caddy'yi yeniden deneme | bitti (2026-12-26, 1.68.7) |
| 119 | Kalite incelemesi, ilk küme: Docker temizliği, eksik yedek, bağlı disk, VPN kuralı, kapanan siteler, ön deneme | bitti (2026-12-26, 1.68.8) |
| 120 | Kalite incelemesi, ikinci küme: yerine yüklenen yedek, bağlantı sınaması, sertifikalar, ajan | bitti (2026-12-26, 1.68.9) |
| 121 | Kalite incelemesi, üçüncü küme: kilit tablosu, zorlayan denetim, birbirini beklemeyen işler | bitti (2026-12-26, 1.68.9) |
| 122 | Kalite incelemesi, dördüncü küme: site, sertifika, VPN, posta | bitti (2026-12-26, 1.68.9) |
| 123 | Kalite incelemesi, beşinci küme: uygulama ve dağıtım | bitti (2026-12-26, 1.68.9) |
| 124 | Kalite incelemesi, altıncı küme: yedekleme | bitti (2026-12-26, 1.68.10) |
| 125 | Kalite incelemesi, yedinci küme: Docker, mağaza, veritabanı | bitti (2026-12-26, 1.68.11) |
| 126 | Kalite incelemesi, sekizinci küme: izleme, arayüz, API | bitti (2026-12-26, 1.68.11) |
| 127 | Kalite incelemesi, dokuzuncu küme: içe aktarma döngüleri, tek yazılan kurallar, test taklitleri | bitti (2026-12-26, 1.68.11) |
| 128 | Kalite incelemesi, onuncu küme: adıyla sınanan modüller, telefonda bildirim ve VPN, yarıda kesilen geçiş, geliştirme belgesi | bitti (2026-12-26, 1.68.12) |
| 129 | Kalite incelemesi, son küme: konu klasörleri, motor sürücüleri, dağıtımın aşamaları, kanal tanımı | bitti (2026-12-26, 1.68.13) |
| 130 | İkinci kalite incelemesi, ilk küme: yüksek ve orta önemdeki hatalar | bitti (2026-12-26, 1.68.14) |
| 131 | İkinci kalite incelemesi: düşük önemdeki hatalar | bitti (2026-12-26, 1.68.15) |
| 132 | İkinci kalite incelemesi: uzun dosyalar, işlem kilitleri, tek süreç yöneticisi | bitti (2026-12-27, 1.68.16) |
| 133 | İkinci kalite incelemesi: pencere başına bileşen, tipli istekler, rotalardaki iş kuralları | bitti (2026-12-27, 1.68.17) |
| 134 | İkinci kalite incelemesi: ortak test kurulumu, uzun test dosyaları, taklitlerin sözleşmesi | bitti (2026-12-27, 1.68.18) |
| 135 | İkinci kalite incelemesi: test taklidi yalnız ajan sınırında | bitti (2026-12-27, 1.68.19) |
| 136 | İkinci kalite incelemesi: klasör yönleri, lint'in bölünmesi, belgeler, kalan küçük bulgular | bitti (2026-12-27, 1.68.20) |
| 137 | İstendiğinde çalışan arayüz turu (`npm run tour`): süreler ve API çağrıları | bitti (2026-12-27, 1.68.20) |
| 138 | Yedeğin kapsamı ve sahibi: yedekte olmayanlar sekmesi, sunucu kimliği | bitti (2026-12-27, 1.69.0) |
| 139 | Güncelleme süren işi bekler, geri yüklemeden önce yedek, provada gerçek yükleme | bitti (2026-12-27, 1.70.0) |
| 140 | Güvenlik: derleme hesabı, arşivler, hesap bildirimleri, oturum sınırı, yedek imza anahtarı | bitti (2026-12-27, 1.72.0) |
| 141 | Uygulama başına süreç sınırı ve işlemci payı | bitti (2026-12-27, 1.72.0) |
| 142 | Kurulum öncesi denetim, lisans bildirimi, `SECURITY.md` ve sorun formları | bitti (2026-12-27, 1.72.0) |
| 143 | Arayüz: ekleme düğmeleri, alan kenarları, pencerede ilk alan, izlenmeyen siteler, tablonun kayması | bitti (2026-12-27, 1.73.0) |
| 144 | MySQL ve MongoDB | bitti (2026-12-27, 1.74.0) |
| 145 | Veritabanı arayüzü | bitti (2026-12-27, 1.75.0) |
| 146 | Birden çok sunucu | bitti (2026-12-27, 1.77.0) |
| 147 | Yeni sunucuya SSH ile kurulum | bitti (2026-12-27, 1.77.0) |
| 148 | 1.77.0 incelemesi | bitti (2026-12-27, 1.77.1) |
| 149 | 1.77.1 sorun listesi, öncelikliler | bitti (2026-12-28, 1.77.2) |
| 150 | 1.77.1 sorun listesi, diğerleri | bitti (2026-12-28, 1.77.2) |
| 151 | Site başına erişim günlüğü | bitti (2026-12-28, 1.79.0) |
| 152 | İstek sınırı ve web uygulama güvenlik duvarı | bitti (2026-12-28, 1.79.0) |
| 153 | Güvenlik duvarında denetlenmeyen yollar (canlı WordPress denemesinden) | bitti (2026-12-28, 1.79.1) |
| 154 | Koruma, geri yükleme, push ve uzak kurulumda kalan açıklar | bitti (2026-12-28, 1.79.2) |
| 155 | Canlı denemede bulunanlar (açılmış yedek, bileşenin adı) | bitti (2026-12-28, 1.79.3) |
| 156 | Yedek ve veri kaybı düzeltmeleri | bitti (2026-12-28, 1.79.4) |
| 157 | Barındırılan uygulamaya karşı korumalar, günlüklerin yaşı, Caddy ve Docker sürümleri | bitti (2026-12-28, 1.79.6) |
| 158 | Çalışmayan özellikler: başlatma betikleri, Compose okuma, MySQL düzenleyicisi, bellek koruması | bitti (2026-12-28, 1.79.6) |
| 159 | İzleme, bildirimler ve iş sırası | bitti (2026-12-28, 1.79.6) |
| 160 | Kurulum, belgeler ve kalan güvenlik işleri | bitti (2026-12-28, 1.79.7) |
| 161 | Arayüz, sayfa yükü ve kod düzeni | bitti (2026-12-28, 1.79.7) |
| 164 | Git deposundaki Dockerfile'dan uygulama | bitti (2026-12-28, 1.80.0) |
| 165–166 | Birden çok kullanıcı ve salt okunur rol | bitti (2026-12-28, 1.81.0) |
| 167 | PHP barındırma: çalıştırma | bitti (2026-12-28, 1.82.0) |
| 168 | PHP barındırma: kullanım | bitti (2026-12-28, 1.82.0) |
| 169 | Silinemeyen yedek deposu | bitti (2026-12-28, 1.83.0) |
| 170 | Daha geniş mağaza | bitti (2026-12-28, 1.84.0) |
| 171 | İngilizce belge ve kurulum | bitti (2026-12-28, 1.84.0) |
| 172 | Dockerfile uygulamalarında dönüş ve geri yükleme | bitti (2026-12-28, 1.84.1) |
| 173 | PHP uygulamalarının yalıtımı ve sürümleri | bitti (2026-12-28, 1.84.1) |
| 174 | Yedek sunucusu, geri yükleme ve gizlilik | bitti (2026-12-28, 1.84.1) |
| 175 | Uygulama başına sert bellek sınırı | bitti (2026-12-28, 1.84.1) |
| 176 | Mağaza ve PHP deneme matrisleri | bitti (2026-12-28, 1.84.1) |
| 177 | Posta kurulumunda kolaylık | bitti (2026-12-28, 1.84.1; kullanıcı isteği) |
| 178 | Teslim puanında açık yapılacaklar | bitti (2026-12-28, 1.84.1; kullanıcı isteği) |
| 179 | Reddedilen postanın nedeni | bitti (2026-12-28, 1.84.1; kullanıcı isteği) |
| 180 | Posta sunucusuyla birlikte DNS kayıtları | bitti (2026-12-28, 1.84.1; kullanıcı isteği) |
| 181 | Diğer sunucular penceresi | bitti (kullanıcı isteği, 2026-12-28) |
| 182 | Tabloların sütun genişlikleri | bitti (kullanıcı isteği, 2026-12-28) |
| 183 | Belge simgesinin yeri | bitti (kullanıcı isteği, 2026-12-28) |
| 184 | Son yedeklemenin uyarıları | bitti (kullanıcı isteği, 2026-12-28) |
| 185 | Parolalar ve yalıtım | bitti (2026-12-28, 1.85.0) |
| 186 | Bellek koruması ve derlemeler | bitti (2026-12-28, 1.85.0) |
| 187 | Yarım kalan işler ve uyarılar | bitti (2026-12-28, 1.85.0) |
| 188 | İş türlerinin tek tanımı | bitti (2026-12-28, 1.85.0) |
| 189 | Arayüzde görünmeyenler | bitti (2026-12-28, 1.85.0) |
| 190 | Bakım ve hız | bitti (2026-12-28, 1.85.0) |
| 191 | Parola tekrarı ve parolayı gösterme | bitti (2026-12-28, 1.86.0; kullanıcı isteği) |
| 192 | Docker temizliğinde Tümü | bitti (2026-12-28, 1.86.0; kullanıcı isteği) |
| 193 | Docker temizliği ve derlenen imajlar | bitti (2026-12-29, 1.87.0) |
| 194 | Posta DNS kayıtları, PHP ve mağaza parolaları | bitti (2026-12-29, 1.87.0) |
| 195 | Yedek sunucusu ve uygulama sınırları | bitti (2026-12-29, 1.87.0) |
| 196 | Docker imajı ve temizliği | bitti (2026-12-29, 1.88.0) |
| 197 | Yedek saklama, posta DNS ve sınırlar | bitti (2026-12-29, 1.88.0) |
| 198 | Bekçi, yabancı WireGuard, kurucu ve dökümler | bitti (2026-12-29, 1.88.1) |
| 199 | Yedekler: eski kopya, ortak depo ve imaj denemesi | bitti (2026-12-29, 1.88.2) |
| 200 | Kararlılık: pm2 listesi, kapsayıcı değişimi, kuyruk | bitti (2026-12-29, 1.88.2) |
| 201 | Dağıtım ve Docker | bitti (2026-12-29, 1.88.2) |
| 202 | Mağaza | bitti (2026-12-29, 1.89.0) |
| 203 | Güvenlik ve gizlilik | bitti (2026-12-29, 1.89.0) |
| 204 | Posta, DNS, görevler | bitti (2026-12-29, 1.89.0) |
| 205 | Hız, arayüz, belge | bitti (2026-12-29, 1.89.0) |
| 206 | Test ve kod | bitti (2026-12-29, 1.89.0) |
| 207 | Terminal ve posta DNS'i | bitti (2026-12-29, 1.90.0) |
| 208 | İmaj yedeği | bitti (2026-12-29, 1.90.0) |
| 209 | Yalnız kurana açılan site | bitti (2026-12-29, 1.90.0) |
| 210 | Eski yedekler ve Docker temizliği | bitti (2026-12-29, 1.90.0) |
| 211 | Mağaza denemesi ve sürüm koruması | bitti (2026-12-29, 1.90.0) |
| 212 | Sürüm imzasının kaldırılması | bitti (2026-12-29, 1.91.1) |
| 213 | Uzun testler, Caddy ve bağımlılıklar | bitti (2026-12-30, 1.93.1) |
| 214 | MongoDB replica set | bitti (2026-12-30, 1.92.0) |
| 215 | Başka DNS sağlayıcıları | bitti (2026-12-30, 1.93.0) |
| 216 | Geçiş anahtarıyla giriş | bitti (2026-12-30, 1.93.0) |
| 217 | Denetim günlüğünün dışarı aktarılması | bitti (2026-12-30, 1.93.0) |
| 218 | Python ve Go uygulamaları | bitti (2026-12-30, 1.93.0) |
| 219 | Kararlı sürüm kanalı ve hazır paket | bitti (2026-12-30, 1.93.0) |
| 220 | 1.93.1 inceleme belgesi | bitti (2026-12-30, 1.93.2) |
| 221 | Kayıt güvenilirliği | bitti (2026-12-30, 1.93.3) |
| 222 | Mağaza kaynakları | bitti (2026-12-30, 1.93.3) |
| 223 | Yığınlar, VPN ve kuyruk | bitti (2026-12-30, 1.93.3) |
| 224 | Kalan iddialar | bitti (2026-12-30, 1.93.3) |
| 225 | Denemeler | bitti (2026-12-30, 1.93.4 ve 1.93.5) |
| 226 | 1.93.5 inceleme belgesi | bitti (2026-12-30, 1.93.6) |
| 227 | 1.93.6 inceleme belgesi | bitti (2026-12-31, 1.93.7) |
| 228 | Yanıt vermeyen veritabanı ve pm2'nin paketleri | bitti (2026-12-31, 1.93.8) |
| 229 | Yedek ve güncellemede tahmin yerine kanıt | bitti (2026-12-31, 1.93.9) |
| 230 | Kod analizinin 15 hatası | bitti (2026-12-31, 1.93.10) |
| 231 | Ortak kurallar tek yerde | bitti (2026-12-31, 1.93.10) |
| 232 | Yedek ve mağaza akışı | bitti (2026-12-31, 1.93.10) |
| 233 | Hız | bitti (2026-12-31, 1.93.10) |
| 234 | Dosya bölme | bitti (2026-12-31, 1.93.10) |
| 235 | Kurulum ve güncellemenin geri dönüşü | bitti (2026-12-31, 1.93.10) |
| 236 | Temizlik | bitti (2026-12-31, 1.93.10) |
| 237 | Kullanılmayan kod ve eski belgeler | bitti (2026-12-31, 1.93.11) |
| 238 | Ertelenen küçük hatalar | bitti (2026-12-31, 1.93.11) |
| 239 | İzleme hesabı ve grafik | bitti (2026-12-31, 1.93.11) |
| 240 | Arayüz dosyaları | bitti (2026-12-31, 1.93.11) |
| 241 | Test araçları | bitti (2026-12-31, 1.93.11) |
| 242 | Ölçümler | yüzlerce uygulama ölçüldü (2026-12-31, 1.93.11); 25 saatlik yük denemesi bitti (2027-01-02, 1.93.11): bellek düz, gecikme sınırı aşıldı; `docs/research/eszamanlilik-raporu.md` 8.4 |
| 243 | İkonlar | bitti (2026-12-31, 1.93.11) |
| 244 | Yedek hizmeti: sunucu tarafı | bitti (2027-01-01, 1.94.0) |
| 245 | Yedek hizmeti: sayfa ve bağlantı kodu | bitti (2027-01-01, 1.94.0) |
| 246 | Yedek hizmeti: izleme | bitti (2027-01-01, 1.94.0) |
| 247 | Yedek hizmeti: gerçek deneme ve belgeler | kod, belge ve gerçek Docker denemesi bitti (2027-01-01, 1.94.0); canlı deneme bitti (2027-01-02, 1.95.1): kurulum, kodla bağlanma, yedek, silme reddi, boyut sınırı ve geri yükleme |
| 248 | Yedeğe eksiksiz girme | bitti (2027-01-01, 1.95.0) |
| 249 | Veritabanı yedeğinin kapsamı | bitti (2027-01-01, 1.95.0) |
| 250 | Güvenlik duvarı, VPN ve sertifikalar | bitti (2027-01-01, 1.95.0) |
| 251 | Eski sürüme dönüş, komut satırından güncelleme, tam silme | bitti (2027-01-01, 1.95.0) |
| 252 | Yarıda kesilen ve aynı anda yapılan işler | bitti (2027-01-01, 1.95.0) |
| 253 | Bildirimler ve izleme | bitti (2027-01-01, 1.95.0) |
| 254 | API ve hesap güvenliği | bitti (2027-01-01, 1.95.0) |
| 255 | Mağaza uygulamaları ve uzak disk adresleri | bitti (2027-01-01, 1.95.0) |
| 256 | Arayüz ve belgeler | bitti (2027-01-01, 1.95.0) |
| 257 | Testlerin göremediği yerler | bitti (2027-01-01, 1.95.0) |
| 258 | Bağlantılar ve yedekten dönen kayıtlar | bitti (2027-01-01, 1.95.1) |
| 259 | Adlar, sürüm geçişi ve Docker ağları | bitti (2027-01-01, 1.95.1) |
| 260 | Küçük hatalar | bitti (2027-01-01, 1.95.1) |
| 261 | Kullanılmayan kod ve sürüm boyutu | bitti (2027-01-01, 1.95.1) |
| 262 | Uzun yük testinin ve canlı yedeğin bulguları | bitti (2027-01-02, 1.95.2) |
| 263 | Biten işten sonuca, güncellemede kesintisiz panel | bitti (2027-01-02, 1.95.3; kapanış beklemesi 1.95.4) |
| 264 | Uzun sistem testi, bölünmüş betiklerle | bitti (2027-01-02) |
| 265 | Birden çok DNS hesabı | bitti (2027-01-02) |
| 266 | Uygulama başına çıkış trafiği | bitti (2027-01-02) |
| 267 | Kiracı ayrımı | bitti (2027-01-02) |
| 268 | Veritabanını istenen ana döndürme | bitti (2027-01-02) |
| 269 | Merkezi çoklu sunucu yönetimi | bitti (2027-01-02) |
| 270 | Veritabanı kümesi ve otomatik devralma | bitti (2027-01-02, 1.96.0), yalnız PostgreSQL |
| 271 | Bağımsız tarama ve canlı deneme | bitti (2027-01-02, 1.96.1): 16 bulgu ele alındı; iki gerçek panelle devralma, sıralı güncelleme ve verisi duran sunucuya kurulum denendi |
