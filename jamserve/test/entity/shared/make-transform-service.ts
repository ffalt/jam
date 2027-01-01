import { vi } from 'vitest';

export function makeTransformService<T extends object>(
	ServiceClass: new () => T,
	extensionInfoKey: string
) {
	const service = new ServiceClass();
	const metaData = {
		extInfo: { [extensionInfoKey]: vi.fn().mockResolvedValue({ description: 'mock info' } as never) }
	};
	const Genre = {
		genreBases: vi.fn().mockResolvedValue([] as never)
	};
	(service as never as { metaData: unknown }).metaData = metaData;
	(service as never as { Genre: unknown }).Genre = Genre;
	return {
		service,
		metaData: metaData as { extInfo: Record<string, ReturnType<typeof vi.fn>> },
		Genre
	};
}
