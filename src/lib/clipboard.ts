/**
 * Copies text to the clipboard. The async Clipboard API only exists on secure origins; a panel
 * served over plain http (the demo VM) falls back to a hidden textarea and `execCommand('copy')`.
 */
export async function copyText(value: string): Promise<void> {
	if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
		await navigator.clipboard.writeText(value);
		return;
	}
	const el = document.createElement('textarea');
	el.value = value;
	el.setAttribute('readonly', '');
	el.setAttribute('aria-hidden', 'true');
	el.className = 'sr-only';
	document.body.append(el);
	el.select();
	el.setSelectionRange(0, value.length);
	let ok: boolean;
	try {
		ok = document.execCommand('copy');
	} finally {
		el.remove();
	}
	if (!ok) throw new Error('clipboard copy failed');
}
