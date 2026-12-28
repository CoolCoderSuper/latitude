import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { useActivePolling } from './useActivePolling';

describe('foreground polling', () => {
  const originalState = AppState.currentState;
  let changeState: (state: AppStateStatus) => void;

  beforeEach(() => {
    jest.useFakeTimers();
    AppState.currentState = 'active';
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_, listener) => {
        changeState = listener;
        return { remove: jest.fn() };
      });
  });

  afterEach(() => {
    AppState.currentState = originalState;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('does not duplicate the initial load or race a remote refresh with a local one', async () => {
    const onRefresh = jest.fn();
    const { unmount } = await renderHook(() =>
      useActivePolling({ enabled: true, onRefresh }),
    );
    expect(onRefresh).not.toHaveBeenCalled();
    jest.advanceTimersByTime(30_000);
    expect(onRefresh.mock.calls.flat()).toEqual([
      'local',
      'local',
      'local',
      'local',
      'local',
      'remote',
    ]);
    await unmount();
    jest.advanceTimersByTime(30_000);
    expect(onRefresh).toHaveBeenCalledTimes(6);
  });

  it('pauses when hidden and catches up once on resume or refocus', async () => {
    const onRefresh = jest.fn();
    const { rerender } = await renderHook(
      (enabled: boolean) => useActivePolling({ enabled, onRefresh }),
      { initialProps: true },
    );
    await act(() => changeState('background'));
    jest.advanceTimersByTime(60_000);
    expect(onRefresh).not.toHaveBeenCalled();
    await act(() => changeState('active'));
    await act(() => changeState('active'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await rerender(false);
    jest.advanceTimersByTime(60_000);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await rerender(true);
    expect(onRefresh.mock.calls.flat()).toEqual(['remote', 'remote']);
  });
});
