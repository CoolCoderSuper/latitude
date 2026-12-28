import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react-native';
import { Alert } from 'react-native';

import { authHeaders, LatitudePublicApi } from '../../api';
import type { ProjectFileResponse } from '../../types';
import { CodeInput } from './CodeInput';
import { editorOffset, editorSection } from './FileEditor';
import { ProjectFileViewer } from './ProjectFileViewer';

jest.mock('../../theme', () => ({
  useTheme: () => ({
    colors: {},
    mode: 'dark',
    styles: { tokenKeyword: { color: 'purple' } },
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: jest.requireActual('react-native').View,
}));
jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual('react-native');
  return function MockWebView(props: object) {
    return <View testID="web-view" {...props} ref={null} />;
  };
});
jest.mock('expo-image', () => ({}));
jest.mock('expo', () => ({ useEvent: () => ({ status: 'readyToPlay' }) }));
jest.mock('expo-video', () => {
  const { View } = jest.requireActual('react-native');
  return {
    VideoView: (props: object) => <View testID="player" {...props} />,
    useVideoPlayer: (source: object) => ({ source, pause: jest.fn() }),
  };
});

const session = { baseUrl: 'https://latitude.test', token: 'token' };
const exactText = { normalizer: (text: string) => text };
const file: ProjectFileResponse = {
  path: 'src/test.ts',
  name: 'test.ts',
  content: '// Header\r\n  const a = 1;\r\n',
  size: 27,
  media_type: 'text/plain',
  editable: true,
  modified: null,
  git_base_content: null,
};

afterEach(() => jest.restoreAllMocks());

function setup(data = file, line = 2) {
  const api = new LatitudePublicApi(session.baseUrl, session.token);
  const read = jest.spyOn(api, 'readFile').mockResolvedValue(data);
  const highlight = jest.spyOn(api, 'highlightFile').mockResolvedValue([]);
  const save = jest.spyOn(api, 'saveFile').mockResolvedValue();
  const onSaved = jest.fn();
  const open = () =>
    render(
      <ProjectFileViewer
        active
        api={api}
        session={session}
        projectName="Test Project"
        path={data.path}
        line={line}
        column={3}
        onSaved={onSaved}
      />,
    );
  return { open, read, highlight, save, onSaved };
}

it('opens search results natively, highlights source and saves with the original CRLF endings', async () => {
  const { open, highlight, save, onSaved } = setup();
  highlight.mockResolvedValueOnce([
    { tokens: [{ kind: 'comment', text: '// Header' }] },
    {
      tokens: [
        { text: '  ' },
        { kind: 'keyword', text: 'const' },
        { text: ' a = 1;' },
      ],
    },
  ]);
  const result = await open();
  expect(await result.findByText('Line 2, column 3')).toBeTruthy();
  expect(await result.findByText('const')).toHaveStyle({ color: 'purple' });
  expect(result.queryByTestId('web-view')).toBeNull();
  await fireEvent.press(result.getByText('Edit'));
  const input = result.getByLabelText('Edit src/test.ts');
  expect(input).toHaveTextContent('// Header\n  const a = 1;\n', exactText);
  expect(result.getByRole('button', { name: 'Save' })).toBeDisabled();
  await fireEvent.changeText(input, 'const a = 2;\nend\n');
  await fireEvent.press(result.getByText('Save'));
  expect(save).toHaveBeenCalledWith(
    'Test Project',
    file.path,
    'const a = 2;\r\nend\r\n',
  );
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(await result.findByText('end')).toBeTruthy();
  expect(result.queryByLabelText('Close editor')).toBeNull();
  expect(highlight).toHaveBeenLastCalledWith(
    'Test Project',
    file.path,
    'const a = 2;\nend\n',
    expect.anything(),
  );
});

it('translates one-based Unicode search locations to UTF-16 cursor offsets', () => {
  expect(editorOffset('a\n🧭bc\nx', 2, 2)).toBe(4);
  expect(editorOffset('a\n🧭bc\nx', 2, 99)).toBe(6);
  expect(editorOffset('', 4, 5)).toBe(0);
});

it('shows Git changes in the preview and refreshes syntax colors as the user edits', async () => {
  const { open, highlight, save } = setup({
    ...file,
    git_base_content: '// Header\r\n  const a = 0;\r\n',
  });
  const result = await open();
  expect(await result.findByLabelText('Line 2 modified')).toBeTruthy();
  await fireEvent.press(result.getByText('Edit'));
  const input = result.getByLabelText('Edit src/test.ts');
  highlight.mockResolvedValueOnce([
    { tokens: [{ kind: 'keyword', text: 'return' }, { text: ' 1;' }] },
    { tokens: [{ kind: 'keyword', text: 'incorrect' }] },
  ]);
  await fireEvent.changeText(input, 'return 1;\n// local');
  expect(await within(input).findByText('return')).toHaveStyle({
    color: 'purple',
  });
  expect(input).toHaveTextContent('return 1;\n// local', exactText);
  expect(highlight).toHaveBeenLastCalledWith(
    'Test Project',
    file.path,
    'return 1;\n// local',
    expect.anything(),
  );
  expect(save).not.toHaveBeenCalled();
});

it('ignores a late highlighting failure after a newer draft has been colored', async () => {
  const { open, highlight } = setup();
  const result = await open();
  await fireEvent.press(await result.findByText('Edit'));
  const input = result.getByLabelText('Edit src/test.ts');
  let failOldRequest: (error: Error) => void;
  highlight.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        failOldRequest = reject;
      }),
  );
  await fireEvent.changeText(input, 'con');
  await waitFor(() =>
    expect(highlight).toHaveBeenCalledWith(
      'Test Project',
      file.path,
      'con',
      expect.anything(),
    ),
  );
  const signal = highlight.mock.calls.at(-1)![3];
  highlight.mockResolvedValueOnce([
    { tokens: [{ kind: 'keyword', text: 'const' }] },
  ]);
  await fireEvent.changeText(input, 'const');
  expect(signal?.aborted).toBe(true);
  await waitFor(() =>
    expect(within(input).getByText('const')).toHaveStyle({ color: 'purple' }),
  );
  await act(async () => failOldRequest(new Error('Cancelled')));
  expect(within(input).getByText('const')).toHaveStyle({ color: 'purple' });
});

it('keeps wrapped line numbers and the full draft while scrolling between highlighted regions', async () => {
  const lines = ['first line', ...Array<string>(150).fill(''), 'last', ''];
  const draft = lines.join('\n');
  const result = await render(
    <CodeInput
      path="test.ts"
      draft={draft}
      editable
      onChangeText={jest.fn()}
      highlights={lines.map((text) => ({
        tokens: [{ kind: 'keyword', text }],
      }))}
      changes={new Map([[152, { kind: 'added' }]])}
    />,
  );
  const input = result.getByLabelText('Edit test.ts');
  const measure = result.getByText(draft + ' ', {
    includeHiddenElements: true,
    ...exactText,
  });
  const wrapped = [
    'first ',
    'line\n',
    ...Array<string>(150).fill('\n'),
    'last\n',
    ' ',
  ];
  await fireEvent(measure, 'textLayout', {
    nativeEvent: {
      lines: wrapped.map((text, i) => ({ text, y: i * 24, height: 24 })),
    },
  });
  expect(within(input).getByText('first line')).toHaveStyle({
    color: 'purple',
  });
  expect(result.queryByLabelText('Line 152 added')).toBeNull();
  await fireEvent.scroll(input, {
    nativeEvent: { contentOffset: { y: 152 * 24 } },
  });
  expect(result.getByLabelText('Line 152 added')).toBeTruthy();
  expect(within(input).getByText('last')).toHaveStyle({ color: 'purple' });
  expect(input).toHaveTextContent(draft, exactText);
});

it('keeps the draft on a save error and asks before discarding', async () => {
  const { open, highlight, save, onSaved } = setup({ ...file, content: '' });
  highlight.mockRejectedValue(new Error('Offline'));
  save.mockRejectedValue(new Error('Read only'));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const result = await open();
  await fireEvent.press(await result.findByLabelText('Edit line 1'));
  await fireEvent.changeText(
    result.getByLabelText('Edit src/test.ts'),
    'draft',
  );
  await fireEvent.press(result.getByText('Save'));
  expect(await result.findByText('Read only')).toBeTruthy();
  expect(result.getByLabelText('Edit src/test.ts')).toHaveTextContent('draft');
  await fireEvent.press(result.getByLabelText('Close editor'));
  expect(alert).toHaveBeenCalledWith(
    'Discard changes?',
    file.path,
    expect.any(Array),
  );
  expect(result.getByLabelText('Edit src/test.ts')).toBeTruthy();
  await act(async () => alert.mock.calls[0][2]![1].onPress!());
  expect(result.queryByLabelText('Edit src/test.ts')).toBeNull();
  expect(onSaved).not.toHaveBeenCalled();
});

it('does not overwrite newer server content and handles a retry after a lost save response', async () => {
  const { open, read, save, onSaved } = setup();
  const result = await open();
  await fireEvent.press(await result.findByText('Edit'));
  await fireEvent.changeText(
    result.getByLabelText('Edit src/test.ts'),
    'updated',
  );
  read.mockResolvedValueOnce({ ...file, content: 'remote' });
  await fireEvent.press(result.getByText('Save'));
  expect(await result.findByText(/changed on the server/)).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ ...file, content: 'updated' });
  await fireEvent.press(result.getByText('Save'));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(save).not.toHaveBeenCalled();
});

it('retries failed reads and opens long lines at the search result natively', async () => {
  const { open, read } = setup({
    ...file,
    content: 'first\n' + 'x'.repeat(8193),
  });
  read.mockRejectedValueOnce(new Error('Network error'));
  const result = await open();
  await fireEvent.press(await result.findByText('Retry'));
  expect(await result.findByText('Line 2, column 3')).toBeTruthy();
  await fireEvent.press(result.getByText('Edit'));
  expect(result.getByLabelText('Edit src/test.ts')).toHaveTextContent(
    'first\n' + 'x'.repeat(8193),
    exactText,
  );
  expect(result.queryByTestId('web-view')).toBeNull();
});

it('saves a native section in a large file without changing surrounding lines', async () => {
  const head = ('abc'.repeat(1000) + '\r\n').repeat(50);
  const tail = ('def'.repeat(1000) + '\r\n').repeat(50);
  const content = head + 'old\r\n' + tail;
  const line = 51;
  const { open, save } = setup({ ...file, content }, line);
  const result = await open();
  await fireEvent.press(await result.findByText('Edit'));
  const input = result.getByLabelText('Edit src/test.ts');
  expect(result.getByText(/Section from line/)).toBeTruthy();
  expect(result.queryByTestId('web-view')).toBeNull();
  const section = editorSection(content.replace(/\r\n/g, '\n'), line);
  expect(section.before).not.toBe('');
  expect(section.after).not.toBe('');
  expect(input).toHaveTextContent(section.text, exactText);
  await fireEvent.changeText(input, section.text.replace('old', 'new'));
  await fireEvent.press(result.getByText('Save'));
  expect(save).toHaveBeenCalledWith(
    'Test Project',
    file.path,
    head + 'new\r\n' + tail,
  );
});

it.each([
  { binary: true, content: null, editable: false },
  { binary: false, content: 'text\0data', editable: true },
])(
  'keeps binary files out of both the text editor and WebView',
  async (binary) => {
    const { open, highlight } = setup({ ...file, ...binary });
    const result = await open();
    expect(
      await result.findByText('No preview available for test.ts'),
    ).toBeTruthy();
    expect(result.queryByText('Edit')).toBeNull();
    expect(result.queryByTestId('web-view')).toBeNull();
    expect(highlight).not.toHaveBeenCalled();
  },
);

it('plays authenticated project videos with the native player', async () => {
  const { open } = setup({
    ...file,
    path: 'clip #1.mp4',
    content: null,
    editable: false,
    media_type: 'video/mp4',
  });
  const result = await open();
  expect(
    (await result.findByTestId('player')).props.player.source,
  ).toMatchObject({
    uri: 'https://latitude.test/__latitude/api/projects/Test%20Project/files?path=clip%20%231.mp4&raw=true',
    headers: authHeaders(session.token),
  });
  expect(result.queryByTestId('web-view')).toBeNull();
});
