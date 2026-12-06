import { describe, expect, it } from 'vitest';
import { documentId, inOpenOrder } from './openOrder';

describe('inOpenOrder', () => {
  it('orders documents by when their files were chosen, not when they loaded', () => {
    // Chosen as doc1, doc2, doc3; doc3 and doc2 finished loading first.
    const loaded = [{ id: documentId(3) }, { id: documentId(2) }];
    const pending = [{ id: documentId(1) }];
    expect(inOpenOrder([...loaded, ...pending]).map((d) => d.id)).toEqual(['doc1', 'doc2', 'doc3']);
  });

  it('compares numerically, so doc10 follows doc9', () => {
    expect(inOpenOrder([{ id: 'doc10' }, { id: 'doc9' }]).map((d) => d.id)).toEqual([
      'doc9',
      'doc10',
    ]);
  });
});
