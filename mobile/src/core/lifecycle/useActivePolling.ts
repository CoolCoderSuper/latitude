import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

export function useActivePolling({
  enabled,
  onRefresh,
  refreshIntervalMs = 5_000,
  remoteIntervalMs = 30_000,
}: {
  enabled: boolean;
  onRefresh: (mode: 'local' | 'remote') => void | Promise<void>;
  refreshIntervalMs?: number;
  remoteIntervalMs?: number;
}) {
  const refreshRef = useRef(onRefresh);
  const wasEnabled = useRef(enabled);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    if (!enabled) {
      wasEnabled.current = false;
      return;
    }

    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const start = (resume: boolean) => {
      if (timer !== undefined) return;
      if (resume) void refreshRef.current('remote');
      let nextRemote = Date.now() + remoteIntervalMs;
      // One clock keeps a local check from racing the remote check on the same tick.
      timer = setInterval(() => {
        const remote = Date.now() >= nextRemote;
        if (remote) nextRemote = Date.now() + remoteIntervalMs;
        void refreshRef.current(remote ? 'remote' : 'local');
      }, refreshIntervalMs);
    };

    // The screen owns the initial load. Only catch up when it becomes visible again.
    if (AppState.currentState === 'active') start(!wasEnabled.current);
    wasEnabled.current = true;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') start(true);
      else stop();
    });

    return () => {
      stop();
      subscription.remove();
    };
  }, [enabled, refreshIntervalMs, remoteIntervalMs]);
}
