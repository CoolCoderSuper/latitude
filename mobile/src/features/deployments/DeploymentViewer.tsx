import { ArrowLeft } from 'lucide-react-native';
import { useEvent } from 'expo';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useEffect, useMemo, useRef } from 'react';
import { Text, View } from 'react-native';
import WebView from 'react-native-webview';

import { absoluteUrl, authHeaders } from '../../api';
import { IconButton, ScreenHeader } from '../../components/ui';
import type { ViewerState } from '../../navigationTypes';
import { useTheme } from '../../theme';
import { prependDeviceHostname } from '../../utils/headers';
import { withRawMedia } from '../../webview/urls';
import { ImagePreview } from '../media/ImagePreview';
import { viewerStyles } from '../media/viewerStyles';
import {
  isImageMediaType,
  isVideoMediaType,
  normalizeMediaType,
} from './media';
import { deploymentThemeScript } from './deploymentDocument';

export function DeploymentViewer({
  baseUrl,
  deviceHostname,
  onBack,
  token,
  viewer,
}: {
  baseUrl: string;
  deviceHostname?: string;
  onBack: () => void;
  token: string;
  viewer: ViewerState;
}) {
  const { colors, styles } = useTheme();
  const uri = absoluteUrl(baseUrl, viewer.href);
  const mediaType = normalizeMediaType(viewer.mediaType);

  return (
    <View style={styles.flex}>
      <ScreenHeader
        eyebrow={prependDeviceHostname(uri, deviceHostname)}
        left={
          <IconButton
            accessibilityLabel="Back"
            icon={<ArrowLeft color={colors.text} size={22} />}
            onPress={onBack}
          />
        }
        title={viewer.title}
      />
      {isImageMediaType(mediaType) ? (
        <ImagePreview
          key={uri}
          uri={withRawMedia(uri)}
          title={viewer.title}
          token={token}
        />
      ) : isVideoMediaType(mediaType) ? (
        <NativeVideoViewer
          mediaUri={withRawMedia(uri)}
          title={viewer.title}
          token={token}
        />
      ) : (
        <WebDeploymentViewer uri={uri} token={token} viewer={viewer} />
      )}
    </View>
  );
}

function WebDeploymentViewer({
  token,
  uri,
  viewer,
}: {
  token: string;
  uri: string;
  viewer: ViewerState;
}) {
  const { colors, mode, styles } = useTheme();
  const webViewRef = useRef<WebView>(null);
  const shouldThemePage = viewer.kind === 'page';
  const themeScript = useMemo(
    () => (shouldThemePage ? deploymentThemeScript(mode, colors) : 'true;'),
    [colors, mode, shouldThemePage],
  );

  useEffect(() => {
    webViewRef.current?.injectJavaScript(themeScript);
  }, [themeScript]);

  return (
    <WebView
      ref={webViewRef}
      injectedJavaScript={themeScript}
      injectedJavaScriptBeforeContentLoaded={themeScript}
      javaScriptEnabled
      originWhitelist={['http://*', 'https://*']}
      sharedCookiesEnabled
      source={{
        uri,
        headers: {
          ...authHeaders(token),
          ...(shouldThemePage ? { 'X-Latitude-Theme': mode } : {}),
        },
      }}
      startInLoadingState
      style={styles.webView}
    />
  );
}

function NativeVideoViewer({
  mediaUri,
  title,
  token,
}: {
  mediaUri: string;
  title: string;
  token: string;
}) {
  const source = useMemo(
    () => ({
      uri: mediaUri,
      contentType: 'progressive' as const,
      headers: authHeaders(token),
      metadata: {
        title,
      },
      useCaching: false,
    }),
    [mediaUri, title, token],
  );
  const player = useVideoPlayer(source, (nextPlayer) => {
    nextPlayer.loop = false;
    nextPlayer.play();
  });
  const statusChange = useEvent(player, 'statusChange', {
    status: player.status,
  });
  const playerError =
    statusChange.status === 'error'
      ? (statusChange.error?.message ?? 'Could not load this video.')
      : null;

  return (
    <View style={viewerStyles.viewer}>
      <VideoView
        allowsPictureInPicture
        contentFit="contain"
        fullscreenOptions={{ enable: true }}
        nativeControls
        player={player}
        style={viewerStyles.media}
      />
      {playerError && (
        <View style={viewerStyles.statusOverlay}>
          <Text style={viewerStyles.errorText}>{playerError}</Text>
        </View>
      )}
    </View>
  );
}
