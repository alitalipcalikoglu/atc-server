# Katkı

[English](#contributing)

Hata bildirimi, öneri ve kod katkısı kabul edilir. Proje tek kişiyle yürür, bu yüzden kesin bir yanıt süresi verilmez.

- **Hata ya da öneri:** deponun **Issues** sekmesinden uygun formu doldurun. Sunucunuzun adresini, parolasını ve günlüklerdeki kişisel bilgileri yazmayın.
- **Güvenlik açığı:** herkese açık kayıt açmayın, [Güvenlik](SECURITY.md) belgesindeki yolu izleyin.
- **Soru:** önce [belgelere](docs/README.md) bakın; yanıtı yoksa öneri formuyla sorun.

## Kod göndermek

1. Büyük bir değişiklikten önce bir kayıt açıp konuşun; boşa çalışmayın.
2. Geliştirme ortamı, klasörler ve kurallar: [Geliştirme](docs/DEVELOPMENT.md).
3. Göndermeden önce `npm run lint`, `npm run check` ve `npm run test:unit` hatasız bitmelidir. Düzelttiğiniz her hatanın bir testi olur.
4. Kod, açıklama satırları ve commit iletileri İngilizcedir; belgeler Türkçe (`docs/`) ve İngilizcedir (`docs/en/`), ikisi birlikte değişir. Arayüz metinleri `messages/` içinde iki dilde yazılır.
5. Katkınız projenin [MIT lisansıyla](LICENSE) yayınlanır. Ayrı bir sözleşme imzalanmaz.

# Contributing

Bug reports, suggestions and code are welcome. One person runs the project, so no exact answer time is promised.

- **A bug or a suggestion:** fill in the matching form in the repository's **Issues** tab. Do not write your server's address, its password or personal details found in logs.
- **A security vulnerability:** do not open a public issue, follow [Security](SECURITY.md#security).
- **A question:** look at the [documents](docs/en/README.md) first; if the answer is not there, ask with the suggestion form.

## Sending code

1. Before a large change open an issue and talk about it, so that no work is wasted.
2. The development environment, the folders and the rules: [Development](docs/en/development.md).
3. `npm run lint`, `npm run check` and `npm run test:unit` have to pass before you send it. Every bug you fix gets a test.
4. Code, comments and commit messages are in English; documents are in Turkish (`docs/`) and English (`docs/en/`), and both change together. Interface texts are written in both languages in `messages/`.
5. Your contribution is published under the project's [MIT licence](LICENSE). No separate agreement is signed.
