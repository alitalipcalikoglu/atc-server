/** Days without use after which a sign-in ends; 0 = never. */
export const SESSION_DAYS = [1, 7, 30, 120, 0] as const;
export type SessionDays = (typeof SESSION_DAYS)[number];
export const DEFAULT_SESSION_DAYS: SessionDays = 30;
