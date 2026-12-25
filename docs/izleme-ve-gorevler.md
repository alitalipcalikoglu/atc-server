# İzleme ve zamanlanmış görevler

## İzleme

**İzleme** sayfası bir siteyi, uygulamayı ya da adresi düzenli olarak ister ve yanıt vermediğinde haber verir.

- **Ne zaman "yanıt vermiyor" sayılır.** Ayarladığınız sayıda deneme art arda başarısız olunca. Bu yüzden bir kesintinin bildirimi, sıklık ile deneme sayısının çarpımı kadar gecikebilir. İlk başarılı denemede "düzeldi" bildirimi gider.
- **Ne başarılı sayılır.** Beklenen kodu boş bırakırsanız 500'den küçük her yanıt; 404 veren bir API de ayakta sayılır. Yalnız belirli bir kodu ya da sayfada geçen bir metni de isteyebilirsiniz.
- **Neyi göremez.** Denemeler bu sunucudan yapılır: sunucunun kendisi ya da internet bağlantısı kesilirse haber veremez. Bunun için dışarıdan bir gözetim gerekir: [Bildirimler, Dış gözetim](bildirimler.md#dış-gözetim).

Bildirimin nereye gideceği **Bildirimler** sayfasındaki kanallarla ve kurallarla belirlenir.

## Zamanlanmış görevler

**Sunucu › Zamanlanmış görevler** belirli zamanlarda komut çalıştırır. Görevler systemd zamanlayıcısıdır: panel kapalıyken de çalışırlar.

- **Komut** `bash` ile çalışır, birden çok satır olabilir. Çıktının sonu geçmişte saklanır.
- **Uygulama seçilirse** görev o uygulamanın kullanıcısıyla, klasöründe ve ortam değişkenleriyle çalışır; uygulama silinince görev de silinir.
- **Kullanıcı**: mümkünse root yerine işe yetecek bir kullanıcı seçin.
- **Zaman** beş alanla yazılır (dakika, saat, gün, ay, haftanın günü) ve sunucunun saatine göredir. `30 2 * * 1-5` hafta içi 02.30 demektir.
- **Süre sınırını** aşan çalışma durdurulur ve başarısız sayılır.
- **Kaçan çalışma**: sunucu o saatte kapalıysa, ilgili seçenek açıkken görev sunucu açılınca bir kez çalışır.
- **Başarısızlık** bildirim gönderir; geçmişte çıkış kodu ve çıktı görünür.

### Elle yazılmış crontab satırları

Sayfa, sunucudaki crontab dosyalarında bulduğu satırları da gösterir. **Panele taşı** aynı zamanlamayla bir görev oluşturur ve eski satırı yorum satırına çevirir; komut iki kez çalışmaz.

### Görev çalışmıyorsa

1. Görevin menüsünden **Şimdi çalıştır…** ile deneyin ve çıktısına bakın.
2. Çıkış kodu 127 "komut bulunamadı" demektir: görev, oturum açtığınızdaki `PATH`'i kullanmaz. Komutun tam yolunu yazın.
3. Çıkış kodu 126 ya da "Permission denied": seçilen kullanıcının dosyaya izni yoktur.
