# Sunucular

**Sunucular** sayfası birden çok sunucunuzu tek yerden gösterir: hangisi yanıt veriyor, işlemci, bellek ve disk ne kadar dolu, açık uyarı var mı.

Her sunucunun kendi paneli vardır ve tek başına çalışır. Bu panel ötekilere yalnızca sorar; onlarda hiçbir şey değiştiremez. Biri kapanırsa öbürleri etkilenmez. Bir sunucuda iş yapmak için satırındaki bağlantı düğmesi o sunucunun panelini yeni sekmede açar; orada kendi hesabınızla girersiniz.

## Sunucu eklemek

Öteki sunucuda panel kurulu ve 1.76.0 ya da daha yeni olmalıdır.

1. Öteki panelde **Ayarlar › API** sekmesinde **Anahtar ekle…** düğmesine basın. **Sunucu** ve **Uyarılar** için **Okuma** verin, öbür bölümleri **Yok** bırakın. **İzinli adresler** alanına bu sunucunun adresini yazarsanız anahtar başka yerden kullanılamaz.
2. Bu panelde **Sunucu ekle…** düğmesine basın; ad, panel adresi ve anahtarı girin.

Bağlantı kaydetmeden önce denenir. Yanıt gelmezse ya da anahtarın izni eksikse nedeni alanın altında yazar.

- Adres `https://` ile başlamalıdır. `http://` adresinde anahtar ağda açık metin olarak gider; bunu yalnızca VPN ya da yerel ağ için kabul edin.
- Anahtar şifrelenmiş olarak saklanır ve bir daha gösterilmez. Adresi değiştirirseniz anahtarı yeniden girmeniz gerekir.
- En çok 50 sunucu eklenir. Aynı sunucu iki kez eklenemez.

## İzleme ve bildirimler

Her sunucuya dakikada bir sorulur. Üç kez üst üste yanıt gelmezse ya da anahtar kabul edilmezse **İzlenen sunucu yanıt vermiyor** bildirimi gönderilir; yanıt gelince bildirim kapanır. Bu panelin DNS'i çalışmıyorsa öteki sunucular suçlanmaz.

Öteki sunucunun kendi uyarıları (disk, servis, yedek) burada yalnızca görünür. Bildirimleri o sunucunun paneli kendi kanallarına gönderir.

**Ayrıntılar…** son yanıtı gösterir: panel sürümü, çalışma süresi, yük, kullanım ve açık uyarılar. Yanıt vermeyen sunucuda bunlar son yanıtın alındığı ana aittir.

## Listeden çıkarmak

**Listeden çıkar…** izlemeyi bitirir ve kayıtlı anahtarı siler. Öteki sunucuda hiçbir şey değişmez; anahtarı oradaki **Ayarlar › API** sekmesinden ayrıca iptal edin.
