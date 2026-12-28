import { lineChanges } from './lineChanges';

it('distinguishes an unavailable Git base from a new file and ignores CRLF differences', () => {
  expect(lineChanges(null, 'new\n').size).toBe(0);
  expect([...lineChanges('', 'new\n')]).toEqual([[1, { kind: 'added' }]]);
  expect(lineChanges('old\r\n', 'old\n').size).toBe(0);
});

it('marks replacements, extra added lines and a deletion relative to the current draft', () => {
  const base = 'a\nb\nc\nd\ne\n';
  const draft = 'a\nx\ny\nc\ne\n';
  expect([...lineChanges(base, draft)]).toEqual([
    [2, { kind: 'modified' }],
    [3, { kind: 'added' }],
    [5, { deletion: 'before' }],
  ]);
});

it('keeps a deletion at the end visible even when the last line was also edited', () => {
  expect([...lineChanges('a\nb\nc', 'a\nnew')]).toEqual([
    [2, { kind: 'modified', deletion: 'after' }],
  ]);
  expect([...lineChanges('a\nb\n', '')]).toEqual([[1, { deletion: 'before' }]]);
});
