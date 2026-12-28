import { diffLines } from 'diff';

export type LineChange = {
  kind?: 'added' | 'modified';
  deletion?: 'before' | 'after';
};

// Line numbers are one-based, like the file search API. A replacement with
// fewer lines can have both a modification and a deletion at the same line.
export function lineChanges(base: string | null, text: string) {
  const changes = new Map<number, LineChange>();
  if (base == null || base === text) return changes;
  const parts = diffLines(base, text, { stripTrailingCr: true, timeout: 60 });
  if (!parts) return changes;

  const last = text.split('\n').length;
  let line = 1;
  let removed = 0;
  let added = 0;
  function flush() {
    for (let i = 0; i < added; i++) {
      changes.set(line + i, { kind: i < removed ? 'modified' : 'added' });
    }
    line += added;
    if (removed > added) {
      const anchor = Math.min(last, line);
      changes.set(anchor, {
        ...changes.get(anchor),
        deletion: line > last ? 'after' : 'before',
      });
    }
    removed = 0;
    added = 0;
  }
  for (const part of parts) {
    if (part.removed) removed += part.count;
    else if (part.added) added += part.count;
    else {
      flush();
      line += part.count;
    }
  }
  flush();
  return changes;
}
