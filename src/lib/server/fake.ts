/**
 * Whether the panel runs on stand-ins instead of a real server: the E2E runs only. Asked here and
 * nowhere else; config.ts refuses to start a production panel with it (review: 45 places read the
 * variable themselves, and one stray line in the environment would have shown made-up data on a
 * live server). Read at each call: the unit tests switch it on and off.
 */
export const fake = (): boolean => process.env.ATC_E2E_FAKE_STATS === '1';
