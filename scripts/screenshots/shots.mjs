// The pictures `npm run screenshots` takes (shoot.mjs). A new page or window gets its line here.

/** Taken before the mail server is installed: its page shows this window only until then. */
export const BEFORE_MAIL = ['posta-kur'];

/** File name, title in the list, address, and the window to open on that page. */
export const SHOTS = [
	['panel', 'Panel', '/'],
	['panel-disk-kullanimi', 'Panel › Diskte ne yer kaplıyor', '/', 'Ne yer kaplıyor…'],
	['sunucu', 'Sunucu', '/server'],
	['sunucu-diskler', 'Sunucu › Diskler', '/server?tab=disks'],
	['sunucu-uzak-disk-ekle', 'Sunucu › Uzak disk ekle', '/server?tab=disks', 'Uzak disk ekle…'],
	['sunucu-gorevler', 'Sunucu › Zamanlanmış görevler', '/server?tab=tasks'],
	['sunucu-vpn', 'Sunucu › VPN', '/server?tab=vpn'],
	['sunucu-ayarlar', 'Sunucu › Ayarlar', '/server?tab=settings'],
	[
		'sunucu-ayarlar-guncellemeler',
		'Sunucu › Ayarlar › Güncellemeler',
		'/server?tab=settings&view=updates'
	],
	['sunucu-ayarlar-guc', 'Sunucu › Ayarlar › Bellek ve güç', '/server?tab=settings&view=power'],
	['servisler', 'Sunucu › Servisler', '/server?tab=services'],
	['servis', 'Sunucu › Servisler › Servis', '/server/services/atc-agent.service'],
	['sunucu-gunluk', 'Sunucu › Günlük', '/server?tab=journal'],
	['terminal', 'Terminal', '/?open=terminal'],
	['dosyalar', 'Dosyalar', '/?open=files&path=%2Fsrv%2Fapps'],
	['arama', 'Ara (Ctrl+K)', '/server', 'Ara…'],
	['siteler', 'Siteler', '/sites'],
	['siteler-yeni', 'Siteler › Yeni site', '/sites', 'Yeni site…'],
	['siteler-sertifikalar', 'Siteler › Sertifikalar', '/sites?tab=certificates'],
	[
		'siteler-sertifika-yukle',
		'Siteler › Kendi sertifikanızı yükleyin',
		'/sites?tab=certificates',
		'Kendi sertifikanızı yükleyin…'
	],
	['siteler-on-vekil', 'Siteler › Ön vekil', '/sites?tab=proxy'],
	['siteler-cloudflare-guveni', "Siteler › Cloudflare'e güven", '/sites?tab=proxy', 'Değiştir…'],
	[
		'siteler-cloudflare-sertifikasi',
		'Siteler › Cloudflare istemci sertifikası',
		'/sites?tab=proxy',
		'Zorunlu kıl…'
	],
	['siteler-panel-adresi', 'Siteler › Panel adresi', '/sites?tab=panel'],
	['uygulamalar', 'Uygulamalar', '/apps'],
	['uygulamalar-yeni', 'Uygulamalar › Yeni uygulama', '/apps', 'Yeni uygulama…'],
	['git-hesabi-ekle', 'Uygulamalar › Git hesabı ekle', '/apps?tab=accounts', 'Hesap ekle…'],
	['uygulamalar-node-surumleri', 'Uygulamalar › Sürümler', '/apps?tab=runtimes'],
	['uygulama', 'Uygulama ayrıntısı', '/apps/blog'],
	['uygulama-ortam', 'Uygulama › Çalışma ortamı', '/apps/blog', 'Çalışma ortamı…'],
	['uygulama-ayarlar', 'Uygulama › Ayarlar', '/apps/blog?tab=settings'],
	['uygulama-dagitim', 'Uygulama › Dağıtım', '/apps/blog?tab=deploy'],
	[
		'uygulama-otomatik-dagitim',
		'Uygulama › Otomatik dağıtım',
		'/apps/blog?tab=deploy',
		'switch:Push gelince dağıt'
	],
	['uygulama-gunlukler', 'Uygulama › Günlükler', '/apps/blog?tab=logs'],
	['uygulama-degiskenler', 'Uygulama › Ortam değişkenleri', '/apps/blog?tab=env'],
	['uygulama-dosyalar', 'Uygulama › Dosyalar', '/apps/blog?tab=files'],
	['uygulama-surumler', 'Uygulama › Sürümler', '/apps/blog?tab=releases'],
	['docker', 'Docker', '/docker'],
	[
		'docker-gunlukler',
		'Docker › Kapsayıcı günlükleri',
		'/docker',
		['için işlemler', 'menuitem:Günlükler…']
	],
	['docker-kapsayici', 'Docker › Kapsayıcı', '/docker/vitrin-web-1'],
	['docker-kapsayici-gunlukler', 'Docker › Kapsayıcı › Günlükler', '/docker/vitrin-web-1?tab=logs'],
	['docker-kapsayici-konsol', 'Docker › Kapsayıcı › Konsol', '/docker/vitrin-web-1?tab=console'],
	['docker-kapsayici-olustur', 'Docker › Kapsayıcı oluştur', '/docker', 'Kapsayıcı oluştur…'],
	['docker-imajlar', 'Docker › İmajlar', '/docker?tab=images'],
	['docker-birimler', 'Docker › Birimler', '/docker?tab=volumes'],
	['docker-aglar', 'Docker › Ağlar', '/docker?tab=networks'],
	['docker-yiginlar', 'Docker › Yığınlar', '/docker?tab=stacks'],
	[
		'docker-yigin-ag-erisimi',
		'Docker › Yığının ağ erişimi',
		'/docker?tab=stacks',
		['için işlemler', 'menuitem:Ağ erişimi…']
	],
	['docker-yigin-olustur', 'Docker › Yığın oluştur', '/docker?tab=stacks', 'Yığın oluştur…'],
	['docker-depodan-olustur', 'Docker › Depodan oluştur', '/docker?tab=stacks', 'Depodan oluştur…'],
	['docker-depodan-uygulama', 'Docker › Depodan uygulama', '/docker/apps/karsilama'],
	[
		'docker-depodan-uygulama-ayarlar',
		'Docker › Depodan uygulama › Ayarlar',
		'/docker/apps/karsilama?tab=settings'
	],
	['docker-ayarlar', 'Docker › Ayarlar', '/docker?tab=settings'],
	['docker-depo-hesabi-ekle', 'Docker › Depo hesabı ekle', '/docker?tab=settings', 'Hesap ekle…'],
	['magaza', 'Uygulama mağazası', '/store'],
	['magaza-kur', 'Uygulama mağazası › Kur', '/store', 'Kur…'],
	['magaza-kurulu', 'Uygulama mağazası › Kurulu', '/store?tab=installed'],
	[
		'magaza-uygulama-durumu',
		'Uygulama mağazası › Uygulamanın durumu',
		'/store?tab=installed',
		['grafana için işlemler', 'menuitem:Durumunu gör…']
	],
	['magaza-sablonlar', 'Uygulama mağazası › Şablonlarım', '/store?tab=templates'],
	['magaza-sablon-duzenle', 'Uygulama mağazası › Şablon', '/store?tab=templates', 'Şablon ekle…'],
	[
		'magaza-kaynaktan-ekle',
		'Uygulama mağazası › Kaynaktan ekle',
		'/store?tab=templates',
		'Kaynaktan ekle…'
	],
	[
		'magaza-kaynak-surumu',
		'Uygulama mağazası › Kaynaktaki yeni sürüm',
		'/store?tab=templates',
		['uptime-kuma için işlemler', 'menuitem:Yeni sürümü incele…']
	],
	['posta', 'Posta', '/mail'],
	['posta-kur', 'Posta › Kur', '/mail', 'Posta sunucusu kur…'],
	['posta-takma-adlar', 'Posta › Takma adlar', '/mail?tab=aliases'],
	['posta-alan-adlari', 'Posta › Alan adları', '/mail?tab=domains'],
	['posta-dns', 'Posta › DNS', '/mail?tab=dns'],
	['posta-gonderim', 'Posta › Gönderim', '/mail?tab=sending'],
	['posta-puan', 'Posta › Teslim puanı', '/mail?tab=score'],
	['posta-sunucu', 'Posta › Sunucu', '/mail?tab=server'],
	['veritabanlari', 'Veritabanları', '/databases'],
	['veritabanlari-yeni', 'Veritabanları › Yeni', '/databases', 'Yeni veritabanı…'],
	['veritabani-veri', 'Veritabanı › Veri', '/databases/blog-verisi?tab=data'],
	[
		'veritabani-kayitlar',
		'Veritabanı › Veri › Kayıtlar',
		'/databases/blog-verisi?tab=data&object=public.customers'
	],
	[
		'veritabani-kayit',
		'Veritabanı › Veri › Kayıt',
		'/databases/blog-verisi?tab=data&object=public.customers',
		'Kaydı aç: 1'
	],
	[
		'veritabani-yapi',
		'Veritabanı › Veri › Yapı',
		'/databases/blog-verisi?tab=data&view=structure&object=public.customers'
	],
	['veritabani-sorgu', 'Veritabanı › Veri › Sorgu', '/databases/blog-verisi?tab=data&view=query'],
	['veritabani-ayarlar', 'Veritabanı › Ayarlar', '/databases/blog-verisi?tab=settings'],
	['veritabani-yedekler', 'Veritabanı › Yedekler', '/databases/blog-verisi?tab=dumps'],
	[
		'veritabani-istenen-ana-donme',
		'Veritabanı › Yedekler › İstenen ana dönme',
		'/databases/blog-verisi?tab=dumps',
		'Aç…'
	],
	[
		'veritabani-geri-yukle',
		'Veritabanı › Geri yükle',
		'/databases/blog-verisi?tab=dumps',
		['için işlemler', 'menuitem:=Geri yükle…']
	],
	[
		'veritabani-yeniye-yukle',
		'Veritabanı › Yeni veritabanına geri yükle',
		'/databases/blog-verisi?tab=dumps',
		['için işlemler', 'menuitem:Yeni veritabanına geri yükle…']
	],
	[
		'veritabani-surum',
		'Veritabanı › Başka sürüme geçir',
		'/databases/blog-verisi',
		'Başka sürüme geçir…'
	],
	['guvenlik', 'Güvenlik', '/security'],
	['guvenlik-duvari', 'Güvenlik › Güvenlik duvarı', '/security?tab=firewall'],
	['guvenlik-ssh', 'Güvenlik › SSH', '/security?tab=ssh'],
	['guvenlik-kullanicilar', 'Güvenlik › Kullanıcılar', '/security?tab=users'],
	['guvenlik-fail2ban', 'Güvenlik › fail2ban', '/security?tab=fail2ban'],
	['guvenlik-kural-ekle', 'Güvenlik › Kural ekle', '/security?tab=firewall', 'Kural ekle…'],
	['yedekler', 'Yedekler', '/backups'],
	['yedekler-anlik-goruntuler', 'Yedekler › Anlık görüntüler', '/backups?tab=snapshots'],
	['yedekler-yedekte-olmayanlar', 'Yedekler › Yedekte olmayanlar', '/backups?tab=coverage'],
	['yedekler-plan', 'Yedekler › Plan', '/backups?tab=plan'],
	['yedekler-depolar', 'Yedekler › Depolar', '/backups?tab=repository'],
	['yedekler-yedek-hizmeti', 'Yedekler › Yedek hizmeti', '/backups?tab=service'],
	[
		'yedekler-depo-onar',
		'Yedekler › Depoyu onar',
		'/backups?tab=repository',
		['işlemleri', 'menuitem:Depoyu onar…']
	],
	['yedekler-durdurulacak-ekle', 'Yedekler › Durdurulacakları ekle', '/backups?tab=plan', 'Ekle…'],
	['yedekler-icindekiler', 'Yedeğin içindekiler', 'contents?tab=site'],
	['yedekler-butun-sunucu', 'Yedekten bütün sunucuyu geri yükleme', 'contents'],
	['yedekler-geri-yukle', 'Yedekten geri yükleme', 'contents?tab=site', 'Geri yükle…'],
	['site-surumler', 'Site › Sürümler', '/sites/tanitim?tab=releases'],
	['site-onbellek', 'Site › Önbellek', '/sites/tanitim?tab=cache'],
	['site-koruma', 'Site › Koruma', '/sites/tanitim?tab=shield'],
	['site-erisim-gunlugu', 'Site › Erişim günlüğü', '/sites/tanitim?tab=log'],
	['site-erisim', 'Site › Erişim ve yönlendirme', '/sites/tanitim?tab=access'],
	['site-ayarlar', 'Site › Ayarlar', '/sites/tanitim?tab=settings'],
	['sunucular', 'Öteki sunucular', '/?open=servers'],
	['sunucular-ekle', 'Öteki sunucular › Sunucu ekle', '/?open=servers', 'Sunucu ekle…'],
	['izleme', 'İzleme', '/uptime'],
	['izleme-ekle', 'İzleme › İzleme ekle', '/uptime', 'İzleme ekle…'],
	[
		'izleme-gecmis',
		'İzleme › Geçmiş',
		'/uptime',
		['Blog için işlemler', 'menuitem:Geçmişi göster…']
	],
	['bildirimler', 'Bildirimler', '/notifications'],
	['bildirimler-kurallar', 'Bildirimler › Kurallar', '/notifications?tab=rules'],
	['bildirimler-olaylar', 'Bildirimler › Olaylar', '/notifications?tab=events'],
	['bildirimler-tarayici', 'Bildirimler › Tarayıcı', '/notifications?tab=browser'],
	['bildirimler-kanal-ekle', 'Bildirimler › Kanal ekle', '/notifications', 'Kanal ekle…'],
	['ayarlar', 'Ayarlar', '/settings'],
	['ayarlar-hesap', 'Ayarlar › Hesap', '/settings?tab=account'],
	['ayarlar-giris-guvenligi', 'Ayarlar › Giriş güvenliği', '/settings?tab=security'],
	['ayarlar-kullanicilar', 'Ayarlar › Kullanıcılar', '/settings?tab=users'],
	[
		'ayarlar-kullanici-davet',
		'Ayarlar › Kullanıcı davet et',
		'/settings?tab=users',
		'Kullanıcı davet et…'
	],
	['ayarlar-bakim', 'Ayarlar › Bakım', '/settings?tab=maintenance'],
	['ayarlar-bagimliliklar', 'Ayarlar › Bağımlılıklar', '/settings?tab=dependencies'],
	['ayarlar-guncellemeler', 'Ayarlar › Güncellemeler', '/settings?tab=updates'],
	['ayarlar-dns', 'Ayarlar › DNS', '/settings?tab=dns'],
	['ayarlar-api', 'Ayarlar › API', '/settings?tab=api'],
	['ayarlar-denetim', 'Ayarlar › Denetim günlüğü', '/settings?tab=audit'],
	[
		'ayarlar-denetim-ayrinti',
		'Ayarlar › Denetim kaydı ayrıntısı',
		'/settings?tab=audit',
		'ayrıntısı'
	],
	[
		'ayarlar-denetim-gonder',
		'Ayarlar › Denetim günlüğünü dışarı gönder',
		'/settings?tab=audit',
		'Ayarla…'
	],
	['ayarlar-surum-notlari', 'Ayarlar › Sürüm notları', '/settings?tab=updates', 'sürüm notları'],
	['panel-iki-adimli', 'Panel › İki adımlı doğrulama', '/', 'Ayarla: İki adımlı doğrulama'],
	['panel-guncellemeler', 'Panel › Güncellemeler', '/', 'Güncellemeleri aç…'],
	['panel-bildirim-kanali', 'Panel › Bildirim kanalı', '/', 'Ayarla: Bildirim kanalı'],
	[
		'guvenlik-anahtar-ekle',
		'Güvenlik › Anahtar ekle',
		'/security?tab=users',
		['root için işlemler', 'menuitem:SSH anahtarları…', 'Anahtar ekle…']
	]
];
