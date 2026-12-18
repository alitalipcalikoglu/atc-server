// Offline screen (served by the service worker when the server cannot be reached): shows the texts
// in the visitor's language and theme, and reloads the page as soon as the panel answers again.
(() => {
	const cookie = (name) =>
		document.cookie
			.split('; ')
			.find((c) => c.startsWith(`${name}=`))
			?.slice(name.length + 1);
	const sections = [...document.querySelectorAll('section[data-locale]')];
	const want = cookie('PARAGLIDE_LOCALE') || document.documentElement.lang;
	const shown = sections.find((s) => s.dataset.locale === want) || sections[0];
	if (shown) shown.hidden = false;
	if (cookie('theme') === 'light') document.documentElement.classList.remove('dark');

	let busy = false;
	async function attempt() {
		if (busy) return;
		busy = true;
		try {
			const res = await fetch('/api/health', { cache: 'no-store' });
			if (res.ok) location.reload();
		} catch {
			// still unreachable: the next round tries again
		} finally {
			busy = false;
		}
	}
	for (const b of document.querySelectorAll('[data-retry]')) b.addEventListener('click', attempt);
	window.addEventListener('online', attempt);
	setInterval(attempt, 3000);
})();
