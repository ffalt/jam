import { durationToMilliseconds } from './date-time.js';

export const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
export const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export function getMaxAgeOrNever(maxAgeSpec: string | undefined, defaultMs: number): number {
	return maxAgeSpec?.trim().toLowerCase() === 'never' ? 0 : getMaxAge(maxAgeSpec, defaultMs);
}

/*
Parse an env-var max-age spec of the form `"<value> <unit>"` (e.g. `"30 days"`)
into milliseconds.

Returns `defaultMs` when `maxAgeSpec` is absent, empty, or unparseable.
`defaultMs` defaults to `0` (no expiry) so callers that do not supply it
retain the previous behaviour.
*/
export function getMaxAge(maxAgeSpec?: string, defaultMs = 0): number {
	if (!maxAgeSpec) {
		return defaultMs;
	}
	const split = maxAgeSpec.split(' ');
	const value = Number(split.at(0));
	const unit = split.at(1);
	if (unit && value > 0) {
		const ms = durationToMilliseconds(value, unit);
		if (ms > 0) {
			return ms;
		}
	}
	// Spec was present but unparseable — fall back to the default.
	return defaultMs;
}
