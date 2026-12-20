# Uygulama dağıtımı: sağlık denetimi, geri dönüş ve sınırlar

Bu belge, bir uygulama dağıtılırken panelin neyi denetlediğini, ne zaman önceki sürüme döndüğünü ve neyi geri alamadığını anlatır.

## Sağlık denetimi

Süreç başladıktan sonra panel, uygulamanın kendi portuna (`127.0.0.1`) sağlık denetimi yolundan istek atar. Süre dolana kadar saniyede bir dener.

- Uygulama yalnızca **sağlıklı sayılan yanıt kodlarından** biriyle yanıt verirse sağlıklıdır.
  - Ayar: Uygulama › Ayarlar › Sağlık denetimi › "Sağlıklı sayılan yanıt kodları".
  - Biçim: `200-399` ya da `200,204,301-302`.
- Yeni uygulamalarda varsayılan `200-399`'dur. 404, 403 ya da 500 dönen bir uygulama sağlıksız sayılır.
- Bu ayar gelmeden önce oluşturulmuş uygulamalar `200-499` ile başlar. Bu, eski davranıştır: 500'ün altındaki her yanıt sağlıklı sayılıyordu. Bu aralık, güncellemeden sonra çalışan bir uygulamanın dağıtımının birden geri alınmaması için böyle bırakıldı. Uygulamanız sağlık yolunda 2xx ya da 3xx dönüyorsa ayarı `200-399` yapın.
- Sağlık denetimi yolu boşsa denetim yapılmaz. O zaman yalnızca sürecin ayakta kaldığına bakılır.

## Önceki sürüme dönüş

Yeni sürüm başlamazsa, başladıktan hemen sonra çökerse ya da sağlık denetimini geçemezse panel `current` bağlantısını önceki sürüme çevirir ve onu başlatır.

- Geri dönülen sürüm de **aynı denetimlerden** geçer: süreç ayakta kalmalı ve sağlık denetimi geçmeli.
  - İkisi de geçerse dağıtımın sonucu "geri dönüldü" olur.
  - Önceki sürüm de sağlıklı açılmazsa sonuç "başarısız" olur ve hata ayrıntısında "the previous release did not come back healthy either" yazar. Bu durumda uygulama büyük olasılıkla yanıt vermiyordur; günlüğe bakın.

## Panel ya da sunucu dağıtımın ortasında kapanırsa

Her dağıtımın veritabanında bir kaydı vardır: hangi sürüme geçildiği ve durumu. Panel açılırken yarıda kalmış dağıtımları bu kayıttan bulur.

- **`current` yeni sürüme çevrilmiş ama sürüm henüz kaydedilmemişse** panel, veritabanındaki canlı sürüme sıradan bir geri dönüş işiyle döner. Bu dönüş de başlatma ve sağlık denetiminden geçer. Yarım kalan sürüm klasörü bir sonraki temizlikte silinir.
- **Kapanış geçişten önceyse** `current` değişmemiştir. Panel yalnızca yarım hazırlanmış sürüm klasörünü siler.
- **İlk dağıtım yarıda kaldıysa** dönülecek bir sürüm yoktur. Panel bir şey değiştirmez, durumu günlüğe yazar.
- Statik sitelerde geçiş dağıtımın son adımıdır: `current` neyi gösteriyorsa site odur. Kurtarılacak bir şey yoktur.

## Otomatik dağıtım (push) kuyruğu

Depodan gelen her push önce veritabanındaki kuyruğa yazılır. Kayıt, başlattığı dağıtım bitene kadar kuyrukta kalır.

- Dağıtım sürerken aynı hedefe yeni bir push gelirse, dağıtım bitince **bir kez daha** dağıtım yapılır ve en yeni commit alınır. Yeni push, kendisinden önce commit'i okumuş olan çalışan dağıtıma katılmaz.
- Dağıtım sırasında panel kapanırsa kuyruktaki kayıt kalır ve panel açılınca dağıtım yeniden başlar.
- Kuyruk **en az bir kez** çalışır: kapanışa denk gelen bir dağıtım ikinci kez yapılabilir. Push dağıtımı her seferinde en yeni commit'i dağıttığı için tekrarı zararsızdır.
- Elle başlatılan dağıtımlar kuyruğa girmez. Kapanışta yarıda kalırlarsa "yarıda kaldı" olarak işaretlenir ve kendiliğinden yeniden başlamaz.

## Veritabanı değişiklikleri (migration) geri alınmaz

Önceki sürüme dönmek yalnızca **dosyaları** geri getirir: kodu, derleme çıktısını ve `node_modules`'u.

- Yeni sürümün dağıtım adımlarında çalışan veritabanı değişiklikleri (örneğin `prisma migrate deploy`, `knex migrate:latest`) geri alınmaz. Paylaşılan klasörlerde (`shared/`) duran SQLite dosyaları da yeni şemada kalır.
- Eski sürüm, yeni şemayla çalışabiliyorsa sorunsuz açılır. Çalışamıyorsa geri dönüş de sağlık denetimini geçemez ve dağıtım "başarısız" olarak biter.
- Güvenli yol: migration'ları **geriye uyumlu** yazın. Önce yeni sütunu ya da tabloyu ekleyin, eskisini ancak hiçbir sürüm kullanmadığında sonraki bir dağıtımda kaldırın.
- Geri alınamaz bir değişiklikten önce yedek alın. Yedekler sayfasından "Şimdi yedekle" yapılabilir. Yedekten geri yükleme veritabanını da o ana döndürür.

## Birden çok örnek

Örnek sayısı 1'den büyükse uygulamayı panelin küçük bir çalıştırıcısı yönetir; o da, bütün örnekler de uygulamanın kendi hesabıyla çalışır.

- Yeniden yüklemede örnekler sırayla değişir: yenisi hazır olmadan eskisi kapanmaz. Eski örneğe yanıtını bitirmesi için 5 saniye verilir.
- Kapanma anında açılan bir bağlantı nadiren sıfırlanabilir.
- 1.33.1 öncesinde başlatılmış çok örnekli uygulamalar bu düzene, panelden ilk yeniden başlatmada ya da dağıtımda geçer.

## Uygulama klasörünün sahipliği

`/srv/apps/<uygulama>` klasörünün kendisi root'a aittir; uygulama içine yazabilir ama klasörün yapısını (`logs`, `releases`) değiştiremez. `logs` klasörüne yalnızca panel yazar. Kendi günlük dosyasını tutan bir uygulama bunun için `shared` klasörünü kullanmalıdır.
