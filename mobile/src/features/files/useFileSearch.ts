import { useEffect, useMemo, useState } from 'react';

import type { LatitudePublicApi } from '../../api';
import type {
  ProjectFileSearchKind,
  ProjectFileSearchResponse,
} from '../../types';
import { errorMessage } from '../../utils/errors';

const SEARCH_DELAY_MS = 180;

export function useFileSearch({
  api,
  projectName,
  query,
  searchKind,
}: {
  api: LatitudePublicApi;
  projectName: string;
  query: string;
  searchKind: ProjectFileSearchKind;
}) {
  const search = query.trim();
  const request = useMemo(
    () => ({ api, projectName, search, searchKind }),
    [api, projectName, search, searchKind],
  );
  const [completed, setCompleted] = useState<{
    request: typeof request;
    response?: ProjectFileSearchResponse;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!request.search) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request.api
        .searchFiles(
          request.projectName,
          request.search,
          request.searchKind,
          controller.signal,
        )
        .then((response) => {
          if (!controller.signal.aborted) setCompleted({ request, response });
        })
        .catch((cause) => {
          if (!controller.signal.aborted)
            setCompleted({ request, error: errorMessage(cause) });
        });
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request]);

  const current = completed?.request === request ? completed : null;
  return {
    error: current?.error ?? null,
    limited: Boolean(current?.response?.limited),
    loading: Boolean(search && !current),
    results: current?.response?.results ?? [],
  };
}
