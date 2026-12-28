import { StyleSheet, Text, View } from 'react-native';

import { useTheme } from '../../theme';
import type { LineChange } from './lineChanges';

export function LineNumber({
  number,
  change,
  selected,
  height,
}: {
  number: number;
  change?: LineChange;
  selected?: boolean;
  height: number;
}) {
  const { colors } = useTheme();
  return (
    <View style={sheet.line}>
      <Text
        style={[
          sheet.number,
          {
            lineHeight: height,
            color: selected ? colors.codeHunkText : colors.codeMuted,
          },
        ]}
      >
        {number}
      </Text>
      {change?.kind && (
        <View
          accessibilityLabel={`Line ${number} ${change.kind}`}
          style={[
            sheet.mark,
            {
              backgroundColor:
                change.kind === 'added' ? colors.success : colors.tokenType,
            },
          ]}
        />
      )}
      {change?.deletion && (
        <View
          accessibilityLabel={`Deleted lines ${change.deletion} line ${number}`}
          style={[
            sheet.deletion,
            { backgroundColor: colors.danger },
            change.deletion === 'after' ? { bottom: 0 } : { top: 0 },
          ]}
        />
      )}
    </View>
  );
}

const sheet = StyleSheet.create({
  line: { flexGrow: 1, paddingRight: 9 },
  number: { fontSize: 12, textAlign: 'right', fontVariant: ['tabular-nums'] },
  mark: { position: 'absolute', top: 0, bottom: 0, right: 0, width: 3 },
  deletion: { position: 'absolute', right: 0, height: 3, width: 8 },
});
