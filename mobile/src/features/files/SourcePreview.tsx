import { Pencil } from 'lucide-react-native';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ListViewToken,
} from 'react-native';

import type { LatitudePublicApi } from '../../api';
import { AppButton } from '../../components/ui';
import { useResource } from '../../core/async/useResource';
import { useTheme } from '../../theme';
import { tokenStyle } from '../git/diffSyntax';
import { EDITOR_BUFFER_SIZE, FileEditor } from './FileEditor';
import { lineChanges } from './lineChanges';
import { LineNumber } from './LineNumber';

export function SourcePreview({
  api,
  projectName,
  path,
  content,
  gitBase,
  line,
  column,
  onSaved,
}: {
  api: LatitudePublicApi;
  projectName: string;
  path: string;
  content: string;
  gitBase: string | null;
  line: number | null;
  column: number | null;
  onSaved: (content: string) => void;
}) {
  const { colors, styles } = useTheme();
  const [editingLine, setEditingLine] = useState<number | null>(null);
  const list = useRef<FlatList<string>>(null);
  const lines = useMemo(() => content.split(/\r?\n/), [content]);
  const changes = useMemo(
    () => lineChanges(gitBase, content),
    [gitBase, content],
  );
  const target = line ? Math.max(1, Math.min(line, lines.length)) : null;
  const initialIndex = (target ?? 1) - 1;
  const pendingJump = useRef(initialIndex > 0);
  const trackJump = useCallback(
    ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
      if (viewableItems.some(({ index }) => index === initialIndex)) {
        pendingJump.current = false;
      }
    },
    [initialIndex],
  );
  const load = useCallback(
    (signal: AbortSignal) =>
      content.length > EDITOR_BUFFER_SIZE
        ? Promise.resolve(null)
        : api.highlightFile(projectName, path, lines.join('\n'), signal),
    [api, projectName, path, lines, content.length],
  );
  // Text remains readable and editable while syntax colors load or if they fail.
  const { data: highlights } = useResource(load);
  const gutterWidth = Math.max(42, 20 + String(lines.length).length * 9);

  return (
    <View style={[styles.flex, { backgroundColor: colors.codeBg }]}>
      <View
        style={[
          sheet.toolbar,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={styles.flex}>
          <Text
            numberOfLines={1}
            ellipsizeMode="head"
            style={[sheet.path, { color: colors.text }]}
          >
            {path}
          </Text>
          <Text style={[sheet.detail, { color: colors.softText }]}>
            {target
              ? `Line ${target}, column ${column ?? 1}`
              : `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`}
            {content.length > EDITOR_BUFFER_SIZE &&
              ' · Tap a line number to edit that section'}
          </Text>
        </View>
        <AppButton
          compact
          label="Edit"
          icon={<Pencil size={16} color={colors.onAccent} />}
          onPress={() => setEditingLine(target ?? 1)}
        />
      </View>
      <FlatList
        ref={list}
        data={lines}
        initialNumToRender={30}
        initialScrollIndex={initialIndex}
        onViewableItemsChanged={trackJump}
        onScrollBeginDrag={() => {
          pendingJump.current = false;
        }}
        onContentSizeChange={() => {
          // Wrapped lines have variable heights. Android can attempt the initial
          // scroll before it has measured the space above the search result.
          if (!pendingJump.current) return;
          requestAnimationFrame(() => {
            if (pendingJump.current) {
              list.current?.scrollToIndex({
                index: initialIndex,
                animated: false,
                viewOffset: 66,
              });
            }
          });
        }}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          list.current?.scrollToOffset({
            offset: index * (averageItemLength || 22),
            animated: false,
          });
        }}
        contentContainerStyle={sheet.list}
        keyExtractor={(_, index) => String(index)}
        windowSize={5}
        renderItem={({ item, index }) => {
          const tokens = highlights?.[index]?.tokens;
          const selected = index + 1 === target;
          return (
            <View
              style={[
                sheet.row,
                selected && { backgroundColor: colors.codeHunkBg },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Edit line ${index + 1}`}
                onPress={() => setEditingLine(index + 1)}
                style={[
                  sheet.gutter,
                  { width: gutterWidth, borderColor: colors.codeBorder },
                ]}
              >
                <LineNumber
                  number={index + 1}
                  change={changes.get(index + 1)}
                  selected={selected}
                  height={22}
                />
              </Pressable>
              <Text selectable style={[sheet.text, { color: colors.codeText }]}>
                {tokens &&
                tokens.length <= 160 &&
                tokens.map((token) => token.text).join('') === item
                  ? tokens.map((token, i) => (
                      <Text key={i} style={tokenStyle(token.kind, styles)}>
                        {token.text}
                      </Text>
                    ))
                  : item}
              </Text>
            </View>
          );
        }}
      />
      {editingLine !== null && (
        <FileEditor
          api={api}
          projectName={projectName}
          path={path}
          content={content}
          gitBase={gitBase}
          initialChanges={changes}
          initialHighlights={highlights}
          line={editingLine}
          column={editingLine === target ? (column ?? 1) : 1}
          onClose={() => setEditingLine(null)}
          onSaved={(saved) => {
            setEditingLine(null);
            onSaved(saved);
          }}
        />
      )}
    </View>
  );
}

const sheet = StyleSheet.create({
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 8,
    paddingLeft: 14,
    borderBottomWidth: 1,
  },
  path: { fontSize: 14, fontWeight: '700' },
  detail: { fontSize: 12, marginTop: 3 },
  list: { paddingTop: 8, paddingBottom: 24 },
  row: { flexDirection: 'row', minHeight: 22 },
  gutter: { borderRightWidth: 1 },
  text: {
    flex: 1,
    paddingHorizontal: 10,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 14,
    lineHeight: 22,
  },
});
