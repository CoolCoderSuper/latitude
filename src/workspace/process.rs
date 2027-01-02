use std::{
    process::Stdio,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow};
use axum::{
    Json,
    body::Body,
    http::{Response, StatusCode},
    response::IntoResponse,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use tokio::{process::Command, time::timeout};

use crate::terminal::{root_terminal_cwd, terminal_cwd};

use super::{
    WorkspaceExecRequest, WorkspaceExecResponse, WorkspaceProcessOutput, host::workspace_error,
};

pub(super) const WORKSPACE_EXEC_PATH: &str = "/exec";
const MAX_WORKSPACE_OUTPUT_BYTES: usize = 64 * 1024 * 1024;

impl WorkspaceExecRequest {
    pub(crate) fn captured(
        program: impl Into<String>,
        args: Vec<String>,
        cwd: Option<std::path::PathBuf>,
        timeout: Duration,
        max_output_bytes: usize,
    ) -> Self {
        Self {
            program: program.into(),
            args,
            cwd,
            environment: Vec::new(),
            timeout_ms: timeout.as_millis().clamp(1, u128::from(u64::MAX)) as u64,
            max_output_bytes: max_output_bytes.clamp(1, MAX_WORKSPACE_OUTPUT_BYTES),
            detached: false,
        }
    }

    pub(crate) fn detached(
        program: impl Into<String>,
        args: Vec<String>,
        cwd: Option<std::path::PathBuf>,
    ) -> Self {
        Self {
            program: program.into(),
            args,
            cwd,
            environment: Vec::new(),
            timeout_ms: 1,
            max_output_bytes: 1,
            detached: true,
        }
    }

    pub(crate) fn with_environment(mut self, name: &str, value: &str) -> Self {
        self.environment.push((name.to_string(), value.to_string()));
        self
    }
}

pub(super) async fn workspace_exec(
    Json(mut request): Json<WorkspaceExecRequest>,
) -> Response<Body> {
    let cwd = request.cwd.get_or_insert_with(root_terminal_cwd);
    if !cwd.is_absolute() {
        return workspace_error(
            StatusCode::BAD_REQUEST,
            "workspace process directory must be absolute",
        );
    }
    match execute_workspace_process(request).await {
        Ok(output) => Json(WorkspaceExecResponse {
            status_code: output.status_code,
            stdout: BASE64.encode(output.stdout),
            stderr: BASE64.encode(output.stderr),
            duration_ms: output.duration_ms,
            timed_out: output.timed_out,
            truncated: output.truncated,
        })
        .into_response(),
        Err(error) => workspace_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

pub(super) fn workspace_command(program: &str, environment: Vec<(String, String)>) -> Command {
    #[cfg(windows)]
    let program = resolve_windows_program(program, &environment);
    let mut command = Command::new(program);
    command.envs(environment);
    command
}

#[cfg(windows)]
fn resolve_windows_program(program: &str, environment: &[(String, String)]) -> std::path::PathBuf {
    use std::{env, ffi::OsString, path::Path};

    // Rust only infers .exe. Leave explicit paths and extensions to Command.
    let path = Path::new(program);
    if path.file_name() != Some(program.as_ref()) || path.extension().is_some() {
        return path.to_owned();
    }

    let variable = |key: &str| {
        environment
            .iter()
            .rev()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| OsString::from(value))
            .or_else(|| env::var_os(key))
    };
    let search_path = variable("PATH").unwrap_or_default();
    let extensions = variable("PATHEXT").unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".into());
    let names: Vec<_> = extensions
        .to_string_lossy()
        .split(';')
        .map(str::trim)
        .filter(|ext| ext.starts_with('.') && !ext.contains(['/', '\\', ':']))
        .map(|ext| format!("{program}{ext}"))
        .collect();

    // Never let an empty PATH entry turn the current directory into a search root.
    for directory in env::split_paths(&search_path).filter(|dir| dir.is_absolute()) {
        for name in &names {
            let candidate = directory.join(name);
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    path.to_owned()
}

pub(crate) async fn execute_workspace_process(
    request: WorkspaceExecRequest,
) -> Result<WorkspaceProcessOutput> {
    if request.program.trim().is_empty() {
        return Err(anyhow!("workspace process program is required"));
    }
    let cwd = request.cwd.as_deref().map(terminal_cwd);

    let started = Instant::now();
    let mut command = workspace_command(&request.program, request.environment);
    command.args(&request.args);
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }

    if request.detached {
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(false);
        command
            .spawn()
            .with_context(|| format!("workspace process '{}' could not start", request.program))?;
        return Ok(WorkspaceProcessOutput {
            status_code: None,
            stdout: Vec::new(),
            stderr: Vec::new(),
            duration_ms: started.elapsed().as_millis(),
            timed_out: false,
            truncated: false,
        });
    }

    command.kill_on_drop(true);
    let command_timeout = Duration::from_millis(request.timeout_ms.clamp(1, 10 * 60 * 1_000));
    let output = match timeout(command_timeout, command.output()).await {
        Ok(output) => output
            .with_context(|| format!("workspace process '{}' could not start", request.program))?,
        Err(_) => {
            return Ok(WorkspaceProcessOutput {
                status_code: None,
                stdout: Vec::new(),
                stderr: Vec::new(),
                duration_ms: started.elapsed().as_millis(),
                timed_out: true,
                truncated: false,
            });
        }
    };
    let max_output = request
        .max_output_bytes
        .clamp(1, MAX_WORKSPACE_OUTPUT_BYTES);
    let (stdout, stdout_truncated) = truncate_bytes(output.stdout, max_output);
    let (stderr, stderr_truncated) = truncate_bytes(output.stderr, max_output);
    Ok(WorkspaceProcessOutput {
        status_code: output.status.code(),
        stdout,
        stderr,
        duration_ms: started.elapsed().as_millis(),
        timed_out: false,
        truncated: stdout_truncated || stderr_truncated,
    })
}

fn truncate_bytes(mut bytes: Vec<u8>, limit: usize) -> (Vec<u8>, bool) {
    let truncated = bytes.len() > limit;
    if truncated {
        bytes.truncate(limit);
    }
    (bytes, truncated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncates_workspace_output_at_the_requested_boundary() {
        let (bytes, truncated) = truncate_bytes(vec![1, 2, 3, 4], 3);
        assert_eq!(bytes, [1, 2, 3]);
        assert!(truncated);

        let (bytes, truncated) = truncate_bytes(vec![1, 2, 3], 3);
        assert_eq!(bytes, [1, 2, 3]);
        assert!(!truncated);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn workspace_process_launches_a_cmd_shim_using_path_and_pathext() {
        let root = std::env::temp_dir().join(format!("latitude path {}", rand::random::<u64>()));
        let second = root.join("second");
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(root.join("t3.cmd"), "@echo first cmd [%~1]\r\n").unwrap();
        std::fs::write(root.join("t3.bat"), "@echo first bat\r\n").unwrap();
        std::fs::write(second.join("t3.exe"), b"not an executable").unwrap();

        let request = WorkspaceExecRequest::captured(
            "t3",
            vec!["project with spaces".into()],
            None,
            Duration::from_secs(10),
            4096,
        )
        .with_environment(
            "Path",
            &format!(r#""{}";{}"#, root.display(), second.display()),
        )
        .with_environment("PathExt", ".EXE;.CMD;.BAT");
        let output = execute_workspace_process(request).await;
        std::fs::remove_dir_all(root).unwrap();
        let output = output.unwrap();
        assert_eq!(output.status_code, Some(0));
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "first cmd [project with spaces]"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_program_lookup_preserves_explicit_and_missing_commands() {
        let environment = vec![("PATH".into(), String::new())];
        for program in [r"C:\tools\t3", r".\t3", "t3.cmd", "missing"] {
            assert_eq!(
                resolve_windows_program(program, &environment),
                std::path::Path::new(program)
            );
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn workspace_process_inherits_environment_and_uses_requested_directory() {
        let cwd = std::env::current_dir().unwrap();
        let request = WorkspaceExecRequest::captured(
            "powershell.exe",
            vec![
                "-NoLogo".to_string(),
                "-NoProfile".to_string(),
                "-NonInteractive".to_string(),
                "-Command".to_string(),
                "Write-Output \"$env:LATITUDE_WORKSPACE_TEST|$((Get-Location).Path)\"".to_string(),
            ],
            Some(cwd.clone()),
            Duration::from_secs(10),
            4096,
        )
        .with_environment("LATITUDE_WORKSPACE_TEST", "user-context");

        let output = execute_workspace_process(request).await.unwrap();
        assert_eq!(output.status_code, Some(0));
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("user-context|"));
        assert!(
            stdout.to_lowercase().contains(
                &cwd.to_string_lossy()
                    .trim_start_matches(r"\\?\")
                    .to_lowercase()
            )
        );
    }
}
