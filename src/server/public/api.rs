mod shares;
mod terminals;

use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{Path as AxumPath, Query, State},
    http::{HeaderMap, Method, Request, Response, StatusCode, header},
    response::IntoResponse,
};
use futures_util::{StreamExt, stream};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use tracing::error;

use crate::{
    command_protocol::DeploymentArchiveRequest, config::ProjectConfig, state::AppState,
    storage::WorktreeRecord,
};

use super::{
    super::{
        auth::{
            clean_next_path, parse_public_login_form, public_auth_set_cookie,
            public_login_next_from_query, public_login_response, public_login_success_response,
            public_password_matches, public_request_is_authenticated,
        },
        constants::{
            AUTH_COOKIE_MAX_AGE_SECONDS, MAX_DIFF_ACTION_PAYLOAD_BYTES, MAX_LOGIN_PAYLOAD_BYTES,
            PUBLIC_API_PROJECTS_PATH,
        },
        git::{
            GitAction, GitCommandExecution, GitDiffReport, PublicGitActionResponse,
            collect_project_diff, collect_project_git_commit, collect_project_git_history,
            execute_git_action, parse_public_git_action_payload, public_commit_response,
            public_diff_response, public_history_response,
        },
        response::{ApiError, json_error, plain_response},
    },
    models::{
        PublicLoginPayload, PublicLoginResponse, PublicProjectListResponse, PublicSessionResponse,
        public_project_detail, public_project_summary, public_root_desktop_link,
        public_root_terminal_link,
    },
};

pub(in crate::server) use shares::{
    public_ui_create_share, public_ui_delete_share, public_ui_get_shares,
};
pub(in crate::server) use terminals::{
    public_api_create_root_terminal_session, public_api_create_terminal_session,
    public_api_delete_root_terminal_session, public_api_delete_terminal_session,
    public_api_get_project_terminal, public_api_get_root_terminal,
    public_api_list_root_terminal_sessions, public_api_list_terminal_sessions,
    public_api_post_project_terminal, public_api_post_root_terminal, public_root_terminal_ws,
    public_terminal_ws,
};

#[cfg(test)]
pub(in crate::server) use shares::ShareUiForm;

pub(in crate::server) async fn get_public_login(
    State(state): State<AppState>,
    req: Request<Body>,
) -> Response<Body> {
    let next = clean_next_path(public_login_next_from_query(req.uri().query()));
    public_login_response(
        StatusCode::OK,
        &next,
        false,
        req.method() == Method::HEAD,
        state.device_hostname(),
    )
}

pub(in crate::server) async fn post_public_login(
    State(state): State<AppState>,
    req: Request<Body>,
) -> Response<Body> {
    let config = state.config_snapshot().await;
    let query_next = public_login_next_from_query(req.uri().query());
    let (_parts, body) = req.into_parts();
    let body = match to_bytes(body, MAX_LOGIN_PAYLOAD_BYTES).await {
        Ok(body) => body,
        Err(error) => {
            return plain_response(
                StatusCode::BAD_REQUEST,
                format!("login payload could not be read: {error}\n"),
            );
        }
    };
    let form = parse_public_login_form(&body);
    let next = clean_next_path(form.next.or(query_next));

    if public_password_matches(&form.password, &config.public_password) {
        return public_login_success_response(
            &next,
            public_auth_set_cookie(&state, &config.public_password),
        );
    }

    public_login_response(
        StatusCode::UNAUTHORIZED,
        &next,
        true,
        false,
        state.device_hostname(),
    )
}

pub(in crate::server) async fn public_api_session(
    State(state): State<AppState>,
    req: Request<Body>,
) -> impl IntoResponse {
    let config = state.config_snapshot().await;
    let authenticated = public_request_is_authenticated(&state, &config, &req);

    Json(PublicSessionResponse {
        authenticated,
        projects_href: authenticated.then(|| PUBLIC_API_PROJECTS_PATH.to_string()),
        root_terminal: authenticated.then(public_root_terminal_link),
        root_desktop: authenticated
            .then(|| public_root_desktop_link(&config.desktop))
            .flatten(),
        device_hostname: state.device_hostname().to_string(),
    })
}

pub(in crate::server) async fn public_api_login(
    State(state): State<AppState>,
    Json(payload): Json<PublicLoginPayload>,
) -> Result<impl IntoResponse, ApiError> {
    let config = state.config_snapshot().await;
    if !public_password_matches(&payload.password, &config.public_password) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "incorrect password",
        ));
    }

    let token = state.public_auth_cookie_value(&config.public_password);
    Ok((
        StatusCode::OK,
        [
            (
                header::SET_COOKIE,
                public_auth_set_cookie(&state, &config.public_password),
            ),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        Json(PublicLoginResponse {
            token,
            max_age_seconds: AUTH_COOKIE_MAX_AGE_SECONDS,
            projects_href: PUBLIC_API_PROJECTS_PATH.to_string(),
            root_terminal: public_root_terminal_link(),
            root_desktop: public_root_desktop_link(&config.desktop),
            device_hostname: state.device_hostname().to_string(),
        }),
    ))
}

pub(in crate::server) async fn public_api_list_projects(
    State(state): State<AppState>,
    req: Request<Body>,
) -> Result<impl IntoResponse, ApiError> {
    let config = state.config_snapshot().await;
    let execution = super::git_command_execution(req.uri().query());
    let max_age = if execution == GitCommandExecution::AutoRefresh {
        super::AUTO_REFRESH_GIT_SNAPSHOT_MAX_AGE
    } else {
        super::INTERACTIVE_GIT_SNAPSHOT_MAX_AGE
    };
    super::refresh_git_snapshot(&state, request_fetches_remote(&req), max_age, execution).await;
    let catalog_projects = list_catalog_projects(&state).await?;
    let worktrees = match state.catalog().list_worktrees().await {
        Ok(worktrees) => worktrees,
        Err(error) => {
            error!(%error, "worktree metadata list failed");
            Vec::new()
        }
    };
    let worktrees_by_project = worktrees
        .iter()
        .map(|worktree| (worktree.project_name.as_str(), worktree))
        .collect::<HashMap<_, _>>();
    let git_statuses = state.project_git_statuses().await;
    let projects = catalog_projects
        .iter()
        .filter(|project| project.enabled)
        .map(|project| {
            let status = if project_needs_git_status(&project.name, &worktrees_by_project) {
                git_statuses
                    .get(&project.name)
                    .cloned()
                    .flatten()
                    .unwrap_or_default()
            } else {
                Default::default()
            };
            public_project_summary(
                project,
                &status,
                worktrees_by_project.get(project.name.as_str()).copied(),
            )
        })
        .collect();

    Ok(Json(PublicProjectListResponse {
        device_hostname: state.device_hostname().to_string(),
        root_terminal: public_root_terminal_link(),
        root_desktop: public_root_desktop_link(&config.desktop),
        projects,
    }))
}

#[derive(Debug, Deserialize)]
struct WorktreeArchivePayload {
    archived: bool,
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::server) struct ArchiveQuery {
    archived: Option<bool>,
}

pub(in crate::server) async fn public_api_patch_project_archive(
    AxumPath(project): AxumPath<String>,
    State(state): State<AppState>,
    req: Request<Body>,
) -> Result<impl IntoResponse, ApiError> {
    let body = to_bytes(req.into_body(), MAX_LOGIN_PAYLOAD_BYTES)
        .await
        .map_err(|error| ApiError::new(StatusCode::BAD_REQUEST, error.to_string()))?;
    let payload: WorktreeArchivePayload = serde_json::from_slice(&body)
        .map_err(|error| ApiError::new(StatusCode::BAD_REQUEST, error.to_string()))?;
    match state
        .catalog()
        .set_worktree_archived(&project, payload.archived)
        .await
    {
        Ok(true) => Ok(Json(serde_json::json!({ "ok": true }))),
        Ok(false) => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            format!("worktree project '{project}' was not found"),
        )),
        Err(error) => {
            error!(%error, project = %project, "worktree archive update failed");
            Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "archive state could not be updated",
            ))
        }
    }
}

pub(super) async fn refresh_project_list(
    state: &AppState,
    fetch_remote: bool,
    execution: GitCommandExecution,
) {
    let Ok(projects) = state.catalog().list_projects().await else {
        error!("project list could not be loaded for Git refresh");
        return;
    };
    let worktrees = state.catalog().list_worktrees().await.unwrap_or_default();
    let worktrees_by_project = worktrees
        .iter()
        .map(|worktree| (worktree.project_name.as_str(), worktree))
        .collect::<HashMap<_, _>>();
    let status_projects = projects
        .into_iter()
        .filter(|project| {
            project.enabled && project_needs_git_status(&project.name, &worktrees_by_project)
        })
        .collect::<Vec<_>>();

    if fetch_remote {
        let mut repositories = HashSet::new();
        let mut directories = Vec::new();
        for project in &status_projects {
            let repository = worktrees_by_project
                .get(project.name.as_str())
                .map(|worktree| {
                    worktree
                        .common_git_dir
                        .to_string_lossy()
                        .to_ascii_lowercase()
                })
                .unwrap_or_else(|| project.project_dir.to_string_lossy().to_ascii_lowercase());
            if repositories.insert(repository) {
                directories.push(project.project_dir.clone());
            }
        }
        stream::iter(directories)
            .for_each_concurrent(4, |project_dir| async move {
                let _ = execute_git_action(&project_dir, GitAction::Fetch).await;
            })
            .await;
    }

    super::refresh_project_git_statuses(state, &status_projects, execution).await;
}

pub(in crate::server) async fn public_ui_archive_project(
    AxumPath(project): AxumPath<String>,
    Query(query): Query<ArchiveQuery>,
    State(state): State<AppState>,
) -> Response<Body> {
    let archived = query.archived.unwrap_or(true);
    match state
        .catalog()
        .set_worktree_archived(&project, archived)
        .await
    {
        Ok(true) => Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("HX-Trigger", "worktreeArchived")
            .body(Body::empty())
            .expect("HTMX archive response"),
        Ok(false) => json_error(
            StatusCode::NOT_FOUND,
            format!("worktree project '{project}' was not found"),
        ),
        Err(error) => {
            error!(%error, project = %project, "worktree archive update failed");
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "archive state could not be updated",
            )
        }
    }
}

pub(in crate::server) async fn public_api_patch_deployment_archive(
    AxumPath((project, deployment)): AxumPath<(String, String)>,
    State(state): State<AppState>,
    Json(payload): Json<DeploymentArchiveRequest>,
) -> Result<impl IntoResponse, ApiError> {
    state
        .catalog()
        .set_deployment_archived(&project, &deployment, payload.archived)
        .await?
        .map(Json)
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "deployment '{deployment}' was not found in project '{project}'"
            ))
        })
}

pub(in crate::server) async fn public_ui_archive_deployment(
    AxumPath((project, deployment)): AxumPath<(String, String)>,
    Query(query): Query<ArchiveQuery>,
    State(state): State<AppState>,
) -> Response<Body> {
    let archived = query.archived.unwrap_or(true);
    match state
        .catalog()
        .set_deployment_archived(&project, &deployment, archived)
        .await
    {
        Ok(Some(_)) => Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("HX-Trigger", "deploymentArchived")
            .body(Body::empty())
            .expect("HTMX deployment archive response"),
        Ok(None) => json_error(
            StatusCode::NOT_FOUND,
            format!("deployment '{deployment}' was not found in project '{project}'"),
        ),
        Err(error) => {
            error!(%error, project = %project, deployment = %deployment, "deployment archive update failed");
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "archive state could not be updated",
            )
        }
    }
}

pub(in crate::server) async fn public_api_get_project(
    AxumPath(project): AxumPath<String>,
    State(state): State<AppState>,
    req: Request<Body>,
) -> Result<impl IntoResponse, ApiError> {
    let project_config = match enabled_project(&state, &project).await {
        Err(error) if error.status == StatusCode::NOT_FOUND => {
            // A freshly created worktree may not have been discovered yet.
            super::discover_worktrees(&state, GitCommandExecution::AutoRefresh).await;
            enabled_project(&state, &project).await?
        }
        result => result?,
    };
    let worktrees = state.catalog().list_worktrees().await.unwrap_or_default();
    let archived = worktrees
        .iter()
        .any(|worktree| worktree.project_name == project_config.name && worktree.archived);
    let git_status = if archived {
        state.project_git_status(&project_config).await
    } else {
        if request_fetches_remote(&req) {
            let _ = execute_git_action(&project_config.project_dir, GitAction::Fetch).await;
        }
        match super::refresh_project_git_status(&state, &project_config).await {
            Some(status) => Some(status),
            None => state.project_git_status(&project_config).await,
        }
    }
    .unwrap_or_default();

    Ok(Json(public_project_detail(
        &project_config,
        &git_status,
        state.device_hostname(),
    )))
}

fn request_fetches_remote(req: &Request<Body>) -> bool {
    req.uri().query().is_some_and(|query| {
        url::form_urlencoded::parse(query.as_bytes())
            .any(|(key, value)| key == "fetch" && matches!(value.as_ref(), "1" | "true"))
    })
}

fn project_needs_git_status(
    project: &str,
    worktrees_by_project: &HashMap<&str, &WorktreeRecord>,
) -> bool {
    !worktrees_by_project
        .get(project)
        .is_some_and(|worktree| worktree.archived)
}

pub(in crate::server) async fn public_api_get_project_diff(
    AxumPath(project): AxumPath<String>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let project_config = enabled_project(&state, &project).await?;

    let report = collect_project_diff(&project_config.project_dir).await;
    Ok(diff_response(report, &headers))
}

fn diff_response(report: GitDiffReport, headers: &HeaderMap) -> Response<Body> {
    // Check the snapshot before generating syntax highlighting for every file.
    let tag = report.entity_tag();
    let unchanged = headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|value| value.as_bytes() == tag.as_bytes());
    let response = if unchanged {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        Json(public_diff_response(report)).into_response()
    };
    (
        [
            (header::ETAG, tag.as_str()),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        response,
    )
        .into_response()
}

pub(in crate::server) async fn public_api_get_project_git_history(
    AxumPath(project): AxumPath<String>,
    State(state): State<AppState>,
) -> Result<impl IntoResponse, ApiError> {
    let project_config = enabled_project(&state, &project).await?;
    Ok(Json(public_history_response(
        collect_project_git_history(&project_config.project_dir).await,
    )))
}

pub(in crate::server) async fn public_api_get_project_git_commit(
    AxumPath((project, hash)): AxumPath<(String, String)>,
    State(state): State<AppState>,
) -> Result<impl IntoResponse, ApiError> {
    let project_config = enabled_project(&state, &project).await?;
    let report = collect_project_git_commit(&project_config.project_dir, &hash)
        .await
        .ok_or_else(|| ApiError::not_found("commit was not found"))?;
    Ok(Json(public_commit_response(report)))
}

pub(in crate::server) async fn public_api_patch_project_diff(
    AxumPath(project): AxumPath<String>,
    State(state): State<AppState>,
    req: Request<Body>,
) -> Result<impl IntoResponse, ApiError> {
    let project_config = enabled_project(&state, &project).await?;

    let content_type = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let (_parts, body) = req.into_parts();
    let body = to_bytes(body, MAX_DIFF_ACTION_PAYLOAD_BYTES)
        .await
        .map_err(|error| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                format!("action payload could not be read: {error}"),
            )
        })?;
    let action = parse_public_git_action_payload(content_type.as_deref(), &body)
        .map_err(|error| ApiError::new(StatusCode::BAD_REQUEST, error))?;

    let action_result = execute_git_action(&project_config.project_dir, action).await;
    if let Err(error) = &action_result {
        error!(%error, project = %project_config.name, "git action failed");
    }

    let diff = collect_project_diff(&project_config.project_dir).await;
    Ok(Json(PublicGitActionResponse {
        ok: action_result.is_ok(),
        error: action_result.err(),
        diff: public_diff_response(diff),
    }))
}

async fn list_catalog_projects(state: &AppState) -> Result<Vec<ProjectConfig>, ApiError> {
    state.catalog().list_projects().await.map_err(|error| {
        error!(%error, "project list failed");
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "catalog could not be read",
        )
    })
}

pub(in crate::server) async fn enabled_project(
    state: &AppState,
    project: &str,
) -> Result<ProjectConfig, ApiError> {
    match state.catalog().get_project(project).await {
        Ok(Some(project)) if project.enabled => Ok(project),
        Ok(_) => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            format!("project '{project}' was not found"),
        )),
        Err(error) => {
            error!(%error, project, "project lookup failed");
            Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "catalog could not be read",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, path::PathBuf};

    use crate::storage::WorktreeRecord;

    use super::{
        GitDiffReport, HeaderMap, StatusCode, diff_response, header, project_needs_git_status,
    };

    #[tokio::test]
    async fn diff_validation_skips_unchanged_payloads_and_returns_changed_status() {
        let mut report = GitDiffReport {
            repositories: vec![],
            selected_repository: String::new(),
            repo_dir: PathBuf::from("demo"),
            status: Default::default(),
            error: None,
            file_changes: vec![],
        };
        let mut headers = HeaderMap::new();
        let first = diff_response(report.clone(), &headers);
        assert_eq!(first.status(), StatusCode::OK);
        let tag = first.headers()[header::ETAG].clone();
        headers.insert(header::IF_NONE_MATCH, tag.clone());
        let same = diff_response(report.clone(), &headers);
        assert_eq!(same.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(same.headers()[header::ETAG], tag);
        assert!(
            axum::body::to_bytes(same.into_body(), 0)
                .await
                .unwrap()
                .is_empty()
        );

        report.status.ahead = 1;
        let changed = diff_response(report, &headers);
        assert_eq!(changed.status(), StatusCode::OK);
        assert_ne!(changed.headers()[header::ETAG], tag);
    }

    #[test]
    fn skips_git_status_for_archived_worktrees() {
        let active = WorktreeRecord {
            project_name: "active".to_string(),
            common_git_dir: PathBuf::from("C:/repo/.git"),
            worktree_dir: PathBuf::from("C:/repo-active"),
            branch: Some("active".to_string()),
            head: "abc123".to_string(),
            discovered: true,
            archived: false,
        };
        let archived = WorktreeRecord {
            project_name: "archived".to_string(),
            common_git_dir: PathBuf::from("C:/repo/.git"),
            worktree_dir: PathBuf::from("C:/repo-archived"),
            branch: Some("archived".to_string()),
            head: "def456".to_string(),
            discovered: true,
            archived: true,
        };
        let worktrees = HashMap::from([
            (active.project_name.as_str(), &active),
            (archived.project_name.as_str(), &archived),
        ]);

        assert!(project_needs_git_status("active", &worktrees));
        assert!(!project_needs_git_status("archived", &worktrees));
        assert!(project_needs_git_status("not-a-worktree", &worktrees));
    }
}
