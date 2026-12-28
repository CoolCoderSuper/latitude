import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LatitudePublicApi } from '../../api';
import { useResource, type RefreshMode } from '../../core/async/useResource';
import { useActivePolling } from '../../core/lifecycle/useActivePolling';
import type { GitActionPayload, GitDiffResponse } from '../../types';
import { errorMessage } from '../../utils/errors';
import { canStage, canUnstage, toggleExpanded } from './gitDiffUtils';

export function gitActionKey(payload: GitActionPayload): string {
  return payload.path ? `${payload.action}:${payload.path}` : payload.action;
}

export function useGitDiffController({
  active,
  api,
  projectName,
}: {
  active: boolean;
  api: LatitudePublicApi;
  projectName: string;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [selectedStagedPaths, setSelectedStagedPaths] = useState<Set<string>>(
    new Set(),
  );
  const [pendingActionKeys, setPendingActionKeys] = useState<Set<string>>(
    new Set(),
  );
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'success' | 'error'>('success');
  const pendingActionKeysRef = useRef<Set<string>>(new Set());
  const actionQueue = useRef<Promise<void>>(Promise.resolve());
  const load = useMemo(() => {
    const cache = {};
    return async (
      signal: AbortSignal,
      mode: RefreshMode,
    ): Promise<GitDiffResponse> => {
      if (mode === 'remote') {
        const response = await api.runGitAction(
          projectName,
          { action: 'fetch' },
          signal,
        );
        return response.diff;
      }
      return api.diff(projectName, signal, cache);
    };
  }, [api, projectName]);
  const {
    cancel,
    data: diff,
    error,
    loading,
    refresh,
    setData: setDiff,
  } = useResource(load);

  const loadDiff = useCallback(async () => {
    if (pendingActionKeysRef.current.size) return actionQueue.current;
    setNotice(null);
    await refresh();
  }, [refresh]);

  useActivePolling({
    enabled: active,
    onRefresh: (mode) => {
      if (!pendingActionKeysRef.current.size) return refresh(mode);
    },
  });

  const runAction = useCallback(
    (payload: GitActionPayload, successMessage: string) => {
      const actionKey = gitActionKey(payload);
      if (pendingActionKeysRef.current.has(actionKey)) {
        return Promise.resolve();
      }

      // An older poll must never overwrite an action's updated working tree.
      cancel();
      pendingActionKeysRef.current.add(actionKey);
      setPendingActionKeys(new Set(pendingActionKeysRef.current));
      setNotice(null);

      const execute = async () => {
        try {
          const response = await api.runGitAction(projectName, payload);
          setDiff(response.diff);
          setNotice(
            response.ok ? successMessage : (response.error ?? 'Action failed.'),
          );
          setNoticeTone(response.ok ? 'success' : 'error');
          if (response.ok && payload.action === 'commit') {
            setMessage('');
          }
          if (response.ok && payload.action === 'stage_selected') {
            setSelectedPaths(new Set());
          }
          if (response.ok && payload.action === 'unstage_selected') {
            setSelectedStagedPaths(new Set());
          }
        } catch (actionError) {
          setNotice(errorMessage(actionError));
          setNoticeTone('error');
        } finally {
          pendingActionKeysRef.current.delete(actionKey);
          setPendingActionKeys(new Set(pendingActionKeysRef.current));
        }
      };

      const queuedAction = actionQueue.current.then(execute, execute);
      actionQueue.current = queuedAction;
      return queuedAction;
    },
    [api, cancel, projectName, setDiff],
  );

  const unstaged = useMemo(
    () => diff?.file_changes.filter(canStage) ?? [],
    [diff],
  );
  const staged = useMemo(
    () => diff?.file_changes.filter(canUnstage) ?? [],
    [diff],
  );

  useEffect(() => {
    const availablePaths = new Set(unstaged.map((change) => change.path));
    setSelectedPaths((current) => {
      const next = new Set(
        Array.from(current).filter((path) => availablePaths.has(path)),
      );
      return next.size === current.size ? current : next;
    });
    const availableStagedPaths = new Set(staged.map((change) => change.path));
    setSelectedStagedPaths((current) => {
      const next = new Set(
        Array.from(current).filter((path) => availableStagedPaths.has(path)),
      );
      return next.size === current.size ? current : next;
    });
  }, [staged, unstaged]);

  const toggleSelected = useCallback((path: string) => {
    setSelectedPaths((current) => toggleSetValue(current, path));
  }, []);

  const toggleStagedSelected = useCallback((path: string) => {
    setSelectedStagedPaths((current) => toggleSetValue(current, path));
  }, []);

  const toggleFileExpanded = useCallback((path: string) => {
    toggleExpanded(setExpanded, path);
  }, []);

  return {
    diff,
    expanded,
    loadDiff,
    loading,
    message,
    notice: error?.message ?? diff?.error ?? notice,
    noticeTone: error || diff?.error ? ('error' as const) : noticeTone,
    pendingActionKeys,
    runAction,
    selectedPaths,
    selectedStagedPaths,
    setMessage,
    staged,
    toggleFileExpanded,
    toggleSelected,
    toggleStagedSelected,
    unstaged,
  };
}

function toggleSetValue(current: Set<string>, value: string): Set<string> {
  const next = new Set(current);
  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }
  return next;
}
