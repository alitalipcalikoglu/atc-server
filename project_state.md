# ATC Server — Proje durumu

## Sıradaki işler (2026-12-19, kullanıcı: "hepsini yap bitir")

Ayrıntı `plan.md` satırlarında; sıra kullanıcı kararıdır. Her faz: hedefli testler + yerel commit, faz sonunda tam kapı + push; sürümde ekran görüntüleri + CHANGELOG + etiket.

1. **Yapıldı, v1.20.0.** **38d → 1.20.0**: sürüm numarası yükseltildi, ekran görüntüleri yeniden alınıyor; tam kapı, `scripts/release.sh --publish`. Canlı VM'e kur, sağlık ve joker sertifika ekranını kontrol et. Gerçek Cloudflare token'ıyla canlı deneme kullanıcıdan token gelince.
2. **Yapıldı, v1.20.1.** **43 performans** (ilke: panel + ajan sunucudan az kaynak alır). Sıra: 43o ölçüm altyapısı ve kaynak bütçesi (boşta RSS/CPU, DB boyutu, 24 s dayanıklılık) → 43f tek Docker istatistik toplayıcısı (ajanda eşzamanlılık sınırı, panelde kısa önbellek; kapsayıcı geçmişi ve sayfa aynı kaynaktan) → 43g ortak pm2 önbelleği, toplu sorgular, bellek uyarısında tek sorgu → 43a izleme özetleri (ham 2 gün, saatlik/günlük, oranlar özetlerden) → 43j görev geçmişi (son çalışma tek sorgu, listede çıktı yok) → 43b önbellek sınırı/LRU/temizlik → 43e SSE kuyruk sınırı, son değer, günlükte devam → 43d zaman aşımında `agent.cancel`, ajan eşzamanlılık sınırı/öncelik → 43h izleme işçi kuyruğu → 43c sayfalı `fs.list` → 43i paralel yükleyiciler → 43k grafik dinamik import → 43l terminal CSS/eklentileri tembel → 43m sanal kaydırma → 43n arka plandaki sekmede yenileme/akış durur (`whenVisible`). Sonra sürüm.
3. **Yapıldı, v1.21.0 yayınlandı (2026-12-19).** **40 WireGuard → 1.21.0**: 40a kurulum (wg0, alt ağ, UDP portu, güvenlik duvarı izni; split tunnel) → 40b cihazlar (ekle/sil/aç/kapat, QR + `.conf` bir kez, durum/son el sıkışma/trafik) → 40c özel DNS (VPN adresinde, yalnız tünele) → 40d site/uygulama bazında "Yalnızca VPN" + cihaz seçimi (Caddy `remote_ip`, ufw ile port yalnız wg0+yerel, Docker yayınları 127.0.0.1 + `DOCKER-USER`, VPN kapalıyken kapalı kalır; panel/SSH için de, kilitlenme koruması) → 40e E2E, görüntüler, belgeler, sürüm.
4. **Yapıldı, v1.22.0 yayınlandı (2026-12-19).** **41 REST API ve API anahtarları**: kapsamlı anahtarlar (özeti saklanır, bir kez gösterilir, bitiş, IP listesi, son kullanım), `/api/v1/*` Bearer, hız sınırı, denetim kaydı, mevcut servis fonksiyonları, OpenAPI belgesi + panel sayfası, curl örnekleri. Sürüm.
5. **Yapıldı, v1.23.0 yayınlandı (2026-12-19).** **42 Uygulama mağazası**: şablon soyutlaması (`app.json` + `compose.yaml` + logo; alan türleri, gizli değer üretimi, web servisi/port, birimler, notlar), yerleşik katalog (WordPress, Nextcloud, n8n, Grafana…), kullanıcı kataloğu (Git/URL, özet doğrulama), panelden şablon ekleme/düzenleme (şema doğrulamalı editör), kurulum mevcut compose altyapısıyla (gizli değerler şifreli, isteğe bağlı site + HTTPS, yedeğe girer), güncelleme (önce yedek), kaldırma. Sürüm.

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
| 43 | Performans | yapıldı 2026-12-19 (43a–43o; 43m: günlükte `content-visibility`, tablolar zaten sayfalı) |
| 40 | WireGuard VPN + site/uygulama bazında VPN erişimi | yapıldı 2026-12-19 (40a–40e; VM'de gerçek el sıkışma, özel DNS ve yalnız-VPN port denendi) |
| 41 | REST API ve API anahtarları | yapıldı 2026-12-19 (Ayarlar › API; `/api/v1`, 18 uç nokta, OpenAPI 3.1) |
| 42 | Uygulama mağazası | yapıldı 2026-12-19 (`/store`: 6 yerleşik şablon, kurulu/güncelle/kaldır, şablonlarım, kataloglar) |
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
| 102 | Kod temizliği ve mimari | bitti (2026-12-25; 1.62.28, 1.62.29; acik-isler-12 bir sonraki sürümle) |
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

## Karar kaydı

- 2026-12-27 — Faz 134 kararları: tarayıcı testlerinin sahte Docker'ı ve sahte hesapları gerçek sunucuyla aynı adımlardan geçer (`e2e-real/*-contract.real.spec.ts`); fark çıkarsa taklit gerçeğe uydurulur. Her isteğin geçtiği denetim `auth/handle-auth.ts` dosyasındadır ve kendi testi vardır. `databases.spec.ts` bölünmedi (tek konu). Tarayıcı testlerinde ekrandaki metin elle yazılı kalır: istenmeden değişen metni de yakalar. CI'ın iş düzeni değişmedi: süresini en uzun gerçek testler belirler.
- 2026-12-27 — Faz 135 kararları: panel kodu tarayıcı testinde çalıştığını bilmez; ajan çağrısını `agent/stand-ins.ts` tablosundaki taklit ya da `e2e/fake-*.ts` yanıtlar. Panelde kalan taklit dalları (dış servis, saat, test makinesinin diski ve kapıları) gerekçesiyle `scripts/fake-branches.mjs` içindedir, sayı yalnızca azalır (191 → 50). Docker'ın yedekten geri yüklenmesi tarayıcı testinde atlanmaya devam eder: sahte restic dosya tutmaz, bu yol gerçek testlerle sınanır.
- 2026-12-26 — Düşük önemdeki hataların kararları (Faz 131): SSH'nin izlediği bağlantı ajan okurken de izlenir, ama dosya hesabın ya da root'un düz dosyası olmalıdır. SIGTERM'e uymayan restic 5 dakika sonra SIGKILL alır; bıraktığı kilidi sonraki çalışma temizler. Otomatik dağıtım yalnız silinmiş uygulama ve siteyle yedekten döner: duranda kapatılmışsa eski yedek gizli değeri geri açmamalıdır. Yarım kalan veritabanı değişikliği elle başlatmadan sonra bir dakika boyunca sorulur.
- 2026-12-26 — İkinci kalite incelemesi, ilk küme (Faz 130, 1.68.14):
  1. The user approved phases 130–136 and added 137: a tour of the whole interface on demand, with timings and API calls, never part of CI or a release.
  2. A restore exchanges only the volumes the backup brings. One Compose does not make is made by the panel with the label of the stack; one the backup does not know is left as it is.
  3. Whoever takes a record back after a failed load calls `caddyAfterUndo`: only a refusal says that Caddy still runs on the old config.
  4. Refusals for a path judge where it leads (`assertMayGo`), and all paths of a delete are judged before the first one goes.
  5. An automatic deploy comes back with its address and secret, not as the panel's own webhook: that one went with the delete.
- 2026-12-26 — Kalite incelemesi, son küme (Faz 129, 1.68.13):
  1. `src/lib/server` has one folder per topic; only config, crypto, log, settings and the stand-in switch stay at its root. The move was done by a script, contents unchanged except import paths.
  2. Engine knowledge lives in `databases/engines/*`, one file per engine behind `DatabaseEngine`, looked up in a typed record. No `else` branch means "it is redis" any more.
  3. A deploy is `begin`, `prepare`, `activate`, `goBack` and `end` over one `Run` record (`apps/deploy.ts`); its order of steps did not change.
  4. A channel adapter reads and checks its own form; `CHANNEL_KINDS` feeds the database column too.
  5. The browser download in CI is broken off after 4 minutes and tried up to three times: one stood still for 25 minutes and held 1.68.11 back, which was never tagged and went out inside 1.68.12.
- 2026-12-26 — Kalite incelemesi, onuncu küme (Faz 128, 1.68.12):
  1. 300 satırı geçen her kaynak dosyayı bir test adıyla anar ya da `scripts/tested-by-name.test.mjs` içinde onu neyin koşturduğu yazılıdır; bu sırada yedekten Git hesabı, imaj deposu hesabı ve bildirim kanalı geri yüklemenin hiç testi olmadığı görüldü ve yazıldı.
  2. Her geçiş yarıda kesilerek denenir: veritabanı olduğu gibi kalır, sonraki açılış tamamlar.
  3. Bildirim ve VPN testleri telefon görünümünde de bütünüyle koşar; her görünüm boş durumdan başlar. Ayrı sahte sunucu gerekmedi.
  4. `outdated.yml` haftada bir ulaşılamayan ana sürümleri söyler; bilerek tutulan paketlerin nedeni `docs/DEVELOPMENT.md` içindedir ve test bunu denetler.
  5. Geliştirme kuralları depodadır (`docs/DEVELOPMENT.md`); lint kuralları, tarayıcı testi parça sayısı ve dosya yolları testle doğrulanır.
  6. Karar kaydı karar başına bir satırdır. Faz tablosu iki dosyada kaldı: `plan.md` bitme ölçütünü, bu dosya durumu tutar.

- 2026-12-26 — Kalite incelemesi, dokuzuncu küme (Faz 127, 1.68.11):
  1. `dup-check`in `import-cycle` kuralı birbirini yükleyen modülleri, `agent-imports` kuralı ajanın `src/lib/shared` dışından bir şey almasını reddeder;
  2. yedek planı değişince zamanlama `backupHooks.planned` ile haber alır;
  3. Docker'ın test taklidi `docker-fake.ts`tedir ve `agentOr` ile ajanın yerine geçer, panelin kodu testte de aynıdır;
  4. modül içindeki öbür taklit yanıtlar `standsFor` ile, uçtan uca testlerin ajanı kendi içinde ajanın tablosuyla denetlenir; ilk denemede süreç listesinde eksik bir alan bulundu;
  5. güvenlik duvarının kendi zincir adları yalnız `agent/src/os` içindedir. Yazma yapan öbür taklit dalları (`databases.ts`, `stacks.ts`) yerinde kaldı: arkalarında dosya, Compose ve veritabanı istemcisi vardır, gerçek motorla `e2e-real` dener.
- 2026-12-26 — Yığın bağlantılarının denetimi (1.68.11 güvenlik incelemesi): kapsayıcı başlatma, yeniden başlatma ve yedek için durdurma da aynı denetimden geçer; yalnız panelin yığınlarında (`<veri>/stacks/<ad>`), çünkü panel dışında başlatılan projelerin dosyası hiç denetlenmemiştir.
- 2026-12-26 — Kalite incelemesi, sekizinci küme (Faz 126, 1.68.11):
  1. `guarded` tektir (`action-kit.ts`), alanlar kendi hatalarını `explain` ile anlatır; reddin nedeni `refusedAs` ile verilir ve API durum koduna çevrilir;
  2. oturumu biten form isteği SvelteKit'in kendi yönlendirme JSON'unu alır;
  3. 12 saat süren zamanlanmış iş bir kez bildirilir, durdurulmaz;
  4. uygulama ve kapsayıcı kullanımı en çok 30 gün saklanır, en uzun grafik odur;
  5. görev koşu kaydının 300 satırlık kırpması değişmedi: 150 koşu tutar, geçmiş 50 koşu gösterir;
  6. tek bildirim kanalının ölmesi ana sayfada zaten görünür, belgeye yazıldı. Sınır: kendi yığın klasörü yazılabilir bağlı olan bir kapsayıcı, denetim ile başlatma arasında ya da Docker onu kendiliğinden yeniden başlatırken bağlantı değiştirebilir.
- 2026-12-26 — Kalite incelemesi, yedinci küme (Faz 125, 1.68.11):
  1. geri dönüşte sabitlenen satırların eski hâli `store_install.pinned` içinde durur, sonraki güncelleme önce onları geri yazar;
  2. günlük denetim kayıt deposunu etiketin yerel kopyasıyla değil, çalışan kapsayıcının imajıyla karşılaştırır;
  3. alan adı değişince uygulama kendiliğinden yeniden başlatılmaz, yönetici satırdan yazdırır (`store_install.site_url`);
  4. `database.made` ilk kurulumun bitip bitmediğini söyler;
  5. Docker'ın yanıt vermemesi `unavailable`, kapsayıcının olmaması `not_found`tur;
  6. proje klasöründen çıkan bağlantılar yönetici koymuş olsa da reddedilir, çünkü kimin koyduğu bilinemez. Sınır: denetim ile başlatma arasında bağlantıyı değiştiren bir kapsayıcı bu denetimle durdurulamaz.
- 2026-12-26 — Kalite incelemesi, altıncı küme (Faz 124, 1.68.10):
  1. panel veritabanının kopyası her yedektedir;
  2. restic'in onarımda yazdığı `original` kimliği izlenir, parçalar yeni kimliğe taşınır ve yedek `partial` olur;
  3. `original` taşıyan döküm kullanılmaz (`damagedDump`);
  4. kök parolası bilinmeyen MySQL'de dökümde olmayan şemalar varsa birim de kopyalanır;
  5. bilinmeyen bekleyen yükleme sayısı `null`dır, sıfır değildir.
- 2026-12-26 — Kalite incelemesi, beşinci küme (Faz 123, 1.68.9):
  1. çalışan commit `liveCommit`;
  2. kabuk işareti içeren adım `bash -c` ile çalışır (`needsShell`);
  3. süren taşıma `persist_moves` ayarında durur, açılışta tamamlanır;
  4. açılışta ajanı isteyen işler `agentAnswers` ile bekler;
  5. sürüm klasörünü yalnız `removeReleaseDirs` siler ve gideni döndürür.
- 2026-12-26 — Kalite incelemesi, dördüncü küme (Faz 122, 1.68.9):
  1. sunulan adların tek listesi `served` (`sites.ts`);
  2. özel DNS'te tam ad `address` + `local` + `server=/*.ad/#` üçlüsüyle yazılır (dnsmasq 2.90–2.92 ile denendi);
  3. yeni sitede HTTPS kendiliğinden kapatılmaz, çalışan sitede açılırsa sertifika beklenir;
  4. son VPN kuralından sonra bir uygulama daha yapılır (`guardsMayStand`).
- 2026-12-26 — Kalite incelemesi, üçüncü küme (Faz 121, 1.68.9):
  1. sıralar tek yapıdan gelir (`turns.ts`, `keyedTurns`); hangi kilidin neyi koruduğu ve hangi sırayla alındığı `docs/DEVELOPMENT.md`'de, `turns.spec.ts` tabloyu kaynakla karşılaştırır;
  2. pm2 süreçlerini yalnız `changeProcess` değiştirir, uygulamanın sırası yoksa testte hata verir, sunucuda günlüğe yazar;
  3. `backup.run` ile geri yükleme aynı anda çalışmaz (`backup-gate.ts`);
  4. dışarıdan gelen döküm, istemcisi kısıtlanamayan eski imajda yüklenmez.
- 2026-12-26 — Kalite incelemesi, ikinci küme (Faz 120, 1.68.9):
  1. döküm yükleme `db-load.ts`'te: bir döküm aracının dosyası boşaltılmış veritabanına yüklenir (PostgreSQL'de tek işlem içinde), kapanış satırı yoksa ve sunucu son satırı söylemezse yükleme başarısızdır; elle yazılmış SQL olanın üzerinde çalışır;
  2. yüklenen dosyalardan önce her zaman güvenlik yedeği alınır;
  3. PostgreSQL sınaması kapsayıcının kendi adresinden yapılır;
  4. ACME hesap adresi saklanmaz, her siparişte anahtarla sorulur;
  5. posta sunucusu yalnız herkesin tanıdığı sertifikayı “kurum” sayar (`public-trust.ts`);
  6. kurulum, arşivin sürümünü etiketle karşılaştırır.
- 2026-12-26 — Kalite incelemesi, ilk küme (Faz 119, 1.68.8):
  1. Docker birim temizliği yalnız panelin adını verdiği birimleri siler; duran yığın, verisi saklanan mağaza uygulaması ve veritabanı birimleri hiçbir zaman verilmez, “Tümü” de kapsayıcılar silinmeden önce kullanılmayanlarla sınırlıdır;
  2. geri yükleme her veritabanı için döküm ya da dosya ister (`missingData`), çıkardıktan sonra bir kez daha bakar;
  3. içinde bağlama noktası olan klasör ne geri yüklemede ne `fs.rename` ile taşınır;
  4. `deleteSite` kaydı ve VPN kuralını birlikte geri getiren işlevi döndürür;
  5. Caddy sitesiz paneli bile almıyorsa hiçbir site kapatılmaz, kapatma ancak onlarsız yükleme başarılı olunca yazılır.
- 2026-12-26 — v1.68.6 incelemesi (Faz 118, 1.68.7): 4 maddenin hepsi kodda doğrulandı ve düzeldi. Kararlar:
  1. uygulamanın süreçlerine dokunan her iş `inAppTurn` ile yürür (durdurma, yenileme, pm2'den kaldırma, silme, betik isteği, klasörü kalıcı yapma, yedek duraklatması, geri yükleme); sıra iç içe alınabilir, sıradan sonra yaşayan iş yabancı sayılır;
  2. başarısız dağıtım, süreçlere ya da geçici kopyaya dokunmadan önce sırayı alır;
  3. posta sunucusunu kaldırma `holdMail(…, true)` ile tek başına çalışır, bu sırada gelen değişiklik kendi iletisiyle reddedilir;
  4. kaydedilmiş ama Caddy'nin almadığı değişiklik `caddyLater` ile başarana kadar denenir. Ayrı bir kalıcı bekleme kaydı yoktur, çünkü panel her açılışta yapılandırmayı veritabanından yükler ve başarana kadar dener (`keepCaddyLoaded`).
- 2026-12-26 — v1.68.5 incelemesi (Faz 117, 1.68.6): 5 maddenin hepsi kodda doğrulandı ve düzeldi. Kararlar:
  1. sertifika eşitleme (`inMailTurnOrNot`) ve DNS yazımı (`inMailTurn`) posta sırasına girer, bu sürede düzenlemeler bekler; kuyruk işlemi geri yüklemeyi bekletir;
  2. uygulama başına sıra (`app-turn.ts`): dağıtım sırayı derlemeden sonra, süreçlere dokunmadan önce alır, böylece uzun derleme sırasında yeniden başlatma beklemez; geçici kopya bakımı sıra doluysa o turu atlar;
  3. iki sağlıklı yanıt en az 29 saniye arayla sayılır;
  4. posta sunucusu için `mailRuns`, öteki yığınlar için `settledDown` geçerlidir;
  5. eski UID kayıtları yalnız içerikle (kurum, bitiş, satırlar) eşleşir, eşleşmeyen kayıt süresi dolana kadar sayılır. Sınır: 1.68.4 ya da 1.68.5'in ilk taramada yanlış eşleştirdiği bir kayıt sonradan ayırt edilemez; 35 günde silinir.
- 2026-12-26 — v1.68.4 incelemesi (Faz 116, yayımlanmadan 1.68.4'e eklendi): 10 maddenin 9'u kodda düzeltildi, 10. madde (aynı makinede başarım karşılaştırması) ertelenmiş kalır. Kararlar:
  1. geri yükleme posta sunucusunu tek başına tutar (`holdMail`): süren düzenleme ve kutu silme biter, sonra gelen değişiklik reddedilir;
  2. `switchMail` geri yüklemenin parçasıdır, posta sunucusu sağlıklı açılmazsa günlük (journal) her şeyi geri alır;
  3. geçici portlar `standby_ports` ayarında durur ve ancak süreç silinince bırakılır; ziyaretçilerin yeri (`standbys`) bundan ayrı bir durumdur;
  4. portu dinleyen, hesabından değil soket ve süreç ağacından tanınır, okunamayan tablo hatadır, `root` ayrıcalığı kalktı;
  5. eski UID anahtarlı rapor kayıtları ilk bakışta posta kimliğine çevrilir, eşi bulunamayanlar hiçbir postayla eşleşmeyen bir anahtar alır;
  6. CI'daki yedek hatası testteydi: kurulu panelin anahtarı yedekle birlikte gidiyor, test başka anahtar kullanıyordu.
- 2026-12-26 — v1.68.3 incelemesi (Faz 115, 1.68.4): 16 maddenin hepsi kodda doğrulandı; 13. maddede anahtar zaten kutunun kimliğini taşıyordu, yedekten dönen kutuda UIDVALIDITY yetmezdi, bu yüzden anahtar Dovecot'un mesaj kimliği (`guid`) oldu. Kararlar:
  1. posta kayıtlarını değiştiren her iş tek sırada (`mail/turn.ts`) yürür, posta işinin bitmesi sıra içinde beklenmez;
  2. geri alma yalnız kendi değiştirdiği satırları geri alır, DKIM anahtarı hiç geri alınmaz;
  3. silinemeyen kutu `mail_boxes_left` ayarında durur ve bitene kadar adresi verilmez;
  4. tam geri yükleme kayıtları yedeğe eşitler, yalnız kayıtlar geri gelince eklenir ve bugünkü gönderim hizmeti kalır;
  5. iki sürüm de uygulamanın portunda açılmazsa geçici kopya `standbys` ayarında tutulur, panel 30 saniyede bir bakar ve art arda iki iyi yanıttan sonra ziyaretçileri döndürür;
  6. VPN'e özel uygulamanın geçici portu, kendi portunu hangi kural kapatıyorsa (uygulama, site, vekil site ya da port) onunla kapatılır, kapatılamazsa dağıtım yerinde yapılır;
  7. geçici portta kimin dinlediği okunamazsa ya da orada uygulamadan başka biri de varsa ziyaretçiler oraya gönderilmez; geçici kopyadan uygulamanın kendi portuna dönerken de aynı denetim yapılır.
     - Canlıda (atc-canli) denendi: uygulamanın portu dağıtım sırasında yabancı bir sürece kaptırıldı, iki sürüm de açılamadı, 996 istekte hata yok, panel yeniden başlatıldı, port geri verilince yaklaşık bir dakikada dönüldü; güvenlik duvarında açık bir geçici port başka makineden VPN kuralı yokken 254 kez yanıt verdi, varken 114 denemede hiç yanıt vermedi; belleği dolduran kapsayıcı üçüncü seferde durduruldu.
     - Posta sunucusu CI'da gerçek motorda uçtan uca denenir (`e2e-real/mail-server.real.spec.ts`).
- 2026-12-26 — Yarıda kesilen güncelleme atc-canli'de denendi (1.68.3): derlemede `systemctl stop` ile durdurulan güncelleme geride süreç, kilit ya da yarım klasör bırakmadı; sürüm geçişinin ortasında `SIGKILL` ile öldürülen güncellemeyi `atc-update-recover` 1 saniye içinde geri aldı, panel yanıt vermeyi sürdürdü. `deactivating` durumundaki güncelleyici çalışıyor sayılır, çünkü son sözünü o sırada yazar.
- 2026-12-26 — Panelin kapanışı (1.68.2): açık canlı akışlar (`text/event-stream`) kapanışta hemen kesilir, süren yanıtlar 10 saniyeye kadar beklenir. Parolalı sitelerin Caddy'deki bekleme süresi 15 saniyedir, çünkü kapanış sınırından uzun olmalıdır.
- 2026-12-26 — Bellek koruması, ek (1.68.2): kapsayıcı grupları bütün `cgroup` ağacında aranır (42 klasör, 1,3 ms); adı bilinmeyen en son sonlandırılır; Compose'da `container_name: atc-db-…` reddedilir. Canlıda belleği sınırsız dolduran bir kapsayıcıyla ölçüldü: iki kez sonlandırılıp geri geldi, üçüncüde durduruldu, `oom_kill 0`, panele 603 istekte hata yok, en yavaş 2,4 sn.
- 2026-12-26 — Bellek koruması (Faz 114):
  - atc-canli'de bir kapsayıcı 1,5 saniyede 735 MB'tan 2260 MB'a çıktı, boş bellek 28 MB'a indi, çekirdek kimseyi sonlandırmadı (`oom_kill 0`) ve sunucu 13 dakika kilitlendi.
  - Ajan artık belleğe 0,25–2 saniyede bir bakar, %4 sınırında en çok büyüyeni `cgroup.kill` ile sonlandırır (Docker'a sormaz, çünkü o da takılabilir) ve `MemoryMin` ile yönetim süreçlerinin belleğini korur.
  - PSI kullanılmaz: her çekirdekte yoktur.
  - Aynı yükle ölçüm: müdahale 1,3 saniye, panele 626 istekte hata yok, en yavaş 0,39 sn.
  - Koruma varsayılan olarak açıktır.
- 2026-12-25 — Faz 104–106 ve canlı denemede bulunanlar 1.63.0 olarak çıkar. Deneme makinesi `atc-canli` (Ubuntu 26.04) her sürümde panelinden güncellenir.
- 2026-12-25 — Sahibinin kararı: posta sunucusu docker-mailserver ile, panelde kendi sayfasında, isteğe bağlı ve açılıp kapatılabilir (Faz 107–113). Tam posta kutuları; gönderim doğrudan ya da aracı servisle; DNS kayıtlarını Cloudflare'de panel yazar; web posta hazır uygulama; hedef 50 kutuya kadar; teslim puanı 100 üzerinden, her eksik için neden ve çözüm. Araştırma: `docs/research/mail-server.md`.
- 2026-12-26 — Posta teknik kararları (Faz 113): posta sunucusu `atc-mail` yığınıyla geri gelir; kayıtları (alan adı, kutu, takma ad, `mail` ayarı) aynı geri alma günlüğüne yazılır, iş bitince sunucu panelin güncel dosyalarıyla yeniden başlatılır.
  - Kayıtlar tek başına da gelir (`mail` parçası), ama kurulu sunucu yoksa ayar yazılmaz: kutular yeni kurulumu bekler.
  - Bu sunucudaki DKIM anahtarı korunur, çünkü DNS kaydı onu gösterir.
  - Parola denemesini imajın kendi Fail2ban'ı engeller (bir saatte 10, süre katlanır, en çok bir hafta); özel ağlar dışarıda tutulur, çünkü web posta oradan bağlanır.
  - Dovecot her yanlış parolada iki satır yazdığı için onun sınırı 20'dir.
  - Bildirim eşikleri sabittir: %90 doluluk, saatte 200 alıcı, 7 gün.
  - Canlıda denendi: gerçek engelleme ve kaldırma; silinen posta sunucusunun yedekten 9 posta, aynı anahtarlar ve aynı parola özetleriyle dönmesi.
- 2026-12-26 — Posta teknik kararları (Faz 112): web posta mağazanın `roundcube` uygulamasıdır; Posta sayfası mağazanın kurulum penceresini bildiği yanıtlarla açar, açıp kapatmak yığının `up`/`down` işlemidir. Posta sunucusuna `host-gateway` ile bağlanır: ortak ağ olsaydı posta sunucusu kapatılırken ağı silinemezdi. Bağlantı sunucudan çıkmadığı için sertifika denetlenmez.
- 2026-12-26 — Posta teknik kararları (Faz 111): puan gece bakımında ya da düğmeyle ölçülür ve saklanır, sayfa açılırken ölçülmez. Yanıt alınamayan denetim puan vermez ama hata sayılmaz. Kara listenin `127.255.255.*` yanıtı "sorulamadı" demektir (Spamhaus herkese açık DNS sunucularını reddeder). Birden çok alan adında en kötüsü sayılır; `p=none` yarım puandır. DMARC raporlarını ajan yalnız okur, ekleri yetkisiz panel süreci sınırlı boyutla açar; rapor kayıtları yedeğe girmez, kutudan yeniden okunur.
- 2026-12-26 — Posta teknik kararları (Faz 110): sunucunun kendi alan adlarından giden postanın göndericisi değiştirilmez; SRS yalnız iletilen yabancı postaya uygulanır (canlıda bulundu: her posta `SRS0=…@<üst alan>` göndericisiyle çıkıyordu).
  - Bu ayar `user-patches.sh` ile verilir, çünkü imaj `postfix-main.cf` değerini sonradan ezer.
  - Aktarma hizmetinin sertifikası adıyla denetlenir (`secure`), doğrulanmazsa parola gönderilmez; yalnız STARTTLS portları sunulur.
  - Boş göndericili bildirimler de hizmetten geçer.
  - Kapsayıcının yalnız başlarken okuduğu ayarlar değişince (panel güncellemesi) posta sunucusu bir saat içinde kendiliğinden bir kez yeniden başlar.
- 2026-12-26 — Posta teknik kararları (Faz 109): kayıtlar bağlı Cloudflare'den, orada olmayan alan adında genel DNS'ten okunur.
  - Yazmadan önce değişiklik listesi gösterilir; liste bu arada değiştiyse hiçbir şey yazılmaz.
  - Var olan SPF izinleri tek kayıtta birleşir, DMARC kuralına ve CNAME'lere dokunulmaz.
  - Posta adı için yalnız IPv4 kaydı istenir.
  - MTA-STS, gerçek sertifika gelene kadar `testing`, sonra `enforce`.
  - `mta-sts.` ve `autoconfig.` adlarına Caddy yalnız DNS'leri buraya bakınca yanıt verir; sahibinin o adla sitesi varsa site öne geçer.
  - Raporlar `mailreports@` adresine gelir.
  - WebKit testlerinin sınırı 60 saniye.
- 2026-12-25 — Posta teknik kararları (Faz 108): ayar dosyaları her değişiklikte panelin kayıtlarından yeniden yazılır; yazılamazsa değişiklik geri alınır. DKIM seçicisi `atc`, anahtar RSA 2048, panelde şifreli durur; `use_esld` kapalıdır, yoksa alt alan adının postası imzasız kalır. Silinen kutunun postaları da diskten silinir, aynı adres yeniden açılınca eski postalar görünmez. `postmaster@` ve `abuse@` kendiliğinden ilk kutuya gider.
- 2026-12-25 — Posta teknik kararları (Faz 107): yığının adı `atc-mail`, yalnız Posta sayfasından yönetilir (Docker sayfası değiştiremez). İlk kutu kurulumda istenir, çünkü yazılım hesapsız 120 saniye sonra kapanır. Parolanın yalnız Argon2id özeti saklanır. Sertifikayı Caddy alır, ajan kopyalar; gelene kadar kendinden imzalı sertifika kullanılır. Kapatmak kapsayıcıyı kaldırır, birimleri bırakır.
- 2026-12-25 — Önbellek kararları: Caddy kopya tutmaz, ek modül kurulmaz; kurallar `Cache-Control` başlığıdır ve yalnız kendi başlığını ya da çerez göndermeyen başarılı yanıtlara eklenir. Temizleme Cloudflare'de site adlarıyla yapılır (bütün planlarda var), bölgenin tamamı temizlenmez.
- 2026-12-25 — Sahibinin kararı: kesintisiz uygulama dağıtımı (Faz 104), derlenen statik siteler (Faz 105), önbellek yönetimi (Faz 106) ve panelin root yetkisinin belgelenmesi yapılacak. Hazır derlenmiş sürüm arşivi ve Node dışı proje desteği yapılmayacak. GitHub'dan bağımsızlık açık kaldı. Root yetkisi `docs/guvenlik.md` "Panelin yetkisi" bölümünde.
- 2026-12-25 — Docker kurulu olmayan yeni sunucuda mağaza uygulamaları sunuyor, kurulum 500 ile bitiyordu. Mağaza artık Docker'ın eksik olduğunu söylüyor ve kurduruyor; süren kurulum listede "İşlem sürüyor" görünüyor (canlı deneme sunucusunda bulundu).
- 2026-12-19 — Kullanıcı kararı (ilke): en önemli optimizasyon hedefi panelin (panel + ajan) yönettiği uygulamalardan olabildiğince az kaynak tüketmesi; arayüz hızı ikinci. Ölçütler: sabit bellek (veri ve süre arttıkça büyümeyen RSS, sınırlı önbellek ve kuyruklar), veri miktarından bağımsız sorgular (her liste/özet sorgusu indeksli ve sınırlı, ham satır taraması yok), kontrollü arka plan işleri (eşzamanlılık sınırı, düşük öncelik, iptal), merkezi metrik toplama (her kaynak bir kez, tek toplayıcıdan; sayfalar ve geçmiş aynı veriyi okur). Yeni her özellik bu ölçütlere uyar.
- 2026-12-19 — Kullanıcı istedi: Docker kapsayıcı kaynak geçmişi (faz 39) ve WireGuard VPN, site/uygulama bazında yalnız-VPN erişimiyle (faz 40). Split tunnel varsayılan; VPN kapalıyken özel uygulamalar kapalı kalır (izin listesi, kapalı başarısızlık). Sıra: 38c → 39 → 38d (1.20.0) → 40 (1.21.0).
- 2026-12-19 — Düzeltmeler: görev çalışmalarında kalıcı "en son alınan" zamanı, kuyruk kaydı iş başlayınca silinir (durum + yeniden deneme), elle sürüm geçişinde şema denetimi ve başarısızlıkta otomatik dönüş, izleme sonucunda ayar karşılaştırması.
- 2026-12-14 — Ürün: herhangi bir Ubuntu sunucuya tek komutla kurulan panel; demo VM ilk test ortamı.
- 2026-12-14 — İlk sürüm kapsamı: izleme, servis/süreç yönetimi, web terminali + dosyalar, uygulama/site barındırma.
- 2026-12-14 — Root işleri ayrı yetkili ajan üzerinden (Unix soket, izinli işlem listesi); panel root çalışmaz.
- 2026-12-14 — İnternete açık; HTTPS + 2FA zorunlu.
- 2026-12-14 — Web sunucusu: Caddy (otomatik HTTPS, admin API ile atomik config).
- 2026-12-14 — Uygulamalar yalnızca Node veya statik. Node: sistemde pm2, ayrıca Docker seçeneği. Veritabanları Docker'da.
- 2026-12-14 — Veritabanları: PostgreSQL, MariaDB, Redis.
- 2026-12-14 — Tek yönetici hesabı.
- 2026-12-14 — Deploy: git deposundan + arşiv yükleme.
- 2026-12-14 — Yedek hedefleri: yerel disk, S3 uyumlu, SFTP; hepsi panelden ayarlanır.
- 2026-12-14 — Ad: ATC Server. Kurulum: tek komut (`install.sh`), panel kendini günceller.
- 2026-12-14 — Bildirimler: SMTP, Telegram, web push, webhook.
- 2026-12-14 — Arayüz dili: Türkçe + İngilizce.
- 2026-12-14 — Panel ve ajan systemd servisleri; pm2 yalnız kullanıcı uygulamaları için (global §2'deki pm2 kuralı bu projede geçersiz, CLAUDE.md'de).
- 2026-12-14 — Uzak repo: gh ile özel GitHub reposu (Claude oluşturur).
- 2026-12-14 — Web terminali her zaman root; ~~sudo modu (2FA ile yeniden doğrulama) zorunlu~~ (aşağıdaki kararla kaldırıldı).
- 2026-12-14 — Arayüz bileşenleri: shadcn-svelte (CLI ile eklenir); elle bileşen yazılmaz, proje sarmalayıcıları shadcn parçalarından oluşur.
- 2026-12-14 — Araştırma tamam (`docs/research/`, 10 dosya). Sonuçlar: SvelteKit 3 (#lib, TS 6.0.x, Vite 8), Node 26 LTS; WebSocket için özel `server.js` + `ws`, loglar SSE; Caddy admin API yalnız root Unix soketi, `caddy-api.service`, tek `POST /load`, WS için `stream_close_delay`; Docker portları ufw'yu atlar → veritabanlarına yayınlanmış port yok; ajan pm2 daemon'unu başlatmaz, pm2 ≥ 7.1.4; restic resmi ikili 0.20 (apt değil); node-pty arch başına önceden derlenir; SSL uyarısı "yenileme gecikti" olarak.
- 2026-12-14 — Açık sorular kullanıcı tarafından Claude'a bırakıldı ("ne gerekiyorsa yap"): Redis + Valkey ikisi de sunulur, varsayılan Valkey; CSP: tema sunucu tarafında (cookie → `<html class>`), inline script yok; `style-src 'unsafe-inline'` yalnız terminal sayfasında; UI kit = shadcn-svelte bileşenleri + proje sarmalayıcıları, ui-rules ve dup-check lint kuralları geçerli (raw-element kontrolleri shadcn bileşenlerine göre).
- 2026-12-14 — Tarayıcı testleri: rutin Playwright testleri bu sunucuda headless (Chromium/Firefox/WebKit arm64 destekli); gerçek macOS Safari/Chrome kontrolü için MacBook'ta `playwright run-server`, VM'den `wsEndpoint` ile bağlanılır (onay bekliyor).
- 2026-12-14 — Faz 0 tamam: SvelteKit 3 + shadcn-svelte (vega, zinc) iskeleti, config/DB/audit/settings servisleri, CSP (hash modu, inline yok), sunucu tarafı tema, TR/EN, root ajan iskeleti (NDJSON Unix soket, zod'lu op kaydı, exec sarmalayıcı), `scripts/dup-check.mjs` lint (15 kural), systemctl sarmalayıcı script'ler, doctor. Kapılar: check 0 hata, lint temiz, unit 31+19, E2E 22 (desktop+phone), build temiz.
- 2026-12-14 — Sapmalar (panel ajanı raporundan): CSP'ye `style-src-attr 'unsafe-hashes' sha256` (SvelteKit svelte-announcer inline style attribute); shadcn sidebar'da iki dosya yamalandı (inline style → layout.css); form doğrulama hatası 200 döner (400 console error üretiyor); Paraglide dil çerezi istemcide yazılır, SESSION_SECURE'u izlemez (faz 1'de sunucuya taşınacak); tema çerez yoksa açık.
- 2026-12-14 — Kurulum notları (faz 1): sunucuda `libatomic1` Node 26 için zorunlu; panel env: NODE_ENV, APP_KEY, PORT, HOST=127.0.0.1, ORIGIN; `drizzle/` release içinde, WorkingDirectory uygulama kökü; Paraglide build'i CDN'e ihtiyaç duyar (release tarball CI'da üretilir); `setup|update|backup|restore` script'leri faz 1'de.
- 2026-12-14 — Faz 1 tamam: `install.sh` (Ubuntu 22.04/24.04, amd64/arm64; apt bağımlılıkları, Caddy resmi depo, `atc-panel` sistem kullanıcısı, Node 26 SHA-256 doğrulamalı `/opt/atc-server/runtime`, sürümler `/opt/atc-server/releases/<ver>-<ts>` + `current` symlink, son 3 sürüm), systemd birimleri (`atc-agent` root + RuntimeDirectory, `atc-panel` sertleştirilmiş), Caddy `--config /etc/caddy/atc.json` drop-in + admin API root-only Unix soket, `scripts/setup.mjs` Türkçe görüşme (`/etc/atc-server/{panel,agent}.env`, APP_KEY bir kez), `backup` (VACUUM INTO + /etc) / `restore --verify`, `doctor`, `update --from`.
  - Kimlik: kurulum sihirbazı (setup-token, 4 adım, zorunlu TOTP, kurtarma kodları), giriş + TOTP, oturumlar (5 sınır, kayan süre), sudo modu (10 dk), hız limiti + kilit, denetim kaydı, hesap/güvenlik/oturumlar sekmeleri.
  - Kapılar: check 0, lint temiz, unit 99+19, E2E 49 (+7 atlanan, gerekçeli), Mac'te gerçek Chromium/WebKit 94 geçti.
- 2026-12-14 — Demo VM'de kurulu: http://10.211.55.6 (Caddy → 127.0.0.1:3900), sihirbaz bekliyor.
- 2026-12-14 — Faz 1 sapmaları: şifre değişince diğer oturumlar kapanmaz; 2FA kapatma yok (zorunlu); çıkış onaydan geçer; tema action'ı `/theme`; tarihler UTC sabit biçim; hesap değiştiren E2E'ler yalnız `desktop` projesinde (ortak yönetici), kilit testi yalnız desktop (IP başına limit).
- 2026-12-14 — Açık iş (sonraki fazlara): panel kendini güncelleme (faz 13), node-pty önceden derleme (faz 4), restic/Docker/pm2 kurulumu install.sh'a ilgili fazda eklenir.
- 2026-12-14 — Faz 2 tamam: örnekleyici (5 sn; ham 2 sa / 1 dk 48 sa / 15 dk 30 g), `/api/stats/stream` (SSE) + `/api/stats/history`, `/server` sayfası (canlı kutucuklar, 4 grafik layerchart `MetricChart`, aralık seçici `?range=`, sistem kartı, `?tab=disks`), ana sayfa ajan verisiyle + `AgentDownAlert`.
  - Test dikişi: `ATC_E2E_FAKE_STATS=1` → `metrics-fake.ts` (tek adaptör `monitor.ts`).
  - Kapılar: check 0, lint temiz, unit 137+19 (+ajan 32), E2E 67 yerel, Mac'te 127 geçti (21 atlanan).
  - Sapmalar: shadcn `progress`/`toggle-group` inline style yamaları (CSP), `--chart-1..5` renkleri layout.css'te yeniden tanımlandı, grafikler mount sonrası çizilir (SSR inline style), `statsToPoint` paylaşımlı modülde (`metrics.ts` onu kullanır).
- 2026-12-14 — Faz 3–6 ajan tarafı önden hazır: servis/süreç/journal/apt/reboot op'ları (faz 3), pty terminal + dosya op'ları (faz 4), Caddy op'ları + panel tarafı `caddy/config.ts` üreticisi (faz 5), pm2 (tek root daemon, `pm2-root.service`, uygulamalar kendi unix kullanıcısıyla `uid`), `job.runSteps` (kilitli adımlı iş koşucusu, canlı log), `users.*`, `runtime.*` (`/opt/atc-server/runtimes`, SHA-256 doğrulamalı) op'ları (faz 6).
  - Panel özel sunucu `server/index.mjs` (adapter-node handler + `ws`, `/ws/terminal` upgrade: Origin denetimi + `/api/terminal/auth` ile oturum + sudo), `install/atc-panel.service` ve Playwright bu girişi kullanır.
  - Ajan paketi `node-pty` ve `pm2`'yi dışarıda bırakır (node_modules'tan yüklenir). pm2 notu: `start` çocuk süreci döndürür → sonradan `describe`; `dump(true)` boş listeyi kaydeder; uygulamanın env'ine HOME/USER/PATH açıkça yazılır.
- 2026-12-14 — Faz 3 tamam: `/services` (Servisler/Süreçler/Günlük/Güncellemeler sekmeleri, `?tab=`), `/services/[name]`, servis eylemleri sudo + denetim kaydıyla (`atc-agent`/`atc-panel` korumalı), süreç sonlandırma onaylı, journal görüntüleyici (filtreler URL'de, canlı akış SSE `/api/journal/stream`), apt güncellemeleri iş olarak (`src/lib/server/jobs.ts` genel iş kaydı + `/api/jobs/[id]/stream`), yeniden başlatma onaylı; ana sayfada güncelleme satırı (10 dk önbellek).
  - Test dikişi `system-fake.ts`.
  - Kapılar: check 0, lint temiz, unit 180, E2E 105 yerel (9 atlanan).
  - Sapmalar: servis formu alanları `unit`/`verb` (gizli `action` alanı `form.action`'ı gölgeler); `journal.follow` için ayrı soket (`agent/stream.ts`) — istemcide artık `signal` ile `agent.cancel` var, sonraki temizlikte birleştirilecek.
- 2026-12-14 — Faz 4 terminal tamam: `/terminal` (xterm 6 + fit + web-links, sabit koyu palet), `server/index.mjs` köprüsü (`/ws/terminal`, Origin + oturum + sudo), devam ettirilebilir oturumlar (10 dk), kapatma onaylı.
  - **Karar:** terminal sayfası kendi CSP'siyle (`style-src`/`style-src-attr 'unsafe-inline'`) gelir; istemci tarafı geçiş belgenin CSP'sini koruduğu için terminale giriş/çıkış tam sayfa yüklemedir (nav `data-sveltekit-reload`, sudo/giriş sonrası `window.location.assign`); regresyon testi `e2e/terminal.e2e.ts`.
  - E2E'de sahte ajan (`e2e/fake-agent.ts`) gerçek WS köprüsünü çalıştırır.
  - Dosya API'leri hazır: `GET /api/files/download`, `PUT /api/files/upload` (akışla, 1 MiB parçalar).
- 2026-12-14 — Canlı smoke: `npm run test:live` (`playwright.live.config.ts`, `e2e-live/`), kurulu sunucuda sihirbaz/giriş + sudo + gerçek root terminal + servisler + izleme; demo VM'de desktop+phone geçti (yönetici bilgileri `~/.cache/atc-live-admin.json`, depoda değil). Ajan: arm64 CPU adı implementer/part tablosundan; rutin op logları debug seviyesinde (journal gürültüsü).
- 2026-12-14 — Faz 5–7 veri katmanı hazır: `site`/`app`/`deploy` tabloları (`drizzle/0003`), `sites.ts` (CRUD, alan adı çakışması, Caddy config üretimi + `applyCaddy`), `apps.ts` (slug, port 4000–4999, şifreli env, tarif, sağlama: unix kullanıcı + dizin + deploy anahtarı), `deploy.ts` (git clone / arşiv → tarif → `current` symlink → pm2 → sağlık kontrolü → başarısızlıkta geri alma; son 5 sürüm). Karar: her sürüm taze sığ clone (fetch/ref yerine), app kullanıcısıyla; statik siteler `caddy` kullanıcısıyla.
- 2026-12-14 — Faz 4 dosya yöneticisi tamam: `/files` (`?path`, `?hidden`, `?sort`/`?order`, `?page` 200 öğe), `/files/edit` (metin ≤ 256 KB, `expectedMtime` çakışma uyarısı, görsel önizleme, ikili → indir), yükleme XHR ilerlemeli (`PUT /api/files/upload`, 409'da üzerine yazma onayı), form eylemleri mkdir/touch/rename/copy/move/delete/perms(chmod+chown)/extract/compress/search (hepsi denetim kayıtlı), arşiv işleri `startJob` + SSE günlük diyaloğu.
  - Ortak `FormDialog` bileşeni.
  - E2E sahte dosya ağacı `e2e/fake-fs.ts` (16 test, iki proje).
  - Canlı smoke gerçek `/etc` ve `/etc/hostname` düzenleyicisini doğruluyor.
  - Sapmalar: sıkıştırma işaretli satırlar üzerinden; fixtures 4xx konsol satırını yok sayıyor (409 üzerine yazma akışı).
- 2026-12-14 — Faz 5 ön hazırlık: panel alan adı/SSL değişimi ajan `panel.config.get|set|restart` (panel.env atomik yeniden yazım, gecikmeli yeniden başlatma) + `setPanelDomain` (Caddy → env → restart; site alan adı çakışması reddi). Arşiv yükleme uçları `PUT /api/{apps,sites}/[id]/archive` ve `deploy-jobs.ts` (hedef başına tek iş).
- 2026-12-14 — Faz 5 ve 7 tamam: `/sites` (Siteler / Panel adresi sekmeleri; Caddy durumu, sertifika rozeti `caddy.certs`'ten: geçerli / yenileme gecikti (< 7 gün) / yok; yayın anahtarı onaylı; oluştur/düzenle/sil her mutasyondan sonra `applyCaddy`, Caddy reddederse önceki satır geri yüklenir ve hata satır içinde), `/sites/[id]` statik siteler için Dağıtım / Sürümler / Ayarlar (git kaynağı + dağıtım anahtarı, git'ten dağıt veya arşiv yükle → iş diyaloğu SSE günlük, sürüm geçmişi, güncel rozeti, geri alma yalnız bu sitenin başarılı sürümlerine), panel alan adı/HTTPS değişimi 5 sn geri sayım + yeni adrese yönlendirme.
  - Ortak: `JobDialog` (`job_*` anahtarları) `components/app`'e taşındı, `src/lib/upload.ts` XHR yükleyici, `ResolvablePath` (route birleşimi büyüyünce `resolve(... as Path)` derlenmedi).
  - Canlı smoke gerçek VM'de public bir git deposundan statik site dağıttı ve Caddy `Host:` ile sundu, sonra sildi.
  - Gate'ler: check 0, lint temiz, unit 219, E2E 159 yerel.
- 2026-12-14 — Faz 6 tamam: `/apps` (Uygulamalar / Node sürümleri), `/apps/[id]` (genel bakış, dağıtım, sürümler, günlükler SSE `/api/apps/[id]/logs/stream`, ortam değişkenleri, ayarlar); `app-actions.ts` denetimli eylem katmanı; ortak `ArchiveDialog`/`ReleaseHistory`/`GitSourceCard` siteler ile paylaşılıyor; `FormDialog` kaydırılabilir. E2E `apps.e2e.ts` (9×2), tam E2E 177 geçti.
- 2026-12-14 — Faz 8/9 ajan+servis katmanı: `agent/src/ops/docker.ts` (Docker Engine API `/var/run/docker.sock`, kurulum işi resmi apt deposu + daemon 127.0.0.1, `atc` köprü ağı, compose), panel `docker.ts` ve `databases.ts` (postgres 18 / mariadb lts / redis 8 / valkey 9, port 5000–5999, dump/restore `docker exec`), tablolar `database`, `db_dump` (`drizzle/0004`). Docker demo VM'de henüz kurulu değil; UI bitince gerçek kurulum denenecek.
- 2026-12-14 — Faz 10 ajan op'ları: `users.setPassword|setSudo|groups`, `firewall.status|set|rule.add|rule.delete` (ufw; etkinleştirmeden önce SSH portu izinli), `ssh.config|config.set|keys.*` (`sshd -T`, drop-in `/etc/ssh/sshd_config.d/10-atc.conf`, `sshd -t` doğrulaması, anahtarlı sudo kullanıcısı yoksa parola girişi kapatılamaz), `fail2ban.*` (`jail.d/atc.local`, `backend = systemd`). Panel adaptörü ve `/security` UI bekliyor.
- 2026-12-14 — Faz 11 temel: restic 0.20.0 resmi ikilisi `/opt/atc-server/bin/restic` (SHA256SUMS doğrulamalı `restic.install` işi; apt sürümleri v2 depo formatını okuyamadığı için reddedildi, bkz. `docs/research/restic.md`); ajan `restic.*` op'ları (parola yalnızca 0600 geçici dosyada, `--json`, çıkış kodu 3 = uyarı, SIGTERM ile iptal); panel `backups.ts` (depo spesifikasyonu `backup_repo_enc` ayarında APP_KEY ile şifreli; plan `backup_plan`: cron, kapsam, saklama politikası, haftalık `check --read-data-subset n/12`; `backup_run` tablosu `drizzle/0005`; DB dökümleri `--stdin-from-command docker exec --env-file`); kendi cron ayrıştırıcımız `cron.ts` + dakikalık `scheduler.ts` (boot'ta `hooks.server.ts`).
  - Panel SQLite kopyası `VACUUM INTO` ile alınır; canlı `panel.db` hariç tutulur.
  - UI bekliyor.
- 2026-12-14 — Faz 8 ve 9 tamam (UI ajanı Sonnet): `/docker` (kurulum kartı, kapsayıcılar/imajlar/birimler/ayarlar, `/docker/[id]` genel bakış + SSE günlük), `/databases` (oluştur + provizyon işi, kimlik bilgileri bir kez gösterilir, `/databases/[id]` genel bakış/bağlantı/yedekler/ayarlar, döküm indirme `/api/databases/[id]/dumps/[dumpId]`); ortak `action-kit.ts` denetimli eylem sarmalayıcısı, `CopyButton`. Yeni ajan op'u `docker.image.remove`. Tam E2E 202 geçti.
- 2026-12-14 — Kullanıcı kararı: içerik sütunu artık ortalanmıyor; `PageShell` bileşeni tüm sayfalarda menünün yanından sola hizalı tek sütun (max-w-6xl, md:px-8). Onay penceresi açan tüm düğmeler "…" ile biter (db/docker etiketleri düzeltildi).
- 2026-12-14 — Kullanıcı kuralı: alt ajan başlatırken kullanılan model yanıtta belirtilir (hafıza: subagent-report-model).
- 2026-12-14 — Faz 12 çekirdek: `docs/research/notifications.md`; `notify/events.ts` (kimlikli olaylar fire/resolve/notify, tekrar aralığı, yükseltme), `notify/outbox.ts` (1m/5m/15m/1h/6h yeniden deneme, >3 satır tek özet, kalıcı hata = dead), `notify/rules.ts` (disk %90 histerezisli, CPU/bellek süreli, ajan düştü/düzeldi, başarısız servis, sertifika yenileme gecikti, giriş denemeleri, güvenlik güncellemeleri, dağıtım/yedek kancaları), kanallar SMTP (nodemailer 10), Telegram (HTML), webhook (`X-ATC-Signature-256` HMAC, `{ts}.{body}`), ntfy (JSON publish), web push (web-push 4, VAPID anahtarı `vapid_keys_enc`, 404/410'da abonelik silinir, push sunucu host izin listesi); `safe-fetch.ts` SSRF (özel aralık engeli + DNS sabitleme + yönlendirme yok + 64 KB).
  - Tablolar `notification_channel|event|outbox`, `push_subscription` (`drizzle/0006`).
  - PWA: dinamik `manifest.webmanifest`, `src/service-worker/` (push + küçük önbellek), ikonlar `static/icons`, `AppHead`; `/api/push` abonelik API'si.
  - UI bekliyor.
- 2026-12-14 — Faz 13 temel: `install/update.sh` (transient systemd birimi; yedek → indir/sha256 → install.sh ile staging build + takas → sağlık doğrulaması → başarısızlıkta önceki sürüme geri dönüş; `--switch` ile eski sürüme dön), ajan `panel.update.start|status`, `panel.releases`; panel `updates.ts` (GitHub releases API `safeFetch`, şifreli token `update_source`, sürüm karşılaştırma, `update_state`). UI ve v1.0.0 sürümü bekliyor.
- 2026-12-14 — Faz 10 tamam (UI ajanı Sonnet): `/security` sekmeleri genel bakış (bulgular + durum ızgarası), güvenlik duvarı (ufw aç/kapat onaylı, kural ekle/sil, SSH portu otomatik izin), SSH (port/root girişi formu, parola girişi anahtarsız sudo kullanıcısı yokken reddedilir), kullanıcılar (parola, sudo ver/kaldır kilitlenme korumalı, SSH anahtarları), fail2ban (kurulum işi, ayarlar, yasakla/kaldır).
  - Panel ana sayfası tek amber uyarı "N güvenlik uyarısı".
  - Yeni ortak bileşenler `SelectField`, `WarnAlert`.
  - Demo VM'de Docker 29.10.2 ve restic 0.20.0 ajan üzerinden kuruldu; canlı smoke gerçek PostgreSQL oluşturur/yedekler/siler.
- 2026-12-14 — Faz 13 kurulum yolu doğrulandı: `install.sh --release <etiket|latest> [--repo] [--token-file]` GitHub Releases API'sinden `atc-server-<sürüm>.tar.gz` varlığını (özel depo için Bearer token) indirir, `.sha256` varlığıyla doğrular; demo VM'de geçici `v0.1.0-test` ön sürümüyle uçtan uca denendi (sağlık OK), sonra silindi.
  - `scripts/release.sh [--publish]` arşiv + sha256 üretir, etiketi iter ve `gh release create` çalıştırır (notlar CHANGELOG bölümünden).
  - Canlı smoke artık fail2ban'ı gerçekten kurar; bulunan iki hata düzeltildi (sshd `without-password` normalizasyonu, fail2ban soket bekleme).
- 2026-12-14 — Faz 11 tamam (UI ajanı Sonnet): `/backups` genel bakış (son/sonraki çalıştırma, depo boyutu, çalıştırmalar + günlük penceresi), anlık görüntüler (etiket filtresi, ayrı klasöre geri yükleme, DB dökümü çekme), plan (zamanlama ve kaynak anahtarları anında uygulanır; cron ön ayarları, saklama kuralı özeti, çözümlenen seçim), depo (yerel/SFTP/S3 bağlama penceresi, parola üret/kopyala + kayıp uyarısı, bağlantıyı kaldır).
  - Ana sayfa amber uyarısı son yedek başarısız / 48 saattir yedek yok durumlarını da sayar.
  - Yeni bileşen `TextareaField`.
  - Canlı smoke gerçek restic deposu açar, yedek alır ve kaldırır.
- 2026-12-14 — Faz 13 kendini güncelleme demo VM'de doğrulandı: ajan `panel.update.start {kind:'dir'}` → `install/update.sh` transient systemd birimi → derleme → servis yeniden başlatma → sağlık doğrulaması (`status: done, phase: verify`, yeni release `current`); `{kind:'release'}` ile önceki sürüme geri dönüş de doğrulandı. `npm audit --omit=dev`: 0 açık. Kalan: Ayarlar → Güncellemeler UI (GitHub'dan denetle, iş durumu sayfası, sürüm listesi + geri dön, kaynak/token), CHANGELOG, v1.0.0 etiketi ve GitHub release.
- 2026-12-14 — Faz 12 tamam (UI ajanı Sonnet): `/notifications` kanallar (ekle/düzenle penceresi tür bazlı alanlar, gizli alanlar yazma-only `SecretField`, etkin anahtarı, teslim durumu + yeniden dene, test gönder, sil), kurallar (eşikler + bildirim türleri anında uygulanır), olaylar (açık uyarılar çözüldü işaretle, son 50 olay, önem süzgeci, test bildirimi penceresi), tarayıcı (web push aç/kapat, abonelik listesi).
  - Ana sayfa amber uyarısına "N açık uyarı" satırı.
  - E2E fixture'ları artık her gezinmede hidrasyonu bekler (kök layout `data-hydrated`); tam koşudaki iki tekil "yazılan değer ezildi" hatası böylece kapandı.
  - Canlı smoke gerçek ntfy.sh yayını yapar ve geri okur.
- 2026-12-14 — Faz 13 tamam (UI ajanı Sonnet): Ayarlar → Güncellemeler sekmesi (sürüm durumu + GitHub denetimi, "Güncellemeyi başlat…" onayı, panel yeniden başlarken de süren ilerleme penceresi `/api/updates/[id]`, kurulu sürümler + "Bu sürüme dön…", kaynak deposu/erişim anahtarı/ön sürüm/günlük denetim). Günlük denetim 04:23 (`startUpdateChecks`), yeni sürümde `update.available` bildirimi, ana sayfa uyarısında "Yeni sürüm vX hazır". Tam regresyon: check 0, lint temiz, vitest 363, Playwright 241 geçti.
- 2026-12-14 — **v1.0.0 yayınlandı:** `CHANGELOG.md`, `package.json` 1.0.0, etiket `v1.0.0`, GitHub release `atc-server-1.0.0.tar.gz` + `.sha256` (`scripts/release.sh --publish`). Demo sunucu `install.sh` (latest) ile GitHub release'inden kuruldu.
- 2026-12-14 — Kullanıcı kararı: doğrulama kodu yalnızca girişte bir kez sorulur, sonrasında hiçbir işlemde sorulmaz. `/sudo` rotası, `SudoNotice`, `grantSudo`/`SUDO_TTL_MS` kaldırıldı; `requireSudo`/`sudoActive` adları kaldı ama canlı oturum yeterli (`sudo_until` sütunu kullanılmadan duruyor, göç ileri yönlü). Tekrar açılmaz.
- 2026-12-14 — Kullanıcı isteği (faz 14): GitHub hesapları eklenip yetkilendirilebilsin, depolar listelensin, uygulama oluştururken depo seçilsin; başlangıç dosyası zorunlu olmasın (ecosystem dosyasıyla birden çok süreç/worker çalıştıran uygulamalar var). Tasarım: ecosystem girdileri `<pm2Name>:<girdi>` adıyla ayrı ayrı başlatılır; hesap anahtarı yalnız GitHub API için kullanılır, klon yine uygulamanın SSH dağıtım anahtarıyla yapılır (anahtar depoya API ile eklenir).
- 2026-12-15 — Kullanıcı isteği (faz 15): canlı testteki tüm geri bildirimler göz önüne alınarak uygulama baştan sona taranacak, gözden kaçanlar düzeltilecek; Docker tarafı terminal gerekmeden (Portainer benzeri, birebir değil) yönetilebilecek; sunucunun saat/zaman dilimi gibi kendi ayarları panelden görülüp değiştirilebilecek. Bitince özet rapor.
- 2026-12-19 — **43 performans kararları:** sanal kaydırma yerine günlük satırlarına `content-visibility: auto` (satırlar sarılıp değişken yükseklikte; istemci zaten 2000 satırla sınırlı); kayıt tabloları sayfalı (en çok 200) olduğu için sanal kaydırma yok.
  - İzleme: ham örnek 2 gün, `uptime_hour` 30 gün; 24 saat grafiği hamdan.
  - Ajan ağır okuma sınırı 4 (`agent/src/limiter.ts` `HEAVY_OPS`), `docker.stats` içinde 4.
  - SSE kuyruğu 256 KB; metrik akışı en yeni değeri tutar, günlük akışı kapanır (istemci yeniden bağlanıp tekrar alır).
  - Arka plan sekmesi: akışlar 30 sn sonra kapanır.
  - Kaynak bütçesi (`scripts/resource-budget.json`): panel 120 MB anon / 200 MB RSS / %1 CPU, ajan 100 / 180 / %1, DB 200 MB; gate'te 120 sn ölçülür.
- 2026-12-15 — Canlı test geri bildirimleri uygulandı: çıkış ikon düğme (çerçevesiz), satır içi sil ikonları, ufw açılışında 80/443, dış tıklamada kapanmayan iletişim kutuları (çift tık kapatır), global yükleme çubuğu, terminal oturum listesi (tümünü kapat, kullanıcı seçimi, çıkan kabuk listeden düşer), yedek planı 4 kart + iki sütun + yol seçici, parolasız depo, iş tepsisi, veritabanı liste hücreleri, SSE anında "Canlı", günlük süzgeç etiketleri, süreç komut ipucu tek, disk yenile, güncelleme son denetim saniyeli, kullanıcı ekle/sil, pg_isready -d, yedek yükleme, kapsayıcı oluştur, Docker temizle "Tümü", veritabanı ayarları düzenlenebilir, FormDialog önce kapanır.
- 2026-12-15 — Faz 15 tamamlandı. 15a: tüm sayfalarda ortak `RefreshButton`, ikon satır eylemleri, "…" eki, satır başına ipucu yok, ham durum metinleri etiketlendi, tekrar eden mesaj anahtarı lint kuralı (`duplicate-key`). 15b Docker: kapsayıcı düzenle (yeniden oluşturma işi, yeni kimlik aldığı için iş liste sayfasında izlenir), ortam değişkenleri kartı (gizli değerler maskeli), yeniden başlatma ilkesi + ağ seçimi, birim oluştur, ağlar sekmesi (oluştur/sil), compose yığınları (`stack` tablosu, `data/stacks/<ad>/compose.yaml`, doğrula → up/down/pull/restart işleri), kapsayıcı içinde konsol sekmesi (`docker exec`, CSP terminal rotalarına /docker/<id> eklendi).
  - Panelden oluşturulan kapsayıcılar (`atc.kind=container`) veritabanı kapsayıcısı gibi korunmaz. 15c Sunucu › Ayarlar: ağ arayüzleri (salt okunur, `ip -j addr`), takas dosyası boyutu değiştir/kaldır (iş, `/swapfile` + fstab; yabancı takas dosyasına dokunulmaz), otomatik güvenlik güncellemeleri anahtarı (`20auto-upgrades`), yeniden başlat / kapat onayları.
  - Bilinen esneklik: tam paralel E2E koşusunda `auth.e2e.ts:40` ve `notifications.e2e.ts:156` ara sıra zaman aşımına düşer, tek başına geçer.
- 2026-12-15 — Faz 14 tamamlandı. 14a: `script` boş bırakılabilir; dağıtımda `start-plan.ts` sürümdeki `ecosystem.config.{cjs,js,json}` dosyasını uygulama kullanıcısıyla ayrı bir `node -e` adımında JSON'a çevirir, her girdi `app-<id>:<girdi>` adıyla pm2'de ayrı başlatılır (eski girdiler silinir), ecosystem yoksa `package.json` `start` (`node x.js` doğrudan, diğerleri `npm-cli.js start`); `app-runtime.ts` önek eşleşmesiyle tüm süreçleri toplar (en kötü durum + toplamlar), ajan `pm2.follow` önekle süzer, `pm2Name` deseni `:` kabul eder. 14b: `git_account` tablosu (göç 0008), `github.ts` (`safeFetch`, Link sayfalama, hata kodu eşlemesi, E2E sahtesi `octocat`/`hubot`), `git-accounts.ts`; Uygulamalar › Git hesapları sekmesi (ekle/yeniden doğrula/kaldır, kaldırma onayı bağlı uygulama sayısını söyler). 14c: oluşturma formunda "GitHub hesabından" (hesap → `ComboboxField` depo → dal), kaynak `{accountId, repo, deployKeyId}` taşır, anahtar `POST /repos/{repo}/keys read_only` ile eklenir; başarısızlıkta uyarı toast'ı ve dağıtım sekmesinde "Anahtarı depoya ekle"; silmede `DELETE .../keys/{id}`. 14d: cihaz akışı (`client_id`, `repo read:org`), sunucu arka planda yoklar, `/api/git/device/<id>` ile UI izler.
  - Karar: `ComboboxField` cmdk kullanmaz (bits-ui Command liste yüksekliğini inline style ile yazıyor, CSP `style-src-attr` engelliyor).
  - Dosya kaynakları `instances: 'max'` → 2 örnek.
  - Ortam değişkenlerinde `PORT` daima panelin verdiği değerdir (ecosystem girdisi ezemez).
- 2026-12-15 — **v1.1.0 yayınlandı:** faz 14 ve faz 15 birlikte; `CHANGELOG.md`, `package.json` 1.1.0, etiket `v1.1.0`, GitHub release `atc-server-1.1.0.tar.gz` + `.sha256` (`scripts/release.sh --publish`). Demo sunucu `install.sh --release latest` ile release'ten kuruldu.
- 2026-12-15 — **Tarih/saat gösterim tercihi panel genelidir** (`datetime_display` ayarı: zone, dateStyle, clock), tarayıcıya ya da kullanıcıya bağlı değil; sunucu açılışta ve kayıtta `setDateTimePrefs` ile aynı değeri kullanır, böylece SSR ve istemci metni aynıdır. Varsayılan eski davranış (UTC, yıl-ay-gün, 24 saat) olduğundan mevcut testler değişmedi. Sunucunun kendi saati (`Sunucu › Ayarlar`) ayrı bir ayardır.
- 2026-12-15 — **Her pencerede S / M / L boyut kutuları** (`Dialog.Content` içinde, kapat simgesinin solunda; `size` prop/`data-size`, bölmeler `group-data-[size=…]` ile büyür); ayrı bir boyut bileşeni yok.
  - **Sürüm klasörleri yönetimi:** Sürümler sekmesi diskteki `releases/*` klasörlerini boyutlarıyla eşler (`release-dirs.ts`), satır menüsünde "Dosyalar…" (`?release=<ad>` ile pencerede dosya yöneticisi) ve "Sil…", başlıkta "Başarısız sürümleri sil…", kayıtsız klasörler ayrı kart; güncel sürüm ve çalışan dağıtım hiçbir eylemle silinmez.
  - Dosyalar sekmesi güncel sürümde açılır (`loadFileList(url, root, start)`).
  - **Yedek çalıştırma kayıtları 500 ile sınırlı** (`pruneRuns`, her çalışmanın sonunda).
  - **Kural:** `Card.Action` birden çok düğmeyi yan yana dizer; düzen taraması `stackedHeaderActions` ile denetler.
- 2026-12-15 — **Bakım sekmesi** (`Ayarlar › Bakım`): tüm saklama sınırları tek `maintenance` ayarında (`src/lib/maintenance.ts` RECORD_LIMITS/LOG_LIMITS, `settingSchemas.maintenance`); kayıtlar `src/lib/server/maintenance.ts` (recordStatus/pruneRecords/runMaintenance), günlük dosyaları agent `logs.*` op'ları (`agent/src/ops/logs.ts`: journald drop-in `/etc/systemd/journald.conf.d/atc-server.conf`, uygulama günlüğü copy+truncate döndürme, kapsayıcı json log kırpma, journal vacuum) üzerinden `src/lib/server/log-maintenance.ts`.
  - Gece 04:45 `maintenance.prune` ikisini de çalıştırır.
  - Journal yalnızca bütün olarak temizlenebilir (journald birim bazlı silme vermez); onay metni bunu söyler.
  - **Kalıcı yollar:** `app.shared_paths` (migration 0009), dağıtımda `shared` adımı switch'ten önce `shared/<yol>`'u sürüme symlink'ler; ilk sürümdeki kopya shared'a taşınır.
  - **Başlangıç sonrası çökme tespiti:** `verifyStarted` (settleMs, test 0) pm2.describe ile errored/restart>0 görürse err.log kuyruğunu günlüğe yazıp dağıtımı düşürür.
  - **Form gruplama kuralı:** uzun formlar `FieldGroup` (başlık + açıklama + 1/2 sütun) ile kategoriye göre gruplanır; **liste başlığı kuralı:** arama kutusu (`SearchField`, sr-only etiket) ve yenile düğmesi kart başlığı satırının sağında, içerikte ayrı satır yok.
  - Demo uygulama `birlik-besi-app` çökme nedenleri: dev dizininden çalışan pm2 daemon'u (install.sh artık devralıyor), `prisma generate` eksik (tarife adımı eklendi), `uploads` dizini yok (kalıcı yol).
- 2026-12-15 — **Liste satırı düzeni kararı:** durum rozetleri her zaman adın yanında, aynı satırda (`RowTitle`); detay sayfalarında port/durum başlığın yanında (`PageHeader badges`); arama kutusu ve yenile düğmesi kart başlık satırının sonunda (`ListHeader`), telefonda açıklamanın altına tam genişlik iner. Boş arama sonucu tek mesaj (`filter_empty_*`). Her yeni liste bu üç bileşeni kullanır. Uygulama genel bakış: Süreç + Bağlı siteler `CardGrid`; `FieldGroup` grupları arasına çizgi.
- 2026-12-15 — **Ayarlar › Bağımlılıklar:** agent `deps.status` (dpkg-query + apt-cache policy, systemctl is-active, restic ikilisi vs `RESTIC_VERSION`, pm2/Node/agent sürümleri), panel `src/lib/server/deps.ts` (panel satırı `CURRENT_VERSION` + `peekUpdate`, `DependencyView.updatable`), `depsCheck` (apt-get update) ve `depsUpgrade {id}` (apt paketi için `apt.upgrade {packages:[pkg]}` işi, restic için `restic.install`); panel parçaları Güncellemeler sekmesine.
  - Fake modda sabit liste; denetim fake'te caddy güncellemesini yeniden "bulur".
  - Güvenlik duvarı açılışı mevcut kuralları kapsayan portları atlar (`enableAllowRules(port, existing)`); demo VM'deki `80/tcp`+`443/tcp`+`80,443/tcp` üçlüsü eski bir sürümün kalıntısıdır, işlevsel olarak aynı anlama gelir.
- 2026-12-15 — Sayfa düzeni standardı (kullanıcı kararı): sayfa başlığında düğme yok, yalnızca başlık + rozet/not; tabler altında; kart başlığının yanında rozetler, aynı satırın sağında ikon düğmeleri sabit sırada: arama, yenile, ekle, sonra kaydın eylemleri (düzenle, başlat/durdur, yeniden başlat, tehlikeli).
  - Hepsi ortak bileşen (`HeaderIconButton`, `RefreshButton`, `AddButton`, `ListHeader`); yenile yalnızca kartın sayfa verisini çeker.
  - Detay sayfalarının eylemleri Genel bakış kartına iner.
  - Lint `header-actions` zorunlu kılar.
  - Tek istisna: dosya düzenleyici (İndir/Kaydet form düğmeleri başlıkta).
- 2026-12-15 — **Kullanıcı kararı: 2FA isteğe bağlı.** Kurulum = anahtar + yönetici hesabı (2 adım, `SetupState.step` yalnızca 2); `user.totp_enabled=false` ile başlar.
  - Giriş: parola doğruysa ve 2FA kapalıysa `completeLogin` (`src/lib/server/auth/login.ts`) oturumu hemen açar, açıksa `/login/totp`.
  - Ayarlar › Güvenlik: `totpBegin` (gizli anahtar + QR form sonucunda), `totpEnable` (anahtar gizli alanda, kod doğrulanır, kurtarma kodları üretilir), `totpDisable`; kurtarma kodları satırı yalnızca 2FA açıkken.
  - E2E global-setup etkinleştir → kapat → parola ile giriş → yeniden etkinleştir döngüsünü koşar (süitler TOTP'li girişe devam eder).
- 2026-12-15 — Standart eklemeleri: pencere denetimleri (S/M/L + kapat) üst satırda (`dialog-content.svelte` `data-slot=dialog-controls`); gömülebilir dosya yöneticisi (`FileManager start=`, `GET /api/files/view`, `FileDialogs actionBase`); kod alanları `CodeEditor` (CodeMirror, YAML); Docker ağ düzenleme yeniden oluşturma ile (`docker.network.update`); Docker Hub araması (`docker.image.search`, `/api/docker/search`); kurulu panel sürümü silme (`panel.release.remove`, `updateRemoveRelease`).
- 2026-12-15 — Standart eklemeleri (kullanıcı geri bildirimi): `SettingRow` rozeti etiketin yanında (`badge` snippet), satır sonunda yalnızca denetim; URL'ye bağlı liste süzgeçleri tek parçalı `FilterTabs` (SegmentedControl), ayrı düğme değil; Docker Hub araması yazarken değil Enter / "İmaj bul" ile; ağ düzenlemede ad değiştirilebilir (sil + yeni adla oluştur); veritabanı parolası panelden yenilenir (`rotatePassword` işi); Redis/Valkey dökümü `--rdb -`.
- 2026-12-15 — Geri yükleme modeli (kullanıcıya açıklandı): dosya anlık görüntüleri hiçbir zaman yerine yazılmaz, `DATA_DIR/restores/<snapshot>-<zaman>` altına açılır (inceleme + elle taşıma), panelden gezilir ve "Sil…" ile kaldırılır; veritabanı anlık görüntüleri "Dökümü çek…" ile veritabanının döküm listesine iner ve oradan geri yüklenir. Redis/Valkey geri yükleme artık destekleniyor (`restoreRdb`: dosya değişimi + AOF'suz başlatma + AOF yeniden yazımı + normal yeniden oluşturma); Redis dökümü `SAVE` + `dump.rdb`, `--rdb` akışı CRC hatası verdiği için kullanılmaz.
- 2026-12-16 — Yedek temizliği (kullanıcı isteği): anlık görüntüler tek tek (satır menüsü "Sil…") ve toplu ("Tümünü sil…") silinir, her ikisi `forgetSnapshots` işi (`restic forget <id…> --prune`, 100'lük parçalar, budama yalnızca sonda); çalıştırma geçmişi "Geçmişi temizle…" ile boşalır (süren işler ve diskte duran geri yüklemeler kalır); geri yükleme dizinleri Ayarlar › Bakım › Disk kullanımı satırından toplu silinir.
- 2026-12-16 — Veritabanı ekleme (kullanıcı kararı): imaj alanı yok; motor + Docker Hub'dan okunan sürüm listesi (`listImageVersions`, `hub.docker.com` tags API, 1 saat önbellek, yalnızca düz sürüm etiketleri). Sürüm motorun sabit deposuna eklenir; başka imaj kurulamaz.
- 2026-12-16 — Sayfa açılışında çekilen verilerin incelemesi `docs/reports/sayfa-veri-yukleme-raporu.md` içinde (sayfa/sekme tabloları, doğru/eksik/fazla bulguları, öncelikli öneriler).
  - Raporla birlikte yapılanlar: anlık görüntüler sekmesinde çalıştırma listesi çekilmiyor, geri yüklemeler kendi sorgusuyla, onay sayıları gerçek sayılar, güncelleme uyarısı anında çözülüyor, ana sayfada "ATC Server'ın yükü" kartı.
  - Kalan öneriler `docs/reports/sayfa-veri-yukleme-is-listesi.md` içinde güçlü/orta/zayıf olarak iş listesine dönüştürüldü (G1–G9, O1–O11, Z1–Z10).
  - Kullanıcı kararı (2026-12-16): tamamı yapılacak; "Yenile" düğmeleri bellekten gelen veriyi önbelleği ezerek yeniler.
  - Yedi fazda uygulandı (son commit `b4bd481`); Z3 dışındaki her madde yapıldı (gerekçe iş listesinin başında).
- 2026-12-16 — Sunucuyu kapat: hesap parolası yeniden sorulur (alan `autocomplete=off`), hatalı deneme giriş sınırlayıcısına sayılır ve `server.poweroff.denied` olarak denetlenir.
- 2026-12-16 — v1.2.0 yayınlandı (veri yükleme fazları, önbellek + kapsamlı "Yenile", parola soran kapatma, ana sayfa güncelleme satırı durum kartında, pm2 `semver` override). Kullanıcı kararı: bundan sonra sürüm çıkarmaya değer iş biriktiğinde Claude karar verir ve sürümü kendisi çıkarır (sürüm kontrol listesi geçmeden asla).
- 2026-12-16 — v1.2.1 yayınlandı (kullanıcı isteği): axe erişilebilirlik taraması, açık tema kontrast düzeltmeleri, odaklanabilir tablo kapları. Tam regresyonda yalnızca bilinen aralıklı `notifications.e2e.ts:156` düştü, tek başına geçti.
- 2026-12-16 — Erişilebilirlik taraması eklendi (`e2e/a11y.e2e.ts`, axe-core, WCAG 2.2 AA, iki tema × iki proje; serious/critical düşürür). İlk tarama 50 ihlal buldu: 46 kontrast (açık tema rozet/uyarı tonları, düzeltildi), 4 klavyeyle kaydırılamayan tablo (düzeltildi). Tarama `npm run test:e2e` içinde; sürüm kontrol listesinin a11y maddesi artık karşılanıyor.
- 2026-12-16 — Karar (kullanıcı): imaj seçilince ortam değişkenleri otomatik getirilmez ve denetlenmez; alan elle doldurulur. Registry'den yalnızca portlar, birimler ve işlemci uyumu okunur (`docker.image.config`).
- 2026-12-16 — v1.3.0: Docker formlarında ortak salt okunur imaj alanı, registry'den port/birim önerisi, Komut alanı, yeniden başlama döngüsü açıklaması, NODE_ENV seçimi, dizinde terminal, package.json betikleri. E2E'de zamanlı uyarı kuralları kapalı (bildirim testinin kararsızlığı buydu). Düzeltme sonrası önce sunucuya kurulur, sonra kullanıcıya bildirilir.
- 2026-12-16 — v1.3.0 eki: kapsayıcıya birden fazla ağ (onay kutulu liste); Docker günlükleri dosya boyutu korunarak boşaltılır (truncate, motorun `tail` isteğini kilitliyordu); kilit dosyası olmayan uygulama `npm install` ile kurulur; kurulum, pm2'nin çalıştığı sürüm dizinini silmez ve bozulmuş kurulumu onarır.
- 2026-12-16 — Kullanıcı kararı: geliştirme VM'inde deneme nesneleri silinmez, her özellik denenebilsin diye `demo-` adlı nesneler eklenir (demo-web, demo-logger, demo-frontend/demo-backend ağları, demo-app).
- 2026-12-16 — Kullanıcı kararı: panelde çözümler genel olur; geliştirme VM'indeki uygulamalar yalnızca örnektir, hiçbir düzeltme tek bir uygulamaya göre yapılmaz.
- 2026-12-16 — v1.3.1 mimarisi: GitHub token'ı yalnızca panel kullanıcısının `/srv/atc-git/<uygulama>` kopyasını güncellemesinde kullanılır, uygulama o kopyadan klonlar ve çeker (`git-access.ts` syncMirror). Betiklerdeki `pm2` panele istek bırakır (`install/script-bin/pm2`, `install/script-shell`). pnpm, Yarn ve Bun `install/pm-bin` üzerinden projenin istediği sürümle çalışır. Uygulama sürecinin `PATH`'inde kendi Node'u ve bu araçlar vardır.
- 2026-12-16 — Kullanıcı kararı: GitHub hesabından kurulan uygulamalarda depoya dağıtım anahtarı eklenmez, hesabın token'ı kullanılır. Depo dosyalarına dokunulmaz; kurulamayan depo panelin hatasıdır ve panelde düzeltilir.
- 2026-12-16 — Kullanıcının sekiz gerçek deposu geliştirme VM'ine panelden, depolara dokunmadan kuruldu ve tarayıcıda doğrulandı.
- 2026-12-16 — Kapatılan sorular: Firefox giriş sorunu ve "yedeklerdeki plan tabinde" cümlesi takip edilmeyecek (kullanıcı). Ana sayfadaki yük kartının başlığı Ayarlar › Genel'deki uygulama adından gelir.
- 2026-12-16 — Kullanıcı isteğiyle UX paketi: Docker imaj seçici (Hub arama + sürüm listesi, `docker.image.tags` ajan işlemi) ve birim seçici diyalogları, tüm textarea'lar 2 satır, yedek tetikleyici rozetleri ikonsuz, uygulama genel bakışta siteler düğmesi kart başlığında; uygulama ortam sekmesinde NODE_ENV çalışma modu (production/development/özel, `node_env` sütunu, göç 0010); dosya yöneticisinde “Bu dizinde terminal aç” (`/terminal?cwd=`); uygulama Dağıt sekmesinde package.json betikleri kartı (`npm run <betik>` işi, `apps.script` denetimi).
- 2026-12-16 — Kullanıcı kararı: hiçbir etiket tire ya da eksi simgesiyle başlamaz (lint `label-dash`).
- 2026-12-16 — Caddy yapılandırmasının sahibi panel: kurulum barındırılan siteleri içeren `/etc/caddy/atc.json` dosyasını ezmez, panel her açılışta siteleri yeniden uygular (`applyCaddyOnBoot`).
- 2026-12-16 — Kullanıcı kararı: tekrar eden kod komponent olur. Bütün tablolar `RecordTable`, bütün satır menüleri `RowMenu`; elle yazılanı lint reddeder. Diğer tekrarların planı faz 20.
- 2026-12-16 — Kullanıcı kararı: Görünüm ve Oturumlar sekmeleri yok (kartları Genel ve Güvenlik sekmelerinde); panel uyarısı ana sayfanın en üstünde; Bağımlılıklar `install.sh` paketlerinin hepsini gösterir (test iki listeyi karşılaştırır).
- 2026-12-16 — Kullanıcı kararı: uzak disk protokolleri SMB, NFS, SSHFS, S3 ve WebDAV; iSCSI yok (faz 19). Sıradaki fazlar 17 → 18 → 19 → 20 → 21.
- 2026-12-16 — v1.3.2 yayınlandı (faz 16): tam E2E 331 geçti; ortak `RecordTable`/`RowMenu`, kurulum durumu denetimleri, otomatik güncelleme kartı, sitelerin Caddy'den düşmesi düzeltildi.
- 2026-12-16 — Faz 17 tamamlandı. Yama kayıtları `system.patchRuns` (`agent/src/ops/patches.ts`): `unattended-upgrades.log` ile apt geçmişi birleştirilir. Yalnızca "Starting" satırı olan çalışma apt'ın günlük indirme adımıdır (`--download-only` sonuç yazmaz), hata değildir. Dış IP ağ kartında yoksa yalnızca kullanıcı düğmeye basınca `1.1.1.1/cdn-cgi/trace` adresine sorulur ve `public_ip` ayarında saklanır.
- 2026-12-16 — Faz 18 tamamlandı (Siteler › Sertifikalar). Caddy'de sertifika silme API'si yok: ajan alan adını `automatic_https.skip` listesine alır, dosyaları `atc-replaced` altına taşır, yapılandırmayı geri yükler ve yeni dosyayı bekler (`agent/src/ops/certs.ts`). Caddy günlüğünde "will retry" görülünce ya da 2 dakika dolunca eski sertifika geri konur. Süresi dolanı Caddy 14 gün sonra siler; panelden yalnızca kullanılmayan sertifika silinebilir. Uyarı kuralı yalnızca kullanılanlara bakar.
- 2026-12-16 — Kullanıcı kararı: geliştirme sunucusundaki her şey (canlı siteler dahil) test içindir, denemede bozulması sorun değildir.
- 2026-12-16 — v1.4.0: faz 17 ve 18.
- 2026-12-17 — Faz 19 tamamlandı (uzak diskler). Plandan iki sapma: `.mount`/`.automount` yerine disk başına bir `atc-disk-<ad>.service` (kendiliğinden yeniden dener; açılışta başka servis bunu beklemez) ve SSHFS yerine rclone'un SFTP'si (parola ile yeniden bağlanma sshfs'te birlikte çalışmıyor). Bağlantı testi ayrı düğme değil, kaydetmenin ilk adımı. Araştırma: `docs/research/remote-disks.md`.
- 2026-12-17 — Geliştirme sunucusunda beş demo disk var (`demo-smb|nfs|sftp|s3|dav`); sunucu tarafları aynı makinede: samba (yalnızca loopback), nfs-kernel-server (yalnızca 127.0.0.1'e açık paylaşım), `atc-demo-remote@{sftp,webdav,s3}.service`; veriler `/srv/atc-test`.
- 2026-12-17 — v1.5.0: faz 19.
- 2026-12-17 — Faz 20a'nın ilk yarısı tamam: `SectionCard`, `PageTabs`, `href()` (`src/lib/href.ts`), `FilesDialog`; lint kuralları `raw-card`, `raw-tabs`, `app-link`. Dönüşüm 67 sayfanın 390 ve 1440 px ölçüsüyle karşılaştırıldı. Kalan: 20b, 20c.
- 2026-12-17 — Kullanıcı kararı: kopyala/taşı hedefi yazılmaz, seçilir: önce disk, sonra yalnızca klasörler; alan salt okunur (`FolderField` + `PathPickerDialog`). Uzak diskin menüsünde "Aç" klasörü pencerede gösterir.
- 2026-12-17 — Kopyalama ve taşıma tek ajan işlemi: `fs.transfer`. Diskler arası taşıma kopyala, boyutu doğrula, kaynağı sil; hata olursa hedefte yazılanlar silinir. 1,5 saniyede bitmeyen iş olarak izlenir.
- 2026-12-17 — Demo yığınlar (panelden kuruldu): `demo-wordpress` (8090), `demo-postgres-adminer` (8091), `demo-whoami-redis` (8092); portlar yalnızca 127.0.0.1.
- 2026-12-17 — v1.6.0: faz 20a (ilk yarı), hedef seçici, diskler arası aktarım, giriş sonrası 404 düzeltmesi.
- 2026-12-17 — Faz 20a tamam: formlar `src/lib/form-submit.svelte.ts` üzerinden gönderilir (`FormSubmit`: cevabı form gösterir; `PageSubmit`: cevap sayfanın `form` verisinde); lint kuralı `raw-submit`.
- 2026-12-17 — Kullanıcı kararı: panelden başlatılan hiçbir iş ve kendiliğinden çalışan hiçbir görev sunucuyu kilitlemez. Ağır işlemler `agent/src/worker.ts` (`asWorker`, `exec(..., { worker: true })`) ile çalışır; ajanın kendi yaptığı ağır iş `WORKER_OPS` listesindedir ve ayrı süreçte koşar. Docker'ın kendi derlemeleri dockerd içinde çalıştığı için bu sınırın dışındadır.
- 2026-12-17 — Faz 22: yedek depoları `backup_repo` tablosunda (`src/lib/server/backup-repos.ts`); eski tek depo geçişte `main` kimliğini alır. Dolu klasörde depo `atc-restic` alt klasöründe açılır. Depo, diskinin bağlama noktasını hatırlar; disk bağlı değilken hiçbir restic işlemi başlamaz.
- 2026-12-17 — Kullanıcı kararı: menü, sekme, düğme, etiket yazıları seçilmez (tek kural `src/routes/layout.css`); logo ve ad ana sayfaya bağlıdır (`Brand.svelte`).
- 2026-12-17 — Kullanıcı kararı: HTTPS siteyi düzenlemeden açılır (satır menüsü ve Sertifikalar sekmesi). İlk sertifika alınamazsa HTTPS geri kapanır, çünkü Caddy http ziyaretçisini açılmayan https adresine yönlendirir.
- 2026-12-17 — Kullanıcı kararı: dağıtım adımları silinmeden kapatılabilir (`recipe[].enabled`; yoksa açık sayılır). Anahtar basınca kaydedilir.
- 2026-12-17 — v1.7.0: faz 22, HTTPS anahtarı, dağıtım adımı anahtarları.
- 2026-12-17 — Kullanıcı kararı: disk yalnızca Sunucu › Diskler sayfasından eklenir. Yedek deposu eklerken yalnızca sunucudaki disklerden biri seçilir; SFTP/S3 formları kaldırıldı, eski kayıtlar çalışır.
- 2026-12-17 — Kullanıcı kararı: `/var/backups/atc-restic` her sunucuda varsayılan depodur, panelden hiçbir yolla silinemez. Parolasızdır (aynı diskte durur, kaybolan parola depoyu kullanılmaz yapar). Başka depo varken eklenirse zamanlanmış yedeğe dahil edilmez.
- 2026-12-17 — Faz 20b ve 20c tamam: `RowActions` (satır işlemleri), `SwitchRow`/`SwitchField`/`SwitchControl` (`live` ile kendi kaydeder), `RecordTable` `empty`/`query`/`match`, `Notice`, `Muted`, `NewPasswordFields`, `TerminalStatusBadge`, `dialogsOf`, `act()`. Lint kuralları: `raw-switch`, `raw-action`, `raw-filter`, `raw-alert`, `raw-muted`, `raw-action-url`. Faz 20 bitti; sırada faz 21.
- 2026-12-17 — Faz 21 tamam: DNS, yama saati, takas kullanımı, sistem dili (`agent/src/ops/host-settings.ts`). Her ayar kendi dosyasında durur (`resolved.conf.d/atc-server.conf`, `apt-daily-upgrade.timer.d/atc-server.conf`, `apt.conf.d/99zz-atc-server`, `sysctl.d/99-zz-atc-server.conf`); dosya silinince dağıtımın varsayılanı döner.
- 2026-12-17 — v1.8.0: faz 20 (ortak parçalar) ve faz 21 (DNS, yama saati, takas kullanımı, sistem dili).
- 2026-12-17 — Karar (kullanıcı): yeni bir işletim sistemi eklenmeden önce işletim sistemine özgü her şey soyutlanır. Faz 23: `agent/src/os/` (sözleşme + sürücüler + profil), kurallar ve adımlar `docs/YENI-ISLETIM-SISTEMI.md`. `ID_LIKE` ile benzer sistem kabul edilmez. Ajan işlemleri `apt.updates/upgrade` → `packages.updates/upgrade`; saklanan iş ve denetim kaydı adı `apt.upgrade` eski kayıtlar için aynı kaldı.
- 2026-12-17 — Debian 12/13 ve Ubuntu 26.04 eklendi (faz 24). Denemeler systemd kapsayıcılarında, arm64. Bulunan hatalar: Ubuntu 24.04'te ilk bağlantıdan önce `/run/sshd` yok; Debian'da `ssh.service` reload başarısız, bu yüzden restart.
- 2026-12-17 — Karar (kullanıcı): açılmış yedekten öğe öğe yerine geri yükleme yapılır; mevcut olanın yerine yedekteki geçer, bütün ilişkiler korunur (faz 25).
- 2026-12-17 — Karar (kullanıcı): yalnızca panelden oluşturulanlar yedeklenir; panel dışında elle açılmış hiçbir şey (kapsayıcı, volume) yedeğe girmez.
- 2026-12-17 — Karar (kullanıcı): bir kapsayıcıya ve yığındaki her uygulamaya ayrı ayrı web sitesi bağlanır, sitenin ayarı kapsayıcıdan kendiliğinden kaydedilir (faz 26, faz 25'ten önce).
- 2026-12-17 — v1.9.0: işletim sistemi katmanı, Debian 12/13, Ubuntu 26.04, açılmış yedek uyarısı.
- 2026-12-17 — Karar (kullanıcı): panel eklenen depoyu kendisi tanır (Node sürümü, env, kalıcı yollar, anlaşılır hata açıklaması); faz 27 olarak sıraya alındı. Sıra: genişletilmiş `test:os` → 26 → 25 → 27.
- 2026-12-17 — Genişletilmiş `test:os` beş sistemde geçti (22.04, 24.04, 26.04, Debian 12, 13). Bulunan ve düzeltilen panel hataları: start betiği olmayan projeler, pnpm 12'nin `--prod=false` seçeneğini reddetmesi, açılışta panelin ajandan önce başlaması. Projeler dal ile kurulur (panel commit sabitlemez), kurulan commit çıktıya yazılır.
- 2026-12-17 — Karar (kullanıcı): terminal tek bileşendir (`TerminalPanel`); Dosyalar'daki simge sayfadan ayrılmadan pencere açar, uygulamada uygulamanın hesabıyla. Terminal için CSP istisnası yoktur (`src/lib/xterm-csp.ts`).
- 2026-12-17 — v1.10.0: terminal penceresi, uygulama Node'u terminalde, derleme çıktısından başlatma, kapsamlı sistem denemesi.
- 2026-12-17 — Faz 26 tamam (v1.11.0). Site kapsayıcıyı adıyla hatırlar (`site.container` = yığın/servis ya da ad), adres `site.upstream` içinde tutulur ve 5 saniyede bir Docker'dan yenilenir; kapsayıcı yokken adres boşaltılır ve 503 döner, böylece başka kapsayıcıya geçen adres yayınlanmaz. Güncelleme = indir + yalnızca değişeni yeniden oluştur; veritabanlarında önce döküm. Sıradaki: faz 25.
- 2026-12-17 — Karar (kullanıcı): koyu tema panelin varsayılanıdır; README ve `docs/ekran-goruntuleri/` görüntüleri koyu temayla, 1920x1080 alınır ve görünüm değiştikçe `npm run screenshots` ile yenilenir. README'de yalnızca birkaç temel görüntü durur. Kullanıcıya istenmeden ekran görüntüsü gönderilmez.
- 2026-12-17 — Faz 25 canlı denendi (Ubuntu 22.04 sanal sunucu): site, uygulama, PostgreSQL, MariaDB, Redis, iki yığın, tek kapsayıcı ve panel ayarları yedekten yerine geldi; bilerek bozulan uygulama ve yığın yedeğinde eski hal veri kaybetmeden döndü. Mevcut hal önce kenara alınır, ancak yedekteki çalıştıktan sonra silinir.
- 2026-12-17 — Karar (kullanıcı): uygulama başına disk sınırı isteğe bağlıdır, MB/GB girilir (faz 28); PWA yerel uygulama gibi çalışır, eksik kalmaz (faz 29). Kullanıcı çevrimdışı çalışmaya gerek görmüyor (veri güvenliği).
- 2026-12-17 — Karar (kullanıcı): tehlikeli işlemlerde parola yeniden sorulmaz; oturum süresi ayarlardan seçilir (30 gün, 4 ay, süresiz gibi). 2FA, HTTPS ve SSH anahtarı kullanıcının kendi işidir.
- 2026-12-17 — Yetkisiz erişim taraması (panelin boş kopyasında 876 istek): oturumsuz ya da sahte oturumla hiçbir sayfa, API ya da form işlemi çalışmadı; bulunan sıkılaştırmalar faz 26b.
- 2026-12-18 — Faz 25 tamam (v1.12.0). Beş sistemde `test:os` 170 adım geçti (yerine geri yükleme dahil). Sıradaki: faz 26b (güvenlik), 27, 28, 29.
- 2026-12-18 — Faz 26b tamam (v1.13.0): oturum süresi ayarı (1/7/30 gün, 4 ay, süresiz; açık oturumlara uygulanır, çerez en çok 400 gün ve her ziyarette yenilenir). Oturumu biten terminal ve canlı akışlar 3 sn içinde kesilir; terminalin kabuğu da kapanır (geçerli oturumda 10 dakikalık bekleme kalır). Parola değişince diğer oturumlar kapanır. Kaynak adresi denetimi JSON isteklerine de uygulanır. HSTS 30 gün (HTTPS kapatılırken 0). Güvenlik duvarında kural silmek IPv6 eşini de siler. Tüm adreslere açık Docker portu bir bulgu (engellenmez, kullanıcı bilerek açmış olabilir).
- 2026-12-18 — Kullanıcı kararı: sürüm paketlerine kendi anahtarımızla imza atılmaz (saklanacak anahtar istenmiyor; demo sunucu her an silinebilir). Paket GitHub'dan HTTPS ile iner, sha256 ile denetlenir; koruma GitHub hesabının iki aşamalı girişine dayanır.
- 2026-12-18 — Faz 27a–27f yapıldı: depo okuma (`repo-probe`, `repo-profile`), eksik Node sürümünü dağıtımda indirme, başarısız dağıtımın nedeni (`deploy-diagnosis`), sürüm klasörüne yazılan dosyalar için uyarı ve "Kalıcı yap" (`release-writes`), seyrek ayarlar `Disclosure` ile gelişmiş bölüme. bits-ui Collapsible satır içi stil yazdığı için CSP'ye takılıyor; açılır bölümler `Disclosure` (hidden=until-found) ile yapılır. `test:os` örnek projeleri artık "Depoyu incele" önerileriyle ekler.
- 2026-12-18 — Faz 28 (uygulama disk sınırı): ext4 üzerinde günlüklü kullanıcı kotası (usrjquota, yeniden başlatmasız remount); XFS, kapsayıcı ve diğer dosya sistemleri "desteklenmiyor" olarak açıkça söylenir, panel önyükleyiciye dokunmaz. Sınır MiB olarak `app.disk_limit_mb`; kota kapalıyken sınır kaydı reddedilir. Docker/veritabanı/statik site için sınır yok, sunucu disk uyarısı kapsıyor. Araştırma: docs/research/app-disk-quota.md. Canlı doğrulandı (demo VM).
- 2026-12-18 — Karar kaydı: GitHub için varsayılan OAuth istemci kimliği gönderilmez, kullanıcı kendi OAuth uygulamasının Client ID'sini girer (kullanıcı kararı). CSRF denetimi SvelteKit'ten hook'a taşındı (panelin kendi host'u iki şemayla da kabul). restic panel kurulumunda kurulur.
- 2026-12-18 — Kullanıcı kararları: yedek planı ilk kurulumda açık ve hazır seçeneklerle gelir (her gece 03:00, doğrulama Pazar 05:00, saklama Dengeli). Anahtar ekleme iki sekmeli: Manuel (yapıştır) ve Otomatik (sunucu Ed25519 çifti üretir, gizli yarı bir kez indirilir, saklanmaz/loglanmaz). Kurulu sürümlerde sürüm notları penceresi; notlar sürüm klasöründeki CHANGELOG'dan okunur.
- 2026-12-18 — Faz 30 (sayfa yerine pencere) başladı, kullanıcı onayladı: pencere sayfadaki bileşenin kendisini kullanır, ikinci sürüm yazılmaz (Siteler › Dağıt hariç). Başka sayfanın işlemine gönderilen form `routeAction()` ile gider, `act()` URL'yi olduğu gibi bırakır; SvelteKit 3.5 enhance varsayılan olarak işlemin sayfasına geçtiği için `FormSubmit`/`PageSubmit` `navigate: false` ile günceller. İlk dört: Panel kurulum kartında yedek planı, 2FA, bildirim kanalı, Caddy.
- 2026-12-18 — Panel Caddy arkasında ziyaretçi adresini `X-Forwarded-For`'dan okur (`ADDRESS_HEADER`, `XFF_DEPTH=1`); Caddy'den gelmeyen istekte başlık soketten doldurulur (`server/client-address.mjs`).
- 2026-12-18 — Kullanıcı kararı: Node sürümü önerisi deponun aralığını karşılayan en yakın LTS'dir (hâlâ sürüm çıkan en düşük LTS hattının son yaması; 180 gündür sürüm çıkmayan hat ömrünü doldurmuş sayılır). Aralıkta LTS yoksa en yeni kararlı sürüm uyarıyla önerilir; ön sürümler hiç önerilmez (`pickNodeRelease`, panel ve ajan ortak kullanır).
- 2026-12-18 — Faz 30 tamamlandı: güncellemeler, sürüm güncellemesi, servis ve kapsayıcı günlükleri, Docker kurulumu, uzak disk ve disk sınırları da sayfa değiştirmeden pencerede ya da yerinde. Panel güncellemesinin ilerleme penceresi kapatılınca kartta "İlerlemeyi göster…" ile geri açılır (diğer işler sağ alttaki iş listesinden açılır).
- 2026-12-18 — Kullanıcı kararı (Faz 29): veri çevrimdışı saklanmaz.
  - Önbellekte yalnızca uygulamanın kendi dosyaları, simgeler ve sabit "Sunucuya ulaşılamıyor" ekranı (`/offline`, sunucudan veri yok) durur; sayfa isteği sunucuya ulaşamazsa ya da Caddy 502/504 verirse bu ekran gösterilir, `/api/health` cevap verince sayfa kendiliğinden yenilenir.
  - Yeni sürüm "Yenile" uyarısıyla devreye girer (`skip-waiting`).
  - Simge rozeti = açık (firing) uyarı sayısı.
  - Güncelleme testi ikinci derleme yerine `server/index.mjs`'teki E2E kancasıyla (`$DATA_DIR/e2e-next-worker` dosyası, yalnız sahte motorda) yeni baytlı service worker verir; tarayıcı service worker isteğinde çerez göndermez ve Playwright bu isteği yakalayamaz.
- 2026-12-18 — Test süresi incelemesi: tam kapı ~14 dk, bunun ~11 dk'sı E2E (2 çekirdek, tek işçi, testler tek veritabanını ve sahte sunucuyu paylaştığı için paralel değil). Sabit beklemeler toplam ~7 sn; sessiz zaman aşımı yok. Bulunan israf: sahte motorda her uygulama dağıtımının 3 sn bekleme süresi (18 dağıtım ≈ 54 sn) kaldırıldı. En büyük kalem her testin masaüstü + telefonda iki kez koşması (telefon ~233 sn).
- 2026-12-18 — **Telefon E2E kapsamı (kullanıcı onayı):** telefon projesi yalnızca `layout`, `a11y`, `header-standard` dosyalarının tamamını ve öteki dosyalarda `@phone` etiketli testleri koşar (yana taşma, menü çekmecesi, telefona özgü dallar; 229 → 83 test). Ekran genişliğinden bağımsız akışlar yalnızca masaüstünde koşar. Telefon düzenini sınayan her yeni test `{ tag: '@phone' }` alır (`playwright.config.ts` `PHONE_TESTS`).
- 2026-12-18 — **Telefon a11y tek tema (kullanıcı onayı):** axe taraması masaüstünde iki temada, telefonda yalnızca varsayılan koyu temada (renk/kontrast genişlikten bağımsız). Telefon ayrımının ölçülen kazancı küçük kaldı (telefon ~233 → 177 sn): kalan telefon testleri en ağırları.
- 2026-12-18 — **Sonraki işler (kullanıcı onayı):** onaylandı:
  1. git push ile otomatik dağıtım, site/uygulama erişilebilirlik izleme (HTTP kontrolü, yanıt süresi, çöktü/düzeldi bildirimi), denetim kaydı ekranı, uygulama başına kaynak geçmişi;
  2. site ayarları: www/çıplak alan yönlendirmesi + özel yönlendirmeler, parola koruması, IP kısıtı, bakım sayfası, özel başlıklar; (5) DNS sağlayıcı bağlantısı + joker sertifika; (6) faz tablosu düzeltmesi + performans bütçesi testi. Reddedildi: (4) passkey, API anahtarı, çok kullanıcı.
  3. zamanlanmış görevler ayrıntılı anlatımdan sonra onaylandı. Fazlar 31–38 (`plan.md`).
- 2026-12-18 — **Performans bütçesi (faz 31):** ölçülen aktarılan JS (brotli): Panel/Uygulamalar/Bildirimler/Dosyalar 212–226 KB (104–121 dosya), Sunucu 407 KB (162 dosya), Terminal 246 KB (en büyük dosya xterm 69 KB). Sınırlar biraz üstünde (`e2e/budget.e2e.ts`), tek dosya ≤ 80 KB. Genel kuraldaki vitrin bütçesi (120 KB) yönetim paneline uygulanmaz.
- 2026-12-19 — **Otomatik dağıtım (faz 32):** `deploy_hook` tablosu (hedef başına bir satır, rastgele URL kimliği, şifreli gizli değer).
  - `/hooks/deploy/<id>` oturumsuz açık; kimlik doğrulama imzayla: GitHub `X-Hub-Signature-256`, Gitea/Forgejo/Gogs `X-Gitea-Signature`, GitLab `X-Gitlab-Token` (sabit zamanlı).
  - Bilinmeyen kimlik hatalı imzayla aynı yanıtı alır.
  - Hatalı imza adres başına 10/10 dk'da kilit; imzalı çağrı hedef başına 30/dk.
  - Gövde ≤ 2 MiB.
  - Çapraz site yazma denetimi `/hooks/`'ta uygulanmaz (çerez taşımaz).
  - Dağıtım sürerken gelen push bellekte sıraya alınır, iş bitince yeniden başlar.
  - GitHub'a ekleme `repo` kapsamıyla (repo webhook'ları dahil); kaynak değişince eski depodaki webhook kaldırılır.
- 2026-12-19 — **Erişilebilirlik izleme (faz 33):** `uptime_check` (hedef başına bir satır, `syncChecks` her siteye ve uygulamaya kendiliğinden açar, hedefle silinir) + `uptime_sample` (30 gün).
  - Site kendi alan adından, uygulama `127.0.0.1:<port>` + sağlık yolundan; adres yalnız bu listeden seçilebilir (SSRF izin listesi).
  - Varsayılan başarı: 500'ün altındaki her yanıt (404 veren API, 401 veren korumalı site ayaktadır); beklenen durum kodu ve aranan metin isteğe bağlı.
  - Art arda 2 başarısızlıkta `site.down` (kritik), ilk başarıda çözülür; izleme durdurulunca açık uyarı çözülür.
  - Zamanlayıcı `rules.uptime` her dakika, aralığı dolanları 6'şar paralel çalıştırır; E2E sahte modunda kendiliğinden çalışmaz, alan adı `down` ile başlayan site 503 döner.
- 2026-12-19 — **Denetim günlüğü (faz 34):** ad "Denetim günlüğü" (Bakım sekmesindeki mevcut terim; plandaki "denetim kaydı" yerine, tek terim kuralı). Ayarlar'da sekme, `requireSudo` arkasında. Bölüm = eylemin ilk parçası (`src/lib/audit.ts` `AUDIT_AREAS`), eşleşmeyen "Diğer". Süzgeçler URL'de (bozuk değer atılır), sayfa 50, `audit_log_at_idx` üzerinden. CSV en çok 100 000 satır; `= + - @` ile başlayan hücreler `'` ile etkisizleştirilir; dışa aktarma da denetim günlüğüne yazılır. Sayfalama için `ListPagination` (URL bağlantılı önceki/sonraki).
- 2026-12-19 — **Genel yükleme çubuğu (kullanıcı bildirdi):** `FormSubmit`/`PageSubmit` hiç `track` etmiyordu; artık tıklamadan sayfa verisi yeniden gelene kadar `begin()` ile izleniyor ve düğme o süre `busy`.
  - `FormDialog` pencereyi `onsettled`'de (yenilemeden sonra) kapatıyor, `ConfirmButton` `onconfirm` bir söz döndürürse pencereyi o bitene kadar dönen düğmeyle açık tutuyor (`ConfirmForm` bunu `onend` ile sağlıyor).
  - Kullanıcının başlattığı tüm `fetch` okumaları `track` içinde; zamanlayıcı yoklamaları ve yazarken önizlemeler (cron önizlemesi, iş tepsisi, güncelleme ilerlemesi, cihaz kodu) kural gereği sessiz.
- 2026-12-19 — **Uygulama kaynak geçmişi (faz 35):** yalnız pm2 uygulamaları (kapsayıcıların anlık değerleri Docker sayfasında zaten var; geçmişleri kapsam dışı). `app_usage_sample` (`1m` 48 saat, `15m` sunucu ölçümleriyle aynı saklama, uygulamayla birlikte silinir). Görev `apps.usage` her dakika, E2E sahte modunda da (grafik için). Uyarı `app.memory` yalnız `max_memory` ayarlıysa: 10 dakika boyunca ≥ %85 → uyarı, < %75 → çözülür. Dönem etiketleri `src/lib/ranges.ts`'te tek yerde (`server_range_*` anahtarları).
- 2026-12-19 — **Site erişim ve yönlendirme (faz 36):** kurallar `site.rules` JSON sütununda (`siteRulesSchema`), Caddy'de sitenin rotası içinde alt rota: başlıklar → IP izin listesi (`client_ip`, 403) → bakım (503, `Retry-After: 3600`) → yönlendirmeler (`path`) → parola (`http_basic`, argon2id m=19456 t=2, `hash_cache`) → sitenin kendi işleyicileri. www ↔ çıplak ad yönlendirmesi ayrı rota ve yalnız iki ad da sitenin alan adıysa (sertifikası olmayan ada yönlendirme yapılmaz).
  - Caddy yer tutucuları (`{env.*}`) sızmasın diye kural değerlerinde `{}` reddedilir, bakım metninde HTML olarak kaçışlanır.
  - Caddy reddederse eski kurallar geri yazılır.
  - Gerçek Caddy 2.11 ile denendi (301/302, 401/200, 403, 503).
  - Site sayfası artık her site türü için açık: statik → dağıtım, sürümler, erişim, ayarlar; diğerleri → erişim, ayarlar.
  - Parola metni `plan.md`'deki bcrypt yerine argon2id (Caddy 2.10+ destekler, panel zaten argon2 kullanıyor).
- 2026-12-19 — **Faz 37 zamanlanmış görevler:** her görev bir systemd `.service` + `.timer` çifti (`atc-task-<id>`), cron değil: üst üste binme systemd tarafından engellenir (oneshot zaten çalışıyorsa tetiklenmez), zaman aşımı `TimeoutStartSec`, işçi dilimi ve düşük öncelik uygulama dağıtımlarıyla aynı.
  - Komut `/etc/atc-server/tasks/<id>.sh` (0640 root:grup) içinde, ortam `export` satırları olarak; argv'de sır yok.
  - Çalışma kaydı `+` ön/son komutlarındaki kaydedici ile `INVOCATION_ID`/`SERVICE_RESULT`/`EXIT_STATUS` (systemd 249'da denendi); çıktı günlükten `_SYSTEMD_INVOCATION_ID` ile.
  - Cron ifadesi `OnCalendar` satırlarına çevrilir (iki gün alanı birlikte kısıtlıysa iki satır, cron'un VEYA anlamı).
  - Özel ifadeler Türkçe okunmaz; yerine sonraki 5 çalışma gösterilir.
  - Crontab taşıma yalnızca kullanıcı ve elle yazılmış `/etc/cron.d` dosyaları; paket dosyaları (`dpkg -S`) ve `run-parts` satırları listelenmez.
- 2026-12-19 — **Dağıtımdan sonra başlat (kullanıcı istedi, "hem görünür yap hem seçenek ekle"):** `app.start_after_deploy` (varsayılan açık). Kapalıyken git/arşiv dağıtımı sürümü hazırlar ve `current`'ı bağlar, pm2'yi çağırmaz, sağlık denetimi atlanır; rollback/restore her zaman başlatır. Anahtar dağıtım adımlarıyla aynı `recipe` eylemiyle kaydedilir. "Başlat (pm2)" satırı son başarılı dağıtım günlüğündeki `-- start:` satırını gösterir. Dağıtım adımları varsayılan olarak açık gösterilir.
- 2026-12-19 — **Yeniden başlat = güncel ayarlarla başlat (hata düzeltmesi):** pm2 API'nin `restart(name, {updateEnv:true})` çağrısı ajanın kabuk ortamını katıyor, panelin kaydettiği ortamı değil; Ortam sekmesindeki değişiklik dağıtıma kadar sürece geçmiyordu.
  - `deploy.ts` içindeki başlatma `makeStarter` olarak dışarı alındı; `restartCurrent(row)` şu anki sürümde onu çalıştırır (`pm2.start replace`) ve `processAction` başlat/yeniden başlat için onu kullanır (sürüm yoksa ya da test sahtesinde eski `pm2 restart`).
  - Reload (küme, kesintisiz) pm2 reload olarak kaldı; penceresi ortam değişikliği için yeniden başlatın der.
  - **Çalışma ortamı penceresi:** ajan `pm2.env` op'u `/proc/<pid>/environ` okur; aynı ad tekrarında ilk değer (getenv gibi); pm2'nin kendi değişkenleri (küçük harfli adlar, `NODE_APP_INSTANCE`, `PM2_HOME`…) varsayılan gizli.
  - Kapsayıcı sayfasındaki ortam tablosu `EnvTable` bileşenine çıkarıldı ve iki yerde kullanılıyor.
- 2026-12-19 — **pm2 sürecini sil (kullanıcı istedi):** `processAction` `remove` → `appAction('delete')` + `pm2.save` (silinen süreç yeniden açılışta geri gelmesin). Not: başlatma planı her dağıtımda ve artık her başlat/yeniden başlatta yeniden çözülüyor ve plana uymayan eski süreçler siliniyor; elle silme açık bir çıkış yolu olarak eklendi. Dağıtılmış ama pm2'de süreci olmayan uygulamada Genel bakış "Başlat…" sunar (`restartCurrent`).
- 2026-12-19 — **Durum notu (sunucu donanım yükseltmesi öncesi):** 31–37 tamam ve push edildi; bugünkü kullanıcı istekleri (genel yükleyici, dağıtım adımları açık, Başlat (pm2) satırı ve "Dağıtımdan sonra başlat", çalışma ortamı penceresi, yeniden başlatmanın kaydedilen ayarları uygulaması, pm2 sürecini sil, kalıcı yapılandırma dosyalarının listede kalması) main'de.
  - **Sıradaki:** faz 38 — DNS sağlayıcı (Cloudflare API token, kullanıcıdan istenecek) + joker sertifika.
  - Karar (`docs/research/wildcard-cert.md`): Caddy ikilisine dokunulmaz; panel ACME DNS-01'i `acme-client` ile yürütür, sertifika her yenilemede yeni bir dosya yoluna yazılır ve Caddy `tls.certificates.load_files` ile yükler (aynı yapılandırma yeniden yüklenmez; yol değişmeli).
  - Sonra sürüm 1.19.0 (ekran görüntüleri, release-gate).
- 2026-12-19 — **Yapıldı (2026-12-19):** süreç düğmeleri `PageTabs` `buttons` snippet'iyle sekme satırının sağında (`apps/[id]/ProcessButtons.svelte`); "pm2 sürecini sil…" Genel bakış'ta kaldı (yıkıcı, sık kullanılmaz).
  - Bellek grafiği ölçeği = toplam RAM (`memoryScale`).
  - Eski not:  uygulama sayfasında süreç düğmeleri (Yeniden başlat, Durdur; Başlat, Yenile, pm2 sürecini sil de aynı aile) simge düğmeleri olarak sekme satırının en sağına taşınacak ve uygulamanın her sekmesinde görünecek.
  - "Çalışma ortamı…" Genel bakış'taki düğmelerin en başına gelecek.
  - Sekme bileşeni (`Tabs`/sekme satırını çizen bileşen) bir `buttons` snippet'i almalı ki başka sayfalar da aynı yeri kullanabilsin.
- 2026-12-19 — **Yapıldı (2026-12-19), güncellemede veritabanı geri alma:** fonksiyonlar `install/update.sh` içinde (ajan betiği tek dosya olarak `/run`'a kopyalar, yardımcı dosya kullanılamaz; test `ATC_UPDATE_LIB=1` ile kaynak alır: `scripts/update-rollback.test.mjs`).
  - Elle sürüm değiştirme veritabanına dokunmaz, yalnız uyarı yazar.
  - URL'den güncellemede çalışan betik eski sürümünki olduğundan koruma bir sonraki güncellemede etkinleşir.
  - Eski not: `install/update.sh` geri dönüşte yalnızca `current` bağlantısını eski sürüme çeviriyor, `panel.db`'ye dokunmuyor; yeni sürümün geriye uyumsuz migration'ı eski sürümü açılmaz bırakabilir.
  - Plan: güncelleme başındaki `backup.mjs` yedeğinin yolu durum dosyasına yazılır; eski ve yeni sürümün `drizzle/meta/_journal.json` girdileri karşılaştırılır; yeni migration varsa geri dönüşte servisler durur, yeni şemalı veritabanı `panel.db.failed-<zaman>` olarak kenara alınır (silinmez), yedekteki `panel.db` geri yüklenir, eski sürüm başlar; günlük ve güncelleme ekranı bunu yazar.
  - Kurulum aşamasındaki geri dönüş de aynı yoldan.
  - Testler: geriye uyumsuz migration'lı sahte sürümde veritabanı da döner; migration'sız sürümde veritabanına dokunulmaz.
- 2026-12-19 — **Yapıldı (2026-12-19), uptime yönlendirme:** `safeFetch` `redirects: 'return'` seçeneği (varsayılan reddet), uptime kullanır. Eski not: `judge()` beklenen durum yoksa < 500'ü başarılı sayıyor, `safeFetch()` ise 3xx'te `redirect … refused` fırlatıyor; yönlendiren sağlıklı site kapalı görünür. Plan: `safeFetch`'e yönlendirmeyi izlemeden 3xx cevabı döndüren bir seçenek (SSRF koruması aynı kalır), uptime onu kullanır ve 3xx'i durum koduyla kaydeder; webhook/push eskisi gibi reddeder. Regresyon testi.
- 2026-12-19 — **Yapıldı (2026-12-19), uptime eşitleme ve eşzamanlılık:** migration 0022 (`url_custom`, `target_on`; var olan elle girilmiş adresler SQL ile işaretlenir), kontrol başına tek uçuş.
  - Eski not: `syncChecks()` yalnız ekliyor/siliyor; alan adı, port ya da yayın durumu değişince kontrol eski adresi denemeye devam ediyor.
  - Ayrıca dakikalık görev ile "Şimdi kontrol et" aynı kontrolü aynı anda çalıştırabiliyor (çift örnek, durum/bildirim yarışı).
  - Plan: `uptime_check`'e `url_custom` (kullanıcı adresi değiştirdiyse otomatik güncelleme yapılmaz) ve `target_on` (site yayında değilse kontrol çalışmaz, ekranda "Site yayında değil"); otomatik adres değişince durum, hata sayacı ve since sıfırlanır.
  - Kontrol başına tek uçuş (`Map<id, Promise>`): süren kontrol için elle çalıştırma onun sonucunu bekler; `runCheck` durumu satırı yeniden okuyarak hesaplar.
  - Testler: adres güncellemesi ve elle adresin korunması, yayında olmayan sitenin denenmemesi, eşzamanlı iki çalıştırmada tek örnek ve tek bildirim.
- 2026-12-19 — **Yapıldı (2026-12-19), kalıcı işler:** `jobs.ts` bellek + takılabilir `JobStore` (`job-store.ts`, açılışta `setJobStore(dbJobStore())`; birim testler depo olmadan bellekte); `job`/`job_line`/`job_queue` (migration 0023); `interruptOnBoot` (iş → `JOB_INTERRUPTED`, deploy/db_dump → failed; backup_run zaten `closeInterruptedRuns`); `job-queue.ts` adlı işleyici + zod + anahtar tekilliği, webhook dağıtımları ilk kullanıcı.
  - Eski not: `jobs.ts` bütün işleri bellekte (`Map`), `deploy-hooks.ts` beklemedeki webhook dağıtımlarını bellekte (`Set`) tutuyor; yeniden başlatmada kuyruk ve günlükler kaybolur, `deploy`/`backup`/veritabanı kayıtları `running`'de takılı kalır (açılış düzeltmesi yok).
  - Plan A: `job` + günlük satırı tabloları, `startJob()` imzası aynı (35 çağrı yeri değişmez), günlük toplu yazılır, iş başına üst sınır; açılışta `running` → `interrupted` ve bağlı kayıtlar `failed` ("panel yeniden başladı").
  - Plan B: `job_queue` (kayıtlı işleyici adı + zod parametre + tekilleştirme anahtarı), webhook dağıtımları ilk kullanıcı; açılışta sırayla sürdürülür, tür başına tek iş; yarıda kesilen dağıtım kendiliğinden tekrarlanmaz.
  - Testler: yeniden başlatma benzetimi, interrupted işaretleme, tekilleştirme, günlüğün yeniden başlatmadan sonra okunması.
- 2026-12-19 — Uptime ayrı modül: menüde `/uptime` sayfası, Siteler'de sekme yok. Hiçbir şey kendiliğinden izlenmez; kullanıcı site, uygulama ya da herkese açık adres ekler (adres izlemesinde özel ağ adresleri reddedilir). Güncellemede kendiliğinden eklenmiş, hiç değiştirilmemiş izlemeler silinir.
- 2026-12-19 — v1.19.0 yayınlandı (kullanıcı kararı: önce sürüm, joker sertifika sonra). Sıradaki: faz 38 (DNS sağlayıcı + joker sertifika).
- 2026-12-19 — **Faz 40 WireGuard:** Sunucu › VPN sekmesi; kurallar genel `vpn_rule` tablosunda (site, uygulama, panel, ssh, port), site Erişim sekmesindeki ve uygulama ayarlarındaki "VPN erişimi" kartı aynı `vpnRuleSave`/`vpnRuleRemove` eylemlerine `routeAction('/server', …)` ile gönderir.
  - Kurallar güvenlik duvarı açıkken kaydedilir; panel kuralı yalnız izinli bir cihazdan VPN üzerinden, SSH kuralı ayrıca izinli bir cihaz bağlıyken.
  - VPN kapalıyken izin listesi kimseyle eşleşmez (hedefler kapalı kalır).
  - Doğrudan port: ufw `atc-vpn` etiketli kurallar (wg0'a izin önce, sonra ret) + Docker `DOCKER-USER` zincirinde `--ctorigdstport` ile düşürme, ajan açılışta geri yükler.
  - Cihazın özel anahtarı saklanmaz; dosya ve QR bir kez gösterilir.
  - Canlı denemede bulunan hata: Node'un çocuk sürece verdiği stdin bir soket, `wg syncconf wg0 /dev/stdin` her cihaz değişikliğinde 1 ile çıkıyordu; artık `bash -c 'wg syncconf "$1" <(wg-quick strip "$1")'` (regresyon testi `agent/src/ops/vpn.test.ts`).
  - VM'de demo olarak VPN, "Deneme" cihazı ve 9099/tcp kuralı bırakıldı.
  - SSH kuralı canlı VM'de denenmedi (bağlantı SSH üzerinden).
- 2026-12-19 — **Faz 41 REST API:** anahtar `atc_` + 32 bayt; yalnız SHA-256 özeti ve ilk 10 karakteri saklanır.
  - İzinler bölüm × okuma/yazma (`server`, `jobs` yalnız okuma; yazma okumayı kapsar).
  - `/api/v1` çerez ve CSRF kullanmaz, hook'ta oturum yerine anahtar konur; denetim aktörü "API: <ad>", kullanıcı kimliği anahtarı oluşturanınki.
  - Yazma uç noktaları sayfaların form işlemlerini sentetik bir POST ile çağırır (ikinci uygulama yok); `requireSudo` API anahtarında atlanır (izin kontrolü uç noktada).
  - Sınırlar: anahtar başına 120/dk, hatalı anahtarla IP başına 20/15 dk.
  - Son kullanım en fazla dakikada bir ya da adres değişince yazılır (kaynak tasarrufu).
  - OpenAPI zod şemalarından `z.toJSONSchema` ile üretilir; belge herkese açık, uç noktalar değil.
- 2026-12-19 — **Faz 42 mağaza:** Docker sekmesi yerine kendi sayfası `/store` (Docker sayfası `?tab=` sekmeleriyle dolu, mağazanın 4 sekmesi var; rota ve `?tab` karıştırılmaz).
  - Logolar yerine renkli harf karosu (üçüncü taraf markaları gönderilmez; SVG `<text>`, CSP'ye takılmaz).
  - Şablon = `app.json` + `compose.yaml`; yerleşikler `src/lib/server/store/builtin/` altında `import.meta.glob` ile pakete girer.
  - Cevaplar `.env`'de tek tırnakla (compose `$` yorumlamaz; tek tırnaklı cevap reddedilir), panelde APP_KEY ile şifreli.
  - Panel anahtarları ATC_DOMAIN/ATC_URL/ATC_STACK.
  - Web erişimi yalnız site (kapsayıcıya bağlı, HTTPS) üzerinden; yerleşikler host portu açmaz.
  - Katalog = HTTPS JSON (`safeFetch`, özel adres yok, yönlendirme yok, 2 MB), Git deposu ham adresiyle; SHA-256 sabitlenebilir.
  - Güncellemede önce yedek: `runBackup` işi takip edilir, başarısızsa güncelleme başlamaz.
  - Kaynağından silinen şablonun kurulu uygulaması çalışır, güncelleme almaz.
- 2026-12-19 — **Mağaza genişletme (kullanıcı isteği):** 16 yeni yerleşik şablon (toplam 22); hepsi arm64 + amd64 imajlı, etiketleri `docker manifest inspect` ile doğrulandı (Excalidraw yalnız amd64 olduğu, pgAdmin panel veritabanlarına ağdan ulaşamadığı için alınmadı). Şablon şeması `web.domain: optional|required`; adresinden bağlantı kuran uygulamalar zorunlu. Her web servisi portunu `expose` ile bildirir (birim testi). Docker Hub anonim çekme sınırı yüzünden gerçek kurulumla değil `docker compose config` ile doğrulandı; Grafana gerçek sistemde kurulup çalıştı.
- 2026-12-19 — **Kaynak/ölçek düzeltmeleri (kullanıcının 8 maddelik listesi):** `whileOpen` çekme tabanlı (kendi tamponu yok, `highWaterMark: 0`); ajan iptali `AsyncLocalStorage` ile (`agent/src/cancel.ts`): exec, Docker istekleri ve fs döngüleri sinyali kendiliğinden alır; ağır kuyruk en çok 64 (`busy`).
  - RateLimiter zamanlayıcısız süpürme (dakikada bir, kayıt sırasında) + 10 000 anahtar sınırı.
  - Mağaza: ayrıştırılmış şablon önbelleği kaynak parmak iziyle (katalog fetched_at + kendi şablon sayısı/son değişim), sunucu tarafı arama/sayfa (24).
  - Kullanım özeti INSERT…SELECT…GROUP BY, silme 500'lük dilim.
  - Görev geçmişi: kayıt dosyası yalnız eklenir (64 KiB'ta kırpılır), ajan dev:inode+offset imleciyle yalnız yeniyi okur, açık çalıştırmanın başında durur; imleç panelde bellekte.
  - Uptime: kalıcı 6 işçili havuz, dakika görevi beklemez, aralık başlangıçtan sayılır, oran sınırı tam (ilk kısmi saat ham örneklerden ya da ağırlıklı saat toplamından).
  - API: liste uçlarında `limit/offset` + `X-Total-Count`/`Link` (yanıt dizi kalır, geriye uyumlu), gövde akarken 64 KB sınırı.
- 2026-12-19 — **Kullanıcı kararı: kataloglar kalkıyor, yerine "Kaynaktan ekle".** Tek kutu: Docker Hub linki / imaj adı (OCI registry API → tek servisli şablon), git repo linki (compose dosyası; güncelleme `git ls-remote` ile, sağlayıcı API'si yok), doğrudan compose adresi. Yalnız standartlar (OCI distribution, Compose, git protokolü); şablon panelde kopya saklanır, kaynak kaybolsa da kurulu uygulama çalışır; güncelleme her zaman doğrulama + fark + yedek + onayla. Amaç: evrensel ve dış değişikliğe dayanıklı yöntem. 1.24.0'dan sonra yapılacak.
- 2026-12-19 — **Yedek kapsamı.** Her tablo `src/lib/server/backup-coverage.ts` içinde sınıflandırılır (panel parçası / öğeyle / yalnız tam geri yükleme / yerel); test zorunlu kılar. Sonraki adım (1.24.0 sonrası): uptime, görevler, VPN, DNS, kendi şablonlar için "Panel kayıtları" parçaları; mağaza bağı yığınla geri gelir; mağaza güncellemesi öncesi yalnız o yığın yedeklenir; API anahtarları bilerek geri yüklenmez.
- 2026-12-19 — **Kaynaktan ekle, gerçek depolarla doğrulandı:** `./data` gibi klasör bağlamaları ve `${UPLOAD_LOCATION}` gibi klasör değişkenleri adlandırılmış birime çevrilir (soru olmaz, Docker yedeğine girer); dosya bağlamaları (`./nginx.conf`) ve `.env` dışındaki `env_file` reddedilir. Dosya port yayımlamıyorsa web portu imajın `EXPOSE` bilgisinden alınır. Kesik ref listesinde varsayılan dal `HEAD` satırından okunur. Uptime Kuma, Immich, Linkwarden, awesome-compose wordpress-mysql, FreshRSS içe aktarıldı.
- 2026-12-19 — **Panel kayıtları geri yükleme parçaları:** uptime, görevler, VPN, DNS, şablonlarım eklendi.
  - Kurallar: geçmiş (örnekler, çalışmalar) yerel kalır; bu sunucuda olmayan uygulamanın görevi alınmaz; VPN panel/SSH kuralları kilitlenme riski yüzünden alınmaz, burada kurulu VPN varsa adresi/portu korunur, anahtarı farklıysa cihazlar alınmaz; DNS sertifikalarından yalnız buradaki sitelerin istedikleri alınır.
  - API anahtarları bilinçli olarak dışarıda.
  - Yığın geri yüklenince `store_install` kaydı (gerekirse kendi şablonuyla) gelir.
  - Mağaza güncellemesi öncesi yedek yalnız yığın + panel kayıtları, `partial` etiketli (restic `--group-by host,tags` sayesinde tam yedeklerin saklamasını etkilemez).
- 2026-12-19 — **Kullanıcı kararı (faz 44):** durum güncellemeleri yoklamayla değil, işlem cevabındaki yeni durumla (yerinde, mikro düzeyde) ve kendiliğinden değişimler için olay akışıyla (systemd D-Bus, docker events, panel olayları → tek SSE) yapılır.
- 2026-12-19 — **Kullanıcı istedi (faz 45):** 15 maddelik dayanıklılık/kaynak listesi; hedef hafif ve bağımsız mimariyi korumak, yeni bağımlılık yok. Sıra: 1.25.0 → 44 → 45. Gerçek AMD64 sunucuda 24/72 saatlik test kullanıcı erişimi gerektirir; o zamana kadar AMD64 kapsamı GitHub Actions ile.
- 2026-12-19 — **Kullanıcı kararı (test kriterleri, faz 45):** ARM64 demo VM: 24 ve 72 saatlik dayanıklılık, performans ve kaynak testleri. AMD64 GitHub Actions: kurulum, güncelleme, geri yükleme, uyumluluk ve kısa yük testleri. Gerçek AMD64 sunucuda uzun test: sunucu sağlanana kadar açık madde; sürümleri ve diğer işleri engellemez, ama yapılmadıkça başarılı işaretlenmez ("yapılmadı (sunucu yok)").
- 2026-12-19 — **Kullanıcı istedi (faz 46):** 11 maddelik ikinci dayanıklılık listesi (plan.md faz 46). Uzun koşular faz 46 yayınlandıktan sonra başlar; başlamış 24 saatlik koşu bu yüzden durduruldu.
- 2026-12-19 — Yük testinde bellek artışı yalnızca 30 dakika ve daha uzun koşularda değerlendirilir; kısa koşular yığının oturmasını ölçer (CI 5 dk koşusu ajanda 28,8 MB gösterdi). Uzun koşular yalnızca sürümden sonra başlar, çünkü her kapı paneli yeniden kurar.
- 2026-12-19: Faz 44 uygulaması: ajanda tek `events.follow` işlemi (PID 1 günlüğü, `docker events`, pm2 günlüğü, 15 sn'de bir `wg latest-handshakes`); panel yalnız bir tarayıcı dinlerken akışı açar (son dinleyiciden 30 sn sonra kapatır). Denetim kaydı ve biten işler kapsam olayı yayımlar (`auditArea` tek sözlük). İstemci: birim durumları yerinde (`live.unit`), diğerleri kapsamlı `invalidate`; kendi işleminin yankısı atlanır.
- 2026-12-19: Kullanıcı canlıda VPN cihazının bağlanmadığını bildirdi: bağlantı adresi Cloudflare proxy'li panel alan adıydı (172.67.x). Düzeltme: genel IP önerilir; Cloudflare/özel/çözülmeyen adres reddedilir ve uyarılır. Tanılama satırı 45p olarak sırada.
- 2026-12-19: Kullanıcı kuralı: kayıt listesi gösteren her kartta yenile ikonu (yalnız kartın kapsamı). dup-check `card-refresh` kuralı (SectionCard içinde RecordTable/DataTable/ListRows varsa RefreshButton şart; adlı `tools` parçacığı da sayılır). Paylaşılan kartlar `refreshScope` alır.
- 2026-12-19: Kullanıcı kuralı: panelin kurduğu her sistem paketi Bağımlılıklar listesinde (agent/src/os/packages.test.ts denetler); her yeni özellikte liste gözden geçirilir.
- 2026-12-19: Sırada: sayfa değişince eski sayfa verisi isteklerinin iptali (tarayıcı + sunucu yükleyici/ajan çağrısı; POST işlemleri ve paylaşılan önbellek iptal edilmez). En sonda: eşzamanlılık ve yarış durumu raporu (docs/research/), kullanıcı isteyince gösterilecek.
- 2026-12-19: 45j için ağır iş sınırı 2 seçildi. Ajan işçileri zaten ayrı slice'ta, nice 19, ionice -c3, IOWeight=10 ile çalışıyor; eklenen, panel tarafındaki sıradır. Bir ağır işin içinden başlatılan iş sırayı atlar (kilitlenme olmasın).
- 2026-12-19: 45h: restic `prune` her depoda haftada bir (`restic_pruned_at`); `forget` her yedekte. 45l: zamanlayıcı son 6 saatte kaçırdığı dakikaları telafi eder; son tık `scheduler_tick` ayarında tutulur.
- 2026-12-19: 45p: VPN tanılaması, ufw kuralının paket sayacına bakar. 0 paket: sağlayıcı güvenlik duvarı ya da yanlış adres; paket var ama el sıkışma yok: cihaz yapılandırması eski.
- 2026-12-20: Faz 46a–j tamam.
  - **Kararlar:** istek içindeki uzun işlemler `handOver` ile işe devrediliyor (1,5 sn içinde biten anında cevaplanır); ajan kaynak kilidi beklemez, reddeder (birikme ve kilitlenme yok); `quick_check` ayrı süreç yerine worker thread (ek bağımlılık yok); tam VACUUM gece değil açılışta (≤ 256 MB); zamanlanmış yedek yarıda kalırsa kendiliğinden tekrarlanmaz, bildirim gider; ajan RSS artışı ısınma olarak değerlendirildi (30 dk testte heap 20–33 MB'ta düz), yük testi belleği ilk 3 dakikadan sonra ve heap üzerinden de değerlendirir; CI'da kaynak bütçesi yük testinden önce ölçülür.
- 2026-12-20: Faz 47 başladı (kullanıcının 15 maddelik listesi). **Kullanıcı kararı (2026-12-18 kararının yerine):** sürüm paketleri imzalanır; imza anahtarı yalnızca GitHub Actions gizli değeri olarak durur, paketi GitHub Actions üretir ve imzalar, kurulum betiği imzayı `ssh-keygen -Y verify` ile doğrular (yeni bağımlılık yok); imza ya da SHA-256 yoksa kurulmaz. 24 saatlik koşu 30. dakikada durduruldu (faz 47 her kapıda VM'ye yeniden kurulum yapıyor); faz 47 yayınından sonra yeniden başlar.
- 2026-12-20: **Kullanıcı kararı:** 24 ve 72 saatlik koşular kullanıcı onay verene kadar başlatılmaz.
- 2026-12-20: İmza anahtarı geçişi: etkin + yedek anahtar (`RELEASE_SIGNING_KEY`, `RELEASE_SIGNING_KEY_NEXT`, ikisi de yalnızca GitHub'da); `scripts/release-key.mjs --rotate`. Yayın iş akışı yalnızca main'de ve CI'ı başarılı commit'i imzalar.
- 2026-12-20: Faz 49 kararları:
  1. uygulama sağlık denetimi kabul edilen durum kodlarını uygulama başına tutar; yeni uygulamalarda varsayılan 200–399, 0038 geçişiyle var olan uygulamalar 200–499'da kalır (önceki davranış; çalışan uygulamalar güncellemede birden geri alınmasın).
  2. Geri alınan sürüm aynı başlatma ve sağlık denetiminden geçmezse dağıtım "başarısız" biter.
  3. Push sırası en az bir kez çalıştırır: kayıt iş bitince silinir, iş sürerken gelen push iş bitince bir kez daha çalışır, açılışta hepsi yeniden başlar.
  4. Veritabanı geçişleri geri alınmaz; belgede yazılı.
  5. Görev kullanıcısı `atc-task` (sistem hesabı, giriş kabuğu yok) ilk kullanımda oluşturulur ve öncelikle sunulur.
  6. 20.000 öğeden büyük klasörler sıralanmadan, diskteki sırasıyla sayfalanır ve arayüz bunu söyler.
- 2026-12-20: Faz 49 kararları (ikinci grup): (a) İstemci adresi: Caddy panele `x-atc-proxy` başlığında APP_KEY'den türetilen bir HMAC gönderir; başlık yoksa `X-Forwarded-For` yok sayılır ve soket adresi kullanılır.
  - Güncellemeden sonra Caddy yapılandırması açılışta yeniden uygulanana kadar ziyaretçiler 127.0.0.1 görünür.
  - (b) Parola doğrulama: aynı anda 2, sırada 16, en çok 10 sn bekleme; aşılırsa 503, yanlış deneme sayılmaz.
  - (c) VPN son bağlantı ve toplam trafik `vpn_device` tablosunda birikir (5 dakikada bir örnek, 0040 geçişi).
  - (d) Yedeği başka veritabanına yükleme yalnızca yeni bir veritabanına yapılır; var olan başka bir veritabanının üzerine yazma seçeneği bilerek sunulmaz.
  - Yükleme başarısız olursa yeni veritabanı incelemek ya da silmek için kalır.
- 2026-12-20: 49bi: olay metni cümle olarak değil, ileti kimliği ve değerleriyle saklanır (`notification_event.text`, `notify/text.ts`, 0042 geçişi); geçmiş okuyanın dilinde, kanallar `notify_rules.language` dilinde (varsayılan tr). Günlük satırları İngilizce kalır.
- 2026-12-20: 49aq–at: `install.sh` sağlaması `.sha256sum` adıyla yayınlanır; `.sha256` yapılmaz, çünkü 1.31.0 panelleri ilk `.sha256` dosyasını paketin özeti sayar.
- 2026-12-20: Faz 50 kararları:
  1. SSH portu hiçbir yerde varsayılmaz; `sshd -T` okunamazsa VPN uygulaması ve güvenlik duvarını açma reddedilir. Dinlenen portlar `listenaddress` satırlarından okunur (çok port ve `ListenAddress host:port` dahil).
  2. Altı sabit değer ayar oldu (`notify_rules.appDiskPercent/appDiskCriticalPercent/appMemoryPercent`, `maintenance.appReleases/uptimeDays`, `nightly`, `session_max`); varsayılanlar eski değerler, geçiş gerekmez. Saklanan sürüm en az 2'dir: yayındaki ve bir önceki her zaman kalır.
  3. Oturum sınırını düşürmek açık oturumları kapatmaz, sonraki girişte uygulanır.
  4. Panelin ve ajanın ortak klasör adları `src/lib/shared/paths.ts` içindedir.
- 2026-12-20: `/files` sayfasının JavaScript sınırı 240 KB'tan 245 KB'a çıkarıldı (ölçülen 241,5 KB). 1.32.0'da 239,6 KB'tı; fark, ağ kesilince de görünebilsin diye her sayfayla yüklenen hata sayfasından geliyor.
- 2026-12-20: Faz 51 kararları:
  1. pm2 küme modu kullanılmaz; birden çok örneği `install/cluster-runner.mjs` uygulamanın hesabıyla yönetir. Örnek değişirken kapanma anında açılan bağlantı nadiren sıfırlanabilir; süren yanıtlar biter.
  2. Uygulama klasörü root'un, `logs` yalnızca panelin yazdığı klasördür; ajan açılışta var olanları düzeltir.
  3. Kapsayıcı değiştirmede eski, yenisi 3 saniye ayakta kalana kadar silinmez.
  4. Yalnızca `atc.kind=container` etiketli kapsayıcılar düzenlenir.
  5. Başka ana sürümdeki PostgreSQL verisi açılmaz; yükseltme döküm ve yükleme ile yapılır.
  6. Özeti bulunamayan imaj, kullanıcı seçmedikçe etiketle kurulmaz.
- 2026-12-20: Faz 52 kararları:
  1. Hesap kilidi, o hesapla doğru parola girilmiş adreslerde (giriş denemelerinin saklandığı süre, varsayılan 30 gün) işlemez; adres kilidi herkese işler.
  2. Zaten kimsenin giremediği bir sunucuda kilitlenme denetimi hiçbir şeyi reddetmez.
  3. Panel ya da SSH kuralı varken VPN portu değiştirilemez, çünkü cihazlardaki dosyalar eski portu taşır; VPN'i tamamen kaldırmak serbesttir, kuralları da kaldırır.
  4. Geri dönüş komutları yalnız root ile, parola hiçbir zaman komut satırında yazılmadan çalışır.
  5. Satır içi gösterilen dosyalar denetim günlüğüne yazılmaz, indirilenler yazılır.
- 2026-12-20: Layout kayması hiçbir yerde kabul edilmez: yeni veri yüklenirken eskisi soluk olarak yerinde kalır, ilk yüklemede yer son boyutuyla ayrılır. Grafikler 1.33.2'de düzeldi, kalan pencereler 1.34.0'da.
- 2026-12-20: Faz 53 kararları:
  1. Ad çözümleme `getaddrinfo` yerine iptal edilebilen `dns.Resolver` ile yapılır; `/etc/hosts` ve noktasız adlar eskisi gibi sistemden okunur. Yanıt vermeyen DNS ile "ad yok" yanıtı ayrı hatalardır; ilki kalıcı sayılmaz.
  2. DNS'in çalışıp çalışmadığı bilinen iki adla denenir; ikisi de yanıtsızsa ölçüm yapılmamış sayılır.
  3. Çökme bildirimi varsayılan açık.
  4. Uzak diskte systemd 15 dakikada en çok 4 kez dener, sonrasını ajan üstlenir (5 dk → 1 sa); reddedilen bağlantı elle yeniden bağlanana kadar denenmez.
  5. Paket listesi, yamalar kapalıyken de her gün yenilenir.
  6. Erişilebilirlik taraması `e2e/a11y.e2e.ts` yerine `e2e/sweep.e2e.ts` içindedir ve listeleri dolduran testlerden sonra çalışır.
- 2026-12-20: Kullanıcı kararı: Terminal ve Dosyalar sayfa değil penceredir, Servisler Sunucu sayfasının sekmesidir. `/files` ve `/terminal` adresleri form işlemlerini taşır ve ana sayfada pencereyi açar (kurulu uygulamanın kısayolu, giriş sayfasından dönüş); `/services` için yönlendirme yok.
- 2026-12-20: Kullanıcı isteği: Günlük, Servisler sekmesinin içinden çıktı; Sunucu sayfasında Servisler'den sonra, Ayarlar'dan önce kendi sekmesi (`?tab=journal`). Terminal, Esc ile bilerek kapanmaz (Esc kabuktaki programlarındır). İş penceresi her iş bitince sayfa verisini yeniler (`JobDialog`); sayfalar ayrıca yenilemez.
- 2026-12-21: **Kullanıcı kararı (testler etkiye göre):** bir değişiklikten sonra yalnızca etkilediği testler koşar: `npm run test:affected` (`scripts/affected-tests.mjs`): değişen dosyadan içe aktarmalar ve `fetch('/api/…')` çağrıları boyunca sayfalara çıkılır, o sayfaları açan tarayıcı testleri ve yalnız o sayfaların taraması seçilir; birim testlerinde `vitest related`.
  - Yerel yayın denetimi tür/kod denetimi, bütün birim testleri, demo sunucuya kurulum ve kaynak ölçümünü tam yapar, tarayıcı testlerinden yalnızca son sürümden beri etkilenenleri koşar.
  - Bütün tarayıcı testleri sürüm başına bir kez GitHub Actions'ta koşar; yayın onlar geçmeden çıkmaz.
  - Ortak parçalar (kök düzen, hooks, test altyapısı, yapı ayarları, arayüz takımı) değişince her şey koşar; sunucu kodu yalnızca veri olarak ulaştığı kabuk için açılış ve giriş testlerini seçer.
  - Seçimin kaçırdığını CI yakalarsa betiğe kural eklenir.
- 2026-12-21: **Kullanıcı kararı (test süresi):** CI dokuz paralel işe bölündü: `checks`, `e2e` (Playwright `--shard` 1–4), `upgrade` (son sürümden bu commit'e), `rollback` (`ROLLBACK_CASES` "1 2 3" ve "4 5"), `data` (yedek/geri yükleme, `test:real`), `load` (kaynak bütçesi, 5 dk yük).
  - Yayın denetimi önce biçim ve kural denetimi yapıp commit'i gönderir, CI hemen başlar; yerelde aynı anda yalnızca CI'ın yapamadıkları koşar: demo sunucuya (arm64) kurulum, son sürümden beri etkilenen tarayıcı testleri (bütün paneli etkileyen değişiklikte hiçbiri; onları CI koşar) ve boşta kaynak ölçümü.
  - Bu, aynı günün "ortak parçalar değişince yerelde de hepsi koşar" maddesinin yerine geçer.
- 2026-12-20: Faz 54 kararları:
  1. Veritabanı hiçbir zaman kendiliğinden geri yüklenmez; panel yalnızca dağıtımdan önce saklar ve yerini gösterir.
  2. Dağıtımdan önce yedek varsayılan olarak kapalıdır, veritabanını değiştiren adım bulununca önerilir.
  3. Ecosystem dosyasının yazdığı değer paneldeki ayarı geçer; birden çok süreçli dosyada örnek sayısı yalnızca dosyadan gelir.
  4. Kurtarma yalnızca ajan yanıt vermediğinde kendiliğinden yinelenir; sürüm sağlıksızsa bir kez denenir ve karar kullanıcıya bırakılır.
- 2026-12-20: Faz 55 kararları:
  1. Yedek sırasında durdurma varsayılan olarak kapalıdır ve öğe başına açılır; önce çalışırken ön kopya alınır, duruş yalnız farkı kopyalar.
  2. Sürüm değiştirme yerinde yükseltme değil, dökümü yeni birime yüklemektir; eski birim silinmez.
  3. SQLite `synchronous=NORMAL` kalır; kullanıcıya "oldu" denmeden önce WAL diske yazılır (`onDisk`).
- 2026-12-20: Faz 56 kararları: (1) Toplu geri yükleme güvenlik duvarı, SSH ve fail2ban'ı uygulamaz; her biri ayrı onay ister. (2) Panel kullanıcıları ve API anahtarları taşınmaz. (3) Kaldırma betiği hiçbir klasörü silmez, kalanları listeler.
- 2026-12-20: Faz 57 kararları:
  1. Özel alt modüller hesapla yalnız istenirse indirilir (varsayılan kapalı): depoya yazabilen biri, hesabın okuyabildiği başka bir depoyu alt modül olarak gösterip okuyabilirdi.
  2. Alt modül ya da LFS dosyası indirilemezse dağıtım durmaz, günlüğe `!!` satırı yazılır; çoğu proje onlarsız da çalışır.
  3. Git sunucusunun adresi yalnız https olabilir, yerel ağda olabilir; anahtar yönlendirmeyle ya da sonraki sayfa adresiyle başka sunucuya gitmez.
  4. LFS dosyaları deponun kendi sunucusundan alınır, `.lfsconfig` dikkate alınmaz.
  5. Sitenin yayımlanan klasörü `current` bağlantısının kendisidir; Caddy yapılandırması değişmez, eski sürüm kendi klasörüyle geri gelir.
- 2026-12-21: **Kullanıcı kararı:** gerçek testler (`data`) iki paralel işe bölündü: `versions` (veritabanı sürümleri, `backup-restore`, yedek/geri yükleme betikleri) ve `apps` (geri kalan bütün gerçek testler, yenileri kendiliğinden dahil). Tek makinede 12–14 dk süren iş ikiye ayrıldı; hiçbir test çıkarılmadı.
- 2026-12-21: Site önbellek yönetimi planı (Cache-Control hazır ayarları, hazır sıkıştırılmış dosyalar, Cloudflare önbellek temizleme, başlık denemesi) yazıldı; kullanıcı "şimdilik kalsın" dedi, sıradaki işlerden sonra ayrıca karar verilecek.
- 2026-12-20: Faz 58 kararları:
  1. İmaj deposu hesapları panelde şifreli, ajanda yalnız root'un okuduğu dosyada durur; root'un kendi `docker login` kayıtlarına dokunulmaz, Compose ayrı bir `DOCKER_CONFIG` ile çalışır. Depo başına bir hesap (Docker'ın kendi sınırı).
  2. Ön vekilde yalnız `X-Forwarded-For` sondan başa okunur (`trusted_proxies_strict`); `CF-Connecting-IP` kullanılmaz, çünkü Cloudflare olmayan bir vekil onu ziyaretçiden geldiği gibi geçirebilir. 2026-12-21: 1.39.0 Cloudflare'e her zaman güvenen sabit bir listeyle çıktı; 1.40.0'da ikisi birleşti: Cloudflare varsayılan açık (kapatılabilir), ek vekiller eklenebilir, başlık `X-Forwarded-For` strict. Sitelere ve panele zincir değil, yalnız ziyaretçinin adresi gider. VPN kısıtı her zaman bağlantının kendi adresine bakar.
  3. Yüklenen sertifika kapsadığı adlarda otomatik olanın yerine geçer; süresi bitince adlar otomatik sertifikaya döner.
  4. `https://` hedefte özel ağ adresinin sertifikası denetlenmez (o adrese geçerli sertifika verilmez), alan adınınki denetlenir.
  5. Yol kuralında hedefin sonundaki `/` yolu istekten çıkarır (nginx ile aynı). VPN'e kapatılmış bir uygulama, herkese açık bir sitenin yolu üzerinden de yalnız VPN'e açıktır.
- 2026-12-21: Faz 61 kararları (1.41.1):
  1. Geri yükleme günlüğünde her geri alınan adım bittiği anda `done` olarak diske yazılır; ilk başarısız adımda geri kalanlar bekler (önceki adıma bağlı olabilirler) ve günlük saklanır. Açılışta 0 s, 5 s, 30 s, 2 dk, 10 dk sonra yeniden denenir, son denemede bildirim gider; yeni bir geri yükleme önce bekleyeni bitirmeyi dener, bitiremezse başlamaz.
  2. Yalnız ajanın `not_found` cevabı "yok" sayılır; zaman aşımı ya da bağlantı hatası adımı başarısız yapar. Hem kenar hem yer doluysa adım başarısızdır, kişi karar verir.
  3. Kayıt geri alınırken silinip yeniden yazılmaz, güncellenir (yabancı anahtarlar görevleri, dump geçmişini, site bağlarını siler).
  4. Faz 58 (4) değişti: `https://` hedefte sertifika denetimi site başına bir anahtar; yalnız varsayılandan farklıysa saklanır (null = adrese göre: yalnız gerçek yerel IPv4 adresi ve localhost'ta denetlenmez).
  5. Bir yedek uygulamaları durdurmuşken önceki yedeğin yeniden deneme zamanlayıcısı hiçbir şey başlatmaz; kalanları o yedeğin sonu dener.
- 2026-12-21: Faz 61 kararları (1.42.0):
  1. Bir yedeğin parçaları restic etiketiyle değil, yedeğin sonunda yazılan `manifest` etiketli küçük bir anlık görüntüyle (16 karakterlik kimlikler, `printf` ile stdin) tanınır: her yedeğe ayrı etiket restic'in `host,tags` saklama gruplamasını tek kişilik gruplara bölerdi. Sıra: panel kaydı → manifest → zaman. Manifest listede gösterilmez, "Tümünü sil"e girmez, saklama politikası onu da siler.
  2. Açılışta sürüm değişimi ancak yeni motor cevap verirse (`answers`) tamamlanır; eski kapsayıcı yoksa geri dönülecek bir şey olmadığından tamamlanır. Geçici kapsayıcılar durdurulamazsa eski kapsayıcı başlatılmaz, kayıt kalır, `docker.swap` bildirimi gider. Silinemeyen eski kapsayıcılar `container_leftovers` ile bir sonraki açılışta kaldırılır.
  3. Compose'un Docker yapılandırması hesaplar her değiştiğinde silinir, her Compose işleminden önce yeniden yazılır.
  4. Yüklenen zincirde her sertifika imzasıyla bağlanır ve ara sertifikaların tarihleri denetlenir.
- 2026-12-21: 1.42.1: iOS app menu kept the root taller than the screen (`min-height: calc(var(--app-h) + 1px)`) while the body is pinned; the pinned body left nothing to scroll and iOS shrank the window to 894 px (user ViewportProbe: inner 956 closed, 894 open).
- 2026-12-21: 1.43.0 (user request): HTTP→HTTPS redirect is a route (`protocol: http`, skipped when `X-Forwarded-Proto: https` to avoid loops behind Cloudflare Flexible), on by default for sites with automatic HTTPS (`rules.https`) and the panel (`panel_routing` setting); Caddy adds none itself because one server listens on :80 and :443 (measured).
  - The panel's www/bare twin: the chosen canonical name goes into ORIGIN, the twin redirects to it (301) and counts as taken for sites; a routing-only change reloads Caddy without a restart.
  - One `RedirectFields` component for the panel tab and the site redirects window.
- 2026-12-21: 1.44.0 (Faz 61 low + concurrency report A,B,F,G): registry login files left out of backups (`src/lib/shared/registry-paths.ts`, re-synced after restore); an open registry still gets the login and a refusal is reported; the LFS mirror keeps only the objects `git lfs ls-files` lists for the branch tip (`git lfs prune` keeps everything in a bare mirror: all objects count as unpushed); fs.search prunes /proc /sys /dev /run and node_modules, stops after limit+2 lines and returns types from `find -printf %y`; site rollback only while `updatedAt` is what the failed action wrote; failed-certificate HTTPS-off only for the same domains; app and store record deletes in one transaction; container-site loads tracked by a change counter.
  - Signing keys move to the GitHub `release` environment (tags `v*` only): two rotations over 1.44.0 and 1.44.1, because a server only trusts keys an earlier release listed.
- 2026-12-21: 30-day server chart averaged per hour in SQL (`GROUP BY substr(at,1,13)`); metric rollup needed no change (already read in bounded steps). CI upgrade job installs the previous release with that release's own install.sh: after a key rotation this commit's install.sh no longer lists the key the previous release was signed with.
- 2026-12-21: 1.45.0 (Faz 62 review + concurrency report E): one sensitive path list (`src/lib/shared/sensitive-paths.ts`) for the restic file backup, one-stack backups and `scripts/backup.mjs`.
  - The parts list goes to restic on stdin and is named `atc-backup-manifest-<files snapshot id>.json` (a tag would split retention groups); written twice, else the run is partial; any warning part skips retention.
  - Manifest cache 64 entries / 10 min.
  - Restore journal holds replayable steps for panel parts, added records, databases, containers, compose projects and pm2 processes; old containers with set-aside volumes stay a note naming the path.
  - A journal that cannot be closed ends the run as a warning with a notice.
  - A cut version change with both containers gone rebuilds the database on the old volume (new volume kept, critical notice on failure).
  - Container leftovers are also cleared nightly (not hourly: resource-first).
  - Panel address change takes Caddy and the config back on a failed later step.
  - Certificate take-back touches only the change's own rows; trusted proxies and registry accounts change through `oneAtATime` queues.
  - The HTTP→HTTPS redirect is skipped for `X-Forwarded-Proto: https` only from trusted proxy ranges (none trusted → always redirect).
  - Ctrl+K asks `/api/search?q=` (200 ms after typing, old answer kept), at most 20 per kind. fs.search stops after 250 000 entries (`!` → truncated), two searches at once.
  - File editor compares `ino:mtimeNs:size` under a per-path queue.
  - Second key rotation: both keys in env `release`, no repo secrets.
  - Item 19 told through the CHANGELOG (no one-off notice type).
- 2026-12-21: 1.46.0 (Faz 63, 25-item review): every undo step is data (`undo-steps.ts`) run by one `takeBack` both in memory and at boot; `undo.add` awaits the disk, steps that go with a DB change are written in the same transaction (`undo.write` + `saved`).
  - Rollback stops at the first failed step, the rest waits.
  - `remove` carries the dev:ino id of what the restore made and a `keepWhile` list; panel parts journal only the rows they wrote (upsert back, never delete+insert).
  - Docker set-aside volumes and the old definition are a `docker-back` step; app restart an `app-start` step; release records set aside under a `SET_ASIDE` target id.
  - Backup outcome ok/warning/partial/failed; the parts list is validated by the read schema and needs a snapshot id.
  - Retention is computed in the panel over whole backups (restic's bucket rules, `backup-retention.ts`) and forgotten by id in groups of 100; unrecorded snapshots group by host+tags.
  - A backup of a server that already named its lists gets no time-based parts guess; the snapshot list offers a Docker copy only through the backup `partsOfBackup` confirms.
  - Panel address changes queued; a failed take-back is reported, Caddy re-applied in the background.
  - Registry sync re-handed after a lost answer, else `registry_sync_due` retried at boot and nightly.
  - File save refuses a file deleted since read and re-checks the version just before rename (a microsecond window stays: POSIX has no lock for outside writers). fs.search reads NUL-separated `find -printf`, queue of 8 with cancel.
  - Global search filters in SQL with projected columns (non-ASCII rows always read), 500 rows per kind. drizzle-kit's esbuild overridden.
  - CI `upgrade-walk`: v1.43.1 → newest release through the panel's update.sh.
- 2026-12-22: 1.47.0 (Faz 64, 17-item review): the parts of each whole backup live in `backup_set` (repo, files id, part, status; migration 0050 backfilled from backup_run), written by the backup and from manifests read; run-history clearing no longer touches them.
  - Retention groups by backup_set → manifest path → manifest read (persisted) → time only for unlisted pre-1.45 sets; a transient list read error skips retention.
  - Forget order: parts, lists, file snapshots last.
  - `keptByPolicy` prefers sets whose status is ok (unknown counts as ok) per keepLast and per period.
  - File snapshots carry a hidden `listed` tag; a listed backup without its list is `PartsLost`, never matched by time.
  - Undo runners get a sync `done()` called inside the transaction of DB steps (row, panel, deploys, delete); a journal write failure after the last step is itself a failure.
  - Row/panel steps carry per-column hashes of what was written (`undo-merge.ts`); take-back keeps columns changed since, except columns the restore's own later steps write (`FOLLOW_THE_RESTORE`). docker-back keeps the old container's env encrypted (`envEnc`) and image id (made again without pull when local); waiting volumes are filled in place, only volumes the restore added are removed.
  - Boot logs show only step label/op. panel.config.set failure rewrites the old address too.
  - Manifest reads at most 2 at once; snapshots page waits 5 s for them. execLines: optional `onError` for stderr, SIGKILL 5 s after SIGTERM, resolve -1 5 s later; fs.search reports `incomplete`.
  - SQLite `atc_fold()` = foldText; global search filters every query in SQL.
  - `perf-compare` workflow (manual) measures releases one after another on one runner.
  - Item 17 (2026-12-22, perf-compare run 50916049405, one runner): 1.45.0 p95 36/32 ms, api 10/9; 1.46.0 p95 37/35, api 10/10; panel loop p99 ~6 ms both.
  - No regression: the CI load job of 1.46.0 (p95 61, loop p99 15.1) ran on a slower runner; release-to-release CI p95 spread is 30–52 ms on unchanged code.
  - Second run 50921493344 (one slower runner, all three in a row): p95 1.45.0 72/64, 1.46.0 69/62, 1.47.0 65/60 ms; api 18–20 all; idle panel rss 117.3/118.1/119.4 MB, cpu 0.5% all.
  - The same 1.45.0 code measured 32–36 ms on the first runner: the runner decides, the releases do not differ.
- 2026-12-22: 1.48.0 (Faz 65, 12-item review of 1.47.0): retention never guesses parts by time: a backup whose list is lost (PartsLost) is kept whole (head + its time neighbours) and named in the retention log; the manifest carries the backup outcome (`status`), written to backup_set when read; retention ranks ok < unknown < not ok (`rank`), unknown no longer counts as whole.
  - `retention_pending` (per repo) is written before the first forget and finished first by the next run.
  - A part without a snapshot id fails; no file snapshot fails the list of parts.
  - Manual forget drops backup_set rows and marks their sets partial; retention reconciles backup_set with the repo list (only below the 1000 list limit).
  - Manifest read queue capped at 16 waiting, readers abortable (the backups view aborts after answering), cache evicts settled reads only.
  - Panel undo steps are marked done after applyPart (the DB part repeats safely through the hashes); records the restore added are deleted only when unchanged since (row and panel steps, settings too). docker-back keeps `imageRef` (digest) for containers and `images` (service → digest or id) for stacks; the old one is made with the id, else the digest, else the step fails (no tag fallback); stack pins are written for the create and the compose file is put back. freshFolder: only not_found means absent.
  - Agent: the AbortController is registered before resourcesOf; cancelled before start = `cancelled`, the op never runs. perf-compare records exit codes; `scripts/perf-verdict.mjs` fails on missing measurements and service failures (5xx, failed requests, restarts, missing answers), budget overages are warnings.
- 2026-12-22: 1.49.0 (Faz 66, 14-item review of 1.48.0; item 14 = 24/72 h soaks and AMD64, still waiting for approval/server).
  - Docker rollback of a stack: the old images are pinned in `.atc-old-images.yaml` beside compose.yaml; create AND up use it (down uses compose.yaml), the stack's own file is never written, the pinned file goes after up; checked on the real engine by `scripts/docker-old-images-check.sh` (CI checks job; compose up from the stack's own file after a pinned create runs the moved tag: the 1.48.0 bug).
  - Retention: onDisk after writing `retention_pending`; restic 0.20 forgets nothing (exit 1) for a list with one missing id, so pending ids not in a cut list are looked up one by one (`restic.snapshots` `ids`); a prune owed by a cut run runs with nothing new (`restic.forget-snapshots` with no ids = `restic prune`); while any listed backup has a lost list, loose snapshots (not warm) are kept.
  - Stack backups' file snapshots get `only:<stack>` (not `stack:<name>`: that tag finds the Docker parts in a restore); seriesOf adds it from the stack folder path for older ones.
  - Manifests read for the first time: parts named but gone make the set `partial` when the list is complete; with a possibly cut list nothing is recorded (read again by retention with `complete`). deleteRestore ignores only not_found; clearRestores goes on, reports what failed and the bytes really freed.
  - A stopped database left running after its dump adds a warning part. soak.mjs writes `findings` ({kind budget|failure, code, text}); perf-verdict checks the shape of both measurements, reads exit-codes.txt (anything but 1 = crash), "no 429" is a failure.
- 2026-12-22: 1.50.0 (Faz 67, 9-item review of 1.49.0; item 9 = soaks, still waiting).
  - Agent answers are capped at 1 MiB (MAX_FRAME_BYTES): retention lists every snapshot through `restic.snapshot-list` (no --latest; `progress` events of 500, result = count; the panel refuses an incomplete list), so reconcile, pending and manifests work on the whole repository (`complete: true`); the per-id lookup of 1.49.0 is gone.
  - Manifest reads dump into their own temp file. backup_set lookups (partsOf, filesOfParts) by repository.
  - `retention_prune_due` (per repo) is set before the first forget and cleared after a prune; a run with nothing new prunes when it is set. resource-budget --json carries `over`; perf-verdict reports idle overages and fails an exit 1 its measurement does not explain.
  - Real stack rollback test (`e2e-real/stack-rollback.real.spec.ts`: two services on images built here, backup, redeploy, tag moved, restore whose up fails on a taken port, rollback) found two more bugs: on the containerd image store an image built here has a repo digest, so a restore after its tag moved pulled the digest from a registry that never had it (pull access denied) and ended; and the rollback compared full image ids with the 12-hex ids of the image list.
  - `localImage()` resolves a digest or id to what is here (the digest, else the image id with that content); "pull access denied"/"repository does not exist" count as gone.
  - The test fails on 1.48.0 and 1.49.0 code and on a mutation that ups from compose.yaml.
- 2026-12-22: 1.51.0 (Faz 68, 7-item review of 1.50.0; item 7 = soaks, still waiting).
  - The agent reads `restic snapshots --json` as it streams (`JsonArrayReader` in agent/src/ops/restic-list.ts; `onStdout` in runRestic, no whole buffer) and sends `progress` pages bounded by count (500) and bytes (MAX_FRAME_BYTES/4); a cut output or an element over MAX_FRAME_BYTES/2 fails the read.
  - `restic.snapshots` (`--latest`) is gone: the Backups page reads the whole list through `restic.snapshot-list` (tags as one AND filter) and shows pages of 50 (`pageOf`, `?page=`, ListPagination); the panel needs the whole list there anyway to tie Docker copies to their backups.
  - Delete-all covers the whole filter; actions look one snapshot up with `restic.snapshot` (restic exit_error "no matching ID found" = none).
  - Decided: no agent-side page op, because the view needs the whole list.
  - `pinImages` returns `{ yaml, missed }`: a pinned service without its own `image:` gets one inserted (a key of its own beats `<<:` merges and `extends`, checked with `docker compose config`); a service written on one line (`web: *base`, flow) is `missed` and restore, rollback and store rollback stop; a pin for a service not in the file changes nothing.
  - The docker-back journal keeps `running` (stack: services; container: boolean); `startOld` starts only those (all → `up`; none → only created); older journals start everything.
  - Real tests: stack-rollback now has an anchored service stopped by hand (stays `created`, old image), and it fails on "always up" and "no insert" mutations; snapshot-list.real (400 snapshots × 40 paths of ~450 chars, 7.1 MB): 29 pages, largest 247 KB, 0.8 s, agent holds at most 0.7 MB vs 21.6 MB read whole.
  - Slow remote repositories (SFTP/S3) are not measured: no such server here.
- 2026-12-22: 1.52.0 (Faz 69, 4-item review of 1.51.0; item 4 = soaks, still waiting).
  - The compose line reader reads quoted keys (`"worker":`, `'db':`).
  - Every pinned file is checked against compose's own reading before anything is made from it: `docker compose config` → `resolvedImages` → `notPinned` (restore `createPinned`, rollback `writeOldImages`, store rollback through the new `resolved` step = `stackImages`); a service compose would start with another image stops the step.
  - The docker-back journal keeps `runningContainers` (names, each replica its own; 1.51.0's `running` services still read); an old stack is always created to the end in the rollback (`compose create` keeps existing containers and states and adds only the missing ones: checked on the real engine with 3 replicas), then only the named containers start (all → `up`).
  - The real stack-rollback test has 2 replicas of the anchored service, one stopped by hand; it fails when the state is kept per service.
  - The snapshots cache keeps 3 repositories' lists. snapshot-list.real also goes through the installed agent's socket into the panel's listSnapshots: 400 snapshots (7.1 MB restic output) in 0.9 s, the panel holds 0.5 MB (paths repeat across snapshots, as real backups' do).
- 2026-12-22 (1.52.0, same release): the gate caught the terminal layout check failing on two connected sessions (`.first()` now).
  - CI caught a real UI race twice (1.51.0 and 1.52.0): an InlineSave field is `$derived` from the page data, so the refresh of the previous save landed after the next pick and put the saved value back (button grey).
  - `Edited` (src/lib/edited.svelte.ts) keeps the user's change until it is saved (`settle` through InlineSave's `onsaved`); used for session length, session limit and the server time zone.
  - The idle budget failed on CI measuring the agent's first minute (cgroup: 0.78% first minute, 0.43% after, locally): `resource-budget.mjs` now waits until both services are 60 s old (`scripts/lib/settle.mjs`), the limits unchanged.
- 2026-12-22: whole-project analysis (six read-only subagents, report in ~/atc-server-analiz-raporu.md, private).
  - User decision: do every finding except re-authentication for sensitive actions, API keys on password change and database passwords on argv.
  - Phases AE–AK in the plan. 1.53.0 (Faz 70): upload chunk 512 KiB derived from `UPLOAD_CHUNK_BYTES` (a 1 MiB chunk was a 1.4 MB frame; the agent closed the shared connection; proven on the live agent, regression test over the real socket); `rewriteOwnFile` for authorized_keys (folder opened O_NOFOLLOW, everything through the handle); `onItself` (O_PATH) for fs.chmod/fs.chown, a link refused for chmod and lchown'ed for chown; sqlite.putBack sets owner and mode on the open handle; compose review reads `config --no-env-resolution` (falls back when the flag is unknown) and refuses env_file/label_file/build contexts outside the project, `container:` namespaces and `..` in absolute bind sources (verified on Compose 5.8.1: it keeps `..`, and inlines env_file without the flag); fallbackHost pattern and single-line env values; second-factor day limit (20 per day, 12 h); origin scheme when SESSION_SECURE; theme redirect through safeNext; Edited for locale, swappiness, patch times and database settings, syncForm for notification rules.
  - Not done on purpose: SYS_TIME/SYSLOG in the root capability list (not root-equivalent, would stop time-sync containers); hiding the version in /api/health (the restart wait in the browser reads it).
- 2026-12-22: 1.54.0 (Faz 71), second batch of the analysis: terminals of an account start through setpriv (own groups only); fs.extract drops archive owner and mode; the agent updates only from /opt/atc-server/releases; Node, restic and rclone sums pinned in the product; workers of a previous agent stopped at agent start; at most 1024 requests in flight per connection and a duplicate id refused; pull-based downloads (1 MiB pieces) and paged audit CSV; panel unit MemoryHigh=512M/MemoryMax=1G; alert rules no longer count as a watching page; security scan every 30 minutes; remotedisk.status `pending: false` for the rules; prepared backup copies made as .part and swept after a week; log redaction; every toast goes through `src/lib/toast.ts` (errors 8 s); English plurals through Paraglide variants (Turkish stays single-form); skip link; tabs 36/40 px.
  - User requests of the same day: "Kök klasör" of the new-app dialog moved to the advanced settings; VPN device state under the name on phones.
  - Not done on purpose: building as root (native modules need lifecycle scripts, the package is signed); moving the update record out of the data folder (risk to the update transaction); webhook URLs write-only (single admin).
- 2026-12-22: also in 1.54.0 (its first CI run was red: a longer error message covered a button on the phone).
  - Found by the new soak file transfers: adapter-node's default BODY_SIZE_LIMIT (512 KB) refused every larger upload since the first release; `server/body-limit.mjs` keeps 1 MiB for forms and API calls, uploads and hooks count for themselves.
  - `atc-git` account for fetching with a Git account's token and for reading a repository before its app exists (made by the agent at its start; an old mirror is handed over on its next use); `src/lib/server/fake.ts` is the only reader of ATC_E2E_FAKE_STATS and production refuses it unless the key is the E2E one; `audit-coverage.spec.ts` (every action reaches the audit log or says why not: nothing was missing); `fs-contract.test.ts` (stand-in and agent answer alike); light scheduler tasks written together; at most 200 event streams; `os-matrix.yml` (five systems, amd64 and arm64, weekly and on installer changes); idle budget over 330 s; soak `--transfers`.
  - Decided not to do: `noUncheckedIndexedAccess` in the panel (533 places, looked at the parsers of foreign input: every index is bounded by its loop or its pattern, so it would only add `!`); retries in the browser tests (they hide real races).
- 2026-12-22: 1.55.0 (Faz 72).
  - The first run of `os-matrix.yml` found what one operating system in CI had hidden: systemd-run 259 (Ubuntu 26.04) replaces `${…}` in the arguments; the agent tries `--expand-environment=no` at its start and uses it where systemd knows it (`chooseExpansion`), a step of the OS test covers it.
  - `localectl` was refused on Debian 13; the retry added for it was a wrong diagnosis: Debian forbids it by D-Bus policy, so 1.55.1 sets the language with `update-locale` (`Locales.use`).
  - `error-text.ts`: `errMessage` for logs and audit, `errText` for pages.
  - A refused large body is read to its end so the client sees the 413. ops.ts, backups.ts and the agent's docker.ts were split by area in 1.54.0; `backupTo` and `runDeploy` stay single functions on purpose (one linear sequence with a shared undo state).
  - No unit tests were added for the panel's docker.ts and app-actions.ts: the browser tests of apps and Docker cover them.
- 2026-12-22: 1.56.0 (Faz 73), eighth review.
  - The line of sign-ins from known addresses has its own end (`HASH_FIRST_QUEUE`); a refused throwaway hash is made again; `holdWorkers` keeps heavy work back until the cgroup of the workers' slice is empty (`endLeftovers`: stop, SIGKILL, look again; the agent answers light requests after 15 s at most); `archive-use.ts` counts readers of an opened backup, the sweep skips it and a deletion waits 15 s, then refuses; pins are checked against `docker compose config` whenever there are pins, for a stack before anything is stopped, and a tag passes while it names the image of the pin; table `second_factor_lock` (a day's wrong codes survive a restart, cleared by a right code, by setting two-step sign-in up or off and by recover.mjs).
  - The locks of 15 minutes stay in memory on purpose.
  - Measured (e2e-real/snapshot-list, five repositories of 7 MB of restic output at once): panel RSS +50 to 58 MB, nothing held afterwards, agent +37 to 65 MB, a cancel ends every restic process.
  - Waiting on the user: 24h/72h soaks.
- 2026-12-22: 1.57.0 (Faz 74), ninth review (two lists, 18 items).
  - `closeArchive` keeps readers out from the first look to the end of a deletion; `RateLimiter.reserve`/`reserveSecondFactor` hold a place while a check runs (nothing counted when the hashes are busy); `user.auth_version` goes into the pending sign-in and is compared at every last step (`pendingLogin`, `completeLogin`, `verifySecondFactor`), recover.mjs raises it; temporary compose files have random names; `server/session-watch.mjs` (one question at a time, 15 s without a yes ends the connection, not the shell); `letGoOfParts` marks backups partial with each group; `schedule_state.failed_in_a_row`; agent `workers` state in `agent.ping` -> alert `agent.workers`; without systemd-run heavy work runs under nice/ionice/choom on purpose (refusing it would stop the backups); `LEFTOVER_CONFLICTS` (a new fs op must be put in it or in the test's list of reads); `SnapshotList` keeps each text once, 64 MB per list and for the cache together; `RESTIC_READS` 2.
  - Found by the new power-cut test: a finished restore was not on the disk (`fs.sync`, `wholeOnDisk` before the journal ends).
  - Measured on the VM (e2e-real/memory-mix: five big repositories, 40 sign-ins, two backups, a Docker build): 426 MB together, a hosted app's p95 15 -> 20 ms.
  - Waiting on the user: 24h/72h soaks.
- 2026-12-22: 1.58.0 (Faz 75), tenth review.
  - Workers started without systemd-run carry `ATC_BACKGROUND_WORKER` in their environment and `endLeftovers` finds them through /proc; `fs.sync` skips only what is not there (its folder counts) and fails on any other answer; `conflictsWithLeftovers` looks at the action (remove, delete), a new Docker op must be put in the list or in the test's list of open ones; every snapshot list (being read, cached, in a job) books its memory in one ledger of 128 MB, 64 MB for a page's, `releaseList` gives it back; jobs read lean lists (no figures), so retention, restore and delete-all work on repositories too big for the page; `unchanged(row)` guards 2FA setup, recovery codes and the password; `backup_set.unchecked` is written before each group of a deletion.
  - New CI job `memory`: the whole system with Docker, an app and PostgreSQL in 1 GB without swap (VM: at most 423 MB that cannot be taken back, nothing ended by the kernel, app p95 8 -> 7 ms).
  - Waiting on the user: 24h/72h soaks.
- 2026-12-22: 1.59.0 (Faz 76), eleventh review.
  - A stray worker is a process in the control group of the agent's own service that carries this server's secret mark (`/run/atc-server/worker-mark`), and its start time is looked at again before each signal; `useList` counts a snapshot list until its last user is done; `repoTurns` (operations given to a repository) replaces looking twice whether one runs; the 1 GB test signs in as strangers (the earlier ones carried the administrator's cookie and never reached a hash: the 1.58.0 numbers were without that load) and repeats the mix for MINUTES (ten in CI, an hour each week on amd64 and arm64); its memory verdict compares two long rests, because Docker and Node give memory back minutes later.
  - Comparisons of releases on one machine are kept in docs/reports/performans-karsilastirmalari.md.
  - Waiting on the user: 24h/72h soaks.
- 2026-12-23: 1.60.0 (Faz 77).
  - A test container of ours filled the demo server's disk; decided with the user: work that fills a disk is refused below a reserve (`disk-room.ts`: 5 %, 512 MB to 3 GB, at most a tenth) and stopped at half of it (`disk-guard.ts`, code `no_space`, a look every 200 ms); compose `up` and build steps are "soft" (a rollback runs them too): never refused by the agent, the panel asks before a deploy, a stack start and a backup (`needRoom`).
  - The panel's database keeps 12 MB of written free pages and a grown log (`db/reserve.ts`, through a connection of its own: the panel's cache would keep 13 MB of it), so signing in works on a full disk; prune without repacking on a nearly full one; the disk tile of the home page opens what takes the space.
  - Twelfth review: the workers' mark is worked out from the machine and its start (nothing to lose), marks of 1.57–1.59 are known too, tried in the `upgrade` job (`old-workers-check.sh`); the release notes say how the long tests ended (`long-tests-outcome.sh`), they do not hold a release back; the 1 GB test reads the live objects of the panel and the agent after a collection (`node-heap.mjs`), names added programs and stops before it fills the disk under it.
  - The panel's copy for a backup is made on a thread of its own with `VACUUM INTO` (`copyAside`, db/care.ts): through the panel's connection its page cache took the whole file, 26 MB with the reserve in it, and kept it (1 GB test after warm-up: 98 → 74 MB).
  - An hour of the 1 GB test (189 rounds, before that fix): +4 MB, +2 processes, no kind of program added.
- 2026-12-23: 1.61.0 (Faz 78), twelfth list's follow-up (10 items on 1.60.0; 9 = hour runs, 10 = 72 h soaks, waiting for approval and servers).
  - `Holds` (disk-room.ts) keeps what running work is known to write, per disk, decided and taken in one step: uploads (from begin to end, looked at with each piece, 30 idle minutes, notes in `/var/cache/atc-server/uploads` for an agent that ended), copies and moves from their own progress (a rename reports none, so it is never stopped), updates (900 MB; measured 714).
  - Disks are asked by `disk-ask.ts`: network ones by a process, one open question per disk, growing pauses, at most two threads of ours.
  - `install/update.sh` watches its disks until the switch is recorded; `--switch` is never refused.
  - A panel started on a full disk could not open its database (the -shm is made anew): `<db>-room` gives a start its room back, `growLog` takes it at once, the nightly checkpoint keeps the log's length when the disk is short.
  - `disk.parts` (one `du`, innermost folder first, main disk only, Docker's data-root).
  - The guard is no quota: docs say so.
- 2026-12-23: 1.62.0 (Faz 79), review of 1.61.0 (9 items; 8 = hour and speed runs of the release, 9 = 72 h soaks, waiting).
  - `disk-ask.ts`: every local question takes one of two thread places from its start; none within 250 ms: asked by a process, four at most; a late disk is not asked by another path.
  - A worker operation asks the agent for its room (`ctx.room`, answered over stdin) before its first byte; a rename never asks.
  - `Holds.ask` takes a fresh answer and counts what was given back since the question as held. update.sh: `disk_watched` runs functions too (own process group by `set -m`); backup, database copy, download and unpacking go through `watched`.
  - Upload notes carry the file system (`fileSystemAt`: mount point, type, `stat -f` id or network source) and go only when the file is known to be gone; tried every ten minutes.
  - `keepReserve` writes on its own thread (`db/thread.ts`), its data made before the lock: longest hold 49 -> 15 ms.
  - `disk.parts` reads du's messages: parts not read whole are `incomplete`.
- 2026-12-23: 1.62.1 (Faz 80), found by the release's own system runs (Ubuntu 24.04 amd64 red twice: `ssh.service` "start request repeated too quickly", shown as "a fatal signal was delivered to the control process"). systemd refuses the sixth start of a unit in ten seconds; Ubuntu's `ssh.socket` is `RequiredBy=ssh.service`, so a port change starts the service twice (socket restart takes it along, then the agent's own restart) and the third change in a row left service and socket failed: no SSH at all, reproduced in a clean container (4 changes: both failed, connection refused on both ports).
  - Decision: every start the agent makes on somebody's order forgets the count first (`agent/src/os/units.ts` `forgetStarts` = `systemctl reset-failed`, one call for all units; a unit not loaded answers 1 and is ignored): SSH, the Services page's start/restart, fail2ban, WireGuard and its DNS, systemd-resolved, journald, Docker, pm2, the panel, scheduled tasks, the patch timer.
  - `units.test.ts` reads the agent's sources and fails on a `systemctl` start with no forgetting in the twelve lines before it (18 on the old code).
  - `restartSshOrGoBack`: when sshd starts with neither the new nor the earlier settings the op answers `ssh_down` and the Security page says that nobody can sign in and which command shows why (before: "systemctl exited with 1").
  - System run step `ssh settings changed over and over`: six port changes and six other changes in a row, SSH answers after each.
  - Not done on purpose: skipping the second restart where the socket already restarted the service (not knowable across distributions; harmless once the count is forgotten).
- 2026-12-23: whole-project audit on 1.62.1, asked for by the owner ("ne eksik varsa hepsini raporlayalım ve planlara alalım"). 28 areas read by subagents under read-only rules (18 topics, then 10 more for the files the first readers said they had not reached); every finding read again in the code by a second subagent told to refute it. 474 raw findings, 3 dropped (two already decided, one already done), 27 merged as the same cause: 444 distinct (P0 3, P1 60, P2 167, P3 214).
  - Grouped into Faz 81 to 103 (`plan.md`, "Tarama 2026-12-23"); the item lists and their evidence stay in the owner's private plan until the release that carries each fix.
  - Faz 81 (the three P0) goes first, as its own fix release; which of the other phases are done, and in what order, is the owner's decision.
  - Models: six first-round areas were read by Fable at the owner's one-time request; after "O zaman fable olmasın taramalar" every other read and every verification ran on Opus or Sonnet with plain subagents.
- 2026-12-23: the owner approved every phase of the audit ("Tamam bunların hepsini yap haber ver"): Faz 81 to 103 are done in order, each as a release with its regression tests. The eight owner decisions outside the phases (24 h and 72 h soaks, an amd64 server, the cache plan, independence from GitHub, the larger feature requests) still wait for a separate word.
- 2026-12-23: 1.62.2 (Faz 81), the three P0 of the audit and what stood beside them.
  1. Node files: the archives carry the builder's uid, and root unpacking them kept it; `--no-same-owner` in `install.sh` and `runtime.install`, `chown -hR root` after every install, and `ownRuntimes()` at each start of the agent for servers already installed (`doctor` checks, the system tests hand the folders to another uid and expect them back after a restart). One install per version at a time (`oneAtATime`), unpacked beside the target and renamed, so a cut install is never listed as a version.
  2. `server/upgrade.mjs`: the upgrade listener reads the target without throwing and holds an error listener while the session is asked for.
  3. Kept paths (`shared-paths.ts`): the rule is "the release holds files of its own at the path" (content, not time: times miss files after a rollback, a restore or a copy that keeps them), asked by one shell function in the deploy, the overview and the settings.
     - A fetched release is refused while the running one holds such files ("make persistent" moves them; the settings do not take the path by name and offer the same button); going back is never refused, as before.
     - Of two copies the one that gives way goes to `shared/.replaced/<release>/`, and a release that is deleted hands over what it still held.
     - Found while fixing, not in the audit: with a folder and a path inside it both kept, the inner one was removed through the link just made for the outer one (only the outer one stays on the list, `outerPaths`, and the step never works through a link out of the release); an app that saves by renaming a new file over the old one puts a real file where the link was, and each deploy brought the old copy back (now refused with the reason; such apps keep the folder).
     - `.ssh`, `.before-deploy` and `.replaced` are the panel's under shared/.
     - A cut rollback or restore no longer has its release removed at the next start (`fetchedAndNeverGood`).
- 2026-12-24: 1.62.3 (Faz 82), the 16 findings about the server, the agent and the network. Decisions:
  1. Root at work in a folder somebody else writes to goes through open handles (`agent/src/pinned.ts`): the folder is opened once, entries are reached below the handle and the last name is never followed; saving a file, recursive modes (`fs.chmodTree`, a worker of its own), copies and moves use it.
  2. An archive is opened in a new folder inside the destination that only root enters and its content is moved into place entry by entry; what stands in the way is found before anything moves, and what an agent that ended in the middle left is removed at the next start.
  3. The variables of an application never reach a program of root: the chain in front of the account's own process runs with `ROOT_ENV`, the variables wait in a file on a memory disk that only root and the account read, and the last step (perl, part of every Debian and Ubuntu) puts them in place and becomes the command; never as arguments. `LD_*` names are not refused (an application may need one): the Environment tab warns.
  4. A published port of a compose file that names no address is bound to 127.0.0.1 by a second compose file at `up`/`create` (asked of Compose first, because an old one cannot merge it and would publish twice; then the log says the port is open); whoever wants every address writes `0.0.0.0:`. New Docker installations get the same default for every later network (`default-network-opts`). Existing stacks change at their next start: that is the point of the fix, the CHANGELOG says how to open a port on purpose.
  5. Trial ("deneme süresi", `agent/src/undo.ts`): a change to SSH or the firewall that can shut the administrator out is armed before it is made and goes back unless it is kept; SSH 10 minutes, firewall 5.
     - Kept only by the administrator's own click: a connection that arrives proves nothing about who made it or whether the panel is reachable.
     - The going back is a transient timer of systemd that runs `agent.mjs --undo <area>` and needs neither the panel nor a running agent; the agent has its own clock as a second way and finishes at its start what a restart interrupted.
     - Later changes inside a trial extend it and keep the earliest state.
     - Changes the VPN makes to its own guards are not on trial (they have their own lock-out check and follow rules edited elsewhere); SSH and firewall settings put back from a backup are, and the job says so.
     - `uninstall.sh` ends a pending trial and keeps what is in force: nothing may change the settings later with nobody there to be told.
  6. Node versions for apps: the list of sums has to carry a signature of Node's release team, checked by gpgv against a keyring that ships with the product (`install/node-release-keys.gpg`, the 30 keys that both nodejs/release-keys and the README of nodejs/node name; `scripts/node-release-keys.sh` writes it and `--check` says before a release whether Node names other keys).
     - A signature with a key that is not in the list refuses the installation instead of warning: whoever answers for nodejs.org could sign with a key of their own, and a warning would be all that stood in the way.
     - A key that has expired since counts (the keyring is the one of the day of the release, and old Node versions are signed with keys that ran out); a revoked key, an expired signature and more than one signature do not. gpgv is added by `install.sh` and by the agent where it is missing. gpgv's exit code is not used (0 for a revoked key): its status lines are.
  7. Pictures: no page of `SHOTS` looks different in its normal state (the new notices show in special states only), so `npm run screenshots` was not rerun; the trial notices, dialogs and the finding were photographed ad hoc at 390 and 1440 px and looked at.
  8. The system tests got real checks for this phase: a change nobody keeps (the real timer, with the agent stopped and across its restart), files through links with the real worker, a published port seen from a second network namespace (bound to 127.0.0.1 without an address; closed by a VPN guard, open and reported when the chain is flushed, closed again when Docker restarts, and kept closed by the unit `uninstall.sh` leaves), and a Node version installed with and without the shipped keys.
- 2026-12-24: the owner: the system test on the five clean systems (`npm run test:os`) is skipped for now; a release is tried on the local server (the gate's install) and by CI. It is run later, on the owner's word; releases from 1.62.4 on went out without it, and its new cases (a site with a password, HTTPS without a domain) have not run yet.
- 2026-12-24: the owner approved the nine changes to how tests run ("Bunların tamamını yapalım"), done after 1.62.4 and before Faz 84:
  1. the memory and load jobs leave the run of every push and run at a release tag and nightly;
  2. the browser tests in six parts balanced by their time;
  3. the data job in two;
  4. a lint that runs folder by folder, so that it fits this machine;
  5. the selection of affected tests knows the test helpers (`e2e/auth.ts`, the fake agent, the dependency list);
  6. the system test takes one base and one case;
  7. the system test in CI, five bases side by side, weekly and at a tag;
  8. tests that depend on time or load are found and made steady;
  9. the `e2e-real/` tests in a weekly CI job. Locally only the affected browser tests run, also for a panel-wide change; the whole run is CI's.
- 2026-12-24: the nine changes to how tests run, done (shipped with 1.62.4, whose first CI run was red because the rollback check looked for a fixed first line of the health route that 1.62.4 changed: the check now breaks the route through `scripts/lib/break-health.mjs`, whatever the route takes, and stops when it cannot).
  1. `nightly.yml`: the load test with the idle budget and the ten minutes in 1 GB run each night, at a tag and by hand, no longer on every push; a release does not wait for them (the gate measures the idle budget on the release itself, `os-matrix.yml` runs the hour in 1 GB for the tag).
  2. The browser tests run in six parts dealt by the seconds each file took (`scripts/lib/e2e-shards.mjs`, `E2E_SHARD=n/6`, `e2e/durations.json` written by `scripts/e2e-durations.mjs` from the logs of a run): Playwright's own `--shard` cut by the number of tests, one part took ten minutes and another three. The sweep of every page on the desktop is a part by itself (217 s), the others about 197 s.
  3. The `data` job runs on three machines (`versions`, `writes`, `apps`).
  4. `npm run lint:changed` (`scripts/lint-parts.mjs`): ESLint over the files changed since the last release in processes of 60 files, because the whole project at once needs 4 GB; `--all` for every file. CI still lints the whole at once.
  5. A helper of the browser tests is no whole-panel change any more: it picks the tests that use it, the stand-in agent picks the pages that ask the agent for the operations it changed, and a whole-panel change still runs the tests of the changed parts and of signing in here (`local` in the plan, `--skip-full`).
  6. `CASES='a|b' npm run test:os -- debian:13` runs the named cases only, with the setup they stand on; an unknown name fails. The same by hand in GitHub (inputs `base` and `cases` of `os-matrix.yml`).
  7. Was there already: `os-matrix.yml` runs the five systems on both processor kinds each week and for every tag, and writes the outcome into the notes of the release; so the system test the owner set aside on this server still runs for every release, after it.
  8. Bounds that stood close to the measured time are moved away from it (`names.spec.ts`), heap measurements use a full collection (1.62.4), and a real intermittent failure of the system test is fixed: `sshd -t` met the moment in which a restart of SSH had taken `/run/sshd` away (Ubuntu 26.04 arm64, `Missing privilege separation directory`); the folder is made again and the program asked once more, three times at most.
  9. The real tests leave themselves out where the agent or the engine is missing: CI now fails when one was left out (`scripts/none-skipped.sh`), and `os-matrix.yml` runs all of them on arm64 each week and for every tag (every push runs them on amd64).
- 2026-12-24: 1.62.4 (Faz 83), the 24 findings about the web face, the proxy in front and what comes from outside. Decisions:
  1. The password of a site is checked by the panel: Caddy asks it before it serves anything of the site (forward auth, `passwordRoute`; the rule travels signed in a header, `server/site-rule.mjs`).
     - One hash at a time on a line of its own (`HashLine`), 8 wait up to 5 s, the tenth wrong try of an address at a site locks it there for 15 minutes; `sites.password.fail` in the audit log and the event `site.password` at the failed-logins threshold.
     - A protected site is closed while the panel is down (accepted: the alternative was the hole); the uninstall turns the configuration back to Caddy's own check (`install/caddy-standalone.mjs`).
     - Caddy's unit gets `Restart=on-failure`, `RestartSec=2` and `MemoryMax=50%`, which is one restart of Caddy at the update.
  2. Names that begin with a dot are hidden in every static site and static app, `.well-known` at the top excepted: one rule (`src/lib/shared/site-hidden.ts`).
  3. Trust in Cloudflare is `auto` by default, which overrides "Cloudflare default on" of 2026-12-21: trusted while a served name resolves to an address of Cloudflare, looked at twice an hour and after every change of the sites; a server in use keeps the old trust until the first answered look (migration 0058); look-ups that stay unanswered change nothing.
     - The owner may require Cloudflare's client certificate: a pasted authority (at most 8, checked for being one and for its end), a TLS connection policy by `remote_ip` and a redirect of plain HTTP from those addresses.
     - No security finding for "Cloudflare unproven": the notice on the proxy tab and the documentation say it; a finding would stay on the home page of everybody behind Cloudflare who has no certificate of their own.
     - `/api/health` gives its deep answer only to a request that came straight to the panel's port (`DIRECT_HEADER`), never for a forwarded address.
  4. A panel on plain http: a session is bound to the address it was opened from (IPv4 the same address, IPv6 the same /64; a session without an address passes; it is not deleted, the sign-in page says why it asks again), and the finding `panel_plain_http` (high, first).
     - HTTPS without a domain: Caddy's own authority signs for one address, the one the request that turns it on was sent to (behind a cloud NAT no network card has it; Caddy answers a connection that names no host with the certificate of the address it arrived at first, so only one is made and `default_sni` names it); a save at another address moves the panel there; every session ends when the panel moves from http to HTTPS; the root certificate can be downloaded (`caddy.authority`); what the own authority signed is left out of the certificate list and its warnings; `setup.mjs` keeps the address at updates (`panelOrigin`: an update had written `http://` beside cookies marked for HTTPS) and asks its HTTPS question without a domain too; `setup.mjs --no-ssl --yes` is the documented way back.
     - Not chosen: HTTPS without a domain as the default of a new installation (the first thing a new owner would see is a browser warning; the finding and KURULUM.md say what to do).
     - Under HTTPS the cookie is `__Host-atc_session`; a session opened before the update is taken once under the old name (`host_cookie_since`, migration 0059).
     - Found on the way: an emptied panel domain kept the old name as the address (`http://name` with no domain), so a domain could never be taken off; it now goes back to an address of the server.
  5. Lines that a request without a session writes to the audit log: 20 for an address in 15 minutes, the rest counted into one line; refused attempts of a locked address or name are only counted (`audit-guest.ts`). Names typed at the sign-in that are no account are not kept (migration 0057).
  6. A site, a path or a container target that is the panel's own port on an address of this server is refused (`caddy/panel-target.ts`).
  7. A site whose rules cannot be read answers 503 instead of opening.
  8. Bodies: 64 KB for forms read before a sign-in, 1 MB for other forms; the webhook looks at its lock and id first and holds 8 bodies at most; a time for each kind of body instead of Node's five minutes for a request (bellek-5 of Faz 84 is done with it).
  9. The agent hands job output to the panel in slices with a limit of lines and bytes (`output-flow.ts`), every reader of lines uses one splitter with a cap (`lines.ts`), archive listings are read line by line, and run folders an ended agent left are swept at the start (`run-sweep.ts`).
  10. Uploaded deploy archives wait in a folder only root writes to.
     - (12) Review of the whole change by a subagent (Opus) before the release, every finding checked in the code first: the terminal upgrade settles the visitor's address itself (it never passed the request listener, so a local program could name any address and the binding of (4) did not hold for a terminal); `strict_sni_host: false` beside the client certificate (Caddy turns it on by itself and then answers 421 to a panel opened by address; tried on 2.11.9); the start configuration of `setup.mjs` has HTTPS without a domain too (a new installation with `--ssl` could not finish its setup); limits by address count the /64 on IPv6 (`security/network.ts`: sign-in, API key, setup token, site password, guest audit lines); the lines a request without a session causes have a bound of their own in the audit log (`GUEST_ACTIONS`, 50 000 each, index 0060), so they cannot push out what administrators did; a look at the names takes Cloudflare's carried-over trust back only when every name answered, and asks `www.` below a name with a star; sessions of plain http end at the first start over HTTPS whichever way the panel got there (`sessionsFollowScheme`, setting `sessions_secure`); requests that share one hash count as one wrong password; a session shown from another address keeps its cookie.
  11. API: unknown query fields are refused, an id has a set of characters, a write to a record that is not there answers 404, a static deploy of a site of another kind 409.
- 2026-12-24: 1.62.5 (Faz 84), the 22 findings about outages and crashes (two of them, the Caddy restart rule and the upload time limit, went out with 1.62.4). Decisions:
  1. An answer of the agent that is longer than a frame fails its own call only: the reader of the panel skips it and keeps the connection; log answers are cut to the newest lines that fit 512 KiB.
  2. `OOMPolicy=continue` on the pm2 and agent units.
  3. Package upgrades run in a transient unit of their own (`atc-packages.service`) that outlives the agent; the panel reattaches by the offset of the log, and a panel update is refused while one runs. Scheduled tasks run in `system-atctask.slice`, not among the workers the agent ends.
  4. A restart of the panel or the agent that nobody asked for is found by systemd's `NRestarts` per boot and told with the reason systemd wrote (`process.restarted`); rejected promises nobody handled are counted, written down and survived, an error thrown out of a listener ends the process in order (`server/process-guard.mjs`).
  5. The watchdog is a timer of systemd with a script of Node's own modules (`install/watchdog.mjs`), not `WatchdogSec`: Node has no datagram socket for `sd_notify`, and `systemd-notify` from a child loses messages on older systemd.
     - It counts only a question that was taken and not answered, three minutes in a row, never a unit younger than two minutes or one that does not listen yet (the panel moves its database before it listens); it ends the main process with SIGKILL and leaves the start to `Restart=always`.
     - The agent puts its units in place at each start, so no update script had to change; a release from before it leaves them quiet through `ConditionPathExists`.
  6. The panel's memory ceiling is a drop-in written by the agent from the memory of the server (40 % / 50 %, between 320 and 512 MB and up to 1 GB); the agent has no cgroup ceiling, because its unit holds the terminals of the administrators: it watches its own RSS (30 % soft when idle, 40 % hard, three looks in a row) and ends itself for systemd to start it again.
  7. A step of a job ends at most two seconds after its own process, whatever still holds its output, and its scope is stopped; `job.runSteps` takes its lock before the first wait.
  8. `exec` and the workers go from SIGTERM to SIGKILL after three seconds and settle when the process is gone; `docker exec` marks its command with a variable and ends it by that mark from the host, since ending the client leaves the command running in the container; a cancelled `docker exec` now fails as `cancelled` where the client's exit code 0 used to read as success.
  9. Rollback steps run under `cleanup()`, away from the signal of the cancelled operation.
  10. Rows dated ahead of the clock are skipped by the roll-ups. Shipped without the local system test (owner's decision of 2026-12-24).
- 2026-12-24: 1.62.6 (Faz 85), the 23 findings about backups and restores. Decisions:
  1. A backup to a repository on a remote disk (SFTP, S3, WebDAV) counts as taken once the disk has nothing left to upload; a stalled upload (10 min without one file) ends the backup with a warning and retention is skipped that night; `disk.uploads` tells after an hour.
  2. Retention runs after every outcome but `failed`, and always keeps the newest whole backup.
  3. The weekly check ends with a rehearsal (`backup-rehearsal.ts`): parts on record must be in the repository, the panel database copy is read out and opened, an empty dump is a problem; a finding fails the check. No scratch restore of the data itself: it would need the disk space of a backup every week.
  4. Stale locks are removed before every restic job by the agent (only locks whose process is gone); `--retry-lock 5m` for the rest. The Turkish text for a lock error was not added: the cause is removed instead.
  5. Certificates Caddy obtained are not in the backup, documented and listed after a full restore, instead of backing up Caddy's storage: a restored account key on two servers gets both rate-limited, and Caddy obtains new ones by itself.
  6. A renamed server is known by its former names (`former_hostnames`), not by an id tag on snapshots: a tag would split the series already in every repository.
  7. `npm run restore` refuses a database of a newer release; the boot of the panel does not (`assertNotNewer` tried and removed): the rollback of an update legitimately starts an older release on a newer database.
  8. A SQLite file without WAL that is written to all the time is copied in one go only when that takes under 2 s by the measured speed; otherwise the file is reported and WAL advised.
  9. The folder of the remote disks' plain credentials is in `SENSITIVE_PATHS`; a spec walks the sources so that a new `/etc/atc-server/...` path is either sensitive or listed with its reason.
  10. The server part of a full backup carries users (keys, sudo, quota), time zone, swap and automatic updates; a restore only adds what is missing and never sets a password.
  11. restic runs without a cache for a repository on a local disk; caches unused for a week are swept at agent start; Settings › Maintenance clears them.
- 2026-12-25: acik-isler-12: the owner confirmed on the iPhone that the black strip under the menu is gone, so the measuring aid (`ViewportProbe`, five taps on the version in the menu) is removed; the fix itself (`pwa-viewport.ts`, the `data-ios-app` rules) and its tests stay. Nothing visible changes: it goes out with the next release.
- 2026-12-25: after 1.62.31, not released yet: a review of the VPN guards and of the errors of a page left early (6 items, all confirmed and fixed). Decisions:
  1. `dockerFaults` reads the IPv4 and the IPv6 table each by itself; a missing IPv4 chain no longer ends the look, and `writeDockerGuards` closes IPv6 before it says so.
  2. IPv6 without `ip6tables` is "not known". What is known to be open is said also when the rest is not known.
  3. `os/rule-path.ts` walks the whole filter table from INPUT or FORWARD to the chain of the guards: a chain nothing leads to closes nothing, and an ACCEPT before it counts. ACCEPTs for loopback, containers and other tunnels (Tailscale) do not. `vpn.apply` mends ufw's own rules only (`inputRules(true)`): what stands before them is the administrator's.
  4. `applyVpnSaid` is what every change uses; guards that do not stand are a `warning` of a change that is done, never a failure that takes it back (the firewall may be off by choice).
  5. The VPN tab shows open, shut and unread ports; `vpn_ports_unread` is a finding.
  6. `givenUp` and `hooks.client.ts` are gone: since 1.62.31 the request given up is answered in the `fetch` wrapper, so nothing had to be guessed from an error's time. What the browser cuts because the whole document is left (`beforeunload`) fails 10 s later: never heard when the document goes, told when it stays. A refresh of the page shown that is given up answers "nothing new", no longer a redirect to itself: one that had started after the click led back to the page left (seen in `backups.e2e.ts`).
- 2026-12-25: after 1.62.31, not released yet: the same review looked at again; items 1 to 5 stand. One gap in item 2 closed: `dockerFaults` took an `ip6tables` that failed (its lock was held) for a kernel without IPv6, so the guards could count as in place unchecked. Only a kernel without `/proc/net/if_inet6` has no such path now (`hasIpv6` in `os/files.ts`); anything else is "not known" and `vpn_reapply` stays owed. The owner keeps the long runs (items 6 and 7: perf-compare, os-matrix, nightly) postponed.
- 2026-12-25: 1.62.31, review of 1.62.30 (7 items; 1 to 5 confirmed in the code and fixed, 6 and 7 are long runs the owner postponed). Decisions:
  1. `vpn-guard-state.ts` walks a chain as a packet does and says `set`, `open` or `shut` for a guard; `vpn.status` asks it for ufw's input chains and for DOCKER-USER, IPv4 and IPv6 each. An administrator's own rule for one address is their exception and does not count as open.
  2. With the host's firewall off every guarded port is reported open (`firewallOff`), `applyVpnChecked` refuses and `vpn_reapply` stays owed; the firewall is never turned on for the owner, and saving the VPN is still allowed.
  3. `vpn.apply` takes out and sets again the ufw rules of the ports whose guard the chains in force do not hold, the others keep theirs meanwhile; a port that only shuts a device out keeps its drop.
  4. `tellUndone` calls `onDisk` before the agent is told, and does not tell it when the disk refuses: a repeated notice is better than a lost retry. The retry is every 10 minutes at the latest (was 30).
  5. `stillWanted` in `outbox.ts` holds waiting rows to the channel's choice of now: what it no longer wants is deleted, and while the choice does not read rows wait 15 minutes at a time, a day at most.
  6. `disk-ask.ts` resolves the path with `realpath` as a process when both threads are busy, and names the disk after that.
  7. Found by the first CI run of this release (`backups.e2e.ts`, a lost click): a page-data request given up on navigation reached SvelteKit as a failure, whose way out is loading the old page from the server; `nav-abort.ts` answers it with a redirect to its own page, which an overtaken load drops.
- 2026-12-25: 1.62.30, review of 1.62.29 (12 items; 1 to 10 confirmed in the code and fixed, 11 and 12 are long runs that wait for the owner). Decisions:
  1. `disk-ask.ts` dropped `files`/`ffree` of a local `statfs`, so the inode guard of the audit never worked on a local disk; the test now goes through the measurement.
  2. `disk_short` of `install/update.sh` counts entries as `disk-room.ts` does (bytes per entry first, the product would overflow).
  3. `setSessionDays` ends what had ended before it extends, in one transaction.
  4. `sessionsFollowScheme` is one transaction.
  5. An upload to a remote disk watches the folder where files wait (`uploadCaches`), like every other operation; its size is not held there.
  6. `roomAt` asks the parent only after ENOENT/ENOTDIR; after any other error nobody can tell, and the guard refuses nothing, as for a disk that does not answer.
  7. `vpn_reapply` is written before the agent is told that an undone change was announced; tried at once and after 1, 2, 4… up to 30 minutes, checked with `vpn.status` (`applyVpnChecked`), critical alert `security.undone`/`vpn` meanwhile. The ufw side is taken from the apply's own success: `vpn.status` reports only Docker's chain.
  8. Changes the decision of 1.62.28 (8): a channel whose filter does not read gets nothing but the alert about it (`filter:<id>`, critical), no longer "all events".
  9. Changes the decision of 1.62.25 (1): WebKit holds a release; `webkit.yml` runs on every change of `package.json`, `release.sh` waits for it before the tag and `release.yml` before signing.
  10. The outcome line names the real tests on arm64; with `os-matrix.yml` switched off the notes say the long tests were not run (they said "running" for good since the workflow was switched off on 2026-12-24).
- 2026-12-25: 1.62.29 (Faz 102, kod-mimari-2, and Faz 103, the 16 findings about the documents). Decisions:
  1. `backupTo` is split into `backup-writer.ts` (what one run writes and marks) and `backup-sources.ts` (how one source is read while it runs), retention into `applyRetention`; `runDeploy` into `fetchRelease`, `keepShared`, `runRecipe` and `deploy-checks.ts`. A stop asked for while retention was being skipped now ends the backup as stopped. The commit of a deploy that fails after the clone stays in its record (`onCommit`, test).
  2. New documents: veritabanlari, sunucu, izleme-ve-gorevler; their pages link to them (`DOCS`).
  3. `screenshot-list.spec.ts` holds SHOTS to every tab of every page and record; 23 entries added, the pictures themselves are not taken (switched off since 1.62.11).
  4. `uninstall-list.test.mjs`: every folder of the panel named in the code stands in the list a removal prints.
  5. dup-check `glossary` reads README and docs/*.md too, and knows forms of two words.
  6. `release.sh` refuses a security section without "Güncelleyin"; 1.33.2, 1.33.0, 1.32.0 and 1.3.1 got theirs, 1.31.0 and 1.30.0 did not (they announce signing, no hole).
  7. `docs/research/versions.md` stays as the survey of 2026-12-14 and says where today's versions stand; findings about the systems are in `system-notes.md`.
  8. The interview of the installer is not asked through a pipe; the documents say so, the installer is unchanged.
- 2026-12-25: 1.62.28 (Faz 102, first part: 8 of its 10 findings). Decisions:
  1. kod-mimari-1: dead exports, `Hint.svelte` and 19 messages removed; `dup-check` rule `unused` reports an export, a component or a message key whose name stands nowhere else in the project (tests count as a use, so test hooks stay; `disk_reserve` is allowed by name). `pruneExpiredSessions` was never called: it is the step `sessions` of the nightly run.
  2. kod-mimari-3: `agentOr` takes a loader; the stand-ins of quota, updates, security, backups, VPN and DNS are `*-fake.ts`/`fake.ts` read by a dynamic import only without an agent. `system-fake.ts`, `metrics-fake.ts` and the in-line states of Docker, databases and stacks stay static.
  3. kod-mimari-4: `errMessage` in `src/lib/shared/error-message.ts` for panel and agent (86 places), lint rule `error-message`.
  4. kod-mimari-5: one `REDACT_PATHS` in `src/lib/shared/log-redact.ts`.
  5. kod-mimari-6: `PathCrumbs`, `resticProgress`, `httpOutcome`/`sendFailure` and one `escapeHtml` that also escapes quotes (the one of the notifications did not, inside `href`); Caddy's page adds braces to it.
  6. kod-mimari-7: browser packages are devDependencies, the used `@codemirror/*` are declared, `codemirror` is gone; lint rule `undeclared-package`.
  7. kod-mimari-9: `signedIn(event)` answers 401 instead of `locals.user!` (63 places), `DbOrTx` for what runs inside a transaction (a transaction has no `$client`, the casts hid that); lint rules `signed-in`, `db-cast`. `noUncheckedIndexedAccess` stays off in the panel (decision of 1.54.0).
  8. kod-mimari-10: `storedList()` reads the JSON lists of channels, VPN rules and app arguments; a damaged channel shows as "all events", damaged arguments stop the start of the app with a clear error.
  9. kod-mimari-2 (splitting `backupTo` and `runDeploy`) ships by itself; acik-isler-12 (the viewport probe) waits for the owner's word that the strip is gone on the device.
  10. WebKit: the two tests that failed in the third run were the tests' own (no wheel in mobile WebKit; `page.route` does not see what the service worker fetches).
- 2026-12-25: 1.62.27 (Faz 101, seventh part). Decisions:
  1. test-bosluklari-17, second run of `webkit.yml` (18.0 min): 116 passed, 9 failed.
     - Two were the product's: the round button of the background work (`job-tray`, fixed at the bottom right) lay over a button at the very end of a page, where no scrolling frees it; `main#content::after` adds 3.5rem while the tray shows (`layout.css`, asserted in `apps.e2e.ts`).
     - And WebKit ends a page-data request that was given up while its answer came in as "TypeError: Load failed", not as an abort: `givenUp()` moved to `nav-abort.ts` and counts a `TypeError` within 2 s of a request given up (`nav-abort.spec.ts`).
     - Tests adapted: toasts closed before a button under them is pressed, the wheel replaced by a scroll of the list in WebKit (it has no wheel as a phone), the two tests that measure room taken by scrollbars skipped in WebKit (on Linux its scrollbars take 8 px, an iPhone's lie over the page).
     - The timeout of `tasks.e2e.ts:15` was the tray over the button too (its log says so); for `layout.e2e.ts:96` see (8).
  2. Correction to 1.62.26 (6): the shell "still listed and not attached" after the load test was not the load test's.
     - The live test of every gate (`e2e-live`) left it: the terminal window opens a shell by itself when none is open, and the test asked for a new one on top.
     - It asks only when shells of other people are open now; a run leaves none (checked on the development server: two opened, none listed after).
     - The shell in no list was the load test's and is what 1.62.26 fixed; a rerun of three minutes with load on 1.62.26 left none of its own (the one shell found after it was the live test's, by its size and start time).
  3. test-bosluklari-14 and bosta-kaynak-8, written and not run (the nightly workflow is off): the `load` job of `nightly.yml` sets up an account, a site, an application under pm2, a task and a channel (`upgrade-data.mjs before`) before the idle budget and the load, and the load opens two terminals. The limits of `resource-budget.json` were measured on an empty installation and may need a look at the first run.
  4. `soak.mjs`: half of the streams are logs where the server has apps or containers; the three fixed streams keep their own minimum and the logs are judged together (a three-minute run failed on `/api/live: 3 < 5` when nine paths shared six streams).
  5. test-bosluklari-3: real tests of the checkout's own operations. `host-units.real.spec.ts` (a disk over SFTP against an SSH server of the test's own, a task started by its timer) runs on any server, 23 s on the development one; `host-changes.real.spec.ts` (swap file, disk limit on a loop disk over `/srv/apps`, WireGuard) changes the server itself and runs only with `ATC_THROWAWAY=1`, which the `data` job of CI sets, never on a server in use.
  6. Found by the first of them, in every release since the scheduled tasks came (2026-12-19): `/etc/atc-server` was 0750, so a task of any user but root could not open its script and ended with code 126. The folder is 0751 now (`install.sh` sets it at every update), `tasks/` 0711, and a script is written with its owner and mode from the first byte, not readable for a moment. Moving the scripts elsewhere was not chosen: it would change backups, the removal and every installed unit.
  7. The first run of 1.62.27 was stopped by CI (`update-run`, step 4): the updater told its end while it still removed the build under the lock. `state` cleans up and frees the lock before it writes an end (`admin-lock.test.mjs`).
  8. `layout.e2e.ts:96` in WebKit: requests of a page with a service worker go to the worker, past `page.route`; the test blocks the worker. An assumption until the next run of `webkit.yml` confirms it.
  9. The second run of 1.62.27 was stopped by the new real tests themselves: `quota.enable` refused every server whose fstab had any error of its own, as the runner's does. `verifiedFstab` is asked before and after, and only an added error takes the change back (`quota.test.ts`; the disk limit was run on the development server inside a mount namespace of its own with an overlay over `/etc`, 1 s).
  10. test-bosluklari-6: accounts, pm2 processes and remote disks of the browser tests' agent moved to `e2e/fake-host.ts`, which refuses as the agent does; `host-contract.test.ts` sends twenty steps to both. The table of operations was checked on every stand-in already (`agent/checked.ts`).
  11. test-bosluklari-7: `file-actions.spec.ts` and `store/actions.spec.ts`; the second found that `guarded` and `startAudited` answer every failure themselves, so the store's own texts for a taken id, a full list and a template that is gone were never reached.
- 2026-12-25: 1.62.26 (Faz 101, sixth part). Decisions:
  1. test-bosluklari-4: `db/migrations-data.spec.ts` builds the schema an older release left (the first N migrations in a folder of their own, through the real `migrate`), fills it and migrates on.
     - One test runs every migration over a row in every table of its time; seven check what the row-moving ones leave (0012, 0024, 0026, 0028, 0030, 0035, 0038).
     - In CI the `upgrade` job sets up an account, a static site, an application with a variable, a scheduled task and a notification channel on the release before (`scripts/os-test/upgrade-data.mjs before`, the release's own copy of the script once it has one), updates, and finds each again and deploys the application once more (`after`).
     - `panel.mjs` runs on a CI runner too (`GITHUB_ACTIONS`), never on a real server.
     - No database engine in it: the image pull would add minutes to every push.
  2. bellek-10: `scripts/lib/held-memory.mjs` counts `kernel − slab_reclaimable` (parts added up before 5.18, per-CPU memory and network buffers among them); the 1 GB test also takes each service's own memory at the first and the last long rest and fails when the panel, the agent or Caddy holds 15 MB more. pm2 and Docker are shown, not judged: their load is the test's own. A control period without load was not added. Unit-tested; the test itself was not run (system tests are off).
  3. test-bosluklari-16: `npm run test:coverage` and `.github/workflows/coverage.yml` (weekly, by hand; `@vitest/coverage-v8` installed there only, in the runner's version, so no new dependency). `scripts/coverage-report.mjs` writes areas, files no test runs and the 40 least covered files; no limit to fail on. First measurement on the development server: 149 s, 72.3 % of 30 961 lines, 124 of 650 files untouched (72 of them route files). The servers of the browser tests and of the system tests are not measured.
  4. yedek-geri-15, the document only: "Farklı mimari ve işletim sistemi sürümü" in `docs/yedekleme.md` says what comes along and what does not, from how each part is saved, and that no test restores across architectures.
     - (6) bellek-11, the terminal: `soak.mjs --terminals N` opens a shell over the WebSocket, runs a command, cuts every other connection and takes the shell up again, and ends it.
     - Two minutes with load beside it on the development server: 182 shells, none failed, and two processes `bash -l` left under the agent.
     - One was a shell still listed and not attached (the agent ends those after ten minutes).
     - The other was in no list: it had been closed and had not ended.
     - A hang-up always ended `bash -l` in a trial of 180 shells without load, so what made this one miss it is not known; `destroy` now ends the shell itself with SIGKILL when it has not ended three seconds after the hang-up (`terminal.test.ts`: a shell with `trap '' HUP`).
     - Background jobs of the shell are not touched.
     - (7) arayuz-kurallari-2: of the rules the finding lists, the ones still unchecked were looked at again; `remove-checkbox` is new in `dup-check` (a checkbox named remove/delete/clear/reset outside a `danger` window).
     - The others are checked by rules added since (`danger-direct`, `unnamed-field`, `palette-tone`, `notice-literal`, `tab-cards`, `multi-primary` without a variant, `record-table` for `div.divide-y`) or by the sweep (touch targets, URL-backed filters).
     - (8) The first CI run of this release failed in the new update step: its test password held its user name, which the panel refuses; the account is `keeper` now.
  5. test-bosluklari-17, first run of `webkit.yml` (14.3 min): 93 passed, 25 failed, nearly all because tests and stand-ins know the phone by the project name `phone`. The WebKit run is now the `phone` project itself with the iPhone as its device (`PW_WEBKIT=1`), at the viewport the phone project has; the install card test expects the iPhone steps there. What is left after the next run is the engine's.
- 2026-12-25: 1.62.25 (Faz 101, fifth part). Decisions:
  1. test-bosluklari-17: project `webkit-phone` (Playwright's WebKit as an iPhone 14, `PW_WEBKIT=1`) runs the layout, sweep, header, PWA suites and every `@phone` test (128 tests in 28 files); `.github/workflows/webkit.yml` runs it on changes of the pages or their tests, weekly and by hand. It is a workflow of its own and holds no release: its first run is the push of this release, and what it finds is fixed in the next. WebKit is not installed on the development server (its libraries are a desktop's).
  2. bellek-11, in part: `soak.mjs` opens `/api/live` and the log streams of up to three apps and three containers found through the API, samples the child processes of the panel and the agent, and fails on more than 4 more at the end (`child-growth`). A 3-minute run on the demo server: all nine stream paths answered, no growth. The terminal WebSocket and the monitors and container site of the 1 GB test are still to do.
  3. bosta-kaynak-8, in part: the agent counts the commands it starts (`spawnCount`, `agent.ping.spawned`); `resource-budget.mjs` reads the difference over its window as `agent.spawnsPerMinute`, limit 30.
     - Measured on the demo server: 13.4 a minute, nearly all of it the health checks of its five remote disks (`ls`, `stat`, `systemctl show`, the journal of the one that fails) and the forks of the agent's workers.
     - The count of processes of the whole server (`/proc/stat`) was tried first and dropped: 940 a minute there, the health checks of the hosted containers.
     - The CPU limit stays 1 %: the agent measured 0.3 to 1.0 on this server.
- 2026-12-25: 1.62.24 (a report from the owner's other server after its update to 1.62.20, and Faz 101 fourth part). Decisions:
  1. The Dependencies list showed pm2 at rest (no app under it, stopped by the agent on purpose since the idle work of the audit) as "Durdu" in red. `deps.status` marks it `resting` when the unit is not active and the rest mark is there; the list shows the state `resting` ("Beklemede", muted).
  2. `restIfEmpty` counts the larger of what pm2 holds and what its saved list (`dump.pm2`) names (`savedCount`): a daemon that came up without its apps is not put to rest while apps are saved for it. Whether that happened on the reporting server is not known; the owner was asked whether apps exist there.
  3. test-bosluklari-7 continued: `pm2-handlers.test.ts` (8, a pm2 that keeps a list, through `node:module`), `stack-actions.spec.ts` (8).
  4. kurtarma-belgeler-19: the step "the ways back in" of os-test runs `unlock`, `disable-2fa`, `open-access`, a wrong command and an argument too many; not run while the system tests are off.
- 2026-12-25: 1.62.23 (Faz 101, third part: tests only). Decisions:
  1. caddy-vekil-20: `e2e-real/caddy-front.real.spec.ts` asks a real Caddy for every rule of a site at once (response header, password through a stand-in of the panel's check with the visitor's cookie left out, redirect, canonical name, maintenance page, VPN only) and for a stream (first event under 1 s of a 1.5 s answer) and a 64 MB upload; the suite takes 4.4 s and needs no root. The site with every rule in os-test is not written while the system tests are off.
  2. test-bosluklari-7, first part: `agent/src/ops/docker-handlers.test.ts` (16 tests: container actions, images, volumes, clean-up, networks with the undo of a refused change) against an engine that answers from a script; `uptime-actions.spec.ts` (6) and `file-edit.spec.ts` (7). Still without tests of their own: the pm2 handlers, `file-actions.ts`, `store/actions.ts`, `stack-actions.ts`, the routes, and the cores of `soak.mjs`, `doctor.mjs`, `resource-budget.mjs`.
- 2026-12-25: 1.62.22 (Faz 101, second part: 5 more findings; test-bosluklari-6 half). Decisions:
  1. `agent/checked.ts`: `checked()` holds a stand-in for the agent to the table of operations (parameters and answer), `agentOr(standIn, given)` is the one place that chooses between a given agent, the stand-in of the browser tests and the agent; the five modules that chose themselves use it. The socket stand-in refuses a user name that is taken and a configuration without `apps`. Contract tests of the stateful stand-ins against the real agent are still to do.
  2. `e2e-live/live.live.ts` rewritten for the present interface and read-only: sign-in, Server, Services, a root shell of its own (opened with "Yeni oturum", closed at the end), `/etc` in the files window; 7 s on both projects; the local gate runs it after the browser tests against the installed candidate.
  3. `scripts/lib/setup-answers.mjs` (`firstAnswers`, `panelEnvLines`, `agentEnvLines`, `hostFromUrl`) holds what `setup.mjs` computed inline; `DATA_DIR` and `DATABASE_URL` of an existing panel.env are kept (they were written back to the default); CI's `upgrade` job compares the digests of panel.env and agent.env before and after the update. `--origin` stays accepted and ignored for older installers.
  4. `resource-budget.json`: panel 90/165 MB, agent 68/140 MB (1.3 times the 67/125 and 51/104 measured on the demo server with all its data); `idleGrowth` in `perf-verdict.mjs` fails a version idling more than a tenth (and 3 MB or 0.2 points) above the one before.
  5. `db-growth.perf.ts` fills a year of audit lines, sign-in attempts, events, deliveries, deploys and task runs (551 500 rows, 294 MB) and measures the nightly run: 1.6 s in all, longest stall 92 ms, limit 500 ms.
  6. `audit-coverage.spec.ts` resolves a name to the definition in its own file or in the module it is imported from; two actions that only counted as covered through a function of the same name elsewhere are listed as silent with their reason (`sites#proxyLook`, `uptime#run`: neither changes a setting).
- 2026-12-25: 1.62.21 (Faz 101, first part: 12 of the 32 findings about test gaps; the phase is shipped in parts because of its size). Decisions:
  1. The six operations of the agent without a caller are removed (`caddy.config.get`, `caddy.reload`, `caddy.upstreams`, `job.cancel`, `panel.config.get`, `pm2.status`); `agent/src/ops/all.ts` is the one list of files that register operations, loaded by the agent and by `all.test.ts`; `op-callers.spec.ts` asks a caller for every operation.
  2. `needs()` (`e2e-real/lib.ts`): with `ATC_REAL_REQUIRED=1` (CI) a real suite whose precondition is missing fails; by hand it skips as before.
  3. `jobs-testing.ts` (`jobsEnded`, `entered`) replaced the fixed waits of three spec files.
  4. `e2e/budget-pages.e2e.ts`: every page of `PAGES` under 420 KB of JavaScript (measured: /server 407.8, /apps/[id] 400.7, others 185–265) and at most 5 requests in five minutes of an open page (measured: 0 everywhere); 18 pages in 38 s; run by the gate with the other budget.
  5. The sweep measures every view and every window a view opens (buttons ending in "…"): axe, sideways scroll, card distance 12 px, and on the phone targets 36 px, fields 16 px and one-line labels (`layoutFaults` in `e2e/auth.ts`); plain text links are not targets; the home page is swept with the files and terminal windows too; the sweep takes 11–14 min instead of about 5.
  6. Found by it and fixed: switch and checkbox hit areas (36 px, 40 px on touch), every Button carries `.tap` itself (a wrapper replaced `data-slot`), and the solid red of confirm buttons is `bg-danger-solid` (#c0392b) in both themes (dup-check `solid-danger`); `settled()` waits for a window's fade-in.
     - Also found and fixed: CodeMirror's stock syntax colours (made for a white page) replaced by a `HighlightStyle` of theme tokens (`@lezer/highlight` declared as a dependency); outlined red buttons stand on an opaque surface (`.danger-outline`, 3.9:1 inside a tinted notice before); `SearchField` does not write `q` once a navigation has begun or the path changed (a link clicked within 300 ms of typing opened nothing, a regression of 1.62.20).
  7. New dup-check rules `unnamed-field` and `palette-tone`.
  8. `Endpoint.scope` is never null.
  9. Audit: the Git account added by the device flow is written in the name of who started it; `unlock` and `new-key` of `atc recover` write their line.
  10. CI (not run here, first tried by the push): `atc doctor` after the update in the `upgrade` job and in os-test, traces of a failed system job kept for 7 days (`scripts/ci-traces.sh`), the Pebble test of the wildcard certificate in `checks` with images pinned by digest, os-matrix started by changes of the agent, the server, the set-up scripts and the shared code with the oldest and newest system on a push. The os-matrix workflow stays disabled on GitHub by the owner's decision of 2026-12-24.
- 2026-12-24: 1.62.20 (Faz 99 and Faz 100 in one release: the code of both was ready before the browser tests of the first ended, and one full run covers both), the 22 findings about front-end speed and the browser side and the 9 about the interface rules. Decisions:
  1. `LiveLines` (`src/lib/live-lines.svelte.ts`) holds the lines of every live log (app, container, journal, job, package upgrade): lines of one animation frame are added together, the limit is there, a reconnect's replay takes the place of what is shown when its first line comes (`renew`), and loaded lines replace a followed log only for another record or filter or when the log was cleared.
  2. The app log stream sends the end of the log on every connection (`replayThenFollow`), as the container stream does.
  3. `LoadMore` keeps a failed page (`load` answers false or throws): no observer while failed, the text once at the end of the list, "Yeniden dene" asks again; callers do not toast.
  4. The live stream reloads a scope at most once per gap (`reload-gate.ts`: 3 s, doubled while reloads come as soon as it allows, 30 s at most, back to 3 s after a quiet time), one load at a time; own actions are not gated.
  5. A reconnect of the live stream reloads the open page's scopes once (same dialog and form deferral) and unit states are dropped when that data has come.
  6. The end of a job reloads the page once: `live.jobsEnded(ids)` is the only place; the server names the job in its `scopes` event (`jobs`), `JobDialog` and `InstallDialog` no longer reload.
  7. `Latest` (`src/lib/latest.ts`) is the one "only the newest request counts" helper (abort + turn counter), used by the path picker, repository and branch lists, image search, DNS card, file manager, range history, server charts, the device-code poll and `OnOpen`.
  8. A record page wraps its parts in `{#key id}` (dup-check `record-key`).
  9. Chart cards carry a RefreshButton (dup-check `card-refresh` covers MetricChart and HistoryCharts) and read their range again once when a tab that was away is shown.
  10. Unsaved text: editors register with `guardUnsaved` (`src/lib/unsaved.ts`), `UnsavedGuard` in the app layout asks with the themed confirm on navigation and lets the browser ask on unload; CodeEditor counts text the user typed until its form is sent.
  11. `RecordTable` shows pages of 50 (`src/lib/paging.ts`), the page kept in the table, search over the whole list; open alerts get no SQL LIMIT: they are one per kind and key and all must stay reachable.
  12. Home: what only a window shows comes from GET `/api/home/<part>` when it opens (`OnOpen`, skeleton inside the same dialog).
  13. Client modules take only types from `#lib/shared/agent/` (dup-check `op-table`); zod-free `shared/vpn-net.ts`, `shared/undo-rules.ts`, `shared/fs-limits.ts`; `diskFromForm` moved to the server.
  14. The container page still reads the container list for its row: only the list says whether a newer image waits and who made the container; the network names moved to GET `/api/docker/networks`.
  15. `deployCounts` counts failed deploys and matches the folders on disk in SQL.
  16. `agentFailure` says its default message with `errText`.
  17. dup-check `glossary`: the glossary's foreign words (Latin words of the last column that are not Turkish words of another concept) are refused in `messages/tr.json`.
  18. Per-language message output of paraglide was measured and not adopted: over the whole client build (294 files, 1074 KB gzip) the English texts are 66 KB gzip, about 6 %, so 10 to 15 KB on a page of 250 KB; splitting by language is an experimental option of the compiler and changes how every page is built, which that gain does not pay for. To be looked at again when a third language is added.
  19. Faz 100: `DangerIconButton` only opens a confirm (dup-check `danger-direct`); removing a browser subscription asks.
  20. Every Button has the touch height through one CSS rule on `data-slot=button`; `.tap` stays for what is not a Button.
  21. One primary button is counted per form and per page header (written into the project CLAUDE.md); `multi-primary` counts a Button or LoadingButton without `variant` as primary.
  22. A list search lives in the address as `q`: `SearchField` writes it with `replaceState` after 300 ms, the list starts from `addressQuery()` (dup-check `search-address`); `address={false}` in dialogs and for server-side searches.
  23. The two hand-built lists of Notifications are RecordTables (dup-check `record-table` also catches `div.divide-y` + `{#each}`; rows of a settings group and scrolling choice boxes are not records).
  24. A tab shows one category with at most 6 cards (dup-check `tab-cards`); Server › Settings is three views under `?view=` (general, updates, power), as Server › Services.
  25. `RangeHistory.failed`: a range that could not be read keeps the shown charts and `HistoryCharts` says so.
  26. One message key `action_edit` ("Düzenle…") replaced eleven per-page copies.
  27. Lists that page themselves (`LoadMore`) or scroll in a box (file manager) pass `pageSize={Infinity}` to RecordTable.
  28. Budget of `/?open=terminal` raised from 315 to 322 KB (317.2 measured).
- 2026-12-24: 1.62.19 (Faz 98), the 12 findings about observation and notifications. Decisions:
  1. `runSteps` (`src/lib/server/steps.ts`) runs every step of a task and rejects at the end with the names of the failed ones; `readOr` makes "could not be read" a failure; the scheduler's ledger already tells after 3 failed runs in a row (`schedule.failed`), so no second counter was added. Used by the hourly and five-minute rule tasks, `apps.usage` and the nightly maintenance (`nightlySteps`). Steps that need the agent are skipped while it is away: that is told by `agent.down`, not by every task.
  2. Six new event kinds: `cert.missing` (used name without a certificate at 2 hourly looks; wildcard names keep `cert.failed`; first-seen kept in memory, so a restart only delays it by an hour), `clock.unsynced` (NTP on and not synchronized at 2 hourly looks; NTP switched off by the administrator is not an alert), `patch.failed` (last installing run of unattended-upgrades failed while they are enabled; `download` and `unknown` runs are passed over), `container.unhealthy` (5 one-minute looks with "(unhealthy)" in Docker's status; closed on "(healthy)", kept through "health: starting"; follows the crash notifications switch), `notify.undelivered` (key = channel id), `panel.update` (one-shot).
     - All but the last are in `LASTING`.
  3. A dead delivery fires `notify.undelivered` to the other channels; the alert's own row for the failing channel is removed; tests of a channel, a switched-off channel and the alert itself are never told; a channel's first good delivery closes the alert and puts its dead rows of the last 24 h (`MISSED_HOURS`) back as new rows without a delivery id, so they fold into one digest. Switching a channel off or deleting it closes the alert.
  4. `tellLastUpdate` runs with the minute's agent ping: it asks `panel.update.status` for the last update until it has ended, announces failed (critical) and rolled_back (warning) once and marks `update_state.told`; an update nothing is known of is given up after 24 h.
  5. `fire`, `resolve`, `notify` and each row of `repeatOpen` write the event and its outbox rows in one transaction and log after it.
  6. An unexpected request failure gets an 8-hex id (`reportFailure`), logged with method and path and returned in `App.Error.id`; the error page shows it.
  7. `evaluateDisks` takes `unmeasured` mounts (defined remote disks without a size at this look) and keeps their alerts.
  8. doctor: checks live in `scripts/lib/doctor-checks.mjs`; free room fails below 5 % or below 1 GB on a small disk, inodes below 5 %; failed units are the panel's own (`atc-disk-*` and `atc-task-*` are the administrator's and have their own pages and alerts); Node is compared with the version `install.sh` pins; health is asked with `?deep=1`.
  9. `npm run update` / `atc update` without `--from`: a kept source checkout, else `current/install.sh --release latest --yes` (the installer verifies the signature); `update` was added to the `atc` command.
- 2026-12-24: 1.62.18 (Faz 97), the 20 findings about agent operations and the API. Decisions:
  1. start/stop/restart/reload of a service are handed to systemd with `--no-block` and watched through `systemctl show -p Job,Result`; the wait is the unit's own TimeoutStart/StopUSec plus 5 s, never past 75 s (`ACTION_WAIT_MAX_MS`), and the panel waits 120 s; past the wait the answer is `pending: true` and the panel says the action goes on (toast info), a start that ends `failed` is `exec_failed` with systemd's Result; enable/disable stay blocking.
  2. The shell of a container terminal carries `ATC_EXEC_ID` (the mark of `docker.exec`, marked.ts) and is ended from the host when the session is destroyed or its client exits; no `exec inspect` call is needed for it.
  3. `followContainerEvents` watches the socket's folder when the socket is missing (ENOENT) and connects 500 ms after it appears; the growing wait stays beside it for a folder that cannot be watched; nothing is polled and `docker.install` is not coupled to the stream.
  4. One module names what kind a failure is (`src/lib/server/failure.ts`: busy 503 with Retry-After, conflict 409, unreachable 502, timeout 504, not_found 404), read from the error's type and the agent client's `detail.unreachable`, never from its text; the REST dispatcher, `runFormAction` (`Outcome.reason`) and the session endpoints (`agentFailure`) share it; a busy error is still rethrown for the hook's 503.
  5. An endpoint without a body schema parses the body with the empty strict schema; `/backups/run` refuses unknown repository ids by name.
  6. `auditedApi` writes `<action>` or `<action>.failed` for endpoint mutations.
  7. apt: `upgrade --with-new-pkgs` for every upgrade, never `dist-upgrade` (nothing is removed unasked); what is kept back is listed in the job log with its reason (held / needs a removal / deferred by phasing).
  8. Unattended upgrades are switched by a file of the panel's own that sorts last (`99zz-atc-server-periodic`), and their state is read from `apt-config dump`, so another tool's file cannot make the panel show a state that is not in force.
  9. `users.delete`: lock and expire, end processes, drop quota, `userdel` without `--remove`, then the home under `cleanup` with `rm -rf --one-file-system` as a worker without a time limit; `removableHome` refuses a home that is not the account's own, is shallow, protected, shared with another account or holds a mount; a home that stays is a warning, never a failure of the removal.
  10. `setHostname` rewrites the old name in `/etc/hosts` (whole-word, own lines only) through `rewriteSystemFile`; a hosts file that cannot be written is a warning.
  11. `fetchOut` is the only way the agent fetches; a source scan test forbids a bare `fetch(` in agent code.
  12. `exec` decodes each stream with a `StringDecoder`.
  13. A release folder whose package.json does not parse is listed as `unreadable` under its folder name, shows no notes or switch button and is refused by `panel.update.start`.
  14. `sqlite.backup` checks its copies folder (`assertCopiesTarget`) before removing it.
  15. Already in the code, ticked only: one-row dump lookup by database and id; `TZ` set in the agent and the panel.
  16. The settings page's dependency action keeps its own answer shape and gets no `reason`: it is not reachable through the REST API.
- 2026-12-24: 1.62.17 (Faz 96), the 27 findings about what the panel and the agent take while idle. Decisions:
  1. pm2 rests: with no process left under it the agent stops `pm2-root` and leaves `/opt/atc-server/pm2-idle`; the unit has `ConditionPathExists=!` on that file, the first `pm2.start` removes it and starts the unit. The mark means "not needed", never "needed": a server whose file is missing behaves as before, so apps coming back at boot never depend on it. Looked at 90 s after the agent starts and after every delete; `pm2.list/describe/save/renew` answer empty while it rests; the record of the release pm2 runs from is removed with it.
  2. The idle sample is 15 s (5 s while a page watches); held samples are written once a minute in one transaction with their rollups, `history('1h')` writes what is held first; prunes are hourly; minute tasks that only stamp go through `withLightRecords`.
  3. Caddy: access lines go to the access file only (`CADDY_LOGGING`); the panel is served without `encode` on purpose (its files are compressed at build time, the rest is pages for a few signed-in people; CPU and BREACH).
  4. Container sites follow `docker.events.follow` with a full comparison every 5 minutes (`watchContainers`); the fake keeps its 5 s round.
  5. `agent/src/follow.ts` reads Docker's events from its socket and files by itself; no `docker events`/`tail -F` processes; `journalctl -f` stays a process. Followers (`*.follow`) are ended when the agent stops. Transient `run-…` units do not trigger the live stream; VPN devices are read every 60 s.
  6. `followOp` (panel) tells a log page when the agent ended its stream: an `end` event, then the stream closes and the browser's own backoff reconnects.
  7. Events have a backlog limit of 8 MB per connection: a follower past it is ended (the page asks again); nothing of any other operation is ever left out, because its events are its answer (the first version dropped `{line}` events of jobs and CI's real specs caught a snapshot list that came back short, before the release); heavy writers wait through `whenRoom`, which also ends on close and abort.
  8. Sessions of open event streams are asked about in one query every 3 s (`sessionRounds`), the 3-second cut stays; the terminal watch runs only while a terminal is open and asks about a left shell every 30 s. Chosen over an in-process event because the terminal bridge is a second process and the database is the one place both read.
  9. Light reads for rules: `quota.usage {settled:false}`, `service.list {enabled:false}`, `vpn.peers`, package updates kept until the package lists' stamp changes; `openKeys` gives the crash rules one query per kind; `watchedRemoteDisks` keeps 30 s.
  10. `containers {images:false}` and a kept `madeBy` answer with at most 4 lookups at once; the usage sampler asks for the list only.
  11. `laterVisible` is the one timer for a poll in a page (lint `bare-poll`); the device-flow dialog cancels on the server (`DELETE /api/git/device/<id>`, not audited: nothing was saved); a live stream that failed three times probes `/api/health` and reloads the page's data. JobTray left as it is: it already stops when hidden.
  12. `acme-client`, `nodemailer` and `web-push` are loaded at first use (lint `early-load`); VAPID keys are made with node's crypto.
  13. Indexes `audit_log_actor_idx`, `login_attempt_at_idx`, `deploy_target_idx`; "newest deploys" is by id.
  14. Kept answers: mount table 1 s (disk guard), uptime percents 20 s, endpoint names 30 s through `resolveName` (lint `own-lookup`, API routes included).
  15. Leftover workers: three rounds at once, then waits doubling from 1 s to 60 s.
  16. Event-loop delay resolution 100 ms.
  17. `MALLOC_ARENA_MAX=2` measured on the demo server (four minutes after a start, idle): panel 69 → 69 MB own memory, 128 → 129 MB RSS; agent 42 → 43 MB, 96 → 97 MB: no gain, not set.
  18. The reserve file is refilled on the main thread in pieces instead of a worker thread.
  19. `keepNewest` takes a time to live; the small maps that never shrank are pruned.
  20. `resource-budget` shows pm2 and Caddy without a limit: what they take depends on what the server hosts.
- 2026-12-24: 1.62.16 (Faz 95), the 17 findings about failures the agent swallowed. Decisions:
  1. `agent/src/undone.ts` is the one helper for a way back that fails too: `undoAll(first, steps)` tries every step and `notUndone(first, left)` keeps the code and detail of the first failure and lists what stayed in `detail.notUndone`; the panel's `errText` says it in a sentence of its own (`agent_error_not_undone`). Used by the Docker network update, the remote disk apply (the copy of the old settings stays in `/run` when the way back failed), the certificate renewal, `system.setDns`, the SSH restart and the firewall rule of a new SSH port.
  2. `restic forget` counts only exit 0; on 3 the repository is listed again and the op throws with the ids still there (`notForgotten`), so the panel's existing reconcile and `retention_pending` keep the records right.
  3. A check without its summary throws restic's own reason (`checkOutcome`), marked `unfinished`.
  4. `tasks.runs` returns the unit `Result` per task; an unrecorded run is stored as a `task_run` row with result `unrecorded` (also for tasks that notify nobody).
  5. After a disable `tasks.sync` reads the timers back (`parseTimersOn`): one still on is a problem, the files of a removed task stay until its timer stopped, and the panel throws for a removed task too.
  6. `restartSsh(portChanged, listenOn)` asks `ss` whether the new port listens (6 s) and goes back otherwise; without `ss` the restart is the answer. `openSshPort` returns the function that removes only the rule it added.
  7. `syncJailPorts` puts the old jail file back when fail2ban did not take the new one, so the next look retries; `ssh.config.set` returns `warnings`.
  8. `needFail2ban(what)` replaces the silent wait after install, switch-on and reload, with the last journal line; `fail2ban.config.set` returns `notUnbanned`.
  9. `keepSomebodyIn` refuses with `ssh_unread` when sshd is installed and its settings cannot be read.
  10. Remote disks: `systemctlDo` (only 0) for changes, `enableUnit` verified with `is-enabled`, the unguarded mount folder is a warning of the apply.
  11. `sqlite.putBack` returns `skipped` with reasons; chown failures other than "no owners on this file system" fail.
  12. `startWorkers` reads `MemoryMax` of the slice from systemd; without a limit the mode is `nice` (panel: unlimited) and it retries.
  13. Journal clean-up counts only exit 0; `journalBytes` and `freedBytes` are nullable ("ölçülemedi").
  14. `fs.du`, `system.selfUsage` and `restic.stats` carry `incomplete`; `sizeLabel(bytes, partial)` (`src/lib/size-label.ts`) is the one wording for sizes that are partial or unknown.
  15. `diskVerdict`: a job the disk guard cut ends with `no_space` whatever its result looks like.
  16. The memory limit watcher handles each app on its own (`eachHeld`) and logs by name, as an error from the third failed look in a row; `watchLoop` logs a failed round. A panel event for it was left out: the agent has no channel for such events yet, the log line is what the Services page shows.
- 2026-12-24: 1.62.15 (Faz 94), the 19 findings about failures the panel swallowed. Decisions:
  1. A page loader asks through `pageReads(page)` (`src/lib/server/reads.ts`): a question that fails gives its fallback, the first reason goes to the page as `unread`, and the page shows it with the one `UnreadNotice` component (retry button); a fallback is never drawn as "nothing there": a database state is `undefined` (unknown) beside `null` (no container), `dockerInstalled`/`status` are `null`, a list tab is marked `listUnread`.
  2. What an action reads before it acts goes through `preRead(what, work)` and the action is wrapped in `readingFirst(kind, …)` (`action-kit.ts`): a failed read answers "the state could not be read, nothing was changed" with the reason, never "not found"/"not installed"; all Docker and Security actions are wrapped.
  3. `retried(work, {tries, signal})` (`retry.ts`, pause in `retryPause`) is the one retry helper.
  4. After a deploy the process state is asked up to three times; no answer or no process in pm2 fails the deploy. `removeProcesses` throws; a stale process that cannot be removed fails the deploy, a process that cannot be removed keeps the app record. An app delete whose Caddy or task sync fails ends failed with "the app is removed, but …".
  5. The server settings copy in a backup keeps the last read part with `readAt` when a part cannot be read now, and the backup ends with a warning that counts them.
  6. The end of a job that cannot be stored is retried (5 s, 60 tries) and logged once per job; failures of `jobHooks.finished` are logged, sync and async.
  7. The output of a task run is looked for three times before the run is recorded with "could not be read".
  8. A stored setting that does not parse is logged once per key, listed in `settings_unreadable` by `checkSettings()` at boot, shown on the home page and by `doctor`; its raw value is kept under `settings_unreadable.kept` when a save writes over it.
  9. A disk limit is neither removed nor changed while the quota state is unread.
  10. The `.env` of a store app counts as empty only on `not_found`.
  11. Restore: `takeAway` logs a failed stop and throws a failed removal; a dump or volume that cannot be dropped throws unless it is not there; the restore page carries `unread {what, reason}`.
  12. Logs fetched for a window come through `fetchLog` and the `FetchedLog` component (error with retry); a process whose log cannot be read gets one line in the app log.
  13. The REST API adds `processKnown` to the app answers instead of a 503: additive, old clients keep working.
  14. `leaveRepository` warns in the save result when the webhook of the old repository stays, and forgets its number either way.
  15. The Docker clean-up confirm has no impact text and a disabled confirm when the impact is unread.
- 2026-12-24: 1.62.14 (Faz 93), the 15 findings about the store, the stacks and the judging of Compose files. Decisions:
  1. A Compose file is judged by lists of the settings Compose knows (`src/lib/shared/compose-risk.ts`, shared by agent and panel): a setting on no list is refused by its name; services, jobs and `pre_start` hooks go through the same container rules; `provider` is refused. A new Compose setting therefore needs a line there before a file may use it.
  2. What is started is the resolved file that was judged, handed to Compose on its standard input with unbound ports already bound to 127.0.0.1; the hashes of `config --hash '*'` of the file and of the model must agree, otherwise the old file-plus-override way is used and the log says so.
  3. The raw file is parsed with the pinned `yaml` package before Compose resolves anything (`compose-raw.ts`): `include` and `extends` take in files of the project only, written out in full (no variable, no address), links out of the project are refused, at most 50 files; a file our parser and Compose could read differently is refused.
  4. Compose steps have an inactivity limit (15 min in the agent, 16 min in the panel through `idleMs` of `agent.call`) and a 12 h outer bound instead of 30 min in all; `pull` (only missing images for a start) and `build` are steps of their own before `up`.
  5. Jobs can stop being stoppable: `noStopFromHere(signal)`; stack, store, container-create, recreate and image-pull jobs are cancellable while queued and while images come, never once containers change.
  6. After `up` the services are watched for 10 s (a starting health check up to 120 s): restarting, a rising restart count, a non-zero exit or `unhealthy` fails the job; exit 0 is success.
  7. A store update writes its way back (`store_install.pending_update`, encrypted) before anything changes and `recoverStoreUpdates()` puts a cut update back at boot; a retry starts from that first record.
  8. A version update brings the new images first (`prepareStack`, temp files), keeps the replaced files as `.previous`, and an image-only update never rewrites the file; `file_hash` tells an edit by hand, which needs `overwrite` from the window that showed the diff.
  9. Answers of an app removed with its data kept live in `store_kept` by stack name and are reused only for the same template while volumes of that project exist; without them an install over old volumes is refused unless the passwords are given.
  10. `createStack` takes the name (row) before writing and writes with `createOnly`; `dropStack` takes back a stack that never ran; `needHeavyPlace` is asked before anything is made.
  11. The review of an own template is the agent's (`docker.compose.review`, resolved in a temp folder, never for a file that takes in others), cached by file hash in memory; until then the text is parsed and what cannot be known is named `unreadable`.
  12. The fake engine gives every started stack a `<name>_data` volume so the kept-data flow can be tried in E2E.
  13. `store_kept` comes back only with the whole panel database.
  14. `env_file` and `label_file` of a service are judged in the raw file too (`composeRefs`): the CI runner's Compose resolves them away, so the resolved file had nothing left to judge there (found by `e2e-real/compose-rules.real.spec.ts` on the first CI run of this release). A path with a variable in it is allowed only for a Compose that knows `--no-env-resolution`, the one that says which file it read.
- 2026-12-24: 1.62.13 (Faz 92), the 18 findings about Docker, the managed databases and the network. Decisions:
  1. One piece of work at a time on a managed database: `databaseJob(id, mode, …)` and `withDatabase(id, …)` in `databases.ts` hold it (`alone` for everything that changes it, `shared` for dumps); a second one is refused with `DatabaseBusyError`, never queued, and a job started from inside another inherits the hold through AsyncLocalStorage. The agent holds a container the same way for `docker.exec` (`containerShared` in `resource-lock.ts`).
  2. A change of names or of the password is written to `database.pending` before the first statement and settled by asking the database (`settlePending`, at the panel's start for all of them); the rename statements can be run again.
  3. A container of a database is made again from the image id it runs (`recreateContainer`), with the label `atc.image` carrying the name so the list and the "update available" mark stay; only "Update" and "Change version" pass `newImage`.
  4. A database port skips what listens on the server (`busyDbPorts`), is the record's from the start of the change that gives it, and a new database whose port is taken after all is made once more on the next one.
  5. Optional memory limit per database (`database.memory_mb`, form field with a suggestion of a quarter of the server's memory in steps of 256 MiB, minimum 128 MiB); nothing is set for existing databases. Redis and Valkey get `--maxmemory` at 75 % of the limit with `noeviction`.
  6. An rclone mount unit gets `GOMEMLIMIT` = clamp(memory/16, 256 MiB, 1 GiB), `MemoryHigh` = twice that and `OOMScoreAdjust=500`. Measured on 2026-12-24 with rclone 1.76.1 over WebDAV, 100 000 files and 1 GiB: 611 MB without, 274 MB with 256 MiB/512 MB at the same speed; 96 MiB/192 MB made reads five times slower, so 256/512 is the floor. Units of before are rewritten at the agent's start and take the values at their next start (a running mount is not restarted for it).
  7. `docker.compose` reads and judges the file only for `up`, `create`, `pull` and `config`; `down`, `restart` and `ps` run by project name without a file (tried on Compose v5.8.1: a broken file in the folder is not read).
  8. A stack file is judged with the `.env` it is about to get (`envFile` of `docker.compose`, `--env-file`), and a folder made by a refused create is removed, one that was there before is not.
  9. `docker.status` gives `dataRoot`, `keepsRunning` and `swarm`; `dockerFolders()` is what room checks ask.
  10. `live-restore` was tried in a throw-away system on Docker 29.10.2 (2026-12-24): containers keep their start time over a restart of the daemon, the DOCKER-USER rules stay, published ports and names do not answer only while the daemon is down, new ports work afterwards. It is on in the `daemon.json` the panel writes for a Docker it installs; an existing file is never changed, the Docker page shows the state and the line to add, and says nothing on a server in a swarm, where the setting cannot be used.
  11. A settings file tried by a service goes through `writeOnTrial()` in `security.ts` (SSH and fail2ban): the file of before, or none, comes back when the service refuses it or does not come up.
  12. The validation records of wildcard orders are written to the setting `acme_challenges`; `sweepChallenges` removes those of a name before its next order and all of them at the panel's start, and only a record that still has the id the panel was given.
  13. `docker.exec` (docker-ag-14) needed nothing more: since 1.62.7 the command carries a mark and is ended inside the container on a timeout or a cancel, and `e2e-real/exec-cancel.real.spec.ts` shows it on a real engine. Not run for this release, by the owner's decision of 2026-12-24: the five-system test, the nightly memory and load runs, the screenshots.
- 2026-12-24: 1.62.12 (Faz 91), the 17 findings about the recovery scripts and the command line. Decisions:
  1. The scripts are reached through one command, `/usr/local/sbin/atc` (`install/atc`, installed by install.sh after the health check, removed by uninstall.sh): it runs `scripts/<name>.mjs` of `current` with the panel's own Node, so nothing depends on node or npm on the PATH; documents and messages name `atc …` only. Ubuntu and Debian have `/usr/local/sbin` in sudo's secure_path; a distribution without it would need the command elsewhere.
  2. Every script reads its arguments through `scripts/lib/cli.mjs` (`parseArgs`: unknown, extra, doubled and valueless options are errors before anything is done) and every script that changes the installation runs under the admin lock through `underAdminLock()` there; a test lists the scripts that must.
  3. A change of APP_KEY is ended before every start of the panel (`ExecStartPre=+` of atc-panel.service runs `scripts/finish-key.mjs` as root, and Node only when `panel.env.new-key` exists): secrets of the waiting key in the database make it the key, none drops it.
  4. After a key change the `.db` copies on the server (pre-update copies, the nightly copy) are re-encrypted with the new key (`resealCopies`); archives and repository snapshots carry their own key and are left.
  5. A restore refuses a copy none of whose secrets open with the key it will run with (the copy's own `etc/`, else the key in place); `--ignore-key` is the deliberate way past, and `--latest` passes such copies over.
  6. `setup` never writes a new APP_KEY over a database that holds secrets; `--new-key` is the deliberate way.
  7. The password policy lives in `src/lib/shared/password-policy.ts`, used by the panel and by `recover password`; the room kept for a full disk in `src/lib/shared/node/db-room.ts`, used by the panel and the scripts.
  8. `recover open-access` opens the SSH ports on every run before the rule leaves the database and checks through Caddy that the panel answers (`panelDoor`), starting the agent once when it is down.
  9. The unit of a remote disk is kept as text beside its secrets (`<disk>/unit`); the agent's start writes a missing unit from it and starts it, and gives a disk saved before a copy from its unit (`unitRepair`).
  10. A saved backup plan is the only source of the backup time; setup asks for it only while none is saved and validates the answer with the panel's own `isValidCron`.
  11. `restore-check.mjs` runs only with `ATC_RESTORE_CHECK=1` (CI sets it).
  12. `release-key --rotate` asks GitHub for the key list of the newest published release and refuses when the key that would become active is not in it; release.yml verifies the signatures with the list of the release before as well.
  13. Not run, as decided on 2026-12-24: the five-system test, the nightly memory/load run, the screenshots. The commands were tried by hand in a throw-away Ubuntu 24.04 system instead (install, every `atc` command, a key change with copies, uninstall --stop-hosting and reinstall with a disk unit coming back).
- 2026-12-24: 1.62.11 (Faz 90), the 20 findings about the installer and the updater. Decisions:
  1. install.sh is one `main` function called on its last line, so a transfer cut in the middle runs nothing.
  2. apt is asked only for packages `dpkg-query` says are missing, waits 120 s for the lock like the agent, and a failed `apt-get update` is a warning; `apt-get remove` in the agent waits for the lock too.
  3. Node is unpacked into a folder beside its place, run (`node --version`, `npm --version`), synced and renamed in; a folder that fails that check is replaced.
  4. The shared link `runtime/node` moves with `current` and goes back with it: every release names its Node in `.node-dir`, the switch record keeps the one before; Node folders that no kept release, the link or a running process uses are removed by `prune-releases.sh`, only when every kept release names its Node. Node itself moves to 26.15.1 (found by the new daily check), which makes this very update the first to change Node under the new rules; CI's upgrade and rollback jobs run it.
  5. The build runs in a scope with `CPUWeight=10`, `IOWeight=10`, `MemoryHigh=75%`, `nice 10`, `choom 500` and a limit of one hour (`ATC_BUILD_SECONDS`). `MemoryHigh` and not a hard limit: a hard limit would fail builds that fit. Not in the workers' slice: an agent that starts clears that slice. `TimeoutStopSec` of the update unit is unchanged.
  6. Measured in the 1 GB test system (application, PostgreSQL, Docker, 250 MB in use at rest): `npm ci` from a warm cache reaches 900 MB in two seconds and `vite build` 950 MB, whatever the heap limit; the kernel ended the build, and with `choom 500` only the build.
     - So a server whose free memory and swap are under 1536 MB gets a swap file for the build (`/opt/atc-server/.build-swap`, steps of 512 MB, removed after the build and by every cleanup); with 1 GB of swap the update took 48 s and the application answered throughout (p95 8 ms).
     - Not in a container (`systemd-detect-virt --container`): swap is not a container's to manage; there the installer says the build was ended for memory.
     - Building on the server stays a cost of every update: releases built once per architecture are a plan item of their own (new, for the owner).
  7. An installer run by hand checks the room on the disks and watches them during the build with the functions of update.sh; under the updater (`ATC_DISK_WATCHED=1`) it leaves that to it.
  8. `db_restore` writes the copy beside the database, syncs, and only then moves the live files aside; of the databases set aside only the newest stays, and the panel's data folder is counted in the "Panel" line of the disk list.
  9. A manual switch (`--switch`) writes the same record as an update, restores the configuration and the Caddy override when the release does not answer, and checks health `deep`.
  10. The agent reports an update whose unit is gone as failed and starts the recovery unit at once when a record exists; `panel.update.start` answers `busy` while the lock of installations is held, and `panel.release.remove` deletes under that lock. The panel writes its own record only for a run the agent took.
  11. The updater compares the version inside a verified archive with the one asked for and refuses one older than the release that runs; going back is the release list's job.
  12. Without a token the panel and the updater use the public download addresses, which the hourly API limit does not count; the limit's end is shown.
  13. Every download of the installer goes through one helper (20 s to connect, 1 KB/s for a minute, three tries).
  14. One EXIT trap removes what the run made (staging folder, token file, Node being unpacked, trial folders, swap file); `prune-releases.sh` and the boot recovery remove what a killed run left.
  15. New CI job `update-run` (scripts/update-run-check.sh): this commit's updater through the agent with a test key: a signed archive, the switch back, an archive that fails once live, an archive of another version than asked for.
  16. `scripts/os-test/memory.sh` gained two steps, an update without swap (must end unharmed) and with it; they were run by hand once for this release, the scheduled runs stay off.
  17. New workflow `pins.yml`, daily: pinned Node, restic and rclone against the newest, and `npm audit --omit=dev`; it tests nothing of the product and holds no release, so it is not one of the runs the owner switched off.
  18. A real run found a bug the script tests had not: install.sh and update.sh both named `point_node` with different arguments; a test now compares every function both name.
  19. By the owner's word of 2026-12-24 the operating-system matrix and the nightly run on GitHub are disabled and no screenshots are taken before a release; this release went out without them.
- 2026-12-24: 1.62.10 (Faz 89), the 25 findings about Caddy, sites and certificates. Decisions:
  1. Routes are written whole names first and wildcards after, whatever the order of the sites; a site that is off answers 503 and is left out of automatic HTTPS, and with a panel domain a last route answers 404 for a name nobody has.
  2. Idle connections to a target are closed after 4 s (before Node's 5 s), the panel's own server keeps them 65 s, and a target on this server is waited for 5 s (`try_duration`) so a restart of the app is not a 502.
  3. `grace_period` is 10 minutes: every load used to leave the old server behind for as long as one stream stayed open; the cost is that a transfer or WebSocket older than 10 minutes is cut by a load.
  4. HTTP/3 is off (`protocols: h1, h2`); the optional setting with a `443/udp` firewall rule was not built, nobody asked for it and the firewall never opened that port.
  5. Header lines of one name become one header that replaces the app's (`deferred`), and headers that take one value cannot be written twice (`header_twice`).
  6. Everything that changes Caddy's running config goes through one queue in the agent (`caddyTurn`): loads, certificate file sync, pruning and both segments of a renewal.
  7. The order of a save is write certificate files, load, then prune (`sendCaddy`); pruning refuses while the saved config still names a file, and a failed prune is only logged.
  8. When the admin socket does not answer and the unit is down, the agent validates with `caddy validate`, writes `atc.json` and starts Caddy (after `forgetStarts`).
  9. A certificate the panel got is kept until it ends when nothing uses it; the admin can remove it in the Certificates tab.
  10. A certificate set aside by a renewal that never finished is put back when the agent starts (`restoreReplaced`).
  11. `certError` reads only lines whose `identifier(s)` or leading `[name]` is the very domain.
  12. `keepCaddyLoaded` replaces the five tries at start: it goes on with pauses up to 5 minutes and opens the lasting alert `caddy.behind`.
  13. `panelGets(domain)` is the one answer to who gets a certificate (wildcards and the names of VPN-only sites with a DNS provider); `firstCerts` and `renewCert` use it, and the agent's `wantsCertificate` reads `skip_certificates` too.
  14. Certificate requests wait in one queue in the panel; a `conflict` from the agent never switches a site's HTTPS off.
  15. A config larger than one message is handed over in pieces of 200 KiB (`caddy.config.part`, kept two minutes, 32 MiB at most), certificates in batches of the same size; no warning near a limit was added because the limit that mattered is gone.
  16. When Caddy refuses a load, each site is validated alone with the panel (`caddy.config.check`): a site refused in the form it was last accepted in (`caddy_accepted` setting, a hash per site) is closed with 503 and told about through `site.rules`; a site that changed since is the change being saved, so the error names it and the action rolls back as before. The refused set is kept in memory and found again after a restart by the next refused load.
  17. Rule saves of a site wait for each other, and a refused one takes back only what it wrote.
  18. Domain names are kept in ASCII form (`domainToASCII`), shown in Unicode (`SiteView.readable`); the ending may be `xn--…`; one pattern in `src/lib/shared/domain.ts` serves the panel and the agent.
  19. `isUpstream` checks the port range for the site form and the path rules; stored rows are still read with the pattern alone, so one old row cannot stop the config of all sites.
  20. The certificate e-mail and the list of request headers with `_` or `.` are the setting `caddy_options`, shown as "Caddy ayarları" in the front proxy tab; with an e-mail the default automation policy names Let's Encrypt and ZeroSSL (ACME with the e-mail; verified with `caddy validate` 2.11.9, issuance through ZeroSSL was not exercised). The 16 KiB header limit is documented, not configurable.
  21. `TimeoutStopSec` was not added to the Caddy override: the distribution's unit already stops Caddy after 5 s, and changing the override restarts Caddy on every server at update.
  22. Answers 502/503/504 of a site get a short page in Turkish and English from the server's error routes.
  23. The static file server destroys the read stream when the response closes.
  24. Tag runs of `os-matrix.yml`: v1.62.8 failed two steps on `ubuntu:26.04 (arm64)` only; v1.62.9 passed every system including that one, so the failure is taken for the runner's, not the product's.
  25. The five-base system test was again skipped locally by the owner's decision (1.62.4 to 1.62.10).
- 2026-12-24: 1.62.9 (Faz 88), the 29 findings about hosted apps: deploys, scheduled tasks and logs. Decisions:
  1. An app's task gets its environment from one function, `appTaskEnv` (the app's Node, `node_modules/.bin`, PORT, NODE_ENV, its variables), and the settings and variables actions sync the app's tasks after saving.
  2. `tasks.sync` throws only for the tasks the caller changed; the others' problems are kept per task and shown as "Yazılamadı" with the reason. The agent is told every id it must keep (`keep`) and the tasks go in pieces of 400 KiB, because one frame holds 1 MiB.
  3. A crashing app waits before it starts again: pm2's exponential backoff from 100 ms is the default; what an ecosystem file says about restarts wins and is named in the deploy log.
  4. Log sizes are looked at every five minutes by a light job (`logs.size`), not nightly. The copy of a file over the limit is its end (as many bytes as the limit); when the disk has no room (ENOSPC, EDQUOT) the file is emptied without a copy. pm2's own log is one of the files. Copies above the kept number go.
  5. A task's unit has its own memory ceiling (half the memory, at least 512 MB) and OOM score 900, so a backup is not what the kernel ends first; the steps that record a run are `-+` steps and cannot keep the task from starting.
  6. A timer that fired without a record three minutes later is a failed task: told once per firing, never for firings before the task's last change. A running task can be stopped (`tasks.stop`); a deleted task's service is stopped before its files go.
  7. Whether an app should have a process is a column (`app.process_expected`, set by a start, cleared by "remove"): an expected app missing from pm2 on two looks in a row is told as lost instead of counting as stopped by hand.
  8. The prune step is given the names it must not remove (the live release and the one before it) and a new release's name is never older than the newest one (`nextReleaseName`), so a clock set back cannot order a new release behind old ones.
  9. A deploy reads the app's row again when its turn comes and before it starts the process; who, where and with which Node it is built stays as the deploy began.
  10. A rollback to a release whose folder is gone is refused before anything is switched (`needRelease`).
  11. When a deploy cannot go back because the agent does not answer, it says so in its outcome (`unfinished`) and the recovery of cut deploys takes it over at once; the notes used to be made at panel start only. Deleting release folders reads the `current` link on the disk and never removes what it points at; an unreadable link removes nothing.
  12. A static site's failed switch reads the link before the new release is removed: pointing at the new release means the deploy is done.
  13. "Keep this path" writes the app it is about to stop into a setting (`persist_restart`) and the panel start works the list off; an app that was stopped stays stopped; refused while a deploy runs. It stayed an action, not a job of the deploy kind: the durable note covers the cut, and the deploy check covers the overlap.
  14. Files a site delete still owes are a setting (`site_leftovers`), removed before the name is used again, at panel start and nightly.
  15. An app without a chosen Node version is fixed at its deploy to the panel's version of that moment, from the copies under runtimes/, so a panel update no longer moves it to another major version. Where the copy cannot be downloaded nothing is written and the panel's own Node is used as before: a server without a way out must still deploy.
  16. A Node version is not removed while a pm2 process runs on it, whatever the records say. Newer patches of installed versions are looked up nightly and kept in a setting; the page asks no host. End of support is not shown: the release list the agent reads has no such date, and a guessed one would be wrong.
  17. A failed build is tried again unless its output shows a cause that is the same at every try (an error in the code, or one the deploy diagnosis knows); output naming a network trouble is always tried again, and so is output that names nothing known. The narrow "only on network errors" rule of the finding would miss hosts that fail with texts of their own.
  18. pm2 starts after Docker and the database units (`After=`, which orders only what is installed). Starting in groups and one retry of `errored` apps were not added: pm2 starts two at a time already and the backoff of (3) keeps an app from giving up.
  19. The hook limit counts only pushes that would start a deploy; one over the limit is put in the queue and started when the limit opens, answered 202.
  20. The agent takes the disk limit off an account before it deletes it and after it makes one, for every account and not only for apps: the kernel keeps limits by number.
  21. After Git LFS files are written out the objects under `.git` of the release go (also those of submodules); hard links to the mirror were not used, the mirror belongs to another account.
  22. Hosted apps write no core dumps (`LimitCORE=0` in pm2's unit); a running pm2 keeps its old limit until it is restarted.
  23. A test of the run folder sweep passed only while the clock was before a date written in it (2026-12-24 10:00 UTC) and failed from that moment on; it sets the folder's time itself now.
  24. The system test is still skipped for releases (owner, 2026-12-24); the tag run of v1.62.8 on GitHub was still running when this was written (ubuntu:26.04 arm64 red, cause to be read when the run ends).
- 2026-12-24: 1.62.8 (Faz 87), the 24 findings about what grows without bound on the disk and about writes that are not safe. Decisions:
  1. A move to another disk lists the source again after the copy and moves nothing when it changed (the copy is removed, the reason names the first entry); the copy is forced to its disk (`sync -f`, and on one of the panel's rclone disks until no upload waits, given up after 10 minutes without progress) before the source goes.
  2. A copy keeps holes (all-zero blocks are skipped, the size is set at the end) and makes a second name of a file as a link; the room asked for is `min(size, blocks*512)` with linked files once. ACLs and extended attributes are not carried: Node has no call for them and the copy stays within held handles; owners, modes and times a disk refuses are counted and reported, `EIO` ends the transfer.
  3. The record of an opened backup (`restore`, `ok`) and of what still runs is never pruned by the run window; a restore is written to `<target>.part` and renamed when whole; at panel start and nightly, `.part` folders go, whole folders without a record get a record again, manifests of one-item restores go after a day.
  4. A deploy upload asks whether a deploy can begin before the first byte is read; `DEPLOY_UPLOADS/<target>-<id>` folders without a running deploy are emptied at panel start and nightly.
  5. Free room is the worse of bytes and file entries: `freeOf` turns the free share of inodes into bytes of the disk, so reserve, floor and holds need no second rule; `Room.tight` says which, the agent's `no_space` carries it, and the disk alert names inodes when they are the fuller of the two. File systems that count none (btrfs, most network disks) go by bytes.
  6. Dumps the panel takes by itself carry their reason in the file name (`deploy-`, `load-`); the newest 5 of each reason are kept for each database. Dumps of the admin are never pruned. Any dump is found by id (`getDump`), not within the newest 200.
  7. The upload cache of rclone (`/var/cache/atc-server/disks`) is watched for every growing op whose path is on one of the panel's remote disks: refused below its reserve, stopped at its floor, but the size of the work is not held on it (the cache empties while the work runs). A copy waits before each file while that disk has less than twice its reserve and uploads are going on.
  8. `remotedisk.apply` counts waiting uploads again after the unit is stopped and refuses (settings of before come back) when any wait or the cache cannot be read; a missing cache is none.
  9. One helper writes the agent's files of the system (`agent/src/os/system-file.ts`: new file, fsync, rename, fsync of the folder): fstab (swap, quota), panel.env, sshd drop-in, VPN, certificates, cron files, registry accounts, undo state, firewall state, and `fs.write`. A file that cannot be read is never rewritten from nothing. Lint rule `loose-rename` forbids a temporary file renamed by hand in `agent/src`. Uploads of large files are not fsynced (not asked for by the finding; the cost would be on every upload).
  10. `docker.exec` with a file on stdin is a load into a database: Docker's disk is watched and the size of the file held; not soft, a load below the reserve is refused. `sqlite.putBack` is watched too, soft, as part of taking a backup back.
  11. Build cache: new read op `docker.buildCache`, prune kind `buildCache` in the panel, part of "all".
  12. Package manager caches: a fixed list of folders under the app folder (`PM_CACHES`), removed as the app's own account with `rm -rf` by name; the nightly run empties an app above `maintenance.appCacheMb` (default 1024, 100–102400) unless it is being deployed; the whole cache goes, since no package manager shrinks to a size. Sites are not covered: their builds have the release as home and the cache goes with the release.
  13. Deletes of what a record stands for go through `removeGone`: only `not_found` counts as gone. App: the record stays and the delete can be repeated (the mirror goes before the record). Dump: the record stays. Site: the record is gone by then (Caddy first), so the job fails and names the folder that is left.
  14. Reads of user paths (`fs.stat|realpath|list|read|strayLinks|download|du|search`) ask the disk first through `disk-ask` and are refused with `timeout` and `detail.deadDisk` when it does not answer; the four short ones are given up after 60 s so the heavy slot is free again (the hung call itself cannot be taken back). The start of the agent waits at most 15 s for the app folders and 10 s for each; the nightly log care skips an app whose log folder does not answer. Writes are not covered.
  15. Half work: `agent/src/half-work.ts` notes path, inode, device, birth time and kind of what a copy or a database put-back is writing; the agent's start removes exactly that object. Birth time is part of the identity because a test showed a disk giving the inode of a removed file to the next one. Leftovers of a Node installation are removed by name at start. `fs.write` temporaries are not noted (two more file operations for every save; they are small).
  16. `placeNew`: without the consent to overwrite, a file gets its name by `link` + `unlink` (refused by the disk when the name is taken); where there are no hard links and for folders the look comes right before the rename. Used by `fs.uploadEnd`, `fs.rename`, `fs.write createOnly`.
  17. Row ceilings beside the age: 200,000 events (never an open alert), 200,000 deliveries (never a pending one), 100,000 sign-in attempts; audit keeps its 500,000. Fixed, shown on the Maintenance tab, not settings.
  18. Deploy logs: the newest 5 of each target whole, of older ones the last 16 KB with a first line that says so; nightly.
  19. Deploys of a deleted site go when Caddy took the config without it, and nightly for any target that is gone.
  20. The tag run of v1.62.7 on ten systems: nine green and the real tests green; ubuntu:22.04 (arm64) red. Cause in the test, not the product: `systemctl kill -s KILL caddy` answered "Failed to send signal SIGKILL to auxiliary processes: Input/output error" there, the case threw before waiting for Caddy to come back, and the site cases after it met a Caddy that was still starting. The case now kills the main process by its number. The system test is still not run locally before a release (owner, 2026-12-24); 1.62.4 to 1.62.8 went out without it.
- 2026-12-24: 1.62.7 (Faz 86), the 13 findings about restores and backups that are cut short. Decisions:
  1. A database restored from a backup keeps its old container, stopped and renamed `<name>-before-<stamp>`, until the new one answers; the image is pulled before anything is stopped; the take-back step `db-back` renames it back (old journals with `db-provision` are still read).
  2. A key/value file (Redis, Valkey) is loaded into a copy on a volume of its own, and the database is moved to that volume only when the copy came up with the file; `scratch` targets (made for the load: copy, version change, restore from backup) are loaded in place. Leftover copies carry the label `atc.database.restoring` and are swept at panel start.
  3. Starting an app again while a restore is taken back is best effort: a failure is a note in the outcome, not the end of the take-back; an app that was stopped before is not started. A journal that cannot be taken back is shown on the overview and can be dropped by the admin (`restore.drop`, audited); it is never dropped by itself.
  4. The parts of a backup are written to `backup_set` as `failed` as soon as the file snapshot exists; retention forgets failed sets older than the newest set that ended, and always forgets `warm` snapshots.
  5. The record of a database names the volume its container really mounts (`withDataVolume`): read before a restore, before a delete with data, and for all databases at panel start.
  6. The room check of a backup runs after its run is opened, so a repository without room has a failed run and its notice.
  7. Only a parent `backup` run (or a `files` run without a parent, from old history) counts as the last good backup; the lateness notice says so when backups ran but ended partial.
  8. `not_found` while starting what a backup stopped means gone: dropped from `backup_paused`; removing an app or container retries the list at once.
  9. Volumes with driver options: the agent mounts them for the copy with Docker's own options at Docker's own mount point (`docker.volume.hold`, marker in `/run/atc-server/volume-holds`, released at agent start), instead of a helper container, which would need an image with a program that waits. A restore refuses such a volume up front instead of writing through the mount: the data lives on someone else's server and cannot be set aside for a take-back. Plugin drivers and tmpfs are out of scope.
  10. `pg_restore --single-transaction`; before a load that is not all or nothing (MariaDB, a PostgreSQL cluster dump, a compressed file) the panel takes a dump of what is there and loads nothing without it, unless the admin ticks the option in the window.
  11. A dump pulled out of a backup has its record from the start (`running`); at panel start dump files of the panel's own naming without a record and the SQLite copy folder are removed.
  12. Stopped databases started for a dump are listed in `backup_started` before the start and stopped at panel start if still listed.
  13. Two dumps of one database in the same second get different file names (found by the real test of decision 10).
  14. The tag run of v1.62.6 on ten systems: eight green, two red on one case; the cause was in the product (`endScope` took the scope folder systemd had not removed yet for programs left running) and is fixed by reading `cgroup.procs`.
