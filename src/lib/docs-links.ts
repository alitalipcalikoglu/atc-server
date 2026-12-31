// Where the panel's documents are read: the docs folder of the project, at the running version.
// The documents follow the menu: a page has one, and each of its tabs a heading of the same name in
// it (docs-links.spec.ts holds them to that).
/** The project's own repository; also the default source of updates. */
export const PROJECT_REPO = 'alitalipcalikoglu/atc-server';

/** The Turkish documents by the page's address. */
const DOCS = {
	home: 'README.md',
	terminal: 'terminal.md',
	files: 'dosyalar.md',
	server: 'sunucu.md',
	servers: 'sunucular.md',
	sites: 'siteler.md',
	uptime: 'izleme.md',
	apps: 'uygulamalar.md',
	docker: 'docker.md',
	store: 'magaza.md',
	databases: 'veritabanlari.md',
	mail: 'posta.md',
	security: 'guvenlik.md',
	backups: 'yedekleme.md',
	notifications: 'bildirimler.md',
	settings: 'ayarlar.md'
} as const;
export type DocName = keyof typeof DOCS;

/** Where a tab is told of: the heading in its page's document, or a document of its own. The first
 *  tab opens the document at its top. */
const DOC_TABS: Partial<Record<DocName, Record<string, string>>> = {
	server: {
		disks: '#diskler',
		tasks: '#zamanlanmış-görevler',
		vpn: 'vpn.md',
		services: '#servisler',
		journal: '#günlük',
		settings: '#ayarlar'
	},
	sites: { certificates: '#sertifikalar', panel: '#panel-adresi', proxy: '#ön-vekil' },
	apps: { accounts: '#git-hesapları', runtimes: '#sürümler' },
	docker: {
		// GitHub lower-cases İ to an i with a dot of its own above it
		images: '#i\u0307majlar',
		volumes: '#birimler',
		networks: '#ağlar',
		stacks: '#yığınlar',
		settings: '#ayarlar'
	},
	store: { installed: '#kurulu', templates: '#şablonlarım' },
	mail: {
		aliases: '#takma-adlar',
		domains: '#alan-adları',
		dns: '#dns',
		sending: '#gönderim',
		score: '#teslim-puanı',
		server: '#sunucu'
	},
	security: {
		firewall: '#güvenlik-duvarı',
		ssh: '#ssh',
		users: '#kullanıcılar',
		fail2ban: '#fail2ban'
	},
	backups: {
		snapshots: '#anlık-görüntüler',
		coverage: '#yedekte-olmayanlar',
		plan: '#plan',
		repository: '#depolar',
		service: '#yedek-hizmeti'
	},
	notifications: { rules: '#kurallar', events: '#olaylar', browser: '#tarayıcı' },
	settings: {
		account: '#hesap',
		security: '#giriş-güvenliği',
		users: '#kullanıcılar',
		maintenance: '#bakım',
		dependencies: '#bağımlılıklar',
		updates: '#güncellemeler',
		dns: '#dns',
		api: 'api.md',
		audit: '#denetim-günlüğü'
	}
};

/** The English documents, in docs/en/. */
const DOCS_EN: Record<DocName, string> = {
	home: 'README.md',
	terminal: 'terminal.md',
	files: 'files.md',
	server: 'server.md',
	servers: 'servers.md',
	sites: 'sites.md',
	uptime: 'monitoring.md',
	apps: 'apps.md',
	docker: 'docker.md',
	store: 'store.md',
	databases: 'databases.md',
	mail: 'mail.md',
	security: 'security.md',
	backups: 'backups.md',
	notifications: 'notifications.md',
	settings: 'settings.md'
};
const TABS_EN: typeof DOC_TABS = {
	server: {
		disks: '#disks',
		tasks: '#scheduled-tasks',
		vpn: 'vpn.md',
		services: '#services',
		journal: '#journal',
		settings: '#settings'
	},
	sites: { certificates: '#certificates', panel: '#panel-address', proxy: '#front-proxy' },
	apps: { accounts: '#git-accounts', runtimes: '#versions' },
	docker: {
		images: '#images',
		volumes: '#volumes',
		networks: '#networks',
		stacks: '#stacks',
		settings: '#settings'
	},
	store: { installed: '#installed', templates: '#my-templates' },
	mail: {
		aliases: '#aliases',
		domains: '#domains',
		dns: '#dns',
		sending: '#sending',
		score: '#delivery-score',
		server: '#server'
	},
	security: { firewall: '#firewall', ssh: '#ssh', users: '#users', fail2ban: '#fail2ban' },
	backups: {
		snapshots: '#snapshots',
		coverage: '#not-backed-up',
		plan: '#plan',
		repository: '#repositories',
		service: '#backup-service'
	},
	notifications: { rules: '#rules', events: '#events', browser: '#browser' },
	settings: {
		account: '#account',
		security: '#sign-in-security',
		users: '#users',
		maintenance: '#maintenance',
		dependencies: '#dependencies',
		updates: '#updates',
		dns: '#dns',
		api: 'api.md',
		audit: '#audit-log'
	}
};
export type DocLocale = 'tr' | 'en';

/** The file and heading under docs/ for a page, or for one of its tabs, in the reader's language. */
export function docPath(doc: DocName, tab: string | undefined, locale: DocLocale): string {
	const [files, tabs, folder] =
		locale === 'en' ? [DOCS_EN, TABS_EN, 'en/'] : ([DOCS, DOC_TABS, ''] as const);
	const at = (tab && tabs[doc]?.[tab]) || '';
	return folder + (at && !at.startsWith('#') ? at : `${files[doc]}${at}`);
}

/** The document as it was at this release, so it describes the panel that links to it. */
export const docUrl = (
	doc: DocName,
	version: string | null | undefined,
	tab: string | undefined,
	locale: DocLocale
): string =>
	`https://github.com/${PROJECT_REPO}/blob/${version ? `v${version}` : 'main'}/docs/${docPath(doc, tab, locale)}`;
