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
- Tek alan adı, tek site: her sunucunun yolu (`/<hesap>/`) kendi servisinin `127.0.0.1` portuna gider. Sitelerin var olan yol kuralları kullanılır.
- Temizlikten sonra servis kendini yeniden başlatır ki sayaç doğru kalsın. restic kopan bağlantıyı yeniden dener.
- Bağlantı kodu: sürüm, adres, hesap, hesap parolası ve depo parolası. Bir kez gösterilir. Öteki panelde **Depo ekle** formunu doldurur; kayıt var olan `rest` türüdür.
- Temizleyici eski yedekleri silebilmek için depo parolasını bilir: hizmeti veren sunucunun yöneticisi yedekleri açabilir. Belgede açıkça yazılır.
- Mağazadan kurulmuş Restic Server uygulamaları olduğu gibi çalışır.

## Denenenler (2026-12-31, gerçek Docker, arm64)

- Bir sunucunun hesabı ötekinin klasörünü ve servisini açamadı (401). Anlık görüntü silme isteği 403 ile reddedildi, yedek yerinde kaldı.
- 3 MB sınırlı depoya 6 MB'lık yedek 507 ile durdu.
- Temizlikten sonra yalnız o sunucunun servisi bir dakika içinde kendini yeniden başlattı; depo açılmaya devam etti.
- Sunucu başına bellek yaklaşık 3 MB'tır.
