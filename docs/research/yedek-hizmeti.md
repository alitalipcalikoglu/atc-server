# Yedek hizmeti: bir panel öteki panellerin yedek deposu olur

Kaynak: restic `rest-server` 0.15.0 (2026-11-23) deposundaki README, `handlers.go`, `htpasswd.go`, `quota/quota.go`, `repo/repo.go` ve Docker giriş betiği.

## rest-server hakkında bilinenler

- `--max-size` bütün veri klasörü içindir, kullanıcı başına sınır yoktur. Sınır aşılınca yanıt 507'dir.
- Kaplanan yer açılışta bir kez sayılır, sonra bellekte tutulur. Klasörden doğrudan silinen dosyalar (temizleyicinin sildikleri) sayaçtan düşmez; sayacın yenilenmesi için sunucunun yeniden başlaması gerekir.
- `--append-only` kilitler dışında hiçbir şeyi sildirmez. `--private-repos` her kullanıcıya yalnız kendi adındaki klasörü açar.
- `/healthz` 0.15 ile geldi.

## Tasarım

- Panelin kendi yığını: her sunucu için bir `rest-server` ve bir temizleyici. Sınır kullanıcı başına olmadığından her sunucuya ayrı servis açılır; veriler ve parolalar da böylece ayrılır.
- Temizleyicinin betiği mağazadaki Restic Server uygulamasınınkidir; tek kopyası orada durur.
- Tek alan adı, tek site: site `atc-depot/gateway` kapsayıcısına gider (Caddy, 8000), o da `/<hesap>/` yolunu o hesabın servisine iletir. Hiçbir port sunucuda açılmaz; ziyaretler günlüğe yazılmaz.
- Veriler `<klasör>/atc-depot/<hesap>` içindedir ve ajan tarafından açılan bir Docker birimi olarak bağlanır. Klasör yoksa hizmet başlamaz, yazılacak yer sistem diski olmaz.
- Sınırı olan sunucunun servisi temizlikten sonra kendini yeniden başlatır ki sayaç doğru kalsın; deponun ilk gününde başlatmaz. restic kopan bağlantıyı yeniden dener: yedek sürerken servis yeniden başlatıldı, yedek tamamlandı ve depo denetimi hatasız geçti.
- Caddy `handle` kurallarını `respond` kuralından önce çalıştırır: `/healthz` kendi `handle` bölümünde olmalıdır.
- Bağlantı kodu: sürüm, adres, hesap, hesap parolası ve depo parolası. Bir kez gösterilir. Öteki panelde **Depo ekle** formunu doldurur; kayıt var olan `rest` türüdür.
- Temizleyici eski yedekleri silebilmek için depo parolasını bilir: hizmeti veren sunucunun yöneticisi yedekleri açabilir. Belgede açıkça yazılır.
- Mağazadan kurulmuş Restic Server uygulamaları olduğu gibi çalışır.

## Denenenler (2026-12-31, gerçek Docker, arm64)

- Bir sunucunun hesabı ötekinin klasörünü ve servisini açamadı (401). Anlık görüntü silme isteği 403 ile reddedildi, yedek yerinde kaldı.
- 3 MB sınırlı depoya 6 MB'lık yedek 507 ile durdu.
- Temizlikten sonra yalnız o sunucunun servisi bir dakika içinde kendini yeniden başlattı; depo açılmaya devam etti.
- Sunucu başına bellek yaklaşık 3 MB'tır.

## Giriş kapsayıcılı hâli (2027-01-01, gerçek Docker, arm64)

`e2e-real/depot.real.spec.ts`: iki sunucu yedek alıp geri yükledi; öteki hesabın klasörü 401, silme isteği 403, sınırı aşan yedek 507 aldı ve öteki sunucunun yedeğini etkilemedi. Yığın kaldırılıp yeniden kurulunca yedekler yerindeydi. Olmayan disk ve bağlantı olan klasör reddedildi.
