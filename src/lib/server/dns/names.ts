// How a record is written where a provider wants the name within its zone and the final dot of a target.
import type { DnsZone } from './types.js';

/** `www.example.com` in `example.com` → `www`; the zone itself → `@`. */
export function withinZone(zone: DnsZone, name: string): string {
	const n = name.toLowerCase().replace(/\.$/, '');
	if (n === zone.name) return '@';
	return n.endsWith(`.${zone.name}`) ? n.slice(0, -zone.name.length - 1) : n;
}
export const fullName = (zone: DnsZone, name: string): string =>
	name === '@' || name === '' ? zone.name : `${name}.${zone.name}`;

const isTarget = (type: string): boolean => type === 'CNAME' || type === 'MX' || type === 'NS';
export const withDot = (type: string, content: string): string =>
	isTarget(type) && !content.endsWith('.') ? `${content}.` : content;
export const withoutDot = (type: string, content: string): string =>
	isTarget(type) ? content.replace(/\.$/, '') : content;
