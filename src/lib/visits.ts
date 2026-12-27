// The access log of a site as its page shows it (server side: src/lib/server/sites/visits.ts).
/** `found`: the firewall found something in them. */
export const VISIT_FOUND = 'found';
export const VISIT_STATUSES = ['2', '3', '4', '5'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export type VisitRow = {
	id: number;
	at: string;
	ip: string;
	method: string;
	host: string;
	uri: string;
	status: number;
	size: number;
	/** How long the answer took. */
	ms: number;
	agent: string;
	referer: string;
	/** What the web application firewall found in it. */
	findings: { rule: number; text: string }[];
	/** The firewall refused it. */
	blocked: boolean;
};

export type VisitsView = {
	filter: { status?: VisitStatus | typeof VISIT_FOUND; q?: string };
	/** Null: the log could not be read. */
	rows: VisitRow[] | null;
	/** The look ended before every record had been gone through. */
	cut: boolean;
	/** There are as many as one look shows; older ones are left out. */
	full: boolean;
};

/** 5xx is the server's fault, 4xx the asker's; a redirect says nothing. */
export const visitTone = (status: number): 'ok' | 'warn' | 'err' | 'muted' =>
	status >= 500 ? 'err' : status >= 400 ? 'warn' : status >= 300 ? 'muted' : 'ok';
