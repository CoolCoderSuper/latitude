import { act, renderHook } from '@testing-library/react-native';

import { LatitudeApiError } from '../../api';
import { useLatitudeApi } from '../../core/api/ApiContext';
import { useSession } from '../../core/session/SessionContext';
import { useProjects } from './useProjects';

jest.mock('../../core/api/ApiContext', () => ({ useLatitudeApi: jest.fn() }));
jest.mock('../../core/session/SessionContext', () => ({
  useSession: jest.fn(),
}));

it('keeps hostname changes separate from project requests and still expires invalid sessions', async () => {
  const projects = jest.fn().mockImplementation(async () => ({
    device_hostname: 'box',
    projects: [{ name: 'demo' }],
  }));
  const updateDeviceHostname = jest.fn();
  const expireSession = jest.fn();
  const session = { baseUrl: 'http://server', token: 'token' };
  const context = { session, updateDeviceHostname, expireSession };
  (useLatitudeApi as jest.Mock).mockReturnValue({ projects });
  (useSession as jest.Mock).mockReturnValue(context);
  const { result, rerender } = await renderHook(() => useProjects());
  const initial = result.current.projects;
  expect(updateDeviceHostname).toHaveBeenCalledWith(session.baseUrl, 'box');
  const updated = { ...session, deviceHostname: 'box' };
  (useSession as jest.Mock).mockReturnValue({ ...context, session: updated });
  await rerender({});
  expect(projects).toHaveBeenCalledTimes(1);
  await act(() => result.current.refresh('remote'));
  expect(projects).toHaveBeenLastCalledWith(
    true,
    true,
    expect.any(AbortSignal),
  );
  expect(result.current.projects).toBe(initial);
  expect(updateDeviceHostname).toHaveBeenCalledTimes(1);
  projects.mockRejectedValueOnce(new LatitudeApiError(401, 'Unauthorized'));
  await act(() => result.current.refresh('local'));
  expect(expireSession).toHaveBeenCalledWith(updated);
});
