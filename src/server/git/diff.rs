use std::path::Path;

use futures_util::{StreamExt, stream};
use tokio::{
    fs,
    io::{AsyncReadExt, BufReader},
};

use crate::server::constants::INLINE_FILE_DIFF_LIMIT;

use super::{
    command::{git_command_label, git_worktree_root, parse_nul_separated_paths, run_git_command},
    types::{
        GitCommit, GitCommitReport, GitDiffReport, GitFileChange, GitFileDiff, GitHistoryReport,
        GitSection, GitStatusSummary,
    },
};

pub(in crate::server) async fn collect_project_diff(project_dir: &Path) -> GitDiffReport {
    collect_repository_diff(project_dir, false).await
}

pub(in crate::server) async fn collect_repository_view_diff(project_dir: &Path) -> GitDiffReport {
    collect_repository_diff(project_dir, true).await
}

async fn collect_repository_diff(project_dir: &Path, separate_submodules: bool) -> GitDiffReport {
    let repo_dir = match git_worktree_root(project_dir).await {
        Ok(path) => path,
        Err(_) => fs::canonicalize(project_dir)
            .await
            .unwrap_or_else(|_| project_dir.to_path_buf()),
    };
    let (status, changes) = tokio::join!(
        collect_repository_status(&repo_dir, separate_submodules.then_some("dirty"), true),
        collect_git_file_changes(&repo_dir, separate_submodules),
    );
    let (mut file_changes, error) = match changes {
        Ok(changes) => (changes, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    if !file_changes.is_empty()
        && (!separate_submodules || file_changes.len() <= INLINE_FILE_DIFF_LIMIT)
    {
        let mut unstaged_args = vec!["diff", "--no-ext-diff", "--color=never"];
        let mut staged_args = vec!["diff", "--cached", "--no-ext-diff", "--color=never"];
        if separate_submodules {
            unstaged_args.push("--ignore-submodules=dirty");
            staged_args.push("--ignore-submodules=dirty");
        }
        let untracked = file_changes
            .iter()
            .filter(|change| change.index_status == '?')
            .map(|change| change.path.clone())
            .collect();
        let (unstaged_diff, staged_diff, untracked_diff) = tokio::join!(
            collect_git_text(&repo_dir, &unstaged_args, &[0]),
            collect_git_text(&repo_dir, &staged_args, &[0]),
            collect_untracked_diff(&repo_dir, untracked),
        );
        for (label, section) in [
            ("Unstaged", unstaged_diff),
            ("Staged", staged_diff),
            ("Untracked", untracked_diff),
        ] {
            attach_file_diffs(&mut file_changes, label, &section, section_output(&section));
        }
    }

    GitDiffReport {
        repositories: Vec::new(),
        selected_repository: String::new(),
        repo_dir,
        status: status.unwrap_or_default(),
        error,
        file_changes,
    }
}

pub(in crate::server) async fn collect_project_file_diff(
    project_dir: &Path,
    path: &str,
    original_path: Option<&str>,
) -> Result<Vec<GitFileChange>, String> {
    let repo_dir = git_worktree_root(project_dir).await?;
    let path_args = ["--", path].into_iter().chain(original_path);
    let mut status_args = vec![
        "--no-optional-locks",
        "--literal-pathspecs",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--ignore-submodules=dirty",
    ];
    status_args.extend(path_args.clone());
    let output = run_git_command(&repo_dir, &status_args, &[0]).await?;
    let mut file_changes = parse_porcelain_status(&output.stdout);

    if file_changes.is_empty() {
        return Ok(file_changes);
    }

    let mut unstaged_args = vec![
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--ignore-submodules=dirty",
        "--color=never",
    ];
    let mut staged_args = unstaged_args.clone();
    staged_args.push("--cached");
    unstaged_args.extend(path_args.clone());
    staged_args.extend(path_args);
    let (unstaged_diff, staged_diff) = tokio::join!(
        collect_git_text(&repo_dir, &unstaged_args, &[0]),
        collect_git_text(&repo_dir, &staged_args, &[0]),
    );
    attach_file_diffs(
        &mut file_changes,
        "Unstaged",
        &unstaged_diff,
        section_output(&unstaged_diff),
    );
    attach_file_diffs(
        &mut file_changes,
        "Staged",
        &staged_diff,
        section_output(&staged_diff),
    );

    if file_changes.iter().any(|change| change.index_status == '?') {
        let untracked_diff = collect_untracked_file_diff(&repo_dir, path).await;
        attach_file_diffs(
            &mut file_changes,
            "Untracked",
            &untracked_diff,
            section_output(&untracked_diff),
        );
    }

    Ok(file_changes)
}

/// Returns the version of a text file at HEAD. New, untracked files use an
/// empty baseline, while files outside a Git worktree do not get a baseline.
pub(crate) async fn file_baseline(project_dir: &Path, file: &Path) -> Option<String> {
    let repo_dir = git_worktree_root(project_dir).await.ok()?;
    let repo_dir = fs::canonicalize(repo_dir).await.ok()?;
    let canonical_file = fs::canonicalize(file).await.ok()?;
    let relative = canonical_file.strip_prefix(&repo_dir).ok()?;
    let relative = relative.to_string_lossy().replace('\\', "/");

    let tracked = run_git_command(
        &repo_dir,
        &["ls-files", "--error-unmatch", "--", relative.as_str()],
        &[0],
    )
    .await
    .is_ok();

    if tracked {
        let object = format!("HEAD:{relative}");
        return match run_git_command(&repo_dir, &["show", object.as_str()], &[0]).await {
            Ok(output) => String::from_utf8(output.stdout).ok(),
            // A file added to the index has no HEAD object yet.
            Err(_) => Some(String::new()),
        };
    }

    let untracked = run_git_command(
        &repo_dir,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "--",
            relative.as_str(),
        ],
        &[0],
    )
    .await
    .ok()
    .is_some_and(|output| !output.stdout.is_empty());

    untracked.then(String::new)
}

pub(in crate::server) async fn collect_project_git_status(
    project_dir: &Path,
) -> Option<GitStatusSummary> {
    collect_repository_status(project_dir, None, false).await
}

pub(super) async fn collect_repository_view_status(project_dir: &Path) -> GitStatusSummary {
    collect_repository_status(project_dir, Some("dirty"), false)
        .await
        .unwrap_or_default()
}

async fn collect_repository_status(
    project_dir: &Path,
    ignore_submodules: Option<&str>,
    all_untracked: bool,
) -> Option<GitStatusSummary> {
    // Catalog project directories are normalized to worktree roots during discovery, so status
    // refreshes can run there directly without a separate `git rev-parse` process per project.
    let repo_dir = project_dir;
    let mut summary = GitStatusSummary::default();
    let submodules_arg = ignore_submodules.map(|value| format!("--ignore-submodules={value}"));

    let mut status_args = vec![
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        if all_untracked {
            "--untracked-files=all"
        } else {
            "--untracked-files=normal"
        },
    ];
    let mut diff_args = vec!["diff", "HEAD", "--numstat", "--no-renames"];
    if let Some(arg) = submodules_arg.as_deref() {
        status_args.push(arg);
        diff_args.push(arg);
    }
    let output = run_git_command(repo_dir, &status_args, &[0]).await.ok()?;
    let (untracked, tracked_changes) = apply_porcelain_v2_status(&mut summary, &output.stdout);
    let count_untracked = stream::iter(untracked)
        .map(|path| async move { untracked_text_line_count(&repo_dir.join(path)).await })
        .buffered(16)
        .fold(0usize, |total, lines| async move { total + lines });
    let (tracked_counts, untracked_lines) = tokio::join!(
        async {
            if tracked_changes {
                Some(run_git_command(repo_dir, &diff_args, &[0]).await)
            } else {
                None
            }
        },
        count_untracked,
    );
    summary.additions += untracked_lines;

    match tracked_counts {
        Some(Ok(output)) => add_numstat(&mut summary, &String::from_utf8_lossy(&output.stdout)),
        Some(Err(_)) => {
            let mut cached_args = vec!["diff", "--cached", "--numstat", "--no-renames"];
            let mut unstaged_args = vec!["diff", "--numstat", "--no-renames"];
            if let Some(arg) = submodules_arg.as_deref() {
                cached_args.push(arg);
                unstaged_args.push(arg);
            }
            unstaged_args.push("--");
            let (cached, unstaged) = tokio::join!(
                run_git_command(repo_dir, &cached_args, &[0]),
                run_git_command(repo_dir, &unstaged_args, &[0])
            );
            for output in [cached, unstaged].into_iter().flatten() {
                add_numstat(&mut summary, &String::from_utf8_lossy(&output.stdout));
            }
        }
        None => {}
    }
    Some(summary)
}

fn apply_porcelain_v2_status(summary: &mut GitStatusSummary, output: &[u8]) -> (Vec<String>, bool) {
    let mut untracked = Vec::new();
    let mut tracked_changes = false;
    let mut entries = output.split(|byte| *byte == 0);
    while let Some(entry) = entries.next() {
        if let Some(counts) = entry.strip_prefix(b"# branch.ab ") {
            let counts = String::from_utf8_lossy(counts);
            for value in counts.split_whitespace() {
                if let Some(ahead) = value.strip_prefix('+') {
                    summary.ahead = ahead.parse().unwrap_or(0);
                } else if let Some(behind) = value.strip_prefix('-') {
                    summary.behind = behind.parse().unwrap_or(0);
                }
            }
        } else if let Some(path) = entry.strip_prefix(b"? ") {
            summary.dirty = true;
            untracked.push(String::from_utf8_lossy(path).into_owned());
        } else if matches!(entry.first(), Some(b'1' | b'2' | b'u')) {
            tracked_changes = true;
            if entry.starts_with(b"2 ") {
                entries.next(); // A rename has a second NUL-delimited path.
            }
        }
    }
    summary.dirty |= tracked_changes;
    (untracked, tracked_changes)
}

async fn untracked_text_line_count(path: &Path) -> usize {
    let Ok(file) = fs::File::open(path).await else {
        return 0;
    };
    let mut reader = BufReader::new(file);
    let mut buffer = [0_u8; 16 * 1024];
    let mut lines = 0;
    let mut saw_bytes = false;
    let mut ended_with_newline = false;

    loop {
        let Ok(read) = reader.read(&mut buffer).await else {
            return 0;
        };
        if read == 0 {
            break;
        }
        let chunk = &buffer[..read];
        if chunk.contains(&0) {
            return 0;
        }
        saw_bytes = true;
        lines += chunk.iter().filter(|byte| **byte == b'\n').count();
        ended_with_newline = chunk.last() == Some(&b'\n');
    }

    lines + usize::from(saw_bytes && !ended_with_newline)
}

fn add_numstat(summary: &mut GitStatusSummary, output: &str) {
    for line in output.lines() {
        let mut fields = line.split('\t');
        summary.additions += fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        summary.deletions += fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
    }
}

pub(in crate::server) async fn collect_project_git_history(project_dir: &Path) -> GitHistoryReport {
    let fallback_dir = fs::canonicalize(project_dir)
        .await
        .unwrap_or_else(|_| project_dir.to_path_buf());
    let repo_dir = git_worktree_root(project_dir)
        .await
        .unwrap_or_else(|_| fallback_dir.clone());
    let output = run_git_command(
        &repo_dir,
        &[
            "log",
            "-n",
            "30",
            "--date=iso-strict",
            "--format=%x1e%H%x1f%h%x1f%an%x1f%ad%x1f%s",
        ],
        &[0],
    )
    .await;
    let commits = output
        .ok()
        .map(|output| parse_git_history(&String::from_utf8_lossy(&output.stdout)))
        .unwrap_or_default();
    GitHistoryReport { repo_dir, commits }
}

// Pin subsequent batches to the initial HEAD so new commits cannot shift offsets.
pub(in crate::server) async fn collect_project_git_history_page(
    project_dir: &Path,
    offset: usize,
    snapshot: Option<&str>,
) -> Result<(GitHistoryReport, String, bool), String> {
    let repo_dir = git_worktree_root(project_dir).await?;
    let snapshot = if let Some(hash) = snapshot {
        if !matches!(hash.len(), 40 | 64) || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid history snapshot".to_string());
        }
        hash.to_string()
    } else {
        let output = run_git_command(
            &repo_dir,
            &["rev-parse", "--verify", "--quiet", "HEAD"],
            &[0, 1],
        )
        .await?;
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    };
    if snapshot.is_empty() {
        return Ok((
            GitHistoryReport {
                repo_dir,
                commits: Vec::new(),
            },
            snapshot,
            false,
        ));
    }
    let output = run_git_command(
        &repo_dir,
        &[
            "log".to_string(),
            "--max-count=51".to_string(),
            format!("--skip={offset}"),
            "--date=iso-strict".to_string(),
            "--format=%x1e%H%x1f%h%x1f%an%x1f%ad%x1f%s".to_string(),
            snapshot.clone(),
            "--".to_string(),
        ],
        &[0],
    )
    .await?;
    let mut commits = parse_git_history(&String::from_utf8_lossy(&output.stdout));
    let has_more = commits.len() > 50;
    commits.truncate(50);
    Ok((GitHistoryReport { repo_dir, commits }, snapshot, has_more))
}

pub(in crate::server) async fn collect_project_git_commit(
    project_dir: &Path,
    hash: &str,
) -> Option<GitCommitReport> {
    if hash.len() != 40 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let repo_dir = git_worktree_root(project_dir).await.ok()?;
    let args = vec![
        "show".to_string(),
        "--date=iso-strict".to_string(),
        "--format=%x1e%H%x1f%h%x1f%an%x1f%ad%x1f%s".to_string(),
        "--patch".to_string(),
        "--no-ext-diff".to_string(),
        "--color=never".to_string(),
        hash.to_string(),
    ];
    let output = run_git_command(&repo_dir, &args, &[0]).await.ok()?;
    let commit = parse_git_history(&String::from_utf8_lossy(&output.stdout))
        .into_iter()
        .next()?;
    (commit.hash.eq_ignore_ascii_case(hash)).then_some(GitCommitReport { repo_dir, commit })
}

fn parse_git_history(output: &str) -> Vec<GitCommit> {
    output
        .split('\u{1e}')
        .filter_map(|record| {
            let record = record.trim_start_matches(['\r', '\n']);
            let (metadata, diff) = record.split_once('\n').unwrap_or((record, ""));
            let mut fields = metadata.trim_end().split('\u{1f}');
            let diff = diff.trim().to_string();
            let files = parse_diff_file_sections("Commit", "git show", &diff);
            Some(GitCommit {
                hash: fields.next()?.to_string(),
                short_hash: fields.next()?.to_string(),
                author: fields.next()?.to_string(),
                authored_at: fields.next()?.to_string(),
                subject: fields.next()?.to_string(),
                diff,
                files,
            })
        })
        .collect()
}

async fn collect_git_file_changes(
    repo_dir: &Path,
    separate_submodules: bool,
) -> Result<Vec<GitFileChange>, String> {
    let mut args = vec![
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
    ];
    if separate_submodules {
        args.push("--ignore-submodules=dirty");
    }
    let output = run_git_command(repo_dir, &args, &[0]).await?;
    Ok(parse_porcelain_status(&output.stdout))
}

fn attach_file_diffs(
    changes: &mut [GitFileChange],
    label: &str,
    section: &GitSection,
    content: Option<&str>,
) {
    let Some(content) = content else {
        return;
    };

    for diff in parse_diff_file_sections(label, &section.command, content) {
        let Some(change) = changes.iter_mut().find(|change| {
            change.path == diff.path || change.original_path.as_ref() == Some(&diff.path)
        }) else {
            continue;
        };

        change.diffs.push(diff);
    }
}

fn section_output(section: &GitSection) -> Option<&str> {
    section.output.as_ref().ok().map(String::as_str)
}

async fn collect_git_text<S: AsRef<str>>(
    project_dir: &Path,
    args: &[S],
    success_codes: &[i32],
) -> GitSection {
    let command = git_command_label(args);
    let output = run_git_command(project_dir, args, success_codes)
        .await
        .map(|output| String::from_utf8_lossy(&output.stdout).to_string());

    GitSection { command, output }
}

async fn collect_untracked_file_diff(project_dir: &Path, path: &str) -> GitSection {
    let args = vec![
        "diff".to_string(),
        "--no-index".to_string(),
        "--color=never".to_string(),
        "--".to_string(),
        "/dev/null".to_string(),
        path.to_string(),
    ];
    collect_git_text(project_dir, &args, &[0, 1]).await
}

async fn collect_untracked_diff(project_dir: &Path, files: Vec<String>) -> GitSection {
    let command = git_command_label(&[
        "diff",
        "--no-index",
        "--color=never",
        "--",
        "/dev/null",
        "<untracked-file>",
    ]);
    let outputs = stream::iter(files)
        .map(|file| async move {
            let output = run_git_command(
                project_dir,
                &[
                    "diff",
                    "--no-index",
                    "--color=never",
                    "--",
                    "/dev/null",
                    &file,
                ],
                &[0, 1],
            )
            .await;
            (file, output)
        })
        .buffered(4);
    futures_util::pin_mut!(outputs);
    let mut combined = String::new();
    while let Some((file, output)) = outputs.next().await {
        match output {
            Ok(output) => {
                combined.push_str(&String::from_utf8_lossy(&output.stdout));
                if !output.stderr.is_empty() {
                    if !combined.ends_with('\n') {
                        combined.push('\n');
                    }
                    combined.push_str(&String::from_utf8_lossy(&output.stderr));
                }
                if !combined.ends_with('\n') {
                    combined.push('\n');
                }
            }
            Err(error) => {
                if !combined.ends_with('\n') {
                    combined.push('\n');
                }
                combined.push_str("diff --git a/");
                combined.push_str(&file);
                combined.push_str(" b/");
                combined.push_str(&file);
                combined.push('\n');
                combined.push_str(&error);
                combined.push('\n');
            }
        }
    }

    GitSection {
        command,
        output: Ok(combined),
    }
}

pub(in crate::server) fn parse_porcelain_status(bytes: &[u8]) -> Vec<GitFileChange> {
    let entries = parse_nul_separated_paths(bytes);
    let mut changes = Vec::new();
    let mut index = 0;

    while index < entries.len() {
        let entry = &entries[index];
        index += 1;

        if entry.len() < 4 {
            continue;
        }

        let mut chars = entry.chars();
        let index_status = chars.next().unwrap_or(' ');
        let worktree_status = chars.next().unwrap_or(' ');
        if chars.next() != Some(' ') {
            continue;
        }

        let path = chars.as_str().to_string();
        if path.is_empty() {
            continue;
        }

        let original_path = if matches!(index_status, 'R' | 'C') && index < entries.len() {
            let original = entries[index].clone();
            index += 1;
            Some(original)
        } else {
            None
        };

        changes.push(GitFileChange {
            path,
            original_path,
            index_status,
            worktree_status,
            diffs: Vec::new(),
        });
    }

    changes
}

pub(in crate::server) fn parse_diff_file_sections(
    label: &str,
    command: &str,
    content: &str,
) -> Vec<GitFileDiff> {
    let mut sections = Vec::new();
    let mut current_path = None::<String>;
    let mut current_content = String::new();

    for line in content.lines() {
        if line.starts_with("diff --git ") {
            if let Some(path) = current_path.take() {
                sections.push(GitFileDiff {
                    label: label.to_string(),
                    command: command.to_string(),
                    path,
                    content: current_content.trim_end().to_string(),
                });
                current_content.clear();
            }

            current_path = diff_git_line_path(line);
        }

        if current_path.is_some() {
            current_content.push_str(line);
            current_content.push('\n');
        }
    }

    if let Some(path) = current_path {
        sections.push(GitFileDiff {
            label: label.to_string(),
            command: command.to_string(),
            path,
            content: current_content.trim_end().to_string(),
        });
    }

    sections
}

fn diff_git_line_path(line: &str) -> Option<String> {
    let rest = line.strip_prefix("diff --git ")?;
    let (_, after_b) = rest.split_once(" b/")?;
    Some(after_b.trim_matches('"').to_string())
}

#[cfg(test)]
mod tests {
    use std::{fs as std_fs, process::Command, time::SystemTime};

    use super::{
        GitStatusSummary, Path, apply_porcelain_v2_status, collect_project_file_diff,
        collect_project_git_commit, collect_project_git_history, collect_project_git_history_page,
        collect_project_git_status, file_baseline,
    };

    fn git(directory: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(directory)
            .status()
            .expect("git should run");
        assert!(status.success(), "git {args:?} should succeed");
    }

    #[tokio::test]
    async fn history_pages_cover_all_commits_and_keep_the_original_snapshot() {
        let directory =
            std::env::temp_dir().join(format!("latitude-history-pages-{}", rand::random::<u64>()));
        std_fs::create_dir_all(&directory).unwrap();
        git(&directory, &["init", "--quiet"]);
        git(&directory, &["config", "user.name", "Latitude Tests"]);
        git(
            &directory,
            &["config", "user.email", "latitude@example.invalid"],
        );
        let (empty, _, more) = collect_project_git_history_page(&directory, 0, None)
            .await
            .unwrap();
        assert!(empty.commits.is_empty());
        assert!(!more);
        for index in 0..55 {
            git(
                &directory,
                &[
                    "commit",
                    "--allow-empty",
                    "--quiet",
                    "-m",
                    &format!("Commit {index}"),
                ],
            );
        }
        let (first, snapshot, more) = collect_project_git_history_page(&directory, 0, None)
            .await
            .unwrap();
        assert_eq!(first.commits.len(), 50);
        assert!(more);
        assert_eq!(first.commits[0].subject, "Commit 54");
        git(
            &directory,
            &["commit", "--allow-empty", "--quiet", "-m", "New arrival"],
        );
        let (last, _, more) = collect_project_git_history_page(&directory, 50, Some(&snapshot))
            .await
            .unwrap();
        assert_eq!(last.commits.len(), 5);
        assert!(!more);
        assert_eq!(last.commits[0].subject, "Commit 4");
        assert_eq!(last.commits[4].subject, "Commit 0");
        assert!(
            collect_project_git_history_page(&directory, 0, Some("--all"))
                .await
                .is_err()
        );
        std_fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn parses_porcelain_v2_status_and_branch_counts() {
        let mut summary = GitStatusSummary::default();
        let (untracked, tracked_changes) = apply_porcelain_v2_status(
            &mut summary,
            b"# branch.oid abc\0# branch.ab +3 -2\x001 .M N... tracked.txt\0? new.txt\0",
        );

        assert!(summary.dirty);
        assert!(tracked_changes);
        assert_eq!(summary.ahead, 3);
        assert_eq!(summary.behind, 2);
        assert_eq!(untracked, ["new.txt"]);
    }

    #[test]
    fn porcelain_v2_branch_headers_alone_are_clean() {
        let mut summary = GitStatusSummary::default();
        let (untracked, tracked_changes) = apply_porcelain_v2_status(
            &mut summary,
            b"# branch.oid abc\0# branch.head master\0# branch.ab +0 -0\0",
        );

        assert!(!summary.dirty);
        assert!(!tracked_changes);
        assert!(untracked.is_empty());
    }

    #[tokio::test]
    async fn reads_head_content_and_uses_empty_baseline_for_untracked_files() {
        let directory = std::env::temp_dir().join(format!(
            "latitude-file-baseline-{}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std_fs::create_dir_all(&directory).unwrap();
        git(&directory, &["init", "--quiet"]);
        git(&directory, &["config", "user.name", "Latitude Tests"]);
        git(
            &directory,
            &["config", "user.email", "latitude@example.invalid"],
        );
        std_fs::write(directory.join("tracked.txt"), "before\n").unwrap();
        git(&directory, &["add", "tracked.txt"]);
        git(&directory, &["commit", "--quiet", "-m", "initial"]);
        assert!(
            !collect_project_git_status(&directory)
                .await
                .unwrap()
                .is_dirty()
        );
        let history = collect_project_git_history(&directory).await;
        assert_eq!(history.commits.len(), 1);
        assert_eq!(history.commits[0].subject, "initial");
        assert!(history.commits[0].diff.is_empty());
        let commit = collect_project_git_commit(&directory, &history.commits[0].hash)
            .await
            .expect("history commit should be readable");
        assert!(commit.commit.diff.contains("tracked.txt"));

        std_fs::write(directory.join("tracked.txt"), "after\n").unwrap();
        std_fs::write(directory.join("new.txt"), "new\n").unwrap();
        let status = collect_project_git_status(&directory).await.unwrap();
        assert!(status.is_dirty());
        assert_eq!(status.additions, 2);
        assert_eq!(status.deletions, 1);

        let tracked = collect_project_file_diff(&directory, "tracked.txt", None)
            .await
            .unwrap();
        assert_eq!(tracked.len(), 1);
        assert_eq!(tracked[0].path, "tracked.txt");
        assert!(tracked[0].diffs.iter().any(|diff| diff.label == "Unstaged"));

        assert_eq!(
            file_baseline(&directory, &directory.join("tracked.txt")).await,
            Some("before\n".to_string())
        );
        assert_eq!(
            file_baseline(&directory, &directory.join("new.txt")).await,
            Some(String::new())
        );

        std_fs::remove_dir_all(directory).unwrap();
    }
}
