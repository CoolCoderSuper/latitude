import { forwardRef, useMemo, useState, type ReactNode } from 'react';
import {
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextLayoutEvent,
  type TextInputInstance,
} from 'react-native';

import { useTheme, type AppStyles } from '../../theme';
import type { DiffLine } from '../../types';
import { tokenStyle } from '../git/diffSyntax';
import type { LineChange } from './lineChanges';
import { LineNumber } from './LineNumber';

const LINE_HEIGHT = 24;
const PAGE_SIZE = 50;

type Row = { number: number; top: number; height: number };

function logicalRows(lines: TextLayoutEvent['nativeEvent']['lines']) {
  const rows: Row[] = [];
  let top = 0;
  for (const line of lines) {
    if (line.text.endsWith('\n') || line === lines[lines.length - 1]) {
      const bottom = line.y + line.height;
      rows.push({ number: rows.length + 1, top, height: bottom - top });
      top = bottom;
    }
  }
  return rows;
}

// Find the first logical line that intersects a vertical offset, even when
// preceding lines span multiple visual rows.
function rowAt(rows: Row[], offset: number) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].top + rows[mid].height <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Keep the editable string entirely local. The server only supplies colors,
// and an older response may still match some lines while the user is typing.
function styledSource(
  lines: string[],
  highlights: DiffLine[] | null,
  styles: AppStyles,
  start: number,
  end: number,
) {
  const parts: ReactNode[] = [];
  let plain = lines.slice(0, start).join('\n');
  for (let i = start; i < end; i++) {
    if (i) plain += '\n';
    const tokens = highlights?.[i]?.tokens;
    if (
      !tokens ||
      tokens.length > 160 ||
      tokens.map((t) => t.text).join('') !== lines[i]
    ) {
      plain += lines[i];
      continue;
    }
    for (const token of tokens) {
      const style = tokenStyle(token.kind, styles);
      if (!style || !token.text) {
        plain += token.text;
        continue;
      }
      if (plain) parts.push(plain);
      plain = '';
      parts.push(
        <Text key={parts.length} style={{ color: style.color }}>
          {token.text}
        </Text>,
      );
    }
  }
  if (end < lines.length) plain += '\n' + lines.slice(end).join('\n');
  if (plain) parts.push(plain);
  return parts;
}

export const CodeInput = forwardRef<
  TextInputInstance,
  {
    path: string;
    firstLine?: number;
    draft: string;
    editable: boolean;
    onChangeText: (draft: string) => void;
    highlights: DiffLine[] | null;
    changes: Map<number, LineChange>;
  }
>(function CodeInput(
  { path, firstLine = 1, draft, editable, onChangeText, highlights, changes },
  ref,
) {
  const { colors, mode, styles } = useTheme();
  const [rows, setRows] = useState<Row[]>([]);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(0);
  const lines = useMemo(() => draft.split('\n'), [draft]);
  const first = rowAt(rows, scroll);
  const last = rowAt(rows, scroll + height);
  // Keep one continuous TextInput for native selection, clipboard and undo.
  // Only mount styled spans near the viewport, in pages to avoid rebuilding
  // the spans on every scroll event.
  const start = Math.max(0, (Math.floor(first / PAGE_SIZE) - 1) * PAGE_SIZE);
  const end = Math.min(
    lines.length,
    (Math.floor(last / PAGE_SIZE) + 2) * PAGE_SIZE,
  );
  const source = useMemo(
    () => styledSource(lines, highlights, styles, start, end),
    [lines, highlights, styles, start, end],
  );
  const width = Math.max(
    42,
    20 + String(firstLine + lines.length - 1).length * 9,
  );

  return (
    <View
      style={[sheet.editor, { backgroundColor: colors.codeBg }]}
      onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
    >
      <View
        pointerEvents="none"
        style={[sheet.gutter, { width, borderColor: colors.codeBorder }]}
      >
        {rows.slice(first, last + 1).map((row) => (
          <View
            key={row.number}
            style={[sheet.row, { top: row.top - scroll, height: row.height }]}
          >
            <LineNumber
              number={firstLine + row.number - 1}
              change={changes.get(firstLine + row.number - 1)}
              height={LINE_HEIGHT}
            />
          </View>
        ))}
      </View>
      <View style={styles.flex}>
        {/* Measure the same wrapping as the input, including a final empty line. */}
        <Text
          aria-hidden
          pointerEvents="none"
          style={[sheet.code, sheet.measure]}
          textBreakStrategy="simple"
          onTextLayout={({ nativeEvent }) =>
            setRows(logicalRows(nativeEvent.lines))
          }
        >
          {draft.endsWith('\n') || !draft ? draft + ' ' : draft}
        </Text>
        <TextInput
          ref={ref}
          accessibilityLabel={`Edit ${path}`}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          smartInsertDelete={false}
          keyboardAppearance={mode}
          multiline
          textAlignVertical="top"
          textBreakStrategy="simple"
          editable={editable}
          onChangeText={onChangeText}
          onScroll={({ nativeEvent }) => setScroll(nativeEvent.contentOffset.y)}
          style={[sheet.code, styles.flex, { color: colors.codeText }]}
        >
          <Text>{source}</Text>
        </TextInput>
      </View>
    </View>
  );
});

const sheet = StyleSheet.create({
  editor: {
    flex: 1,
    flexDirection: 'row',
    paddingVertical: 10,
    paddingRight: 8,
    gap: 8,
    overflow: 'hidden',
  },
  gutter: { overflow: 'hidden', borderRightWidth: 1 },
  row: { position: 'absolute', left: 0, right: 0 },
  code: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 16,
    lineHeight: LINE_HEIGHT,
    includeFontPadding: false,
    padding: 0,
  },
  measure: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0 },
});
