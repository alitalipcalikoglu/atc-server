// The terminal and the file manager are windows of every page, not pages. Their old addresses keep
// the form actions, and lead to the home page with the window open: an installed app's shortcut,
// a bookmark, a folder opened in a new tab, and the way back from the sign-in page.
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { requireSudo } from '#lib/server/auth/guard.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { openHref, type ToolWindow } from '#lib/tool-window-url.js';

export function toWindow(event: RequestEvent, tool: ToolWindow): never {
	requireSudo(event);
	redirect(303, localizeHref(openHref(tool, event.url.searchParams)));
}
