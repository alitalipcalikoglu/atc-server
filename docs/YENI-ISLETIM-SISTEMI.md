# Yeni işletim sistemi ekleme

Panel, işletim sistemine özgü her şeyi tek bir yerden sorar: `agent/src/os/`. Paket yöneticisi, güvenlik duvarı, otomatik güvenlik yamaları, diller ve Docker deposu birer **sürücüdür**; her işletim sistemi bu sürücüleri seçen tek bir **profil** dosyasıdır. Panelin arayüzü ve ajanın geri kalanı hangi sistemde çalıştığını bilmez.

| Dosya | İçerik |
| --- | --- |
| `types.ts` | Sözleşme: bir işletim sisteminin yanıtlaması gereken her şey (`Platform`) |
| `index.ts` | Desteklenen sistemlerin listesi (`PLATFORMS`) ve çalışan sistemin bulunması |
| `ubuntu.ts`, `debian.ts` | Profiller |
| `sury.ts` | PHP sürümlerinin deposu ve paketleri, Debian ailesinde ortak |
| `sshd.ts` | SSH sunucusu: ayar okuma ve yeniden başlatma, her sistemde ortak |
| `apt.ts`, `ufw.ts`, `unattended-upgrades.ts`, `locale-gen.ts`, `distro-info.ts` | Debian ailesinin sürücüleri |
| `os.test.ts` | Her profilin geçmek zorunda olduğu ortak testler |
| `check.ts` | Gerçek makinede uygunluk denetimi (`--check-os`) |

## Önkoşullar

Şunlar her sistemde var sayılır, profilde yer almaz: systemd (`systemctl`, `journalctl`, `timedatectl`, `hostnamectl`, `localectl`), glibc, OpenSSH, `useradd` ailesi ve util-linux. systemd ya da glibc kullanmayan bir dağıtım (ör. Alpine) bu yapıyla eklenemez.

## Adımlar

1. **Profil:** `agent/src/os/<id>.ts` oluşturun. `id`, `/etc/os-release` içindeki `ID` değeridir. Uygun sürücü varsa onu kullanın; yoksa sözleşmedeki arayüzü uygulayan yeni bir sürücü dosyası yazın (ör. `dnf.ts`, `firewalld.ts`). Eksik bıraktığınız her yanıtı TypeScript derlemede gösterir.
2. **Liste:** Profili `index.ts` içindeki `PLATFORMS` dizisine ekleyin.
3. **Kurulum betiği:** `install.sh` içindeki "operating system" bölümüne aynı `id` ile bir satır ekleyin: desteklenen sürümler, paketleri ve Caddy'yi kuran işlevler. Sürüm listesi profildekiyle aynı olmalıdır; test karşılaştırır.
4. **Testler:** `npm run test:unit`. `os.test.ts` yeni profili kendiliğinden sınar. Yeni sürücünün çıktı ayrıştırıcıları için gerçek çıktılarla ayrıca test yazın.
5. **Temiz sistem denemesi:** `npm run test:os -- debian:13` (Docker gerekir). Sistemi temiz bir kapsayıcıda açar, paneli kurar ve sisteme özgü bütün değişiklikleri gerçekten yapar. Ardından panelin özelliklerini (siteler, uygulamalar, GitHub projeleri, veritabanları, Docker, yedek) kullanır, sistemi yeniden başlatıp hepsine bir daha bakar; bu bölüm (`scripts/os-test/features.mjs`) her sistemde aynıdır. Bir sistem yaklaşık 10 dakika sürer. Yeni sistemin `apt` dışındaki bir paket yöneticisi varsa `scripts/os-test/Dockerfile` da uyarlanır.
6. **Gerçek makine:** Temiz bir sanal makineye kurun ve uygunluk denetimini çalıştırın. Hiçbir şeyi değiştirmez:

   ```bash
   sudo /opt/atc-server/runtime/node/bin/node /opt/atc-server/current/build-agent/agent.mjs --check-os
   ```

   Bütün satırlar `OK` olmalıdır. Kurulum betiği aynı denetimi sonunda kendisi de çalıştırır.
7. **Elle deneme:** Değişiklik yapan işlemleri panelden deneyin: paket güncelleme, Docker ve fail2ban kurulumu, güvenlik duvarını açma (SSH bağlantısı kopmamalı), SSH portu, otomatik yama saati, sistem dili, uzak disk ekleme.
8. **Belgeler:** Sistemi README'deki "Desteklenen işletim sistemleri" tablosuna ve `docs/KURULUM.md` gereksinimlerine yalnızca deneme geçtikten sonra, denendiği ortam ve tarihle yazın.

## Kurallar

- `agent/src/os/` dışında bir dağıtımın programını, dosya yolunu ya da adını yazmak yasaktır; `npm run lint` bunu `os-specific` kuralıyla reddeder. Panel metinleri de dağıtım adı içermez; ad gerekiyorsa parametre olarak verilir.
- Profil, benzediği sistemin yerine geçmez: `ID_LIKE` kullanılmaz. Denenmemiş bir sistemde kurulum başlamadan durur.
- Var olmayan özellik `null` verilir (`autoUpdates`, `locales`, kullanılmayan paketler); taklit edilmez.
- Güvenlik duvarı sürücüsü, bağlantıları kesmeye başlamadan önce SSH ile 80 ve 443 portlarını açmak zorundadır.
