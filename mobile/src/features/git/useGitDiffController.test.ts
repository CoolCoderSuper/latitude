import { act, renderHook } from '@testing-library/react-native';

import type { LatitudePublicApi } from '../../api';
import { gitActionKey, useGitDiffController } from './useGitDiffController';

describe('gitActionKey', () => {
  it('deduplicates repository actions by action name', () => {
    expect(gitActionKey({ action: 'push' })).toBe('push');
  });

  it('allows independent file actions to be tracked separately', () => {
    expect(gitActionKey({ action: 'stage_file', path: 'src/app.ts' })).toBe(
      'stage_file:src/app.ts',
    );
  });
});

it('keeps a staging result when a slower diff request finishes later', async () => {
  const before = { file_changes: [], additions: 1 };
  const after = { file_changes: [], additions: 2 };
  let finish!: (value: typeof before) => void;
  const diff = jest
    .fn()
    .mockResolvedValueOnce(before)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  const runGitAction = jest.fn().mockResolvedValue({ ok: true, diff: after });
  const api = { diff, runGitAction } as unknown as LatitudePublicApi;
  const { result } = await renderHook(() =>
    useGitDiffController({
      active: true,
      api,
      projectName: 'demo',
    }),
  );
  await act(() => {
    void result.current.loadDiff();
  });
  expect(result.current.loading).toBe(false);
  expect(result.current.diff).toBe(before);
  await act(() => result.current.runAction({ action: 'stage_all' }, 'Staged'));
  expect(diff.mock.calls[1][1].aborted).toBe(true);
  await act(() => finish(before));
  expect(result.current.diff).toBe(after);
  expect(result.current.notice).toBe('Staged');
});
