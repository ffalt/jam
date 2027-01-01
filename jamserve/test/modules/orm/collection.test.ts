import { jest } from '@jest/globals';
import { Collection } from '../../../src/modules/orm/helpers/collection.js';
import type { AnyEntity } from '../../../src/modules/orm/typings.js';

describe('Collection.hasID', () => {
	test('reuses an ID index for repeated lookups', async () => {
		let idReads = 0;
		const items = Array.from({ length: 100 }, (_, index) => {
			return Object.defineProperty({}, 'id', {
				get: () => {
					idReads += 1;
					return `item-${index}`;
				}
			}) as { id: string };
		});
		const source = { getItemsORM: jest.fn(async () => items) };
		const owner = {
			_source: source,
			_em: { mapEntity: (_name: string, item: { id: string }) => item }
		} as unknown as AnyEntity;
		const collection = new Collection<{ id: string }>(owner);
		collection.manage({ name: 'items', typeOptions: {} } as never);

		for (let index = 0; index < items.length; index += 1) {
			expect(await collection.hasID(`item-${index}`)).toBe(true);
		}
		expect(await collection.hasID('missing')).toBe(false);

		expect(idReads).toBe(items.length);
		expect(source.getItemsORM).toHaveBeenCalledTimes(1);
	});

	test('keeps the ID index in sync when the collection changes', async () => {
		const owner = {
			_source: { getItemsORM: async () => [{ id: 'existing' }] },
			_em: { mapEntity: (_name: string, item: { id: string }) => item }
		} as unknown as AnyEntity;
		const collection = new Collection<{ id: string }>(owner);
		collection.manage({ name: 'items', typeOptions: {} } as never);

		expect(await collection.hasID('existing')).toBe(true);
		await collection.add({ id: 'added' });
		expect(await collection.hasID('added')).toBe(true);
		await collection.set([{ id: 'replacement' }]);
		expect(await collection.hasID('existing')).toBe(false);
		expect(await collection.hasID('replacement')).toBe(true);
		collection.clear();
		expect(await collection.hasID('existing')).toBe(true);
	});
});
