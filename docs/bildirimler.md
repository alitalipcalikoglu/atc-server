# Bildirimler

**Bildirimler** sayfası sunucuda bir şey ters gittiğinde size nasıl haber verileceğini belirler. Bölümler sayfadaki sekmelerin sırasındadır; sondaki teslim kuralları, bildirimi alan bir sistem yazanlar içindir.

## Kanallar

Bildirimin gideceği yer bir kanaldır; **Kanal ekle…** ile kurulur. Kaydettikten sonra kanalın test bildirimini gönderin. Her kanala en düşük önem derecesi verilebilir; hangi olayların bildirileceği **Kurallar** sekmesindedir.

| Kanal | Gerekenler |
| --- | --- |
| E-posta | SMTP sunucusu, port (465 baştan TLS, 587 STARTTLS), kullanıcı adı, parola, gönderen ve en çok 10 alıcı. Gmail ve benzerlerinde hesabın parolası değil, uygulama parolası gerekir. |
| Telegram | Bot token'ı ve sohbet kimliği. Telegram'da `@BotFather` ile bot oluşturup token'ı alın, bota bir mesaj yazın, `https://api.telegram.org/bot<token>/getUpdates` yanıtındaki `chat.id` değerini girin. |
| Webhook | `https` adresi; isteğe bağlı gizli değerle her istek [imzalanır](#i̇mza). Panel kendi JSON biçimini gönderir; Slack, Discord, Teams ve Mattermost bu biçimi doğrudan kabul etmez, araya bir dönüştürücü (örneğin n8n) gerekir. |
| ntfy | Sunucu adresi ve konu adı. Konu adını bilen herkes okuyup yazabildiği için tahmin edilemeyen bir ad seçin; korumalı konularda token girin. |
| Tarayıcı | Önce **Tarayıcı** sekmesinde bu cihazın bildirimlerini açın, sonra Tarayıcı türünde bir kanal ekleyin. Panel HTTPS ile açılmalıdır; iPhone'da panel ana ekrana eklenmiş olmalıdır. |

### E-posta (SMTP) şifrelemesi

- **Doğrudan TLS** açıksa ya da port 465 ise bağlantı baştan TLS ile kurulur.
- Diğer bütün portlarda (25 dahil) **STARTTLS zorunludur**. Sunucu STARTTLS sunmazsa e-posta gönderilmez ve kanal hata gösterir.
- Sunucu sertifikası her zaman sunucu adına göre doğrulanır. En düşük TLS sürümü 1.2'dir.
- **Şifresiz göndermeye izin ver** seçeneği varsayılan olarak kapalıdır. Yalnızca kullanıcı adı olmayan ve güvendiğiniz bir iç ağdaki aktarıcı için açın. Açıkken sunucu STARTTLS sunuyorsa yine kullanılır; sunmuyorsa e-posta düz metin olarak gider.
- **İç ağdaki adrese izin ver** seçeneği e-posta, webhook ve ntfy kanallarında bulunur ve varsayılan olarak kapalıdır. Hedef kendi ağınızdaysa (`192.168.…`, `10.…`, sunucunun kendisi) açın; açıkken iç ağdaki adres `http` da olabilir. İnternetteki adresler için `https` şartı sürer.
- Kullanıcı adı girilmiş bir kanalda şifresiz gönderim seçilemez. Giriş bilgileri hiçbir zaman düz metin olarak gönderilmez.

1.31.0 ve öncesinde port 25'te STARTTLS zorunlu değildi. Bu sürümden sonra STARTTLS sunmayan bir port 25 aktarıcısı kullanıyorsanız kanalı düzenleyip **Şifresiz göndermeye izin ver** seçeneğini açın.

## Kurallar

**Eşikler** kartı hangi doluluk, yük ve süre değerlerinde uyarı açılacağını, anahtarlar hangi olayların bildirileceğini belirler: çökmeler, dağıtım ve yedek sonuçları, güvenlik güncellemeleri. Değer eşiğin biraz altına inince uyarı kendiliğinden kapanır; eşik çevresinde gidip gelen bir değer art arda bildirim üretmez. Disk doluluğu `df` komutundaki gibi, programların yazabileceği yere göre hesaplanır: sistemin root için ayırdığı pay boş yer sayılmaz. **Bildirim dili** kanallara giden metinlerin dilidir.

Hesaplarla ilgili iki olayın anahtarı yoktur, her zaman kaydedilir: **Yeni bir yerden giriş** (hesaba o adresten ilk kez girildi) ve **Hesap güvenliği değişikliği** (parola ya da kullanıcı adı değişti, iki adımlı doğrulama açıldı ya da kapatıldı, kurtarma kodları yenilendi, geçiş anahtarı eklendi, API anahtarı oluşturuldu, bir hesap davet edildi, rolü değişti ya da silindi). Bir kanala gitmesini istemiyorsanız o kanalın olay seçiminden çıkarın.

### Ne zaman gönderilir

- **Sessiz saatler** (Bildirimler > Kurallar) açıksa kritik olmayan bildirimler o saatlerde bekletilir ve süre bitince gider. Kritik bildirimler ve kritik bir uyarının bittiği haberi beklemez.
- Çözülmemiş bir uyarı aralıklarla yeniden gönderilir; çözülünce ya da siz susturunca durur.
- **Çökmeler** anahtarı açıkken, kendiliğinden duran ya da sürekli yeniden başlayan uygulama ve kapsayıcılar bildirilir. Panel kapalıyken ya da sunucu açılırken hata koduyla duran kapsayıcı, panel açıldıktan sonraki ikinci bakışta bildirilir. Panelden ya da elle durdurulanlar, hangi kodla kapanırlarsa kapansınlar, bildirilmez.
- Posta sunucusunda en az üç posta dört saatten uzun süredir bekliyorsa kritik olmayan bir uyarı açılır; sayı üçün altına inince kapanır. Nedenleri **Posta › Gönderim** sekmesindeki kuyrukta yazar.

### Dış gözetim

Sunucu tümüyle kapanırsa panel hiçbir şey gönderemez. Bunun için dışarıdan bakan bir hizmet gerekir:

1. healthchecks.io, Better Stack ya da benzeri bir hizmette bir dakikalık bir "kalp atışı" (heartbeat) kontrolü açın.
2. Verdiği `https://` adresini Bildirimler > Kurallar sayfasındaki **Dış gözetim** kartına yazın. Panel adresi kaydederken bir kez çağırır.
3. Hizmette, çağrı gelmeyince size nasıl haber vereceğini ayarlayın.

Panel adresi her dakika çağırır; adresten başka bir şey göndermez. Adres şifreli saklanır. Panel 5 dakikadan uzun kapalı kaldıysa, açılınca ne kadar kapalı kaldığını ayrıca bildirir.

**Tek kanalınız varsa** o kanalın bozulduğunu size haber verecek başka bir yol yoktur: parolası değişen bir SMTP hesabı ya da iptal edilen bir bot anahtarı bütün bildirimleri susturur. Dış gözetim bunu görmez, çünkü panel çalışmayı sürdürür. Panel ana sayfası ve Bildirimler sayfası çalışmayan kanalı gösterir; en güvenlisi farklı türden ikinci bir kanal eklemektir.

## Olaylar

**Açık uyarılar** henüz çözülmemiş olanlardır; değer normale dönünce kendiliğinden kapanır, elle de çözüldü olarak işaretlenir. Satırdaki zil düğmesi uyarıyı **susturur**: açık kalır ama hatırlatılmaz ve sayılmaz. Durum ağırlaşırsa ya da düzelip yeniden bozulursa yine bildirilir. **Son olaylar** geçmişi ve her birinin teslim durumunu gösterir. Geçmişi temizlemek açık uyarılara dokunmaz.

## Tarayıcı

Bildirimleri panel kapalıyken de bu cihazın bildirim alanına getirir. Her tarayıcıda ayrı ayrı açılır; açtıktan sonra **Kanallar** sekmesinde Tarayıcı türünde bir kanal bulunmalıdır. Açılmıyorsa panelin HTTPS ile açıldığına ve tarayıcının site ayarlarında bildirim izninin reddedilmediğine bakın. Kullanmadığınız cihazın aboneliği aynı sekmeden kaldırılır. Abonelik, onu açan hesaba bağlıdır: hesap silinince ya da rolü salt okunura düşünce o tarayıcıya artık bildirim gitmez.

Sekme **Tarayıcı bildirimlerinin anahtarları okunamadı** diyorsa kayıt bozulmuş ya da panelin şifreleme anahtarı değişmiştir; hiçbir tarayıcıya bildirim gitmez. **Yeni anahtar üret** düğmesine basın, sonra bildirim alan her tarayıcıda paneli bir kez açın: abonelik kendiliğinden yenilenir.

## Teslim kuralları

### Gönderim sırası

- Her olay, eşleşen her kanal için bekleyen bir teslim kaydı olarak sıraya girer. Sıra dakikada bir işlenir.
- Bir kanalda aynı anda 3'ten fazla bildirim bekliyorsa bunlar tek bir özet bildirimde birleştirilir.
- Kanallar birbirini beklemez: aynı anda en fazla 4 gönderim yapılır. Takılan bir kanal sonraki turlarda yalnızca kendini bekletir. Dört gönderim birden takılırsa diğerleri bir gönderimin bitmesini ya da süresinin dolmasını bekler.
- Bir kanalın kendi bildirimleri eskiden yeniye, birer birer gider. Başarısız olan bir bildirim yeniden denenmeyi beklerken daha yeni bildirimler ondan önce ulaşabilir; kesin sıra için `at` alanına bakın.
- Tek bir gönderim en fazla 90 saniye sürebilir; webhook ve ntfy istekleri 10 saniyede yanıt bekler. Yanıt gelmezse gönderim başarısız sayılır ve yeniden denenir.
- Yeniden deneme aralıkları: 1 dakika, 5 dakika, 15 dakika, 1 saat, 6 saat. Bundan sonra kayıt teslim edilemedi olarak kalır ve kanalın yanında hata gösterilir. "Yeniden dene" düğmesi kayıtları tekrar sıraya koyar.
- Kanal yeniden çalışınca bekleyen kayıtlar sıralarını beklemez, ilk başarılı gönderimden sonra gider. Bu arada biten bir uyarının başlangıcı, bittiği haberi gittikten sonra artık gönderilmez.
- Süresi dolan bir gönderimin bağlantısı kapatılır. Aynı bildirimin yeni denemesi, öncekinin kapanmasını bekler.
- Sunucunun DNS'i yanıt vermiyorsa gönderim geçici hata sayılır ve yeniden denenir.
- Bir kanalın kayıtlı olay seçimi bozulmuşsa o kanala yalnızca bu sorunun uyarısı gider. Kanalı düzenleyip olayları yeniden seçince gönderim sürer; arada olanlar **Olaylar** sekmesindedir.

### En az bir kez teslim

Teslim **en az bir kezdir**. Panel bir bildirimi gönderir, ardından gönderildi diye kaydeder. Bu iki adım arasında şunlar olursa aynı bildirim ikinci kez gönderilir:

- Panel gönderimden hemen sonra yeniden başlar ya da durur.
- Karşı taraf bildirimi alır ama süre dolmadan yanıt vermez (webhook için 10 saniye).
- Karşı taraf bildirimi alır ama geçici bir hata kodu döner (5xx, 408, 429).

Bunun karşılığında, kesinti yüzünden gönderilip gönderilmediği bilinmeyen bir bildirim atlanmaz. Webhook alıcısının döndüğü diğer 4xx kodları kalıcı hata sayılır ve yeniden denenmez; kayıt teslim edilemedi olarak görünür.

#### Tekrarları ayıklamak

Her teslimin bir kimliği vardır. Kimlik, aynı teslimin her denemesinde aynı kalır:

| Kanal | Kimlik nerede |
|---|---|
| Webhook | `X-ATC-Delivery` başlığı (UUID biçiminde) |
| E-posta | `Message-ID` ve `X-ATC-Delivery` başlıkları |
| Telegram, ntfy, tarayıcı | Kimlik taşınmaz; tekrar ender olarak görünebilir |

Webhook alıcısı için öneri: son birkaç günün `X-ATC-Delivery` değerlerini saklayın. Daha önce gördüğünüz bir kimlik gelirse `200` dönün ve isteği işlemeyin. 2xx dışında bir yanıt başarısız sayılır.

Kimlik ilk denemeden önce kaydedilir. Yeniden denemede aynı bildirimler aynı kimlikle gider; özet bildirimler de böyledir. Bu arada gelen yeni bildirimler eski özete eklenmez, ayrı bir teslim olur. Geçmişten silinen bir olay özetten de çıkar.

#### İmza

Webhook'a gizli anahtar verildiyse her istekte `X-ATC-Signature-256` başlığı bulunur: `sha256=` ve ardından `HMAC-SHA256(anahtar, "<X-ATC-Timestamp>.<ham gövde>")` değerinin onaltılık yazımı. Doğrularken sabit zamanlı karşılaştırma kullanın ve çok eski zaman damgalarını reddedin.
