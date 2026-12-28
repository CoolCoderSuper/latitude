import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  FolderOpen,
  GitBranch,
  Monitor,
  Search,
  Server,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react-native';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  PanResponder,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  EmptyState,
  AppButton,
  IconButton,
  InlineNotice,
  LoadingBlock,
  ScreenHeader,
} from '../components/ui';
import { useRefreshControl, useTheme } from '../theme';
import type { RefreshMode } from '../core/async/useResource';
import { useActivePolling } from '../core/lifecycle/useActivePolling';
import { sessionLabel } from '../core/session/sessionModel';
import { groupProjects } from '../features/projects/projectGroups';
import type {
  ProjectSummary,
  RootDesktopLink,
  RootTerminalLink,
  SessionRecord,
} from '../types';
import { prependDeviceHostname } from '../utils/headers';

export function HomeScreen({
  baseUrl,
  deviceHostname,
  error,
  loading,
  onManageServers,
  onOpenRootDesktop,
  onOpenProject,
  onOpenRootTerminal,
  onSetWorktreeArchived,
  onRefresh,
  onSwitchServer,
  projects,
  rootDesktop,
  rootTerminal,
  serverSessions,
}: {
  baseUrl: string;
  deviceHostname?: string;
  error: string | null;
  loading: boolean;
  onManageServers: () => void;
  onOpenRootDesktop: () => void;
  onOpenProject: (name: string) => void;
  onOpenRootTerminal: () => void;
  onSetWorktreeArchived: (
    name: string,
    archived: boolean,
  ) => void | Promise<void>;
  onRefresh: (mode?: RefreshMode) => Promise<void>;
  onSwitchServer: (baseUrl: string) => void | Promise<void>;
  projects: ProjectSummary[];
  rootDesktop: RootDesktopLink | null;
  rootTerminal: RootTerminalLink;
  serverSessions: SessionRecord[];
}) {
  const { colors, styles } = useTheme();
  const isFocused = useIsFocused();
  const refreshControl = useRefreshControl(onRefresh);
  const [showArchived, setShowArchived] = useState(false);
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  const { activeProjectGroups, archivedProjects } = useMemo(() => {
    const matches = filter
      ? projects.filter(({ name, worktree }) =>
          [name, worktree?.branch, worktree?.path].some((value) =>
            value?.toLowerCase().includes(filter),
          ),
        )
      : projects;
    const active = matches.filter((project) => !project.worktree?.archived);
    return {
      activeProjectGroups: groupProjects(active, projects),
      archivedProjects: matches.filter((project) => project.worktree?.archived),
    };
  }, [filter, projects]);

  useActivePolling({
    enabled: isFocused,
    onRefresh,
  });

  const switchAdjacentServer = useCallback(
    (direction: number) => {
      const currentIndex = serverSessions.findIndex(
        (serverSession) => serverSession.baseUrl === baseUrl,
      );
      const nextSession = serverSessions[currentIndex + direction];
      if (nextSession) {
        void onSwitchServer(nextSession.baseUrl);
      }
    },
    [baseUrl, onSwitchServer, serverSessions],
  );

  const serverSwipeResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) => {
          if (serverSessions.length < 2) {
            return false;
          }

          const absDx = Math.abs(gesture.dx);
          const absDy = Math.abs(gesture.dy);
          return absDx > 22 && absDx > absDy * 1.45;
        },
        onPanResponderRelease: (_event, gesture) => {
          const absDx = Math.abs(gesture.dx);
          const absDy = Math.abs(gesture.dy);
          const deliberateSwipe =
            (absDx > 76 || Math.abs(gesture.vx) > 0.5) && absDx > absDy * 1.25;

          if (!deliberateSwipe) {
            return;
          }

          switchAdjacentServer(gesture.dx < 0 ? 1 : -1);
        },
        onPanResponderTerminationRequest: () => true,
      }),
    [serverSessions.length, switchAdjacentServer],
  );

  return (
    <View style={styles.flex}>
      <ScreenHeader
        eyebrow={prependDeviceHostname(baseUrl, deviceHostname)}
        right={
          <>
            <IconButton
              accessibilityLabel="Manage servers"
              icon={<Server color={colors.text} size={20} />}
              onPress={onManageServers}
            />
          </>
        }
        title="Projects"
      />
      <ScrollView
        {...serverSwipeResponder.panHandlers}
        contentContainerStyle={styles.screenContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={refreshControl}
      >
        {serverSessions.length > 1 && (
          <ScrollView
            horizontal
            contentContainerStyle={styles.serverSwitcher}
            showsHorizontalScrollIndicator={false}
          >
            {serverSessions.map((serverSession) => {
              const active = serverSession.baseUrl === baseUrl;
              const label = sessionLabel(serverSession);
              return (
                <Pressable
                  accessibilityLabel={`Switch to ${label}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  disabled={active}
                  key={serverSession.baseUrl}
                  onPress={() => {
                    void onSwitchServer(serverSession.baseUrl);
                  }}
                  style={({ pressed }) => [
                    styles.serverPill,
                    active && styles.serverPillActive,
                    pressed && !active && styles.pressed,
                  ]}
                >
                  <Server
                    color={active ? colors.onAccent : colors.text}
                    size={16}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.serverPillText,
                      active && styles.serverPillTextActive,
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}
        <View style={styles.shortcutRow}>
          {rootDesktop && (
            <Pressable
              accessibilityRole="button"
              accessibilityHint={rootDesktop.description}
              onPress={onOpenRootDesktop}
              style={({ pressed }) => [
                styles.shortcut,
                pressed && styles.pressed,
              ]}
            >
              <Monitor color={colors.accent} size={19} />
              <Text style={styles.shortcutLabel}>{rootDesktop.label}</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityHint={rootTerminal.description}
            onPress={onOpenRootTerminal}
            style={({ pressed }) => [
              styles.shortcut,
              pressed && styles.pressed,
            ]}
          >
            <TerminalIcon color={colors.accent} size={19} />
            <Text style={styles.shortcutLabel}>{rootTerminal.label}</Text>
          </Pressable>
        </View>
        {(projects.length > 1 || query.length > 0) && (
          <View style={styles.projectSearch}>
            <Search color={colors.muted} size={18} />
            <TextInput
              accessibilityLabel="Filter projects and worktrees"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setQuery}
              placeholder="Filter projects and worktrees"
              placeholderTextColor={colors.muted}
              returnKeyType="search"
              style={styles.projectSearchInput}
              value={query}
            />
            {query.length > 0 && (
              <IconButton
                accessibilityLabel="Clear filter"
                icon={<X color={colors.text} size={17} />}
                onPress={() => setQuery('')}
                style={styles.clearFilter}
              />
            )}
          </View>
        )}
        {error && <InlineNotice tone="error" text={error} />}
        {loading && projects.length === 0 ? (
          <LoadingBlock label="Loading projects" />
        ) : projects.length === 0 ? (
          !error && <EmptyState title="No enabled projects" />
        ) : !activeProjectGroups.length && !archivedProjects.length ? (
          <EmptyState title="No matching projects or worktrees" />
        ) : (
          <View style={styles.list}>
            {activeProjectGroups.map((group) =>
              group.grouped ? (
                <View key={group.key} style={styles.worktreeGroup}>
                  <View style={styles.worktreeGroupHeader}>
                    <GitBranch color={colors.accent} size={18} />
                    <Text numberOfLines={1} style={styles.worktreeGroupTitle}>
                      {group.label}
                    </Text>
                    <Text style={styles.worktreeGroupCount}>
                      {group.projects.length} worktrees
                    </Text>
                  </View>
                  <View style={styles.worktreeGroupList}>
                    {group.projects.map((project) => (
                      <ProjectCard
                        key={project.name}
                        project={project}
                        onArchive={onSetWorktreeArchived}
                        onOpen={onOpenProject}
                      />
                    ))}
                  </View>
                </View>
              ) : (
                <ProjectCard
                  key={group.key}
                  project={group.projects[0]}
                  onArchive={onSetWorktreeArchived}
                  onOpen={onOpenProject}
                />
              ),
            )}
            {archivedProjects.length > 0 && (
              <AppButton
                compact
                icon={<Archive color={colors.text} size={16} />}
                label={`${showArchived ? 'Hide' : 'Show'} archived (${archivedProjects.length})`}
                onPress={() => setShowArchived((current) => !current)}
                variant="secondary"
              />
            )}
            {showArchived &&
              archivedProjects.map((project) => (
                <View key={project.name} style={styles.projectCard}>
                  <View style={styles.cardIcon}>
                    <Archive color={colors.muted} size={21} />
                  </View>
                  <View style={styles.cardBody}>
                    <Text style={styles.cardTitle}>
                      {project.worktree?.discovered
                        ? (project.worktree.branch ?? project.name)
                        : project.name}
                    </Text>
                    <Text numberOfLines={1} style={styles.cardMeta}>
                      {project.worktree?.path ?? project.summary}
                    </Text>
                  </View>
                  <IconButton
                    accessibilityLabel={`Restore ${project.worktree?.branch ?? project.name}`}
                    icon={<ArchiveRestore color={colors.accent} size={18} />}
                    onPress={() =>
                      void onSetWorktreeArchived(project.name, false)
                    }
                  />
                </View>
              ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function ProjectCard({
  onArchive,
  onOpen,
  project,
}: {
  onArchive: (name: string, archived: boolean) => void | Promise<void>;
  onOpen: (name: string) => void;
  project: ProjectSummary;
}) {
  const { colors, styles } = useTheme();
  const label = project.worktree?.discovered
    ? (project.worktree.branch ?? project.name)
    : project.name;

  return (
    <View style={styles.projectCard}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(project.name)}
        style={({ pressed }) => [styles.projectOpen, pressed && styles.pressed]}
      >
        <View style={styles.cardIcon}>
          <FolderOpen color={colors.accent} size={21} />
        </View>
        <View style={styles.cardBody}>
          <Text
            numberOfLines={2}
            ellipsizeMode="middle"
            style={styles.cardTitle}
          >
            {label}
          </Text>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={styles.cardMeta}
          >
            {project.worktree?.discovered
              ? project.worktree.path
              : project.summary}
          </Text>
          {(project.git_dirty ||
            project.git_ahead > 0 ||
            project.git_behind > 0) && (
            <View style={styles.gitDirtyBadge}>
              {project.git_dirty && (
                <>
                  {project.git_additions > 0 && (
                    <Text
                      accessibilityLabel={`${project.git_additions} additions`}
                      style={styles.gitAdditionsText}
                    >
                      +{project.git_additions}
                    </Text>
                  )}
                  {project.git_deletions > 0 && (
                    <Text
                      accessibilityLabel={`${project.git_deletions} deletions`}
                      style={styles.gitDeletionsText}
                    >
                      -{project.git_deletions}
                    </Text>
                  )}
                  {project.git_additions === 0 &&
                    project.git_deletions === 0 && (
                      <Text style={styles.gitAdditionsText}>changed</Text>
                    )}
                </>
              )}
              {project.git_behind > 0 && (
                <Text
                  accessibilityLabel={`${project.git_behind} to pull`}
                  style={styles.gitBehindText}
                >
                  ↓{project.git_behind}
                </Text>
              )}
              {project.git_ahead > 0 && (
                <Text
                  accessibilityLabel={`${project.git_ahead} to push`}
                  style={styles.gitAheadText}
                >
                  ↑{project.git_ahead}
                </Text>
              )}
            </View>
          )}
        </View>
        <ChevronRight color={colors.muted} size={20} />
      </Pressable>
      {project.worktree?.discovered && (
        <IconButton
          accessibilityLabel={`Archive ${label}`}
          icon={<Archive color={colors.muted} size={18} />}
          onPress={() => {
            Alert.alert(
              'Archive worktree?',
              `${label} will be hidden from the project list. Its files and Git branch will not be changed.`,
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Archive',
                  onPress: () => void onArchive(project.name, true),
                },
              ],
            );
          }}
        />
      )}
    </View>
  );
}
