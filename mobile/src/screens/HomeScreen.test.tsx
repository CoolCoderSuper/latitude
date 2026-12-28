import { fireEvent, render } from '@testing-library/react-native';

import { DEFAULT_ROOT_TERMINAL } from '../constants';
import { ThemeProvider } from '../theme';
import type { ProjectSummary } from '../types';
import { HomeScreen } from './HomeScreen';

jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('../storage', () => ({
  loadThemeMode: async () => 'light',
  saveThemeMode: async () => {},
}));

const project: ProjectSummary = {
  name: 'latitude',
  href: '/latitude',
  api_href: '/api/latitude',
  summary: '3 deployments',
  deployment_count: 3,
  git_dirty: true,
  git_additions: 15420,
  git_deletions: 103,
  git_ahead: 3,
  git_behind: 2,
  worktree: null,
};

it('filters worktrees by path, opens the correct project and clears the filter', async () => {
  const onOpenProject = jest.fn();
  const screen = await render(
    <ThemeProvider>
      <HomeScreen
        baseUrl="http://test"
        error={null}
        loading={false}
        onManageServers={jest.fn()}
        onOpenRootDesktop={jest.fn()}
        onOpenProject={onOpenProject}
        onOpenRootTerminal={jest.fn()}
        onRefresh={jest.fn()}
        onSetWorktreeArchived={jest.fn()}
        onSwitchServer={jest.fn()}
        projects={[
          project,
          {
            ...project,
            name: 'worktree-2',
            worktree: {
              archived: false,
              discovered: true,
              branch: 'feature/filter',
              head: 'abc',
              path: '/projects/second',
              repository: 'latitude',
            },
          },
        ]}
        rootDesktop={null}
        rootTerminal={DEFAULT_ROOT_TERMINAL}
        serverSessions={[]}
      />
    </ThemeProvider>,
  );
  const input = screen.getByLabelText('Filter projects and worktrees');
  await fireEvent.changeText(input, 'SECOND');
  expect(screen.queryByText('latitude')).toBeNull();
  await fireEvent.press(screen.getByText('feature/filter'));
  expect(onOpenProject).toHaveBeenCalledWith('worktree-2');
  await fireEvent.changeText(input, 'missing');
  expect(screen.getByText('No matching projects or worktrees')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Clear filter'));
  expect(screen.getByText('latitude')).toBeTruthy();
});
