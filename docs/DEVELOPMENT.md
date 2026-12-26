# Geliştirme

ATC Server'ın kodunu değiştirenler içindir. Ürünün ne yaptığı öbür belgelerdedir.

## Sıralar ve kilitler

Son sürümlerdeki hataların çoğu, aynı şey üzerinde aynı anda yapılan iki işten çıktı. Bu yüzden her şeyin tek bir koruması vardır. O şeye dokunan yeni iş aynı korumadan geçer; aynı şey için ikinci bir koruma yazılmaz.

| Ne | Koruma | İkinci iş | Kendi içinden çağrılırsa |
| --- | --- | --- | --- |
| Derleme, yedek, geri yükleme, büyük dosya işleri | ağır iş yerleri (`jobs.ts`), aynı anda iki iş | bekler | ilk işin parçasıdır |
| Yedek alma ve yedekten geri yükleme | `besideNoBackup` (`backup-gate.ts`) | bekler | ilk işin parçasıdır |
| Yedek deposu | `inTurn` (`backup-runs.ts`) | bekler | **çağrılmaz**, kendini bekler |
| Posta sunucusunu tek başına isteyen iş | `holdMail` (`mail/turn.ts`) | reddedilir | ilk işin parçasıdır |
| Posta sunucusunda değişiklik | `inMailTurn` (`mail/turn.ts`) | bekler | **çağrılmaz**, kendini bekler |
| Uygulamanın süreçleri ve ziyaretçilerinin gittiği yer | `inAppTurn`, `appTurnLater`, `changeProcess` (`app-turn.ts`) | bekler | ilk işin parçasıdır |
| Git deposunun kopyası | `mirrorTurns` (`git-access.ts`) | bekler | ilk işin parçasıdır |
| Veritabanı | `withDatabase`, `databaseJob`, `shareDatabase` (`databases.ts`) | reddedilir; yedek bekler | ilk işin parçasıdır |
| Sitenin kuralları | `ruleTurns` (`site-rules-actions.ts`) | bekler | **çağrılmaz** |
| Güvenilen vekil sunucular | `proxyTurn` (`site-front-actions.ts`) | bekler | **çağrılmaz** |
| Caddy ayarları | `optionsTurn` (`site-front-actions.ts`) | bekler | **çağrılmaz** |
| Panelin adresi | `addressTurn` (`panel-domain.ts`) | bekler | **çağrılmaz** |
| Caddy'nin dosyaları ve yapılandırması | `caddyTurn` (`sites.ts`) | bekler | **çağrılmaz** |
| Sertifika isteme | `certTurn` (`certs.ts`) | bekler | **çağrılmaz** |
| Güvenlik duvarı ve VPN | `firewallTurn` (`security.ts`) | bekler | **çağrılmaz** |
| Kapsayıcı kayıt hesapları | `accountsTurn` (`registry-accounts.ts`) | bekler | **çağrılmaz** |
| Görev kayıtlarını okuma | `collectTurn` (`tasks.ts`) | bekler | **çağrılmaz** |

**Sıra.** Birden fazlasını isteyen iş, korumaları tablonun üstünden altına doğru alır; tersi yapılmaz. Aynı ikisini ters sırayla alan iki iş birbirini sonsuza kadar bekler. Bir sıranın içinden başlatılıp beklenmeyen iş o sıraya sahip değildir, kendi sırasını alır.

Ajan, aynı kaynak üzerinde ikinci işlemi kendisi de reddeder (`agent/src/resource-lock.ts`). Bu son savunmadır: o reddi gören iş, panelin korumasından geçmemiş demektir.

`src/lib/server/turns.spec.ts`, bu tabloda olmayan bir koruma yazılınca hata verir ve sırayı gerçek korumalarla dener. `app-turn.spec.ts`, bir uygulamanın sürecini `changeProcess` dışında başlatan ya da durduran kodda hata verir.
