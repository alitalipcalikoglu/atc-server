# Terminal

Menünün üstündeki **Terminal** düğmesi, bulunduğunuz sayfadan ayrılmadan sunucuda bir kabuk açar.

- **Yeni oturum**, seçtiğiniz kullanıcının kabuğunu başlatır. Varsayılan `root`'tur; gerekmedikçe yetkisi daha az bir kullanıcı seçin.
- **Pencereyi kapatmak oturumu kapatmaz.** Oturum 10 dakika açık kalır ve pencere yeniden açılınca kaldığı yerden sürer. Bu süre içinde dönmezseniz kabuk ve içinde çalışan komutlar sonlandırılır.
- **Açık oturumlar** listesi bütün oturumları gösterir: bu sekmedekileri, başka yerde açık olanları ve beklemede olanları. Bir oturum aynı anda tek pencerede kullanılır; başka bir sekmede sürdürürseniz buradaki pencere bunu yazar.
- **Başka bir yöneticinin oturumu** listede açanın adıyla görünür. **Devral…** deyip onaylarsanız onun ekranındakileri görür ve kabuğunu kullanırsınız; o anda açıksa onun penceresi kapanır. Devralma denetim günlüğüne yazılır.
- **Oturumu kapat…** kabuğu içindeki komutlarla birlikte hemen sonlandırır.
- Aynı anda en çok 20 oturum açık olabilir.
- **Dosyalar** penceresindeki "Bu dizinde terminal aç" düğmesi kabuğu o klasörde başlatır. Pencereyi bir klasörde açan adres de vardır: `/?open=terminal&cwd=/srv`.

Uzun süren bir işi (büyük bir kopya, bir yükseltme) terminalde doğrudan çalıştırmak yerine **Sunucu › Zamanlanmış görevler** sekmesinde bir görev yapın ya da kuruluysa `tmux` içinde başlatın: panel güncellenirken ya da ajan yeniden başlarken terminal oturumları kopar.

Bağlanılamıyorsa panelin önündeki vekil sunucunun WebSocket bağlantılarına izin verdiğine bakın.
