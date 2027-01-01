import { vi } from 'vitest';
import type { Orm } from '../../../src/modules/engine/services/orm.service.js';
import { mockStateEmpty } from './mock-data.js';

export function makeMockOrm(state = mockStateEmpty) {
	return {
		State: {
			findOrCreate: vi.fn().mockResolvedValue(state as never)
		}
	} as unknown as Orm;
}

export function makeFolderOrm(folder?: unknown) {
	return {
		Folder: {
			findOneFilter: vi.fn().mockResolvedValue(folder as never)
		}
	};
}
