import { useCallback } from 'react';
import { View } from 'react-native';

import type { LatitudePublicApi } from '../../api';
import {
  AppButton,
  EmptyState,
  InlineNotice,
  LoadingBlock,
} from '../../components/ui';
import { useResource } from '../../core/async/useResource';
import { useTheme } from '../../theme';
import type { SessionRecord } from '../../types';
import { isImageMediaType, isVideoMediaType } from '../deployments/media';
import { ImagePreview } from '../media/ImagePreview';
import { VideoPreview } from '../media/VideoPreview';
import { SourcePreview } from './SourcePreview';

export function ProjectFileViewer({
  active,
  api,
  projectName,
  session,
  path,
  line,
  column,
  onSaved,
}: {
  active: boolean;
  api: LatitudePublicApi;
  projectName: string;
  session: SessionRecord;
  path: string;
  line: number | null;
  column: number | null;
  onSaved: () => void;
}) {
  const { styles } = useTheme();
  const load = useCallback(
    (signal: AbortSignal) => api.readFile(projectName, path, signal),
    [api, projectName, path],
  );
  const { data: file, error, refresh, setData } = useResource(load);

  if (error) {
    return (
      <View style={styles.screenContent}>
        <InlineNotice tone="error" text={error.message} />
        <AppButton label="Retry" onPress={() => void refresh()} />
      </View>
    );
  }
  if (!file) return <LoadingBlock label="Loading file" />;

  const binary = file.binary || file.content?.includes('\0');
  if (file.editable && typeof file.content === 'string' && !binary) {
    return (
      <SourcePreview
        api={api}
        projectName={projectName}
        path={path}
        content={file.content}
        gitBase={file.git_base_content}
        line={line}
        column={column}
        onSaved={(content) => {
          setData({ ...file, content });
          onSaved();
        }}
      />
    );
  }
  if (isVideoMediaType(file.media_type)) {
    return (
      <VideoPreview
        active={active}
        mediaUri={api.rawFileUrl(projectName, path)}
        title={path}
        token={session.token}
      />
    );
  }
  if (isImageMediaType(file.media_type)) {
    return (
      <ImagePreview
        uri={api.rawFileUrl(projectName, path)}
        title={path}
        token={session.token}
        cachePolicy="none"
      />
    );
  }
  return (
    <View style={styles.screenContent}>
      <EmptyState
        title={
          !binary && file.content == null && file.size > 5 * 1024 * 1024
            ? `${file.name} exceeds the server’s 5 MB text limit`
            : `No preview available for ${file.name}`
        }
      />
    </View>
  );
}
