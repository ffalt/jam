import { describe, expect, it } from '@jest/globals';
import { getMaxAge, getMaxAgeOrNever } from '../../src/utils/max-age.js';

describe('getMaxAgeOrNever', () => {
	it('should return 0 for never', () => {
		expect(getMaxAgeOrNever('never', 1000)).toBe(0);
		expect(getMaxAgeOrNever(' Never ', 1000)).toBe(0);
	});

	it('should parse a duration like getMaxAge', () => {
		expect(getMaxAgeOrNever('30 days', 1000)).toBe(getMaxAge('30 days', 1000));
	});

	it('should use the default for absent, invalid or 0 values', () => {
		expect(getMaxAgeOrNever(undefined, 1000)).toBe(1000);
		expect(getMaxAgeOrNever('invalid', 1000)).toBe(1000);
		expect(getMaxAgeOrNever('0', 1000)).toBe(1000);
	});
});
