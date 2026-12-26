# Sürümlerin aynı makinede karşılaştırılması

CI'ın yük işi her koşuda başka bir makinede çalışır; iki koşunun sayıları yan yana konunca sürüm farkıyla makine farkı ayrılamaz. Bu sayfadaki ölçümlerde iki sürüm **aynı makinede** art arda kurulur ve aynı yük uygulanır: `perf-compare` iş akışı (`.github/workflows/perf-compare.yml`), sürüm başına üç tur, 10 işçi, 5 canlı akış, tur başına 3 dakika. Sonraki sürüm, öncekinin yük testinin doldurduğu veritabanıyla ölçülür; bu ona küçük bir dezavantajdır.

Değerler geçerli isteklerin p95 süresidir (ms), turlar sırayla yazılmıştır. Ham çıktı koşunun `perf-compare` ekinde 90 gün durur.

| Tarih | Sürüm | Sayfalar | API | Boşta panel / ajan belleği | Koşu |
| --- | --- | --- | --- | --- | --- |
| 2026-12-22 | 1.55.1 | 70, 66, 70 | 28, 24, 28 | 58 / 35 MB | 51051995451 |
| 2026-12-22 | 1.56.0 | 73, 70, 70 | 26, 28, 26 | 60 / 34 MB | 51051995451 |
| 2026-12-22 | 1.56.0 | 57, 47, 52 | 20, 14, 16 | 58 / 32 MB | 51066546680 |
| 2026-12-22 | 1.57.0 | 57, 57, 57 | 20, 19, 21 | 60 / 34 MB | 51066546680 |
| 2026-12-22 | 1.57.0 | 73, 66, 66 | 25, 23, 21 | 59 / 34 MB | 51089040189 |
| 2026-12-22 | 1.58.0 | 66, 70, 73 | 22, 23, 24 | 60 / 34 MB | 51089040189 |
| 2026-12-22 | 1.58.0 | 50, 45, 43 | 15, 14, 13 | 61 / 34 MB | 51111148741 |
| 2026-12-22 | 1.59.0 | 45, 45, 45 | 13, 13, 13 | 61 / 35 MB | 51111148741 |
| 2026-12-23 | 1.59.0 | 85, 77, 81 | 32, 28, 30 | 60 / 32 MB | 51342120100 |
| 2026-12-23 | 1.60.0 | 81, 81, 81 | 29, 30, 32 | 61 / 35 MB | 51342120100 |
| 2026-12-23 | 1.60.0 | 37, 34, 35 | 11, 10, 9 | 60 / 35 MB | 51367348071 |
| 2026-12-23 | 1.61.0 | 35, 35, 37 | 9, 10, 10 | 61 / 35 MB | 51367348071 |
| 2026-12-23 | 1.61.0 | 55, 47, 47 | 17, 15, 14 | 60 / 35 MB | 51381697014 |
| 2026-12-23 | 1.62.0 | 52, 50, 52 | 16, 15, 17 | 65 / 35 MB | 51381697014 |

Boştaki bellek, ölçüm süresindeki en yüksek değerdir. 1.62.0'dan beri panel, veritabanının yedek alanını açılıştan sonraki ilk beş dakika içinde ayrı bir iş parçacığında yeniler; biten iş parçacığı sürecin belleğinde yaklaşık 15 saniye 5–8 MB, sonrasında yaklaşık 1,5 MB bırakır (2026-12-23'te ölçüldü). 1.62.0 satırındaki 65 MB bu anlık tepeyi içerir; kalıcı fark 1,5 MB kadardır ve giderilmesi planlıdır.

Yalnızca aynı koşunun satırları birbiriyle karşılaştırılır. Yeni bir karşılaştırma: `gh workflow run perf-compare.yml -f versions="1.58.0 1.59.0" -f rounds=3`; sonucu bu tabloya eklenir.

## Dolu bir sunucuda anlık ölçüm

Yukarıdaki tablo 1.62.0'da durur: aynı makinede iki sürümü karşılaştıran uzun koşu ertelenmiştir, bu yüzden sonraki sürümlerin hız farkı **ölçülmemiştir**. Aşağıdaki değerler bir karşılaştırma değildir; 1.68.4'ün 43 kapsayıcı ve 6 Node uygulaması çalışan deneme sunucusundaki (Ubuntu 26.04, arm64, 4 çekirdek, 8 GB, 2026-12-26) tüketimidir. Saniyede bir örnek alınmıştır; bellek süreçlerin kendi belleğidir (dosya önbelleği sayılmaz). Panel, ajan ve posta işlemcisi tek çekirdeğin, sunucununki dört çekirdeğin yüzdesidir.

| Ne | Boşta (60 sn) işlemci, ort. / en yüksek | Boşta bellek, ort. / en yüksek | Kesintisiz dağıtımda (75 sn) işlemci, ort. / en yüksek | Dağıtımda bellek, ort. / en yüksek |
| --- | --- | --- | --- | --- |
| Panel | %0,5 / %8,4 | 74 / 80 MB | %0,8 / %11,5 | 94 / 95 MB |
| Ajan | %1,1 / %10,3 | 116 / 125 MB | %1,1 / %12,6 | 120 / 121 MB |
| Posta sunucusu kapsayıcısı | %1,4 / %17,6 | 161 / 161 MB | %1,5 / %18,1 | 162 / 162 MB |
| Bütün sunucu | %1,7 / %7,3 | – | %2,8 / %17,2 | boş bellek 2165 MB'tan en az 1747 MB'a indi |

Dağıtılan uygulama küçük bir SvelteKit sitesidir (derleme 2 saniye). Boş bellekteki 418 MB'lık iniş derlemeyi ve kısa süre birlikte çalışan iki kopyayı içerir; ikisi de ajanın dışında, kendi gruplarında çalışır. Dağıtım boyunca siteye giden 352 isteğin hepsi yanıt aldı.
