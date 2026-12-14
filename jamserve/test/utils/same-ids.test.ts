import { describe, expect, test } from '@jest/globals';
import { sameIDs } from '../../src/utils/same-ids.js';

describe('sameIDs', () => {
	test('is true for the same ids in any order', () => {
		expect(sameIDs(['a', 'b'], ['b', 'a'])).toBe(true);
	});

	test('is true for two empty lists', () => {
		expect(sameIDs([], [])).toBe(true);
	});

	test('is false when an id is missing', () => {
		expect(sameIDs(['a', 'b'], ['a'])).toBe(false);
	});

	test('is false for different ids with the same length', () => {
		expect(sameIDs(['a', 'b'], ['a', 'c'])).toBe(false);
	});

	test('is false when duplicates hide a missing id', () => {
		expect(sameIDs(['a', 'a'], ['a', 'b'])).toBe(false);
		expect(sameIDs(['a', 'b'], ['a', 'a'])).toBe(false);
	});

	test('ignores duplicates of the same id', () => {
		expect(sameIDs(['a', 'a', 'b'], ['a', 'b'])).toBe(true);
	});
});
