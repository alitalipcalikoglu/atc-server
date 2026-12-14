import * as m from '#lib/paraglide/messages.js';
import type { PasswordProblem } from '../security/password.js';
import { PASSWORD_MAX, PASSWORD_MIN } from '../security/password.js';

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
