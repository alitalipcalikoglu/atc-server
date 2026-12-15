# GitHub hesap entegrasyonu araştırması

2026-12-14 tarihinde kontrol edildi. Her bilgi okunduğu resmi docs.github.com adresiyle verilmiştir. Resmi sayfada doğrulanamayanlar **[doğrulanmadı]** ile işaretlidir ve canlı testle teyit edilmelidir. Hiçbir istek gerçek token ile çalıştırılmadı.

## 0. Ortak istek kuralları

- Zorunlu başlıklar: `User-Agent` (yoksa reddedilir, geçersizse 403), `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`. (https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api)
- Yetki başlığı: `Authorization: Bearer <TOKEN>`; çoğu durumda `token <TOKEN>` de kabul edilir. (aynı sayfa)
- Not: güncel referans sayfaları örneklerde `2026-03-10` sürümünü gösteriyor (https://docs.github.com/en/rest/users/users). `2022-11-28` sürümünü sabit gönderiyoruz; desteklenen sürüm listesi ayrı "API Versions" sayfasında, burada okunmadı. **[doğrulanmadı: 2022-11-28 hâlâ destekleniyor mu]**
- Sayfalama: `Link` başlığında `rel="next|prev|first|last"`; `next` URL'si izlenir, kendimiz üretmeyiz; `Link` yoksa tek sayfa. `per_page` çoğu uçta en fazla 100, fazlası sessizce kısılır. (https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)
- Oran sınırı: PAT ve kullanıcı adına çalışan uygulamalar için saatte 5.000 istek. Başlıklar: `x-ratelimit-limit|remaining|used|reset|resource`. Birincil sınırda 403/429 ve `x-ratelimit-remaining: 0`; `x-ratelimit-reset` zamanına kadar bekle. İkincil sınırda `retry-after` varsa o kadar, yoksa en az 1 dakika bekle, sonra üstel geri çekil. Eşzamanlı en fazla 100 istek; içerik üreten (POST vb.) istekler dakikada ~80, saatte ~500. (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- Özel depoya yetkisiz erişimde 403 yerine **404** döner; token yetkisi, sahibi ve depo erişimi kontrol edilir. Fine-grained token veya App için "Resource not accessible" hatasında `X-Accepted-GitHub-Permissions` başlığı gereken izinleri listeler. (https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api)

## 1. Token doğrulama ve login okuma

- `GET https://api.github.com/user` yanıtında `login`, `id`, `avatar_url`, `type` zorunlu alanlardır. Klasik token için `read:user` veya `user` kapsamı yoksa kamusal (kısıtlı) yanıt döner. Fine-grained token için ayrı izin satırı yoktur. (https://docs.github.com/en/rest/users/users)
- Token türü önekten: `ghp_` klasik PAT, `github_pat_` fine-grained PAT, `gho_` OAuth uygulama token'ı, `ghu_` GitHub App kullanıcı token'ı, `ghs_` kurulum token'ı, `ghr_` yenileme token'ı. Kurulum token'ları artık sabit 40 karakter olmayabilir; uzunluğa güvenme. (https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github)
- Kapsamlar: `X-OAuth-Scopes` yanıt başlığı token'a verilmiş kapsamları, `X-Accepted-OAuth-Scopes` uç noktanın baktığı kapsamları listeler; kullanıcı kapsamı daraltmış olabilir, o yüzden istenen değil bu başlık okunur. (https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)
- Fine-grained token'lar kapsam kavramı taşımaz; bu yüzden `X-OAuth-Scopes` onlarda yoktur. Bu çıkarım izin modelinden gelir, sayfa bunu açıkça yazmıyor. **[doğrulanmadı]** Pratikte: önek `github_pat_` ise kapsam kontrolünü atla, yetkiyi gerçek çağrıların 403/404 sonucundan anla.

## 2. Erişilebilir depoları listeleme

- `GET /user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=100`. `visibility` (`all|public|private`) ve `affiliation` birlikte kullanılır; ikisi de `type` ile birlikte verilirse **422**. `sort`: `created|updated|pushed|full_name`. (https://docs.github.com/en/rest/repos/repos)
- Gereken alanlar: `full_name`, `private`, `default_branch`, `ssh_url`, `clone_url`, `pushed_at` (null olabilir), `permissions.admin` (ayrıca `pull`, `push`). (aynı sayfa)
- Fine-grained izin: `GET /user/repos` ve `GET /orgs/{org}/repos` için Metadata: read. (https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)
- `GET /user/orgs` (`per_page`, `page`): klasik token `user` veya `read:org` ister, yoksa 403; fine-grained token'da **200 ve boş liste** döner. (https://docs.github.com/en/rest/orgs/orgs)
- `GET /orgs/{org}/repos`: `type` (`all|public|private|forks|sources|member`, tek değer), `sort`, `direction`, `per_page` ≤ 100. (https://docs.github.com/en/rest/repos/repos)
- Kurulum (installation) gerektirmeyen yol: ayrıca `/user/repos` zaten `organization_member` ilişkisiyle kuruluş depolarını da getirir; ek çağrı yalnızca kuruluşa göre gruplamak için gerekir. SAML SSO'lu kuruluşlarda klasik PAT'ın kuruluş için yetkilendirilmesi gerekir. (https://docs.github.com/en/get-started/git-basics/about-remote-repositories)

## 3. Dallar

- `GET /repos/{owner}/{repo}/branches?per_page=100` (`protected=true|false` süzgeci); öğe: `name`, `protected`, `commit.sha`. Varsayılan dal depo nesnesindeki `default_branch`'tir. (https://docs.github.com/en/rest/branches/branches)
- `GET /repos/{owner}/{repo}/branches/{branch}`: 200, 301, 404; dal adında joker karakter olamaz. (aynı sayfa)
- Fine-grained izin: Contents: read. (permissions-required sayfası, yukarıdaki URL)

## 4. Deploy key

- `POST /repos/{owner}/{repo}/keys` gövde: `key` (zorunlu), `title`, `read_only` (true ise salt okunur; verilmezse okuma+yazma). 201 başarı; doğrulama hatasında veya uç kötüye kullanıldığında **422**. `GET /repos/{owner}/{repo}/keys` (`per_page` ≤ 100), `GET .../keys/{key_id}` (404), `DELETE .../keys/{key_id}` (204). Anahtarlar değiştirilemez; silip yeniden eklenir. (https://docs.github.com/en/rest/deploy-keys/deploy-keys)
- Fine-grained izin: Administration: read (liste), Administration: write (ekle/sil). (permissions-required sayfası)
- Klasik kapsam: deploy-keys referansı kapsam belirtmiyor, `repo` kapsamı sayfasında da deploy key anılmıyor; `admin:public_key`/`write:public_key` kullanıcı hesabının SSH anahtarları içindir. Depo yönetimi gerektiği için `repo` beklenir. **[doğrulanmadı]** Canlı testle teyit edilmeli: `X-Accepted-OAuth-Scopes` başlığı cevabı verir.
- Bir anahtar yalnızca bir depoda kullanılabilir; her depo için ayrı anahtar çifti gerekir. (https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)
- Hata biçimi: "key is already in use" 422 mesajı resmi sayfada **geçmiyor [doğrulanmadı]**; 422 gövdesindeki `message`/`errors[]` metnini UI'ya aktar ve "zaten kullanımda" eşlemesini canlı testle belirle. İzin eksikliği: özel depoda **404**, fine-grained/App'te "Resource not accessible" 403 (`X-Accepted-GitHub-Permissions` ile).
- PAT silinirse veya OAuth token iptal edilirse o token'la eklenen deploy key de silinir; PAT yenilemek silmez. Bu, token'ı döndürürken anahtarların kaybolacağı anlamına gelir. (deploy-keys referans sayfası)

## 5. Salt okunur liste + HTTPS klon için asgari fine-grained PAT

- Depo listesi: Metadata: read; dal listesi ve commit okuma: Contents: read; HTTPS klon: Contents: read. Metadata: read her fine-grained token'da örtük gelir. (permissions-required sayfası; Metadata örtüklüğü **[doğrulanmadı]**)
- HTTPS'te parola yerine PAT girilir; parola doğrulaması kaldırılmıştır. (https://docs.github.com/en/get-started/git-basics/about-remote-repositories) `https://x-access-token:TOKEN@github.com/owner/repo.git` biçimi bu sayfada anılmıyor **[doğrulanmadı]**; GitHub App token'ları için bilinen kullanıcı adıdır, PAT'ta herhangi bir kullanıcı adı çalışması beklenir. URL'ye token gömmek `.git/config` ve süreç listesine sızar; `GIT_ASKPASS` ile ver.
- SSH deploy key tercih sebebi: tek depoya sınırlı, token ise çok depoya erişir ve "esasen parola"dır; ama deploy key'in süresi dolmaz, parolasızdır ve kuruluş üyeliğine bağlı değildir. (managing-deploy-keys sayfası) Sunucuda uzun ömürlü klon için en küçük yetki yüzeyi deploy key'dir; token yalnızca API'de kalır.

## 6. OAuth device flow (kullanıcının kendi OAuth App'i)

- Önce uygulama ayarlarında "Enable Device Flow" açılmalı; kapalıysa `device_flow_disabled` hatası. (https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- `POST https://github.com/login/device/code` (`client_id`, `scope`). Yanıt: `device_code` (40 karakter), `user_code` (8 karakter, tireli), `verification_uri` (`https://github.com/login/device`), `expires_in` (varsayılan 900 sn), `interval`. Başlık olarak `Accept: application/json` gönder **[doğrulanmadı: form-encoded varsayılan]**.
- `POST https://github.com/login/oauth/access_token` (`client_id`, `device_code`, `grant_type=urn:ietf:params:oauth:grant-type:device_code`); `client_secret` gerekmez. Başarıda `access_token`, `token_type`, `scope`.
- Hata kodları: `authorization_pending` (devam et), `slow_down` (aralığa +5 sn, yanıttaki yeni `interval`), `expired_token` (yeni kod iste), `access_denied` (kullanıcı iptal; kod yeniden kullanılamaz), `incorrect_device_code`, `unsupported_grant_type`, `incorrect_client_credentials`, `device_flow_disabled`. Uygulama başına saatte 50 doğrulama kodu sınırı. (aynı sayfa)
- Token öneki `gho_`. Süre: "expiring user tokens" açıksa veya `offline_access` istenirse access token 8 saat, yenileme token'ı 6 ay kullanılmazsa biter; yenileme `grant_type=refresh_token` ile ve tek kullanımlıktır. 2027-01-05'ten sonra yeni kayıtlı uygulamalarda yalnızca süreli token desteklenir. Yani `gho_` token'ı süresiz varsayılmamalı. (aynı sayfa)
- Kapsamlar: `repo` (özel dahil depolar; deploy key için de bu beklenir **[doğrulanmadı]**), `read:org` (kuruluş üyeliği, `/user/orgs`). `admin:public_key` hesabın SSH anahtarlarını yönetir, deploy key için gerekmeyebilir. (https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) Kuruluşlar OAuth uygulama erişimini engelleyebilir; bu durumda 404 döner.

## 7. Webhook'suz "uzak değişti mi" kontrolü

- Önerilen uç: `GET /repos/{owner}/{repo}/commits/{ref}` ile `Accept: application/vnd.github.sha`; yalnızca commit SHA'sı döner, yerel SHA ETag olarak da gönderilebilir. `ref` için dal `heads/BRANCH` biçiminde verilir. (https://docs.github.com/en/rest/commits/commits) Alternatif: `GET .../branches/{branch}` içinde `commit.sha`.
- Koşullu istek: ilk yanıttaki `etag`, sonrakinde `If-None-Match` olarak gider; değişmediyse **304**, ve `Authorization` varsa 304 birincil oran sınırından düşmez. Yanıt `x-poll-interval` içeriyorsa o süreden sık sorgulama. Parametreler sabit tutulmalı (farklı parametre farklı etag). Resmi öneri webhook'tur. 404 sürekli dönüyorsa seyrek sorgula. (https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)

## Kararlar

1. Hesap bağlama: kullanıcı PAT yapıştırır (tercihen fine-grained: Metadata read, Contents read, Administration write). Token `APP_KEY` ile şifreli saklanır, UI'da yalnızca "ayarlı / ayarsız" görünür, loglanmaz.
2. Token yalnızca API çağrılarında kullanılır (`/user`, `/user/repos`, branches, keys, commits SHA). Klon token ile yapılmaz.
3. Klon: uygulama başına ayrı SSH anahtar çifti üretilir, `POST /repos/{owner}/{repo}/keys` ile `read_only: true` kaydedilir, `ssh_url` ile klonlanır. Uygulama silinince `DELETE .../keys/{id}`.
4. Değişiklik yoklaması: SHA media type + `If-None-Match`, `x-poll-interval` ve oran sınırı başlıklarına uyan sabit aralık.
5. Device flow isteğe bağlı: kullanıcı kendi `client_id`'sini girer; token süresi dolabileceği için yenileme veya yeniden bağlama akışı gerekir. İlk sürümde yalnızca PAT yeterli.
6. Önek kontrolü: `ghp_`, `github_pat_`, `gho_` kabul; diğerleri reddedilir.

UI'ya eşlenecek hatalar:
- 401: "Token geçersiz veya süresi dolmuş."
- 403 + `x-ratelimit-remaining: 0`: "GitHub istek sınırı doldu, `x-ratelimit-reset` zamanında tekrar dene." İkincil sınırda `retry-after` süresi.
- 403/404 (anahtar ekleme): "Token bu depoda Administration: write iznine sahip değil veya depo görünmüyor." SSO'lu kuruluşta "Token kuruluş için yetkilendirilmemiş."
- 422 (anahtar): "Bu SSH anahtarı GitHub'da zaten başka bir depoda kullanımda" (mesaj metni canlı testle doğrulanacak).
- 304: hata değil, "değişiklik yok".
- Device flow: `authorization_pending` bekle, `slow_down` aralığı artır, `expired_token` "Kod süresi doldu, yeniden başlat", `access_denied` "Yetkilendirme reddedildi", `device_flow_disabled` "OAuth App ayarlarında Device Flow açık değil."
