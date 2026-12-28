# Güvenlik

[English](#security)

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

Panele yönetici olarak giriş yapabilen kişi sunucuyu root olarak yönetir. Bu tasarımın gereğidir, açık sayılmaz. Panelin nasıl korunduğu: [Panelin güvenliği](docs/panel-guvenligi.md).

# Security

## Reporting a vulnerability

If you found a security vulnerability, **do not open a public issue**. Send it privately through GitHub: the **Report a vulnerability** button in the repository's **Security** tab, or directly [this page](https://github.com/alitalipcalikoglu/atc-server/security/advisories/new). Only the owner of the project sees the report.

These make the review faster:

- The affected version (written at the bottom of the panel's left menu and in the output of `atc doctor`) and the operating system
- What the vulnerability gives: who reaches what, with which permission
- Steps to reproduce it, or a small piece of code that does
- The fix you suggest, if you have one

Do not send your own server's password, key, domain, or personal details found in logs. Test only on your own server.

## What happens next

The report is reviewed and answered on the same page. If the vulnerability is real, its fix is published with a new release. Its details are not made public before the fix; the **Güvenlik** (security) section of the changelog says what you have to do. One person runs the project, so no exact time is promised.

## Supported versions

Only the newest release gets fixes. The panel tells you of a new release itself; you update on **Settings → Updates**. The signature of the releases: [Release signing](docs/en/release-signing.md).

## Scope

The panel, the root agent and the installation and update scripts are in the scope of this repository. Report vulnerabilities of Caddy, Docker, pm2, the databases and the apps installed from the store to those projects; if you think the panel sets them up insecurely, write to us.

Whoever can sign in to the panel as an administrator manages the server as root. This is by design and does not count as a vulnerability. How the panel is protected: [Panel security](docs/en/panel-security.md).
