# GitLab ve Gitea/Forgejo hesapları araştırması

2026-12-20 tarihinde kontrol edildi. "Canlı" işaretli satırlar herkese açık sunucularda anahtarsız denendi (gitlab.com, codeberg.org).

## GitLab (REST v4)

- Yetki: `PRIVATE-TOKEN` başlığı. Git üzerinden https'te kullanıcı adı herhangi bir değer olabilir, parola anahtardır. (https://docs.gitlab.com/user/profile/personal_access_tokens/)
- Kapsamlar: `read_api` listelemeye, `read_repository` klonlamaya yeter; webhook eklemek `api` ister. (aynı sayfa)
- `GET /user`: `username`, `id`, `name`, `avatar_url`. (https://docs.gitlab.com/api/users/)
- `GET /projects?membership=true&archived=false&order_by=last_activity_at`: `path_with_namespace`, `default_branch`, `visibility`, `ssh_url_to_repo`. Projeler alt gruplarda olabilir (`grup/ekip/proje`); adreste `%2F` ile kodlanır. Canlı. (https://docs.gitlab.com/api/projects/)
- `GET /projects/:id/repository/branches`; sayfalama `Link` başlığında `rel="next"`. Canlı.
- `POST /projects/:id/hooks`: `url`, `token`, `push_events`, `enable_ssl_verification`. `token` gelen istekte `X-Gitlab-Token` başlığıdır. (https://docs.gitlab.com/api/project_webhooks/)

## Gitea ve Forgejo (REST v1)

- Kaynak: sunucunun kendi tanımı, `https://codeberg.org/swagger.v1.json` (canlı okundu).
- Yetki: `Authorization: token <ANAHTAR>`.
- `GET /user`: `login`, `id`, `full_name`, `avatar_url`.
- `GET /user/repos`: `page`, `limit`; sıralama alanı eski Gitea sürümlerinde yoktur, sıralamayı panel yapar.
- `GET /repos/{owner}/{repo}/branches`: `Link` başlığıyla sayfalanır. Canlı.
- `POST /repos/{owner}/{repo}/hooks`: `type` ve `config` zorunlu, `active` varsayılanı `false`, bu yüzden `true` gönderilir. Yanıt 201. İmza `X-Gitea-Signature` başlığındadır.
- `DELETE /repos/{owner}/{repo}/hooks/{id}`: 204, yoksa 404.

## Güvenlik

- Anahtar yalnız hesabın adresine gönderilir: yönlendirme izlenmez, `next` adresi başka kaynağa aitse istek yapılmaz.
- git tarafında anahtar `http.<adres>/.extraHeader` ile ortam değişkeninden verilir; komut satırında, depo ayarında ve günlükte görünmez.
