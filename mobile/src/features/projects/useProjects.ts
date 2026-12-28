import { useCallback, useEffect, useState } from 'react';

import { LatitudeApiError } from '../../api';
import { DEFAULT_ROOT_TERMINAL } from '../../constants';
import { useLatitudeApi } from '../../core/api/ApiContext';
import { useResource, type RefreshMode } from '../../core/async/useResource';
import { useSession } from '../../core/session/SessionContext';
import { errorMessage } from '../../utils/errors';

export function useProjects() {
  const api = useLatitudeApi();
  const { expireSession, session, updateDeviceHostname } = useSession();
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const load = useCallback(
    (signal: AbortSignal, mode: RefreshMode) =>
      api.projects(mode === 'remote', mode !== 'manual', signal),
    [api],
  );
  const { data, loading, error, refresh, cancel, setData } = useResource(
    load,
    sameProjectSnapshot,
  );

  useEffect(() => {
    if (session && error instanceof LatitudeApiError && error.status === 401) {
      void expireSession(session);
    }
  }, [error, expireSession, session]);

  const hostname = data?.device_hostname?.trim();
  useEffect(() => {
    if (session && hostname && session.deviceHostname !== hostname) {
      void updateDeviceHostname(session.baseUrl, hostname);
    }
  }, [hostname, session, updateDeviceHostname]);

  const setWorktreeArchived = useCallback(
    async (name: string, archived: boolean) => {
      setArchiveError(null);
      try {
        await api.setWorktreeArchived(name, archived);
        cancel();
        setData(
          (current) =>
            current && {
              ...current,
              projects: current.projects.map((project) =>
                project.name === name && project.worktree
                  ? { ...project, worktree: { ...project.worktree, archived } }
                  : project,
              ),
            },
        );
      } catch (archiveError) {
        setArchiveError(errorMessage(archiveError));
      }
    },
    [api, cancel, setData],
  );

  return {
    error: error?.message ?? archiveError,
    loading,
    projects: data?.projects ?? [],
    refresh: (mode: RefreshMode = 'manual') => {
      if (mode === 'manual') setArchiveError(null);
      return refresh(mode);
    },
    rootDesktop: data?.root_desktop ?? null,
    rootTerminal: data?.root_terminal ?? DEFAULT_ROOT_TERMINAL,
    setWorktreeArchived,
  };
}

// Project metadata is small. Keep its identity on unchanged polls so the
// navigator and all mounted panels don't rerender every five seconds.
export function sameProjectSnapshot(current: unknown, next: unknown) {
  return JSON.stringify(current) === JSON.stringify(next);
}
