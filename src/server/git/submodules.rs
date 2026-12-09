use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
};

use futures_util::{StreamExt, TryStreamExt, stream};

use super::{
    command::run_git_command, diff::collect_repository_view_status, types::GitStatusSummary,
};

#[derive(Clone, Debug, Hash)]
pub(in crate::server) struct GitRepositorySummary {
    pub path: String,
    pub status: GitStatusSummary,
}

pub(in crate::server) async fn submodule_paths(root: &Path) -> Result<Vec<String>, String> {
    // Use Git plumbing rather than launching the submodule shell script and a shell per module.
    let mut paths = Vec::new();
    let mut pending = vec![String::new()];
    while let Some(path) = pending.pop() {
        let directory = root.join(&path);
        let children = initialized_submodules(&directory).await?;
        if !path.is_empty() {
            paths.push(path.clone());
        }
        pending.extend(children.into_iter().rev().map(|child| {
            if path.is_empty() {
                child
            } else {
                format!("{path}/{child}")
            }
        }));
    }
    Ok(paths)
}

async fn initialized_submodules(directory: &Path) -> Result<Vec<String>, String> {
    let config = run_git_command(
        directory,
        &[
            "config",
            "--null",
            "--file",
            ".gitmodules",
            "--get-regexp",
            r"^submodule\..*\.path$",
        ],
        &[0, 1],
    )
    .await?;
    let config = String::from_utf8_lossy(&config.stdout);
    let configured: HashSet<&str> = config
        .split('\0')
        .filter_map(|entry| entry.split_once('\n').map(|(_, path)| path))
        .filter(|path| valid_submodule_path(path))
        .collect();
    if configured.is_empty() {
        return Ok(Vec::new());
    }

    let mut args = vec![
        "ls-files".to_owned(),
        "--stage".into(),
        "-z".into(),
        "--".into(),
    ];
    args.extend(
        configured
            .iter()
            .map(|path| format!(":(top,literal){path}")),
    );
    let entries = run_git_command(directory, &args, &[0]).await?;
    let mut gitlinks = entries
        .stdout
        .split(|byte| *byte == 0)
        .filter_map(|entry| entry.strip_prefix(b"160000 "))
        .filter_map(|entry| {
            entry
                .iter()
                .position(|byte| *byte == b'\t')
                .map(|tab| &entry[tab + 1..])
        })
        .map(|path| String::from_utf8_lossy(path).into_owned())
        .filter(|path| configured.contains(path.as_str()))
        .collect::<Vec<_>>();
    gitlinks.dedup();

    Ok(stream::iter(gitlinks)
        .map(|path| async move {
            let git_dir = format!("./{path}/.git");
            let resolved = run_git_command(
                directory,
                &["rev-parse", "--resolve-git-dir", &git_dir],
                &[0, 128],
            )
            .await?;
            Ok::<_, String>((!resolved.stdout.is_empty()).then_some(path))
        })
        .buffered(4)
        .try_collect::<Vec<_>>()
        .await?
        .into_iter()
        .flatten()
        .collect())
}

fn valid_submodule_path(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

pub(in crate::server) fn resolve_repository(
    root: &Path,
    paths: &[String],
    selected: &str,
) -> Result<PathBuf, String> {
    if selected.is_empty() {
        return Ok(root.to_path_buf());
    }
    if !valid_submodule_path(selected) || !paths.iter().any(|path| path == selected) {
        return Err("Unknown or uninitialized submodule".to_string());
    }
    Ok(root.join(selected))
}

pub(in crate::server) async fn repository_summaries(
    root: &Path,
    paths: &[String],
    selected: &str,
) -> Vec<GitRepositorySummary> {
    let repositories: Vec<_> = std::iter::once(String::new())
        .chain(paths.iter().cloned())
        .filter(|path| path != selected)
        .map(|path| (root.join(&path), path))
        .collect();
    stream::iter(repositories)
        .map(|(directory, path)| async move {
            GitRepositorySummary {
                status: collect_repository_view_status(&directory).await,
                path,
            }
        })
        .buffered(4)
        .collect()
        .await
}

pub(in crate::server) fn repository_url(base: &str, repository: &str) -> String {
    if repository.is_empty() {
        return base.to_string();
    }
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("repository", repository)
        .finish();
    format!(
        "{base}{}{query}",
        if base.contains('?') { '&' } else { '?' }
    )
}
