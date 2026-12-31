# İzleme

**İzleme** sayfası bir siteyi, uygulamayı ya da adresi düzenli olarak ister ve yanıt vermediğinde haber verir.

- **Neye bakılır.** Sitenin kendi adresine. Parola korumalı sitede parola ekranına değil, arkasındaki uygulamaya bakılır. Yayında olmayan ya da bakıma alınan site izlenmez; yalnız yıldızlı adı olan sitede yıldızın yerine `www` konur.
- **Ne zaman "yanıt vermiyor" sayılır.** Ayarladığınız sayıda deneme art arda başarısız olunca. Bu yüzden bir kesintinin bildirimi, sıklık ile deneme sayısının çarpımı kadar gecikebilir. İlk başarılı denemede "düzeldi" bildirimi gider. Hiç yanıt vermeyen bir hedef giderek seyrek denenir (en çok 15 dakikada bir); iki deneme arasındaki süre yüzdeye kapalı olarak girer ve ne kadarının böyle sayıldığı grafiğin altında yazar.
- **Yüzde nasıl hesaplanır.** Her deneme, temsil ettiği süre kadar sayılır. Bu yüzden sıklığı değiştirmek eski günlerin ağırlığını değiştirmez.
- **Adres, beklenen durum kodu ya da aranan metin değişirse** yüzde ve grafik o andan sonrasını gösterir; önceki ölçümler başka bir şeyin ölçümüdür.
- **1.93.6 ve öncesinden kalan ölçümler** denemelerin süresini taşımaz; yükseltme bu süreyi izlemenin o günkü sıklığından doldurur. Grafik böyle bir zamanı gösteriyorsa altında o tarihten öncesinin yaklaşık olduğu yazar.
- **Ne başarılı sayılır.** Beklenen kodu boş bırakırsanız 500'den küçük her yanıt; 404 veren bir API de ayakta sayılır. Yalnız belirli bir kodu ya da sayfada geçen bir metni de isteyebilirsiniz.
- **Neyi göremez.** Denemeler bu sunucudan yapılır: sunucunun kendisi ya da internet bağlantısı kesilirse haber veremez. Bunun için dışarıdan bir gözetim gerekir: [Bildirimler, Dış gözetim](bildirimler.md#dış-gözetim).

Bildirimin nereye gideceği **Bildirimler** sayfasındaki kanallarla ve kurallarla belirlenir.

## İzleme eklemek

**İzleme ekle…** üç şeyden birini izler:

| İzlenen | Adres boş bırakılırsa | Adres yazılırsa |
| --- | --- | --- |
| Site | Sitenin alan adı denenir; alan adı değişince izleme de onu izler. | Sitenin alan adlarından biriyle başlamalıdır; yol eklenebilir (`/saglik`). |
| Uygulama | Uygulamanın kendi portu denenir; port değişince izleme de onu izler. | `http://127.0.0.1` ve uygulamanın portuyla başlamalıdır; yol eklenebilir. |
| Adres | Boş bırakılamaz. | Herkese açık bir `http` ya da `https` adresi. Yerel ağdaki adresler ve sunucunun kendi adresleri denenmez. |

Bir siteyi eklerken penceredeki **Erişilebilirliğini izle** anahtarını açarsanız izlemesi de eklenir: site 5 dakikada bir istenir. İzlenmeyen siteleriniz varsa sayfa adlarını listenin altında yazar.

## Geçmiş

İzlemenin menüsündeki **Geçmişi göster…** seçilen aralıkta ne kadar erişilebilir olduğunu, yanıt süresini ve kesintileri gösterir. Geçmişin ne kadar saklandığı **Ayarlar › Bakım** sekmesindedir; 30 günden uzun saklanıyorsa 90 gün ve 1 yıl da seçilebilir.

- **İzlemeyi durdur** denemeleri keser, geçmiş kalır.
- **İzlemeyi sil…** geçmişi de siler ve açık bildirimi kapatır; izlenen siteye ya da uygulamaya dokunmaz.
- Sunucunun DNS'i yanıt vermediği için yapılamayan deneme kesinti sayılmaz, "ölçülmedi" diye yazılır.
- Yedek için bilerek durdurulan uygulama ve onun sitesi de kapalı sayılmaz: yeniden başladıktan iki dakika sonrasına kadarki başarısız denemeler "ölçülmedi" diye yazılır, bildirim gitmez. Uygulama yeniden başlatılamadıysa hemen kapalı sayılır.
