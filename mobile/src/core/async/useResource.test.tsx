import { act, renderHook } from '@testing-library/react-native';

import { ThemeProvider, useRefreshControl } from '../../theme';
import { useResource } from './useResource';

jest.mock('../../storage', () => ({
  loadThemeMode: async () => 'light',
  saveThemeMode: async () => {},
}));

describe('screen refresh', () => {
  it('shows native progress only for a pull, even when a poll is already running', async () => {
    const pending: ((value: string) => void)[] = [];
    const load = jest.fn(
      (signal: AbortSignal) =>
        new Promise<string>((resolve) => pending.push(resolve)),
    );
    const { result } = await renderHook(
      () => {
        const resource = useResource(load);
        const control = useRefreshControl(resource.refresh);
        return { ...resource, ...control.props };
      },
      { wrapper: ThemeProvider },
    );

    expect(result.current.loading).toBe(true);
    expect(result.current.refreshing).toBe(false);
    await act(() => pending[0]('initial'));
    await act(() => {
      void result.current.refresh('local');
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(false);
    await act(() => {
      void result.current.onRefresh();
    });
    expect(load.mock.calls[1][0].aborted).toBe(true);
    expect(result.current.refreshing).toBe(true);
    expect(result.current.data).toBe('initial');
    await act(() => result.current.refresh('remote'));
    expect(load).toHaveBeenCalledTimes(3);
    await act(() => pending[2]('fresh'));
    expect(result.current.refreshing).toBe(false);
    await act(() => pending[1]('stale'));
    expect(result.current.data).toBe('fresh');
  });

  it('keeps existing content on a network error and clears errors on recovery', async () => {
    const load = jest.fn().mockResolvedValue('initial');
    const { result } = await renderHook(() => useResource(load));
    load.mockRejectedValue(new Error('Offline'));
    await act(() => result.current.refresh('local'));
    expect(result.current.error).toBeNull();
    await act(() => result.current.refresh());
    expect(result.current.data).toBe('initial');
    expect(result.current.error?.message).toBe('Offline');
    load.mockResolvedValue('recovered');
    await act(() => result.current.refresh('remote'));
    expect(result.current.error).toBeNull();
    expect(result.current.data).toBe('recovered');
  });
});
