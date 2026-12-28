import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Trash2,
  Upload,
} from 'lucide-react-native';
import { memo, useCallback, useMemo } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import { useTheme } from '../../theme';
import type { DiffLine, GitFileChange, GitFileDiff } from '../../types';
import { statusLabel, visibleDiffsForSection } from './gitDiffUtils';
import { diffLineStyle, fallbackDiffLines, tokenStyle } from './diffSyntax';

const SELECTABLE_DIFF_LINE_LIMIT = 80;
const SELECTABLE_DIFF_TOKEN_LIMIT = 800;
const PLAIN_TEXT_TOKEN_LIMIT = 160;

export function DiffSection({
  changes,
  empty,
  expanded,
  onAction,
  onCodeInteractionChange,
  onDiscard,
  onSelectionToggle,
  onToggle,
  pendingActionKeys,
  selectedPaths,
  section,
  title,
}: {
  changes: GitFileChange[];
  empty: string;
  expanded: Set<string>;
  onAction: (change: GitFileChange) => void;
  onCodeInteractionChange: (active: boolean) => void;
  onDiscard?: (change: GitFileChange) => void;
  onSelectionToggle?: (path: string) => void;
  onToggle: (path: string) => void;
  pendingActionKeys: ReadonlySet<string>;
  selectedPaths?: ReadonlySet<string>;
  section: 'unstaged' | 'staged';
  title: string;
}) {
  const { colors, styles } = useTheme();

  return (
    <View style={styles.diffSection}>
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>{title}</Text>
        <Text style={styles.sectionCount}>
          {changes.length} {changes.length === 1 ? 'file' : 'files'}
        </Text>
      </View>
      {changes.length === 0 ? (
        <View style={styles.emptyPanel}>
          <Text style={styles.emptyText}>{empty}</Text>
        </View>
      ) : (
        changes.map((change) => {
          const isOpen = expanded.has(`${section}:${change.path}`);
          const visibleDiffs = isOpen
            ? visibleDiffsForSection(change, section)
            : [];
          const slash = change.path.lastIndexOf('/');
          const filename = change.path.slice(slash + 1);
          const directory = change.path.slice(0, slash + 1);
          const actionLabel = section === 'unstaged' ? 'Stage' : 'Unstage';
          const actionName =
            section === 'unstaged' ? 'stage_file' : 'unstage_file';
          const actionPending = pendingActionKeys.has(
            `${actionName}:${change.path}`,
          );
          const discardPending = pendingActionKeys.has(
            `discard_file:${change.path}`,
          );
          const selected = selectedPaths?.has(change.path) ?? false;
          const selectionPending = pendingActionKeys.has(
            section === 'unstaged' ? 'stage_selected' : 'unstage_selected',
          );
          return (
            <View key={`${section}:${change.path}`} style={styles.fileCard}>
              <View style={styles.fileSummary}>
                {onSelectionToggle && (
                  <Pressable
                    accessibilityLabel={`Select ${change.path} for ${section === 'unstaged' ? 'staging' : 'unstaging'}`}
                    accessibilityRole="checkbox"
                    accessibilityState={{
                      checked: selected,
                      disabled: selectionPending,
                    }}
                    disabled={selectionPending}
                    hitSlop={6}
                    onPress={() => onSelectionToggle(change.path)}
                    style={({ pressed }) => [
                      styles.fileSelect,
                      selected && styles.fileSelectSelected,
                      selectionPending && styles.fileRowActionDisabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    {selected && <Check color={colors.onAccent} size={15} />}
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: isOpen }}
                  accessibilityLabel={`${change.path}, ${statusLabel(change)}`}
                  onPress={() => onToggle(`${section}:${change.path}`)}
                  style={({ pressed }) => [
                    styles.fileSummaryMain,
                    pressed && styles.pressed,
                  ]}
                >
                  {isOpen ? (
                    <ChevronDown color={colors.muted} size={16} />
                  ) : (
                    <ChevronRight color={colors.muted} size={16} />
                  )}
                  <View style={styles.cardBody}>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="middle"
                      style={styles.filePath}
                    >
                      {filename}
                    </Text>
                    {directory !== '' && (
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="head"
                        style={styles.gitHistoryMeta}
                      >
                        {directory}
                      </Text>
                    )}
                    {change.original_path && (
                      <Text numberOfLines={1} style={styles.cardMeta}>
                        from {change.original_path}
                      </Text>
                    )}
                  </View>
                  <Text style={styles.statusBadge}>{statusLabel(change)}</Text>
                </Pressable>
                <View style={styles.fileRowActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${actionLabel} ${change.path}`}
                    disabled={actionPending}
                    onPress={() => onAction(change)}
                    style={({ pressed }) => [
                      styles.fileRowAction,
                      actionPending && styles.fileRowActionDisabled,
                      pressed && !actionPending && styles.pressed,
                    ]}
                  >
                    {section === 'unstaged' ? (
                      <Upload color={colors.onAccent} size={18} />
                    ) : (
                      <Download color={colors.onAccent} size={18} />
                    )}
                  </Pressable>
                  {section === 'unstaged' && onDiscard && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Discard ${change.path}`}
                      disabled={discardPending}
                      onPress={() => onDiscard(change)}
                      style={({ pressed }) => [
                        styles.fileRowAction,
                        styles.fileRowDangerAction,
                        discardPending && styles.fileRowActionDisabled,
                        pressed && !discardPending && styles.pressed,
                      ]}
                    >
                      <Trash2 color={colors.danger} size={18} />
                    </Pressable>
                  )}
                </View>
              </View>
              {isOpen && (
                <View style={styles.fileDetail}>
                  {visibleDiffs.length === 0 ? (
                    <Text style={styles.fileDetailEmptyText}>
                      No inline diff for this file.
                    </Text>
                  ) : (
                    visibleDiffs.map((fileDiff) => (
                      <DiffBlock
                        key={`${fileDiff.label}:${fileDiff.path}:${fileDiff.command}`}
                        diff={fileDiff}
                        onInteractionChange={onCodeInteractionChange}
                      />
                    ))
                  )}
                </View>
              )}
            </View>
          );
        })
      )}
    </View>
  );
}

type DiffRow = {
  line: DiffLine;
  text: string;
  key: string;
};

export const DiffBlock = memo(function DiffBlock({
  diff,
  onInteractionChange,
}: {
  diff: GitFileDiff;
  onInteractionChange: (active: boolean) => void;
}) {
  const { styles } = useTheme();
  const lines = useMemo(
    () => diff.lines ?? fallbackDiffLines(diff.content),
    [diff.content, diff.lines],
  );
  const { width: windowWidth } = useWindowDimensions();
  const endInteraction = useCallback(() => {
    onInteractionChange(false);
  }, [onInteractionChange]);
  const rows = useMemo<DiffRow[]>(
    () =>
      lines.map((line, lineIndex) => {
        const text = line.tokens.map((token) => token.text).join('') || ' ';
        return {
          key: String(lineIndex),
          line,
          text,
        };
      }),
    [lines],
  );
  const tokenCount = useMemo(
    () => lines.reduce((count, line) => count + line.tokens.length, 0),
    [lines],
  );
  const useSelectableBlock =
    rows.length <= SELECTABLE_DIFF_LINE_LIMIT &&
    tokenCount <= SELECTABLE_DIFF_TOKEN_LIMIT;
  const estimatedContentWidth = useMemo(
    () =>
      Math.max(
        windowWidth,
        rows.reduce(
          (width, row) =>
            Math.max(width, Math.min(row.text.length, 2200) * 7.2 + 24),
          0,
        ),
      ),
    [rows, windowWidth],
  );
  const listHeight = Math.max(38, Math.min(520, rows.length * 19 + 16));
  const renderLine = useCallback(
    ({ item }: { item: DiffRow }) => <DiffLineRow row={item} />,
    [],
  );

  return (
    <View style={styles.diffBlock}>
      <ScrollView
        horizontal
        contentContainerStyle={styles.diffScrollerContent}
        nestedScrollEnabled
        onMomentumScrollEnd={endInteraction}
        onScrollBeginDrag={() => onInteractionChange(true)}
        onScrollEndDrag={endInteraction}
        onTouchCancel={endInteraction}
        onTouchEnd={endInteraction}
        onTouchStart={() => onInteractionChange(true)}
        showsHorizontalScrollIndicator
        style={styles.diffScroller}
      >
        {useSelectableBlock ? (
          <SelectableDiffBlock rows={rows} />
        ) : (
          <FlatList
            data={rows}
            getItemLayout={(_data, index) => ({
              index,
              length: 19,
              offset: 19 * index,
            })}
            initialNumToRender={14}
            keyExtractor={(item) => item.key}
            maxToRenderPerBatch={18}
            nestedScrollEnabled
            onMomentumScrollEnd={endInteraction}
            onScrollBeginDrag={() => onInteractionChange(true)}
            onScrollEndDrag={endInteraction}
            removeClippedSubviews
            renderItem={renderLine}
            scrollEventThrottle={32}
            showsVerticalScrollIndicator={rows.length * 19 + 16 > listHeight}
            style={[
              styles.diffList,
              { height: listHeight, width: estimatedContentWidth },
            ]}
            updateCellsBatchingPeriod={16}
            windowSize={5}
          />
        )}
      </ScrollView>
    </View>
  );
});

function SelectableDiffBlock({ rows }: { rows: DiffRow[] }) {
  const { styles } = useTheme();

  return (
    <Text selectable style={styles.diffText}>
      {rows.map((row, lineIndex) => (
        <Text key={row.key} style={diffLineStyle(row.line.kind, styles)}>
          {row.line.tokens.map((token, tokenIndex) => (
            <Text
              key={`${lineIndex}:${tokenIndex}:${token.text}`}
              style={tokenStyle(token.kind, styles)}
            >
              {token.text}
            </Text>
          ))}
          {lineIndex < rows.length - 1 ? '\n' : ''}
        </Text>
      ))}
    </Text>
  );
}

const DiffLineRow = memo(function DiffLineRow({ row }: { row: DiffRow }) {
  const { styles } = useTheme();
  const renderPlainText = row.line.tokens.length > PLAIN_TEXT_TOKEN_LIMIT;

  return (
    <Text
      numberOfLines={1}
      selectable
      style={[styles.diffLineText, diffLineStyle(row.line.kind, styles)]}
    >
      {renderPlainText
        ? row.text
        : row.line.tokens.map((token, tokenIndex) => (
            <Text
              key={`${tokenIndex}:${token.text}`}
              style={tokenStyle(token.kind, styles)}
            >
              {token.text}
            </Text>
          ))}
    </Text>
  );
});
