// Shared shapes of the DNS provider modules.
import type { DnsKind } from '#lib/dns-providers.js';

export type DnsZone = {
	id: string;
	name: string;
	/** The account it was listed by (accounts.ts); none in what one provider answers. */
	account?: string;
};
export type DnsRecordType = 'A' | 'AAAA' | 'TXT' | 'CNAME' | 'MX';
export type DnsRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	/** Cloudflare's proxy: the name answers with Cloudflare's addresses, not the record's. */
	proxied: boolean;
	/** Of an MX record: the lowest is asked first. */
	priority?: number;
};
export type NewRecord = {
	type: DnsRecordType;
	name: string;
	content: string;
	priority?: number;
	/** Only for a record put back as it was; without it a new one is never behind the proxy. */
	proxied?: boolean;
};

export interface DnsProvider {
	zones(): Promise<DnsZone[]>;
	/** Records with exactly this name (any type). */
	records(zone: DnsZone, name: string): Promise<DnsRecord[]>;
	create(zone: DnsZone, record: NewRecord): Promise<DnsRecord>;
	update(zone: DnsZone, id: string, record: NewRecord): Promise<DnsRecord>;
	remove(zone: DnsZone, id: string): Promise<void>;
	/** Clears what the provider's proxy keeps of these names (no wildcards); only where it has one. */
	purge?(zone: DnsZone, hosts: readonly string[]): Promise<void>;
	/** Of several accounts: whether the one of this zone has such a proxy; absent: it does. */
	keepsCopies?(zone: DnsZone): boolean;
}

/** A provider answer that is the user's to fix (bad token, missing permission), in its words. */
export class DnsError extends Error {}

/** What the UI may know of an account: never the token. */
export type DnsAccountView = {
	id: string;
	name: string;
	kind: DnsKind;
	zones: string[];
	/** Its zones that an account above it has too; that one's records are used. */
	elsewhere: string[];
	checkedAt: string;
};
