import { useEffect, useState } from 'react';

import type { LatitudePublicApi } from '../../api';
import type { DiffLine } from '../../types';
import { lineChanges, type LineChange } from './lineChanges';

export function useEditorDecorations({
  api,
  projectName,
  path,
  original,
  draft,
  before,
  after,
  gitBase,
  initialChanges,
  initialHighlights,
}: {
  api: LatitudePublicApi;
  projectName: string;
  path: string;
  original: string;
  draft: string;
  before: string;
  after: string;
  gitBase: string | null;
  initialChanges: Map<number, LineChange>;
  initialHighlights: DiffLine[] | null;
}) {
  const [highlights, setHighlights] = useState(initialHighlights);
  const [changes, setChanges] = useState(initialChanges);

  useEffect(() => {
    if (draft === original && initialHighlights) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api
        .highlightFile(projectName, path, draft, controller.signal)
        .then((lines) => {
          if (!controller.signal.aborted) setHighlights(lines);
        })
        .catch(() => {
          // Leave the draft editable. The next edit will retry highlighting.
          if (!controller.signal.aborted) setHighlights(null);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, projectName, path, draft, original, initialHighlights]);

  useEffect(() => {
    if (gitBase == null || draft === original) return;
    const timer = setTimeout(
      () => setChanges(lineChanges(gitBase, before + draft + after)),
      80,
    );
    return () => clearTimeout(timer);
  }, [gitBase, draft, original, before, after]);

  return {
    changes: draft === original || gitBase == null ? initialChanges : changes,
    highlights:
      draft === original && initialHighlights ? initialHighlights : highlights,
  };
}
