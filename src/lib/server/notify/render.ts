// Message rendering shared by the channels: plain text, HTML (mail/Telegram) and the subject line.
import * as msg from '#lib/paraglide/messages.js';
import type { Message, Severity } from '#lib/shared/notify.js';
import type { ChannelContext } from '#lib/server/notify/channels/types.js';

export const escapeHtml = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ICON: Record<Severity, string> = { info: 'ℹ️', warning: '⚠️', critical: '🔴' };
/** The title of a message, saying so when it announces a recovery. */
export const titleLine = (m: Pick<Message, 'state' | 'title'>, ctx: ChannelContext): string =>
	m.state === 'resolved'
		? msg.notif_resolved_line({ title: m.title }, { locale: ctx.language })
		: m.title;
const marked = (m: Message, ctx: ChannelContext) =>
	`${m.state === 'resolved' ? '✅ ' : ''}${titleLine(m, ctx)}`;

export function subject(m: Message, ctx: ChannelContext): string {
	const prefix = m.state === 'resolved' ? '✅' : ICON[m.severity];
	return `${prefix} [${ctx.hostname}] ${m.title}`;
}

export function plainText(m: Message, ctx: ChannelContext): string {
	const lines = [marked(m, ctx)];
	if (m.digest)
		for (const d of m.digest) lines.push(`• ${titleLine(d, ctx)}${d.body ? ` — ${d.body}` : ''}`);
	else if (m.body) lines.push('', m.body);
	lines.push(
		'',
		`${ctx.appName} · ${ctx.hostname} · ${new Date(m.at).toISOString().replace('T', ' ').slice(0, 19)} UTC`
	);
	if (ctx.panelUrl) lines.push(ctx.panelUrl);
	return lines.join('\n');
}

export function telegramHtml(m: Message, ctx: ChannelContext): string {
	const head = `${m.state === 'resolved' ? '✅' : ICON[m.severity]} <b>${escapeHtml(marked(m, ctx))}</b>`;
	const parts = [head];
	if (m.digest)
		for (const d of m.digest)
			parts.push(`• ${escapeHtml(d.title)}${d.body ? ` — <i>${escapeHtml(d.body)}</i>` : ''}`);
	else if (m.body) parts.push(escapeHtml(m.body));
	parts.push(
		`<i>${escapeHtml(ctx.hostname)}</i>${ctx.panelUrl ? ` · <a href="${escapeHtml(ctx.panelUrl)}">${escapeHtml(ctx.appName)}</a>` : ''}`
	);
	return truncate(parts.join('\n'), 3900);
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
<p style="color:#666;font-size:13px;margin-top:20px">${escapeHtml(ctx.appName)} · ${escapeHtml(ctx.hostname)} · ${escapeHtml(new Date(m.at).toISOString().replace('T', ' ').slice(0, 19))} UTC${ctx.panelUrl ? ` · <a href="${escapeHtml(ctx.panelUrl)}" style="color:${color}">${escapeHtml(msg.notif_open_panel({}, { locale: ctx.language }))}</a>` : ''}</p>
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
