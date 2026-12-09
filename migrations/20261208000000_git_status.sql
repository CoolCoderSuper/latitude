CREATE TABLE project_git_status (
    project_name TEXT PRIMARY KEY REFERENCES projects(name) ON DELETE CASCADE,
    project_dir TEXT NOT NULL,
    summary TEXT
);
