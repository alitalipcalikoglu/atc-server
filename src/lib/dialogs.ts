// Open state of the dialogs of a page that shows one at a time: `active` names the open one (and
// carries its record), closing a dialog clears it.

/** `dialogs.edit.open` is true while `active.kind` is `edit`; setting it to false closes it. */
export function dialogsOf<K extends string>(
	active: () => { kind: K } | null,
	close: () => void
): Record<K, { open: boolean }> {
	return new Proxy({} as Record<K, { open: boolean }>, {
		get: (_, kind) => ({
			get open() {
				return active()?.kind === kind;
			},
			set open(v: boolean) {
				// a dialog that closes late must not close the one that replaced it
				if (!v && active()?.kind === kind) close();
			}
		})
	});
}
