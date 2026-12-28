import { X } from 'lucide-react-native';
import { useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  type TextInputInstance,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { LatitudePublicApi } from '../../api';
import { AppButton, IconButton, InlineNotice } from '../../components/ui';
import { useTheme } from '../../theme';
import type { DiffLine } from '../../types';
import { errorMessage } from '../../utils/errors';
import { CodeInput } from './CodeInput';
import type { LineChange } from './lineChanges';
import { useEditorDecorations } from './useEditorDecorations';

export const EDITOR_BUFFER_SIZE = 256 * 1024;

// Native inputs send their entire value on every edit. For large files, edit
// complete lines around the requested location and preserve the rest verbatim.
export function editorSection(text: string, line: number) {
  let start = 0;
  let end = text.length;
  let firstLine = 1;
  if (text.length > EDITOR_BUFFER_SIZE) {
    const anchor = editorOffset(text, line, 1);
    const radius = EDITOR_BUFFER_SIZE / 2;
    start = anchor > radius ? text.indexOf('\n', anchor - radius) + 1 : 0;
    const next = text.indexOf('\n', anchor + radius);
    if (next !== -1) end = next;
    firstLine = line - text.slice(start, anchor).split('\n').length + 1;
  }
  return {
    before: text.slice(0, start),
    text: text.slice(start, end),
    after: text.slice(end),
    firstLine,
  };
}

export function editorOffset(text: string, line: number, column: number) {
  let start = 0;
  for (let current = 1; current < line; current++) {
    const newline = text.indexOf('\n', start);
    if (newline === -1) break;
    start = newline + 1;
  }
  // Search columns count Unicode characters. TextInput offsets count UTF-16 units.
  let offset = start;
  for (
    let i = 1;
    i < column && offset < text.length && text[offset] !== '\n';
    i++
  ) {
    offset += text.codePointAt(offset)! > 0xffff ? 2 : 1;
  }
  return offset;
}

export function FileEditor({
  api,
  projectName,
  path,
  content,
  gitBase,
  initialChanges,
  initialHighlights,
  line,
  column,
  onClose,
  onSaved,
}: {
  api: LatitudePublicApi;
  projectName: string;
  path: string;
  content: string;
  gitBase: string | null;
  initialChanges: Map<number, LineChange>;
  initialHighlights: DiffLine[] | null;
  line: number;
  column: number;
  onClose: () => void;
  onSaved: (content: string) => void;
}) {
  const { colors, styles } = useTheme();
  const input = useRef<TextInputInstance>(null);
  const crlf = useMemo(
    () => content.includes('\r\n') && !/(^|[^\r])\n/.test(content),
    [content],
  );
  const section = useMemo(
    () => editorSection(crlf ? content.replace(/\r\n/g, '\n') : content, line),
    [content, crlf, line],
  );
  const { text: original, before, after, firstLine } = section;
  const [draft, setDraft] = useState(original);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = draft !== original;
  const { changes, highlights } = useEditorDecorations({
    api,
    projectName,
    path,
    original,
    draft,
    before,
    after,
    gitBase,
    initialChanges,
    initialHighlights,
  });

  function close() {
    if (saving) return;
    if (!dirty) return onClose();
    Alert.alert('Discard changes?', path, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  }

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    setError(null);
    const updated = before + draft + after;
    const next = crlf ? updated.replace(/\r?\n/g, '\r\n') : updated;
    try {
      const current = await api.readFile(projectName, path);
      if (current.content !== next) {
        if (!current.editable || current.content !== content) {
          setError(
            'This file changed on the server. Copy your edits before closing, then reopen the file to review the changes.',
          );
          return;
        }
        await api.saveFile(projectName, path, next);
      }
      onSaved(next);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      animationType="slide"
      onRequestClose={close}
      onShow={() => {
        const offset = editorOffset(original, line - firstLine + 1, column);
        input.current?.focus();
        input.current?.setSelection(offset, offset);
      }}
    >
      <SafeAreaView style={[styles.flex, { backgroundColor: colors.surface }]}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={[sheet.toolbar, { borderColor: colors.border }]}>
            <IconButton
              accessibilityLabel="Close editor"
              icon={<X size={20} color={colors.text} />}
              disabled={saving}
              onPress={close}
            />
            <View style={styles.flex}>
              <Text
                numberOfLines={1}
                ellipsizeMode="head"
                style={[sheet.path, { color: colors.text }]}
              >
                {path}
              </Text>
              <Text style={[sheet.detail, { color: colors.softText }]}>
                {dirty ? 'Unsaved changes' : 'Editing'}
                {(before || after) && ` · Section from line ${firstLine}`}
              </Text>
            </View>
            <AppButton
              compact
              disabled={!dirty || saving}
              label={saving ? 'Saving…' : 'Save'}
              onPress={() => void save()}
            />
          </View>
          {error && <InlineNotice tone="error" text={error} />}
          <CodeInput
            ref={input}
            path={path}
            firstLine={firstLine}
            editable={!saving}
            draft={draft}
            highlights={highlights}
            changes={changes}
            onChangeText={setDraft}
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const sheet = StyleSheet.create({
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderBottomWidth: 1,
  },
  path: { fontSize: 15, fontWeight: '700' },
  detail: { fontSize: 12, marginTop: 3 },
});
