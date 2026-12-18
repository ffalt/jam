export function sameIDs(a, b) {
    const idsA = new Set(a);
    const idsB = new Set(b);
    return idsA.size === idsB.size && idsA.isSubsetOf(idsB);
}
//# sourceMappingURL=same-ids.js.map