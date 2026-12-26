import { expect, it, vi } from 'vitest';
import { besideMail, holdMail, inMailTurn, mailHeld } from './turn.js';

const gate = () => {
	let open = () => undefined as void;
	const shut = new Promise<void>((r) => (open = r));
	return { shut, open: () => open() };
};
const soon = () => new Promise((r) => setTimeout(r, 5));

// regression: a deletion still at work took the mail a restore had just put back, and an edit
// changed the records in the middle of it
it('gives a restore the mail server alone, after the edits and deletions under way', async () => {
	const [edit, deletion, restore] = [gate(), gate(), gate()];
	const seen: string[] = [];
	const first = inMailTurn(() => edit.shut.then(() => seen.push('edit')));
	const box = besideMail(() => deletion.shut.then(() => seen.push('deletion')));
	const held = holdMail(async () => {
		seen.push('restore');
		expect(mailHeld()).toBe(false);
		// what the restore does itself, a job it starts included, has its turn
		await inMailTurn(() => Promise.resolve(seen.push('own')));
		await holdMail(() => Promise.resolve(seen.push('nested')));
		await restore.shut;
	});
	await soon();
	expect(seen).toEqual([]);
	edit.open();
	await first;
	await soon();
	expect(seen).toEqual(['edit']);
	deletion.open();
	await box;
	await soon();
	expect(seen).toEqual(['edit', 'deletion', 'restore', 'own', 'nested']);
	expect(mailHeld()).toBe(true);
	const late = vi.fn(() => Promise.resolve());
	await expect(inMailTurn(late)).rejects.toThrow();
	await expect(besideMail(late)).rejects.toThrow();
	await expect(holdMail(late)).rejects.toThrow();
	expect(late).not.toHaveBeenCalled();
	restore.open();
	await held;
	await inMailTurn(late);
	expect(late).toHaveBeenCalledOnce();
});

it('is free again after a restore that failed', async () => {
	await expect(holdMail(() => Promise.reject(new Error('no space')))).rejects.toThrow('no space');
	await expect(inMailTurn(() => Promise.resolve(1))).resolves.toBe(1);
});
