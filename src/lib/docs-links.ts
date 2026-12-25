// Where the panel's documents are read: the docs folder of the project, at the running version.
/** The project's own repository; also the default source of updates. */
export const PROJECT_REPO = 'alitalipcalikoglu/atc-server';

export const DOCS = {
	apps: 'uygulama-dagitimi.md',
	backups: 'yedekleme.md',
	notifications: 'bildirimler.md',
	vpn: 'vpn.md',
	api: 'api.md',
	store: 'magaza.md',
	security: 'guvenlik.md',
	sites: 'siteler.md',
	databases: 'veritabanlari.md',
	mail: 'posta.md',
	monitoring: 'izleme-ve-gorevler.md',
	server: 'sunucu.md'
} as const;
export type DocName = keyof typeof DOCS;

/** The document as it was at this release, so it describes the panel that links to it. */
export const docUrl = (doc: DocName, version: string | null | undefined): string =>
	`https://github.com/${PROJECT_REPO}/blob/${version ? `v${version}` : 'main'}/docs/${DOCS[doc]}`;
