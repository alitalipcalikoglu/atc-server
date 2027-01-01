// Message rendering shared by the channels: plain text, HTML (mail/Telegram) and the subject line.
import { escapeHtml } from '#lib/server/platform/html.js';
import * as msg from '#lib/paraglide/messages.js';
import type { Message, Severity } from '#lib/shared/notify.js';
import type { ChannelContext } from '#lib/server/notify/channels/types.js';

const ICON: Record<Severity, string> = { info: 'ℹ️', warning: '⚠️', critical: '🔴' };
/** The title of a message, saying so when it announces a recovery. */
export const titleLine = (m: Pick<Message, 'state' | 'title'>, ctx: ChannelContext): string =>
	m.state === 'resolved'
		? msg.notif_resolved_line({ title: m.title }, { locale: ctx.language })
		: m.title;
const marked = (m: Message, ctx: ChannelContext) =>
	`${m.state === 'resolved' ? '✅ ' : ''}${titleLine(m, ctx)}`;

/** When it happened, not when it was sent: a channel that was down sends it later. */
const timeOf = (m: Message): string =>
	`${new Date(m.at).toISOString().replace('T', ' ').slice(0, 19)} UTC`;

export function subject(m: Message, ctx: ChannelContext): string {
	const prefix = m.state === 'resolved' ? '✅' : ICON[m.severity];
	return `${prefix} [${ctx.hostname}] ${m.title}`;
}

export function plainText(m: Message, ctx: ChannelContext): string {
	const lines = [marked(m, ctx)];
	if (m.digest)
		for (const d of m.digest) lines.push(`• ${titleLine(d, ctx)}${d.body ? ` — ${d.body}` : ''}`);
	else if (m.body) lines.push('', m.body);
	lines.push('', `${ctx.appName} · ${ctx.hostname} · ${timeOf(m)}`);
	if (ctx.panelUrl) lines.push(ctx.panelUrl);
	return lines.join('\n');
}

/** What Telegram takes is 4096 characters; the tags do not count there, but do here. */
const TELEGRAM_MAX = 3900;
/** The text cut so that it fits once it is escaped: a cut in the escaped text may split an entity. */
function escapedWithin(text: string, room: number): string {
	for (let max = Math.min(text.length, room); max > 0; max = Math.floor(max * 0.9)) {
		const escaped = escapeHtml(truncate(text, max));
		if (escaped.length <= room) return escaped;
	}
	return '';
}

/** Telegram refuses a message with a tag that is not closed: whole lines are left out, never a part. */
export function telegramHtml(m: Message, ctx: ChannelContext): string {
	const head = `${m.state === 'resolved' ? '✅' : ICON[m.severity]} <b>${escapedWithin(marked(m, ctx), 600)}</b>`;
	const foot = `<i>${escapeHtml(ctx.hostname)} · ${timeOf(m)}</i>${ctx.panelUrl ? ` · <a href="${escapeHtml(ctx.panelUrl)}">${escapeHtml(ctx.appName)}</a>` : ''}`;
	const lines = [head];
	let room = TELEGRAM_MAX - head.length - foot.length - 20;
	const digest = m.digest ?? [];
	for (const [i, d] of digest.entries()) {
		const line = `• ${escapedWithin(titleLine(d, ctx), 400)}${d.body ? ` — <i>${escapedWithin(d.body, 600)}</i>` : ''}`;
		if (line.length + 1 > room) {
			lines.push(`… +${digest.length - i}`);
			break;
		}
		lines.push(line);
		room -= line.length + 1;
	}
	if (!m.digest && m.body) lines.push(escapedWithin(m.body, room));
	return [...lines, foot].join('\n');
}

export function mailHtml(m: Message, ctx: ChannelContext): string {
	const color =
		m.state === 'resolved'
			? '#1a7f37'
			: m.severity === 'critical'
				? '#c0392b'
				: m.severity === 'warning'
					? '#b7791f'
					: '#2563eb';
	const items = m.digest
		? `<ul style="padding-left:18px">${m.digest.map((d) => `<li><b>${escapeHtml(d.title)}</b>${d.body ? `<br><span style="color:#555">${escapeHtml(d.body)}</span>` : ''}</li>`).join('')}</ul>`
		: m.body
			? `<p style="white-space:pre-wrap;color:#333">${escapeHtml(m.body)}</p>`
			: '';
	return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#111;margin:0;padding:24px;background:#f6f7f9">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden">
<div style="background:${color};color:#fff;padding:14px 20px;font-weight:600">${escapeHtml(marked(m, ctx))}</div>
<div style="padding:16px 20px">${items}
<p style="color:#666;font-size:13px;margin-top:20px">${escapeHtml(ctx.appName)} · ${escapeHtml(ctx.hostname)} · ${escapeHtml(timeOf(m))}${ctx.panelUrl ? ` · <a href="${escapeHtml(ctx.panelUrl)}" style="color:${color}">${escapeHtml(msg.notif_open_panel({}, { locale: ctx.language }))}</a>` : ''}</p>
</div></div></body></html>`;
}

export function truncate(s: string, max: number): string {
	if (s.length <= max) return s;
	const cut = s.lastIndexOf('\n', max - 1);
	return `${s.slice(0, cut > max / 2 ? cut : max - 1)}…`;
}

/** ntfy priority 1–5 from severity/state. */
export const ntfyPriority = (m: Message) =>
	m.state === 'resolved' ? 3 : m.severity === 'critical' ? 5 : m.severity === 'warning' ? 4 : 3;
