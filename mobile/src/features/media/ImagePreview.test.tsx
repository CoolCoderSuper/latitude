import { act, fireEvent, render } from '@testing-library/react-native';
import { PixelRatio } from 'react-native';

import { LatitudePublicApi, authHeaders } from '../../api';
import { DeploymentViewer } from '../deployments/DeploymentViewer';
import { FilesPanel } from '../files/FilesPanel';
import { ImagePreview } from './ImagePreview';

jest.mock('../../theme', () => ({
  useRefreshControl: () => undefined,
  useTheme: () => ({ colors: {}, mode: 'light', styles: {} }),
}));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native');
  return { Image: (props: object) => <View testID="bitmap" {...props} /> };
});
jest.mock('expo-video', () => ({}));
jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual('react-native');
  return function MockWebView(props: object) {
    return <View testID="web-view" {...props} ref={null} />;
  };
});

const session = { baseUrl: 'https://latitude.test', token: 'token' };
const uri = session.baseUrl + '/photo.jpg';
const layout = { width: 400, height: 600 };

afterEach(() => {
  jest.restoreAllMocks();
});

async function openImage(source = layout) {
  jest.spyOn(PixelRatio, 'get').mockReturnValue(2);
  const result = await render(
    <ImagePreview uri={uri} title="Picture" token={session.token} />,
  );
  const viewport = result.getByRole('image');
  expect(result.getByText('Loading image')).toBeTruthy();
  await fireEvent(viewport, 'layout', { nativeEvent: { layout } });
  await fireEvent(result.getByTestId('bitmap'), 'load', { source });
  expect(result.queryByText('Loading image')).toBeNull();
  const touch = (event: string, points: [number, number][], timestamp = 0) =>
    fireEvent(viewport, event, {
      nativeEvent: {
        touches: points.map(([locationX, locationY]) => ({
          locationX,
          locationY,
          timestamp,
        })),
        timestamp,
      },
    });
  function expectZoom(scale: number, x = 0, y = 0) {
    // Account for the larger decode surface when checking the on-screen scale.
    const style = result.getByTestId('bitmap').parent!.props.style;
    expect(style.transform).toEqual([
      { translateX: x },
      { translateY: y },
      { scale: (scale * layout.width) / style.width },
    ]);
  }
  return { viewport, touch, expectZoom };
}

it('follows an off-center pinch and transitions into a one-finger pan without jumping', async () => {
  const { touch, expectZoom } = await openImage();
  await touch('touchStart', [[200, 200]]);
  await touch('touchStart', [
    [200, 200],
    [300, 200],
  ]);
  await touch('touchMove', [
    [170, 220],
    [370, 220],
  ]);
  expectZoom(2, -30, 120);
  await touch('touchEnd', [[170, 220]]);
  await touch('touchMove', [[210, 200]]);
  expectZoom(2, 10, 100);
  await touch('touchMove', [[-200, 560]]);
  expectZoom(2, -200, 300);
  await touch('touchEnd', []);
  expectZoom(2, -200, 300);
});

it('bounds panning by the picture, limits pinch zoom, and recenters at fit', async () => {
  const { touch, expectZoom } = await openImage({ width: 1800, height: 600 });
  await touch('touchStart', [
    [190, 300],
    [210, 300],
  ]);
  await touch('touchMove', [
    [0, 300],
    [400, 300],
  ]);
  expectZoom(8);
  await touch('touchMove', [
    [150, 400],
    [250, 400],
  ]);
  expectZoom(2);
  await touch('touchMove', [
    [100, 400],
    [200, 400],
  ]);
  expectZoom(2, -50, 0);
  await touch('touchMove', [
    [145, 400],
    [155, 400],
  ]);
  expectZoom(1);
});

it('double-taps to zoom at the tap location, resets, and ignores interrupted touches', async () => {
  const { touch, expectZoom, viewport } = await openImage();
  const tap = async (time: number) => {
    await touch('touchStart', [[250, 250]], time);
    await touch('touchEnd', [], time + 40);
  };
  await tap(100);
  await tap(250);
  expectZoom(3, -100, 100);
  await tap(1000);
  await tap(1140);
  expectZoom(1);
  await touch('touchStart', [[250, 250]], 1200);
  await touch('touchCancel', [], 1240);
  await tap(1300);
  expectZoom(1);
  await fireEvent(viewport, 'accessibilityAction', {
    nativeEvent: { actionName: 'zoomIn' },
  });
  expectZoom(2);
  await fireEvent(viewport, 'layout', {
    nativeEvent: { layout: { width: 600, height: 400 } },
  });
  await fireEvent(viewport, 'layout', { nativeEvent: { layout } });
  expectZoom(1);
});

it('keeps the original deployment authentication, raw image and back button', async () => {
  const onBack = jest.fn();
  const result = await render(
    <DeploymentViewer
      {...session}
      viewer={{ href: '/photo.jpg', title: 'Photo', mediaType: 'image/jpeg' }}
      onBack={onBack}
    />,
  );
  await fireEvent(result.getByRole('image'), 'layout', {
    nativeEvent: { layout },
  });
  expect(result.getByTestId('bitmap').props.source).toMatchObject({
    uri: uri + '?raw=1',
    headers: authHeaders(session.token),
  });
  await fireEvent.press(result.getByLabelText('Back'));
  expect(onBack).toHaveBeenCalledTimes(1);
});

it('opens raw project pictures with escaped names, while editable SVGs keep the file editor', async () => {
  const api = new LatitudePublicApi(session.baseUrl, session.token);
  jest.spyOn(api, 'readFile').mockResolvedValue({
    name: 'icon.svg',
    path: 'icon.svg',
    content: '<svg/>',
    media_type: 'image/svg+xml',
    editable: true,
    size: 6,
    modified: null,
    git_base_content: null,
  });
  jest.spyOn(api, 'highlightFile').mockResolvedValue([]);
  jest.spyOn(api, 'files').mockResolvedValue({
    path: '',
    entries: [
      { name: 'a #1.PNG', path: 'a #1.PNG', size: 200, kind: 'file' },
      { name: 'icon.svg', path: 'icon.svg', size: 100, kind: 'file' },
    ],
  });
  const ref = { current: null as { goBack: () => void } | null };
  const result = await render(
    <FilesPanel
      ref={ref}
      active
      api={api}
      onFolderNavigationChange={jest.fn()}
      projectName="Test Project"
      session={session}
    />,
  );
  await fireEvent.press(await result.findByLabelText('Open file a #1.PNG'));
  await fireEvent(result.getByRole('image'), 'layout', {
    nativeEvent: { layout },
  });
  expect(result.getByTestId('bitmap').props.source).toMatchObject({
    uri: 'https://latitude.test/__latitude/api/projects/Test%20Project/files?path=a%20%231.PNG&raw=true',
    headers: authHeaders(session.token),
  });
  await act(async () => ref.current!.goBack());
  await fireEvent.press(await result.findByLabelText('Open file icon.svg'));
  expect(await result.findByText('<svg/>')).toBeTruthy();
  expect(result.queryByTestId('web-view')).toBeNull();
  expect(result.queryByLabelText('Open advanced editor')).toBeNull();
  expect(result.getByText('Edit')).toBeTruthy();
});
