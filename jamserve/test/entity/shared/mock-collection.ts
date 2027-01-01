import { vi } from 'vitest';

export interface MockCollection<T> {
	getItems: ReturnType<typeof vi.fn>;
	count: ReturnType<typeof vi.fn>;
	items?: Array<T>;
}

export function makeMockCollection<T>(items: Array<T>): MockCollection<T> {
	return {
		getItems: vi.fn().mockResolvedValue(items as never),
		count: vi.fn().mockResolvedValue(items.length as never)
	};
}
