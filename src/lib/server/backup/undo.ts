// The steps that take a restore in place back, in reverse, when a later step fails. Each is data
// (undo-steps.ts) written to the journal before the change it takes back: the next start takes the
// same steps back when the panel ends in the middle.
import { errMessage } from '#lib/shared/error-message.js';
import type { JournalStep, UndoStep } from '#lib/server/platform/undo-steps.js';

export type { JournalStep, UndoStep } from '#lib/server/platform/undo-steps.js';

/**
 * Where the steps are kept while the work runs. `save` writes them (in the caller's transaction
 * when there is one); `saved` resolves once what was written is on the disk.
 */
export type UndoJournal = { save: (steps: JournalStep[]) => void; saved: () => Promise<void> };

/**
 * How a journal step is taken back: the same code at the next start (restore-journal.ts). A step
 * that changes the panel's records calls `done` inside that change's transaction: the change and
 * the mark that it was made are on the disk together, or neither is.
 */
export type StepRunner = (step: JournalStep, done: () => void) => Promise<unknown>;

export class Undo {
	private steps: { label: string; run: (() => unknown) | null; step: UndoStep }[] = [];

	constructor(
		private journal: UndoJournal | null = null,
		private runner: StepRunner | null = null
	) {}

	private save(): void {
		this.journal?.save(this.steps.map((x) => ({ label: x.label, ...x.step })));
	}

	/**
	 * Writes the step down; resolves once it is on the disk. Awaited before the change it takes back:
	 * a change the journal does not know of is never taken back after a power cut. `run`: how this
	 * process takes it back when that differs from the start's (it knows more); by default the
	 * runner the start uses too.
	 */
	add(label: string, step: UndoStep, run?: () => unknown): Promise<void> {
		this.write(label, step, run);
		return this.saved();
	}

	/**
	 * Writes the step down without waiting for the disk: inside the transaction that makes the change
	 * (the journal is in the same database), with `saved` awaited after it.
	 */
	write(label: string, step: UndoStep, run?: () => unknown): void {
		this.steps.push({ label, step, run: run ?? null });
		this.save();
	}

	/** Adds what is known only once the change is made (the identity of a folder made) to a step. */
	pin(label: string, patch: Partial<UndoStep>): Promise<void> {
		const s = this.steps.findLast((x) => x.label === label);
		if (!s) return this.saved();
		s.step = { ...s.step, ...patch } as UndoStep;
		this.save();
		return this.saved();
	}

	/** The places of files and folders this work changed. */
	paths(): string[] {
		return this.steps.flatMap(({ step }) =>
			step.op === 'remove'
				? [step.path]
				: step.op === 'rename'
					? [step.to]
					: step.op === 'docker-back'
						? Object.values(step.before)
						: []
		);
	}

	/** Resolves once the steps written so far are on the disk. */
	saved(): Promise<void> {
		return this.journal?.saved() ?? Promise.resolve();
	}

	/**
	 * Takes the steps back in reverse; what could not be taken back and why. Each step taken back is
	 * written down as done before the next one runs: a panel that ends in the middle of this does not
	 * take it back a second time at its next start. At the first step that fails, or when the journal
	 * cannot be written, the rest wait: they may depend on that step (a folder put back in a place a
	 * failed removal left taken). The journal keeps them for the next start.
	 */
	async rollback(emit: (line: string) => void): Promise<string[]> {
		const failed: string[] = [];
		const all = this.steps.splice(0);
		const done = new Set<number>();
		const save = () =>
			this.journal?.save(
				all.map((x, i) => ({ label: x.label, ...x.step, ...(done.has(i) ? { done: true } : {}) }))
			);
		const write = async () => {
			if (!this.journal) return;
			save();
			await this.journal.saved();
		};
		const waiting = (from: number, why: string) => {
			for (let j = from; j >= 0; j--) failed.push(`${all[j].label}: ${why}`);
		};
		for (let i = all.length - 1; i >= 0; i--) {
			const step = all[i];
			emit(`-- undo: ${step.label}`);
			try {
				if (step.run) await step.run();
				else if (this.runner)
					await this.runner({ label: step.label, ...step.step }, () => {
						done.add(i);
						save();
					});
				else throw new Error('no way to take this step back');
			} catch (e) {
				const line = `${step.label}: ${errMessage(e)}`;
				emit(`!! ${line}`);
				failed.push(line);
				waiting(i - 1, `waits for ${step.label}`);
				break;
			}
			done.add(i);
			const unwritten = await write().then(
				() => null,
				(e: unknown) => errMessage(e)
			);
			if (unwritten !== null) {
				emit(`!! journal: ${unwritten}`);
				// before: after the last step nothing else waits, and the take-back looked whole; the
				// journal on the disk still has this step to do
				failed.push(`${step.label}: the journal could not be written (${unwritten})`);
				waiting(i - 1, `waits, the journal could not be written (${unwritten})`);
				break;
			}
		}
		return failed;
	}
}
