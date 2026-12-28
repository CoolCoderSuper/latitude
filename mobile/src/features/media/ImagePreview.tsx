import { Image } from 'expo-image';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { authHeaders } from '../../api';
import { useTheme } from '../../theme';
import { viewerStyles } from './viewerStyles';
import { ZoomableView } from './ZoomableView';

export function ImagePreview({
  uri,
  title,
  token,
  cachePolicy = 'memory-disk',
}: {
  uri: string;
  title: string;
  token: string;
  cachePolicy?: 'memory-disk' | 'none';
}) {
  const { colors } = useTheme();
  const [image, setImage] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const source = useMemo(
    () => ({ uri, cacheKey: uri, headers: authHeaders(token) }),
    [uri, token],
  );

  return (
    <View style={viewerStyles.viewer}>
      <ZoomableView image={image} title={title}>
        <Image
          cachePolicy={cachePolicy}
          contentFit="contain"
          onError={(event) =>
            setError(event.error || 'Could not load this image.')
          }
          onLoad={({ source: { width, height } }) => {
            setError(null);
            setImage({ width, height });
          }}
          source={source}
          style={viewerStyles.media}
        />
      </ZoomableView>
      {error ? (
        <View style={viewerStyles.statusOverlay}>
          <Text style={viewerStyles.errorText}>{error}</Text>
        </View>
      ) : !image ? (
        <View style={viewerStyles.statusOverlay}>
          <ActivityIndicator color={colors.onAccent} />
          <Text style={viewerStyles.statusText}>Loading image</Text>
        </View>
      ) : null}
    </View>
  );
}
