# Güvenlik

## Açık bildirme

Bir güvenlik açığı bulduysanız **herkese açık bir sorun kaydı açmayın**. Bildirimi GitHub üzerinden gizli olarak gönderin: deponun **Security** sekmesinde **Report a vulnerability** düğmesi, ya da doğrudan [bu sayfa](https://github.com/alitalipcalikoglu/atc-server/security/advisories/new). Bildirimi yalnızca projenin sahibi görür.

Şunları yazarsanız inceleme hızlanır:

- Etkilenen sürüm (panelde sol menünün altında ya da `atc doctor` çıktısında yazar) ve işletim sistemi
- Açığın ne sağladığı: kim, hangi yetkiyle, neye ulaşıyor
- Yineleme adımları ya da küçük bir deneme kodu
- Varsa önerdiğiniz düzeltme

Kendi sunucunuzun parolasını, anahtarını, alan adını ve günlüklerdeki kişisel bilgileri göndermeyin. Denemeleri yalnızca kendi sunucunuzda yapın.

## Sonra ne olur

Bildirim incelenir ve yanıt aynı sayfada verilir. Açık doğruysa düzeltmesi yeni bir sürümle yayınlanır. Ayrıntısı düzeltmeden önce açıklanmaz; değişiklik günlüğündeki **Güvenlik** bölümü ne yapmanız gerektiğini söyler. Proje tek kişiyle yürür, bu yüzden kesin bir süre sözü verilmez.

## Desteklenen sürümler

Düzeltmeler yalnızca en son sürüme gelir. Panel yeni sürümü kendisi bildirir; **Ayarlar → Güncellemeler** sayfasından güncellenir. Sürümlerin imzası: [Sürüm imzası](docs/surum-imzasi.md).

## Kapsam

Panel, root ajanı, kurulum ve güncelleme betikleri bu deponun kapsamındadır. Caddy, Docker, pm2, veritabanları ve mağazadan kurulan uygulamaların kendi açıklarını o projelere bildirin; panelin onları güvensiz kurduğunu düşünüyorsanız bize yazın.

Panele giriş yapabilen kişi sunucuyu root olarak yönetir. Bu tasarımın gereğidir, açık sayılmaz. Panelin nasıl korunduğu: [Panelin güvenliği](docs/panel-guvenligi.md).
