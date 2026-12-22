// The value of a field that saves on its own: it follows the saved value until the user changes it,
// and keeps the change until it is saved. Review (an E2E failure): a page refresh that landed after
// the user had picked another value put the saved one back, and the save button went grey.
export class Edited<T> {
	#mine = $state<{ value: T } | null>(null);

	constructor(private readonly saved: () => T) {}

	/** What the field shows: the user's change while there is one, else the saved value. */
	get value(): T {
		return this.#mine ? this.#mine.value : this.saved();
	}
	set value(value: T) {
		this.#mine = { value };
	}

	/** Something to save: the field differs from what is saved. */
	get changed(): boolean {
		return this.#mine !== null && this.#mine.value !== this.saved();
	}

	/** `value` was saved: the field follows the saved value again, unless it was changed since. */
	settle(value: T): void {
		if (this.#mine?.value === value) this.#mine = null;
	}
}
