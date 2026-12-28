import * as m from '#lib/paraglide/messages.js';
import type { NameProblem } from '#lib/server/auth/users.js';
import type { PasswordProblem } from '../security/password.js';
import { PASSWORD_MAX, PASSWORD_MIN } from '../security/password.js';

/** Localized text for a name no account can have. */
export function nameProblemMessage(problem: NameProblem): string {
	switch (problem) {
		case 'invalid':
			return m.account_username_invalid();
		case 'reserved':
			return m.account_username_reserved();
		case 'taken':
			return m.account_username_taken();
	}
}

/** Localized text for a password policy violation. */
export function passwordProblemMessage(problem: PasswordProblem): string {
	switch (problem) {
		case 'too_short':
			return m.account_password_too_short({ min: PASSWORD_MIN });
		case 'too_long':
			return m.account_password_too_long({ max: PASSWORD_MAX });
		case 'contains_username':
			return m.account_password_contains_username();
		case 'common':
			return m.account_password_common();
	}
}
