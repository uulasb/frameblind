/** Document ids, handed out in the order files are chosen: `doc1`, `doc2`, … */
export function documentId(sequence: number): string {
  return `doc${sequence}`;
}

/**
 * Items in the order their files were chosen, whatever order they finished loading in. A
 * document restored after closing returns to its place.
 */
export function inOpenOrder<T extends { id: string }>(items: readonly T[]): T[] {
  const order = (id: string) => Number(id.slice(3));
  return [...items].sort((a, b) => order(a.id) - order(b.id));
}
