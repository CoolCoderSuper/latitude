mod api;
mod deployment;
mod models;
mod serve;

use crate::{
    config::ProjectConfig,
    state::{AppState, GitRefreshAccess},
};
use tracing::{debug, warn};

use super::git::{GitCommandExecution, collect_project_git_status, discover_worktrees};

const INTERACTIVE_GIT_SNAPSHOT_MAX_AGE: std::time::Duration = std::time::Duration::from_millis(500);
const AUTO_REFRESH_GIT_SNAPSHOT_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(10);

async fn refresh_project_git_statuses(
    state: &AppState,
    projects: &[ProjectConfig],
    execution: GitCommandExecution,
) {
    let concurrency = execution
        .uses_concurrency_pool()
        .then(|| std::sync::Arc::new(tokio::sync::Semaphore::new(4)));
    let mut checks = tokio::task::JoinSet::new();
    for project in projects.iter().filter(|project| project.enabled) {
        let name = project.name.clone();
        let project_dir = project.project_dir.clone();
        let concurrency = concurrency.clone();
        checks.spawn(async move {
            let _permit = match concurrency {
                Some(concurrency) => {
                    let Ok(permit) = concurrency.acquire_owned().await else {
                        return None;
                    };
                    Some(permit)
                }
                None => None,
            };
            let status = collect_project_git_status(&project_dir).await;
            Some((name, project_dir, status))
        });
    }

    while let Some(result) = checks.join_next().await {
        match result {
            Ok(Some((name, directory, status))) => {
                state
                    .set_project_git_status(&name, &directory, status.as_ref())
                    .await;
            }
            Ok(None) => {}
            Err(error) => warn!(%error, "Git status refresh task failed"),
        }
    }
}

async fn refresh_project_git_status(
    state: &AppState,
    project: &ProjectConfig,
) -> Option<super::git::GitStatusSummary> {
    let status = collect_project_git_status(&project.project_dir).await;
    state
        .set_project_git_status(&project.name, &project.project_dir, status.as_ref())
        .await;
    status
}

async fn refresh_git_snapshot(
    state: &AppState,
    fetch_remote: bool,
    max_snapshot_age: std::time::Duration,
    execution: GitCommandExecution,
) {
    let permit = if execution.uses_concurrency_pool() {
        let GitRefreshAccess::Leader(permit) = state
            .acquire_git_refresh(fetch_remote, max_snapshot_age)
            .await
        else {
            return;
        };
        Some(permit)
    } else {
        None
    };
    update_git_snapshot(state, fetch_remote, execution).await;
    if let Some(permit) = permit {
        permit.complete();
    }
}

fn schedule_local_git_snapshot(state: &AppState) {
    let Some(permit) = state.try_start_local_git_refresh(AUTO_REFRESH_GIT_SNAPSHOT_MAX_AGE) else {
        return;
    };
    let state = state.clone();
    tokio::spawn(async move {
        update_git_snapshot(&state, false, GitCommandExecution::AutoRefresh).await;
        permit.complete();
    });
}

async fn update_git_snapshot(state: &AppState, fetch_remote: bool, execution: GitCommandExecution) {
    let started = std::time::Instant::now();
    discover_worktrees(state, execution).await;
    api::refresh_project_list(state, fetch_remote, execution).await;
    debug!(
        elapsed_ms = started.elapsed().as_millis(),
        fetch_remote, "Git snapshot refreshed"
    );
}

fn git_command_execution(query: Option<&str>) -> GitCommandExecution {
    let auto_refresh = query.is_some_and(|query| {
        url::form_urlencoded::parse(query.as_bytes())
            .any(|(name, value)| name == "refresh" && value == "auto")
    });
    if auto_refresh {
        GitCommandExecution::AutoRefresh
    } else {
        GitCommandExecution::Interactive
    }
}

#[cfg(test)]
pub(super) use api::ShareUiForm;
pub(super) use api::{
    enabled_project, get_public_login, post_public_login, public_api_create_root_terminal_session,
    public_api_create_terminal_session, public_api_delete_root_terminal_session,
    public_api_delete_terminal_session, public_api_get_project, public_api_get_project_diff,
    public_api_get_project_git_commit, public_api_get_project_git_history,
    public_api_get_project_terminal, public_api_get_root_terminal, public_api_list_projects,
    public_api_list_root_terminal_sessions, public_api_list_terminal_sessions, public_api_login,
    public_api_patch_deployment_archive, public_api_patch_project_archive,
    public_api_patch_project_diff, public_api_post_project_terminal, public_api_post_root_terminal,
    public_api_session, public_root_terminal_ws, public_terminal_ws, public_ui_archive_deployment,
    public_ui_archive_project, public_ui_create_share, public_ui_delete_share,
    public_ui_get_shares,
};
pub(super) use serve::{
    public_deployment, public_home, public_not_found, public_project_diff, public_project_files,
    public_project_home, public_project_terminal, public_root_desktop, public_root_terminal,
    public_share, public_share_not_found,
};

#[cfg(test)]
pub(super) use models::public_project_detail;

#[cfg(test)]
mod tests {
    use super::{GitCommandExecution, git_command_execution};

    #[test]
    fn only_explicit_auto_refresh_queries_use_the_git_pool() {
        assert_eq!(
            git_command_execution(None),
            GitCommandExecution::Interactive
        );
        assert_eq!(
            git_command_execution(Some("fetch=1")),
            GitCommandExecution::Interactive
        );
        assert_eq!(
            git_command_execution(Some("fetch=1&refresh=auto")),
            GitCommandExecution::AutoRefresh
        );
    }
}
