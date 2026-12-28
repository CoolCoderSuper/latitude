import { useCallback } from 'react';

import type { LatitudePublicApi } from '../../api';
import { useResource, type RefreshMode } from '../../core/async/useResource';
import { useActivePolling } from '../../core/lifecycle/useActivePolling';
import { sameProjectSnapshot } from './useProjects';

export function useProject({
  active,
  api,
  projectName,
}: {
  active: boolean;
  api: LatitudePublicApi;
  projectName: string;
}) {
  const load = useCallback(
    (signal: AbortSignal, mode: RefreshMode) =>
      api.project(projectName, mode === 'remote', mode !== 'manual', signal),
    [api, projectName],
  );
  const {
    data: project,
    error,
    loading,
    refresh,
  } = useResource(load, sameProjectSnapshot);

  useActivePolling({ enabled: active, onRefresh: refresh });

  return { error: error?.message, loading, project, refresh };
}
