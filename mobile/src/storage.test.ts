import { loadSessions, saveBaseUrl, saveSession } from './storage';

jest.mock('expo-secure-store', () => ({
  isAvailableAsync: async () => false,
}));

it('keeps the active hostname and never pairs a saved token with a new login URL', async () => {
  const session = {
    baseUrl: 'http://first',
    token: 'first-token',
    deviceHostname: 'desktop',
  };
  await saveSession(session);
  expect(await loadSessions()).toEqual([session]);
  await saveBaseUrl('http://second');
  expect(await loadSessions()).toEqual([session]);
});
