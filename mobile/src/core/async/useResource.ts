import { useCallback, useEffect, useRef, useState } from 'react';

import { LatitudeApiError, LatitudeRequestCancelledError } from '../../api';
import { errorMessage } from '../../utils/errors';
import { LatestRequestManager } from './latestRequest';

export type RefreshMode = 'manual' | 'local' | 'remote';

// A stable load callback identifies the resource (server, project or commit).
export function useResource<T>(
  load: (signal: AbortSignal, mode: RefreshMode) => Promise<T>,
  equal?: (current: T, next: T) => boolean,
) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const requestsRef = useRef(new LatestRequestManager());

  const cancel = useCallback(() => {
    requestsRef.current.cancel();
    setLoading(false);
    setError(null);
  }, []);

  const refresh = useCallback(
    async (mode: RefreshMode = 'manual') => {
      const requests = requestsRef.current;
      const automatic = mode !== 'manual';
      const request = requests.begin('load', automatic);
      if (!request) return;

      if (!automatic) setError(null);
      try {
        const response = await load(request.controller.signal, mode);
        if (!requests.isCurrent(request)) return;
        setData((current) =>
          current !== null && equal?.(current, response) ? current : response,
        );
        setError(null);
      } catch (cause) {
        if (
          !requests.isCurrent(request) ||
          cause instanceof LatitudeRequestCancelledError
        ) {
          return;
        }
        if (
          !automatic ||
          (cause instanceof LatitudeApiError && cause.status === 401)
        ) {
          setError(
            cause instanceof Error ? cause : new Error(errorMessage(cause)),
          );
        }
      } finally {
        if (requests.finish(request)) setLoading(false);
      }
    },
    [equal, load],
  );

  useEffect(() => {
    const requests = requestsRef.current;
    setData(null);
    setLoading(true);
    void refresh();
    return () => requests.cancel();
  }, [refresh]);

  return { cancel, data, error, loading, refresh, setData };
}
