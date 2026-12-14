export function sameIDs(a: Array<string>, b: Array<string>): boolean {
	const idsA = new Set(a);
	const idsB = new Set(b);
	return idsA.size === idsB.size && idsA.isSubsetOf(idsB);
}
