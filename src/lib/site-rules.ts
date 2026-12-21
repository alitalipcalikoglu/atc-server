// Site access and redirect rules as the site page shows them (server side: src/lib/server/site-rules.ts).
export const CANONICAL_CHOICES = ['none', 'www', 'apex'] as const;
export type Canonical = (typeof CANONICAL_CHOICES)[number];

export type SiteRulesView = {
	canonical: Canonical;
	/** `/old /new 301` per line. */
	redirects: string;
	/** The password-protection user, or null when the site is open. */
	authUser: string | null;
	/** One address or network per line. */
	allow: string;
	maintenance: { on: boolean; message: string };
	/** `Name: value` per line. */
	headers: string;
	/** `/path target` per line. */
	paths: string;
};
