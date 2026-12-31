# Dosyalar

Menünün üstündeki **Dosyalar** düğmesi sunucudaki klasörleri bir pencerede açar. Uygulamaların ve sitelerin kendi sayfalarındaki dosya görünümü de aynı penceredir, o klasörden başlar.

- **Yükle…**: dosyaları sürükleyip bırakın ya da seçin. Aynı adlı bir dosya varsa üzerine yazmadan önce sorulur. Yarım kalan bir yükleme yerindeki dosyaya dokunmaz.
- **Düzenleme**: metin dosyaları 256 KB'a kadar düzenleyicide açılır. Dosya siz düzenlerken diskte değiştiyse kaydetme durur ve söyler; üzerine yazmak ayrıca onay ister. Daha büyük ve metin olmayan dosyaları indirin.
- **Kopyala…**, **Taşı…**, **Yeniden adlandır…**: hedefte aynı adlı bir öğe varsa işlem reddedilir.
- **Sıkıştır…** seçilen öğelerden `zip` ya da `tar.gz` arşivi yapar, **Çıkart…** bir arşivi seçtiğiniz klasöre açar; aynı adlı dosyaların üzerine yazılabilir. Açılınca 2 GB'ı ve kendi boyutunun 100 katını birden aşan arşiv açılmaz. Arşiv, hazır olduğunda yerine konur; yarım kalan bir işten geriye dosya kalmaz.
- **İzinler…**: izin kipi (`755`, `0644`), sahip ve grup. İstenirse içindeki her şeye uygulanır.
- **Sil…** kalıcıdır; çöp kutusu yoktur. İçine başka bir disk bağlanmış bir klasör silinmez, taşınmaz ve yeniden adlandırılmaz; önce diskin bağlantısını kesin.

Pencereyi doğrudan bir klasörde açan bir adres de vardır, yer imine ekleyebilirsiniz: `/?open=files&path=/srv`.

Panel, sistemin temel klasörlerini silmeyi ve taşımayı reddeder. Çok kalabalık klasörler sıralanmadan gösterilir; aradığınızı **Klasörde ara…** ile bulun.

Kopyalama, taşıma, sıkıştırma ve çıkartma arka planda sürer; pencereyi kapatabilirsiniz. Diskte yer azaldığında bu işler başlamaz: [Diskte yer azaldığında](sunucu.md#diskte-yer-azaldığında).
