import { useEvent } from 'expo';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';

import { authHeaders } from '../../api';
import { viewerStyles } from './viewerStyles';

export function VideoPreview({
  active = true,
  mediaUri,
  title,
  token,
}: {
  active?: boolean;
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
    if (active) nextPlayer.play();
  });
  useEffect(() => {
    if (!active) player.pause();
  }, [active, player]);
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
