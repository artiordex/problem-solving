// 파일명: lib.rs
// 경로: server/src/lib.rs
// 목적: Ksolve 로컬 API, 권한, 분석 연동, 버전 저장을 구현함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use std::{
    fs,
    path::PathBuf,
    process::{ExitStatus, Stdio},
    sync::Arc,
    time::Duration,
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path as AxumPath, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use chrono::{SecondsFormat, Utc};
use rusqlite::params;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

use uuid::Uuid;

mod advisory;
mod contract;
mod http;
mod local;
mod public_input;
mod review;
mod session;
mod storage;

use contract::{
    engine_validation_error, parse_project_body, parse_revision_body, parse_strict_json,
    parse_update_body, project_fields, validate_analysis, validate_project,
};
use http::{request_guard, serve_static};
use local::{
    canonical_candidate, constant_time_equal, ensure_private_data_directory, load_or_create_key,
    paths_overlap,
};
use storage::{
    append_record, db_error, initialize_database, not_found, read_current_record, read_record,
    run_db, save_new_record, summary_from_row,
};

const ANALYSIS_TIMEOUT: Duration = Duration::from_secs(20);
// 100개 구역 × 대안 50개가 모두 결측인 경우 5천 건의 한글 진단과 결과를 함께 반환함
const ANALYSIS_OUTPUT_LIMIT: usize = 4 * 1024 * 1024;
const ANALYSIS_CONCURRENCY: usize = 2;
const ANALYSIS_QUEUE: usize = 4;
const ADMISSION_TIMEOUT: Duration = Duration::from_secs(2);
const DATABASE_NAME: &str = "ksolve.sqlite3";

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub root: PathBuf,
    pub data_dir: PathBuf,
    pub port: u16,
    pub python: PathBuf,
}

impl AppConfig {
    pub fn from_env() -> Result<Self, String> {
        let root =
            std::env::current_dir().map_err(|error| format!("저장소 경로 확인 실패: {error}"))?;
        let data_dir = match std::env::var_os("KSOLVE_DATA_DIR") {
            Some(value) if value.is_empty() => {
                return Err("KSOLVE_DATA_DIR은 빈 경로일 수 없음".to_owned());
            }
            Some(value) => PathBuf::from(value),
            None => root.join(".ksolve"),
        };
        let data_dir = if data_dir.is_absolute() {
            data_dir
        } else {
            root.join(data_dir)
        };
        let port = match std::env::var("KSOLVE_PORT") {
            Ok(value) => value
                .parse::<u16>()
                .ok()
                .filter(|port| *port != 0)
                .ok_or_else(|| "KSOLVE_PORT는 1~65535 정수여야 함".to_owned())?,
            Err(std::env::VarError::NotPresent) => 8765,
            Err(error) => return Err(format!("KSOLVE_PORT 확인 실패: {error}")),
        };
        let python = std::env::var_os("KSOLVE_PYTHON")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("python3"));
        Ok(Self {
            root,
            data_dir,
            port,
            python,
        })
    }
}

#[derive(Clone)]
pub struct AppState {
    config: AppConfig,
    static_root: PathBuf,
    db_path: PathBuf,
    keys: KeySet,
    workspace_id: String,
    sessions: Arc<session::Sessions>,
    analysis_slots: Arc<Semaphore>,
    analysis_requests: Arc<Semaphore>,
}

#[derive(Clone)]
struct KeySet {
    editor: String,
    viewer: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role {
    Editor,
    Viewer,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
struct Summary {
    id: String,
    revision: i64,
    status: String,
    #[serde(rename = "updatedAt")]
    updated_at: String,
    title: String,
    region: String,
    dong: String,
    field: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
struct Record {
    #[serde(flatten)]
    summary: Summary,
    project: Value,
    analysis: Value,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    review: Vec<review::Item>,
}

#[derive(Debug, Serialize)]
struct ErrorEnvelope {
    error: ErrorDetail,
}

#[derive(Debug, Serialize)]
struct ErrorDetail {
    code: String,
    message: String,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    code: String,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
        }
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_json", message)
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_project", message)
    }

    fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "revision_conflict", message)
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "service_unavailable",
            message,
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (
            self.status,
            Json(ErrorEnvelope {
                error: ErrorDetail {
                    code: self.code.to_owned(),
                    message: self.message,
                },
            }),
        )
            .into_response();
        if self.code == "analysis_busy" {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
        }
        response
    }
}

impl AppState {
    pub fn open(mut config: AppConfig) -> Result<Self, String> {
        if !config.data_dir.is_absolute() {
            return Err("KSOLVE_DATA_DIR 경로는 절대 경로여야 함".to_owned());
        }
        config.root = fs::canonicalize(&config.root)
            .map_err(|error| format!("저장소 경로 확인 실패: {error}"))?;
        let channel = match std::env::var("KSOLVE_WEB_CHANNEL") {
            Err(std::env::VarError::NotPresent) => "dist",
            Ok(key) if key == "default" => "dist",
            Ok(key) if key == "preview" => "dist-preview",
            Ok(key) if key == "verify" => "dist-verify",
            _ => return Err("KSOLVE_WEB_CHANNEL 값이 올바르지 않음".to_owned()),
        };
        let web = config.root.join("web");
        let static_root = web.join(channel);
        let web_root = canonical_candidate(&web)
            .map_err(|error| format!("정적 파일 경로 확인 실패: {error}"))?;
        let data_candidate = canonical_candidate(&config.data_dir)
            .map_err(|error| format!("데이터 경로 확인 실패: {error}"))?;
        if web_root != web || paths_overlap(&web_root, &data_candidate) {
            return Err(
                "웹 폴더는 프로젝트 내부의 독립 경로여야 하며 자료 폴더와 겹칠 수 없음".to_owned(),
            );
        }
        ensure_private_data_directory(&config.data_dir)
            .map_err(|error| format!("전용 데이터 디렉터리 확인 실패: {error}"))?;
        config.data_dir = fs::canonicalize(&config.data_dir)
            .map_err(|error| format!("데이터 경로 정규화 실패: {error}"))?;

        let db_path = config.data_dir.join(DATABASE_NAME);
        let workspace_path = config.data_dir.join("workspace.id");
        if workspace_path.exists()
            && !fs::symlink_metadata(&db_path).is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            return Err("기존 작업 공간의 SQLite 파일이 없거나 비어 있습니다. 저장 매체와 백업을 확인하세요".to_owned());
        }
        let keys = KeySet {
            editor: load_or_create_key(&config.data_dir.join("editor.key"))?,
            viewer: load_or_create_key(&config.data_dir.join("viewer.key"))?,
        };
        if constant_time_equal(keys.editor.as_bytes(), keys.viewer.as_bytes()) {
            return Err("편집 키와 열람 키가 같아 서버를 시작할 수 없음".to_owned());
        }
        initialize_database(&db_path)
            .map_err(|error| format!("SQLite 초기화 실패: {}", error.message))?;
        // 새 공간 식별자는 저장소 생성에 성공한 후에만 발급함
        let workspace_id = load_or_create_key(&workspace_path)?;
        if workspace_id == keys.editor || workspace_id == keys.viewer {
            return Err("작업 공간 식별자가 접근키와 같아 서버를 시작할 수 없음".to_owned());
        }
        Ok(Self {
            config,
            static_root,
            db_path,
            keys,
            workspace_id,
            sessions: Arc::default(),
            analysis_slots: Arc::new(Semaphore::new(ANALYSIS_CONCURRENCY)),
            analysis_requests: Arc::new(Semaphore::new(ANALYSIS_CONCURRENCY + ANALYSIS_QUEUE)),
        })
    }

    fn bearer(headers: &HeaderMap) -> Result<&str, ApiError> {
        let value = headers
            .get(header::AUTHORIZATION)
            .and_then(|header| header.to_str().ok())
            .and_then(|header| header.strip_prefix("Bearer "));
        let Some(candidate) = value else {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                "인증이 필요함",
            ));
        };
        Ok(candidate)
    }

    fn role(&self, headers: &HeaderMap) -> Result<Role, ApiError> {
        let access = self.access(headers)?;
        match access.scope {
            session::Scope::Global => Ok(access.role),
            session::Scope::Handoff { .. } => Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "scoped_access",
                "이 연결은 지정된 확정 인계본만 열 수 있음",
            )),
        }
    }

    fn access(&self, headers: &HeaderMap) -> Result<session::Access, ApiError> {
        let candidate = Self::bearer(headers)?;
        if candidate.starts_with("tab_") {
            return self.sessions.resolve(candidate);
        }
        Ok(session::Access {
            role: self.key_role(candidate)?,
            scope: session::Scope::Global,
        })
    }

    fn require_handoff_scope(
        &self,
        headers: &HeaderMap,
        project_id: &str,
        revision: i64,
    ) -> Result<(), ApiError> {
        let access = self.access(headers)?;
        match access.scope {
            session::Scope::Handoff {
                project_id: scoped_project,
                revision: scoped_revision,
                ..
            } if access.role == Role::Viewer
                && scoped_project == project_id
                && scoped_revision == revision =>
            {
                Ok(())
            }
            _ => Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "scoped_access",
                "이 연결은 지정된 확정 인계본만 열 수 있음",
            )),
        }
    }

    fn key_role(&self, candidate: &str) -> Result<Role, ApiError> {
        if constant_time_equal(candidate.as_bytes(), self.keys.editor.as_bytes()) {
            return Ok(Role::Editor);
        }
        if constant_time_equal(candidate.as_bytes(), self.keys.viewer.as_bytes()) {
            return Ok(Role::Viewer);
        }
        Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "인증 정보가 올바르지 않음",
        ))
    }

    fn require_editor(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        match self.role(headers)? {
            Role::Editor => Ok(()),
            Role::Viewer => Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "forbidden",
                "편집 권한이 필요함",
            )),
        }
    }

    async fn analyze(&self, project: &Value) -> Result<Value, ApiError> {
        validate_project(project)?;
        // 짧은 동시작업을 순서대로 처리하되 무제한 대기와 하위 프로세스 증가는 허용하지 않음
        let busy = || {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "analysis_busy",
                "분석 요청이 많아 잠시 후 다시 시도해야 함",
            )
        };
        let _admitted = self.analysis_requests.try_acquire().map_err(|_| busy())?;
        let _working = timeout(ADMISSION_TIMEOUT, self.analysis_slots.acquire())
            .await
            .map_err(|_| busy())?
            .map_err(|_| busy())?;

        let script = self.config.root.join("engine/evaluate.py");
        let mut child = Command::new(&self.config.python)
            .arg("-I")
            .arg(script)
            .current_dir(&self.config.root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| ApiError::unavailable("분석 엔진을 시작할 수 없음"))?;

        let input = serde_json::to_vec(project)
            .map_err(|_| ApiError::invalid("Project JSON을 직렬화할 수 없음"))?;
        let process_result = timeout(ANALYSIS_TIMEOUT, run_analyzer(&mut child, &input)).await;

        let output = match process_result {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => return Err(error),
            Err(_) => return Err(ApiError::unavailable("분석 시간이 제한을 초과함")),
        };
        let response: Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| ApiError::unavailable("분석 엔진 응답 JSON이 올바르지 않음"))?;
        if output.status.code() == Some(2) {
            return Err(engine_validation_error(&response));
        }
        if !output.status.success() {
            return Err(ApiError::unavailable("분석 엔진이 정상 종료되지 않음"));
        }
        validate_analysis(project, &response)?;
        Ok(response)
    }
}

struct AnalyzerOutput {
    status: ExitStatus,
    stdout: Vec<u8>,
}

async fn run_analyzer(
    child: &mut tokio::process::Child,
    input: &[u8],
) -> Result<AnalyzerOutput, ApiError> {
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| ApiError::unavailable("분석 엔진 출력 채널을 열 수 없음"))?;
    let mut reader = tokio::spawn(async move {
        let mut output = Vec::new();
        let mut limited = stdout.take((ANALYSIS_OUTPUT_LIMIT + 1) as u64);
        limited
            .read_to_end(&mut output)
            .await
            .map_err(|_| ApiError::unavailable("분석 엔진 응답을 읽을 수 없음"))?;
        Ok::<_, ApiError>(output)
    });
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| ApiError::unavailable("분석 엔진 입력 채널을 열 수 없음"))?;
    stdin
        .write_all(input)
        .await
        .map_err(|_| ApiError::unavailable("분석 엔진 입력을 전달할 수 없음"))?;
    drop(stdin);

    tokio::select! {
        status = child.wait() => {
            let status = status.map_err(|_| ApiError::unavailable("분석 엔진 실행이 실패함"))?;
            let stdout = reader
                .await
                .map_err(|_| ApiError::unavailable("분석 엔진 출력 작업이 실패함"))??;
            if stdout.len() > ANALYSIS_OUTPUT_LIMIT {
                return Err(ApiError::unavailable("분석 엔진 응답 크기가 제한을 초과함"));
            }
            Ok(AnalyzerOutput { status, stdout })
        }
        output = &mut reader => {
            let stdout = output
                .map_err(|_| ApiError::unavailable("분석 엔진 출력 작업이 실패함"))??;
            if stdout.len() > ANALYSIS_OUTPUT_LIMIT {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(ApiError::unavailable("분석 엔진 응답 크기가 제한을 초과함"));
            }
            let status = child
                .wait()
                .await
                .map_err(|_| ApiError::unavailable("분석 엔진 실행이 실패함"))?;
            Ok(AnalyzerOutput { status, stdout })
        }
    }
}

pub fn build_router(config: AppConfig) -> Result<Router, String> {
    let state = AppState::open(config)?;
    Ok(router_with_state(state))
}

fn router_with_state(state: AppState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/readiness", get(readiness))
        .route("/api/demo", get(demo))
        .route("/api/evaluate", post(evaluate))
        .route("/api/public-input", post(public_input::preview))
        .route(
            "/api/advisory",
            get(advisory::status).post(advisory::suggest),
        )
        .route("/api/launch", post(session::launch))
        .route(
            "/api/session",
            get(session)
                .post(session::connect)
                .delete(session::disconnect),
        )
        .route("/api/projects", get(list_projects).post(create_project))
        .route("/api/projects/{id}", get(get_project).put(update_project))
        .route("/api/projects/{id}/finalize", post(finalize_project))
        .route("/api/projects/{id}/history", get(project_history))
        .route(
            "/api/projects/{id}/handoff/{revision}",
            get(specific_handoff),
        )
        .route(
            "/api/projects/{id}/share-links",
            get(list_share_links).post(issue_share_link),
        )
        .route(
            "/api/projects/{id}/share-links/{link_id}",
            delete(revoke_share_link),
        )
        .route(
            "/api/projects/{id}/history/{revision}",
            get(history_revision),
        )
        .route(
            "/api/projects/{id}/history/{revision}/copy",
            post(copy_project),
        )
        .route("/api/projects/{id}/handoff", get(handoff))
        .fallback(fallback)
        .method_not_allowed_fallback(method_not_allowed)
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(state, request_guard))
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    Json(json!({"ok": true, "workspace": state.workspace_id}))
}

async fn readiness(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    state.require_editor(&headers)?;
    run_db(&state, storage::check_current_versions).await?;
    let Json(project) = demo(State(state.clone()))
        .await
        .map_err(|_| ApiError::unavailable("점검용 예제를 읽을 수 없습니다"))?;
    if project["mode"] != "synthetic" {
        return Err(ApiError::unavailable("점검용 합성 예제가 필요합니다"));
    }
    let analysis = state.analyze(&project).await.map_err(|_| {
        ApiError::unavailable("합성 분석에 실패했습니다. Python 경로와 분석기 상태를 확인하세요")
    })?;
    if analysis["ready"] != true || analysis["baseline"]["unserved"] != 325 {
        return Err(ApiError::unavailable(
            "합성 예제의 분석 결과가 예상값과 다릅니다",
        ));
    }
    Ok(Json(
        json!({"ok": true, "latestVersions": true, "syntheticAnalysis": true}),
    ))
}

async fn demo(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let path = state.config.root.join("fixtures/demo.json");
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|_| ApiError::unavailable("데모 입력 파일을 읽을 수 없음"))?;
    let project = parse_strict_json(&bytes)
        .map_err(|_| ApiError::unavailable("데모 입력 JSON이 올바르지 않음"))?;
    validate_project(&project)?;
    Ok(Json(project))
}

async fn evaluate(State(state): State<AppState>, body: Bytes) -> Result<Json<Value>, ApiError> {
    let project = parse_project_body(&body, "project", false)?;
    Ok(Json(state.analyze(&project).await?))
}

async fn session(State(state): State<AppState>, request: Request) -> Result<Json<Value>, ApiError> {
    let access = state.access(request.headers())?;
    let scope = match access.scope {
        session::Scope::Global => json!({"type":"global"}),
        session::Scope::Handoff {
            project_id,
            revision,
            expires_at,
            ..
        } => json!({
            "type":"handoff",
            "projectId":project_id,
            "revision":revision,
            "expiresAt":expires_at
        }),
    };
    Ok(Json(json!({
        "role": match access.role { Role::Editor => "editor", Role::Viewer => "viewer" },
        "workspace":state.workspace_id,
        "scope":scope
    })))
}

async fn list_projects(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    state.role(&headers)?;
    let summaries = run_db(&state, |connection| {
        let mut statement = connection
            .prepare(
                "SELECT p.id, p.current_revision, p.status, p.updated_at, p.title, p.region, p.dong, p.field \
                 FROM projects p ORDER BY p.updated_at DESC, p.id ASC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], summary_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    })
    .await?;
    Ok(Json(json!({"projects": summaries})))
}

async fn get_project(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Record>, ApiError> {
    state.role(&headers)?;
    let record = run_db(&state, move |connection| {
        read_current_record(connection, &id)
    })
    .await?;
    Ok(Json(record))
}

async fn create_project(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Record>), ApiError> {
    create_draft(state, headers, body, None).await
}

async fn copy_project(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(origin): AxumPath<(String, i64)>,
    body: Bytes,
) -> Result<(StatusCode, Json<Record>), ApiError> {
    create_draft(state, headers, body, Some(origin)).await
}

async fn create_draft(
    state: AppState,
    headers: HeaderMap,
    body: Bytes,
    origin: Option<(String, i64)>,
) -> Result<(StatusCode, Json<Record>), ApiError> {
    state.require_editor(&headers)?;
    let project = parse_project_body(&body, "project", true)?;
    let id = match headers.get("idempotency-key") {
        None => Uuid::new_v4(),
        Some(value) => {
            let invalid = || ApiError::invalid("생성 요청 식별자는 UUID v4 하나여야 합니다");
            let text = value.to_str().map_err(|_| invalid())?;
            let parsed = Uuid::parse_str(text).map_err(|_| invalid())?;
            if headers.get_all("idempotency-key").iter().count() != 1
                || parsed.to_string() != text
                || parsed.get_version_num() != 4
                || parsed.get_variant() != uuid::Variant::RFC4122
            {
                return Err(invalid());
            }
            parsed
        }
    };
    // 충돌 시 이 탭이 실제로 읽었던 불변 버전을 기준으로 미검토 항목과 새 변경을 함께 보존함
    let review = if let Some((original_id, revision)) = origin {
        let original = run_db(&state, move |connection| {
            read_record(connection, &original_id, revision)
        })
        .await?;
        if original.project.get("mode") != project.get("mode") {
            return Err(ApiError::conflict("별도 저장 시 자료 구분을 바꿀 수 없음"));
        }
        review::for_copy(&original, &project)
    } else {
        Vec::new()
    };
    let analysis = state.analyze(&project).await?;
    let summary =
        summary_for_project(id.to_string(), 1, "draft", project_fields(&project)?, now())?;
    let record = Record {
        summary,
        project,
        analysis,
        review,
    };
    let to_save = record.clone();
    let replay = run_db(&state, move |connection| {
        save_new_record(connection, &to_save)
    })
    .await?;
    if let Some(existing) = replay {
        Ok((StatusCode::OK, Json(existing)))
    } else {
        Ok((StatusCode::CREATED, Json(record)))
    }
}

async fn update_project(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> Result<Json<Record>, ApiError> {
    state.require_editor(&headers)?;
    let (revision, project) = parse_update_body(&body)?;
    let current = {
        let project_id = id.clone();
        run_db(&state, move |connection| {
            read_current_record(connection, &project_id)
        })
        .await?
    };
    require_revision(&current, revision)?;
    if current.project.get("mode") != project.get("mode") {
        return Err(ApiError::conflict(
            "합성/공개 자료 모드는 저장 후 변경할 수 없음",
        ));
    }
    let expected_status = current.summary.status.clone();
    let analysis = state.analyze(&project).await?;
    let fields = project_fields(&project)?;
    let summary = summary_for_project(id.clone(), revision + 1, "draft", fields, now())?;
    let review = review::affected(&current, &project);
    let record = Record {
        summary,
        project,
        analysis,
        review,
    };
    let to_save = record.clone();
    let revoke_id = id.clone();
    run_db(&state, move |connection| {
        append_record(connection, &id, revision, &expected_status, &to_save)
    })
    .await?;
    let _ = state.sessions.revoke_project_links(&revoke_id);
    Ok(Json(record))
}

async fn finalize_project(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> Result<Json<Record>, ApiError> {
    state.require_editor(&headers)?;
    let (revision, reviewed) = parse_revision_body(&body)?;
    let current = {
        let project_id = id.clone();
        run_db(&state, move |connection| {
            read_current_record(connection, &project_id)
        })
        .await?
    };
    require_draft_revision(&current, revision)?;
    review::require_ack(&current.review, &reviewed)?;
    let analysis = state.analyze(&current.project).await?;
    require_ready(&analysis)?;
    let summary = summary_for_project(
        id.clone(),
        revision + 1,
        "confirmed",
        project_fields(&current.project)?,
        now(),
    )?;
    let record = Record {
        summary,
        project: current.project,
        analysis,
        review: current.review,
    };
    let to_save = record.clone();
    let revoke_id = id.clone();
    run_db(&state, move |connection| {
        append_record(connection, &id, revision, "draft", &to_save)
    })
    .await?;
    let _ = state.sessions.revoke_project_links(&revoke_id);
    Ok(Json(record))
}

async fn project_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    state.role(&headers)?;
    let versions = run_db(&state, move |connection| {
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?1)",
                params![id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !exists {
            return Err(not_found("프로젝트를 찾을 수 없음"));
        }
        let mut statement = connection
            .prepare(
                "SELECT project_id, revision, status, updated_at, title, region, dong, field \
                 FROM versions WHERE project_id = ?1 ORDER BY revision DESC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![id], summary_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    })
    .await?;
    Ok(Json(json!({"versions": versions})))
}

async fn history_revision(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath((id, revision)): AxumPath<(String, i64)>,
) -> Result<Json<Record>, ApiError> {
    state.role(&headers)?;
    if revision < 1 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "버전을 찾을 수 없음",
        ));
    }
    let record = run_db(&state, move |connection| {
        read_record(connection, &id, revision)
    })
    .await?;
    Ok(Json(record))
}

async fn handoff(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Record>, ApiError> {
    state.role(&headers)?;
    Ok(Json(validated_handoff(&state, id, None).await?))
}

async fn specific_handoff(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath((id, revision)): AxumPath<(String, i64)>,
) -> Result<Json<Record>, ApiError> {
    if revision < 1 {
        return Err(not_found("확정 인계본을 찾을 수 없음"));
    }
    state.require_handoff_scope(&headers, &id, revision)?;
    match validated_handoff(&state, id.clone(), Some(revision)).await {
        Ok(record) => Ok(Json(record)),
        Err(error) if error.status == StatusCode::CONFLICT => {
            let _ = state.sessions.revoke_project_links(&id);
            Err(error)
        }
        Err(error) => Err(error),
    }
}

async fn validated_handoff(
    state: &AppState,
    id: String,
    expected_revision: Option<i64>,
) -> Result<Record, ApiError> {
    let current = run_db(state, move |connection| {
        read_current_record(connection, &id)
    })
    .await?;
    if expected_revision.is_some_and(|revision| current.summary.revision != revision) {
        return Err(ApiError::conflict("요청한 확정 revision이 최신본이 아님"));
    }
    if current.summary.status != "confirmed" {
        return Err(ApiError::conflict("확정된 버전만 인계할 수 있음"));
    }
    let analysis = state.analyze(&current.project).await?;
    if analysis != current.analysis {
        return Err(ApiError::conflict(
            "재검증 결과가 저장 분석과 달라 인계할 수 없음",
        ));
    }
    if !analysis
        .get("ready")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err(ApiError::conflict("재검증 결과가 준비 상태가 아님"));
    }
    let project_id = current.summary.id.clone();
    let latest = run_db(state, move |connection| {
        read_current_record(connection, &project_id)
    })
    .await?;
    if latest != current {
        return Err(ApiError::conflict(
            "인계 도중 최신 버전 또는 저장 분석이 변경됨",
        ));
    }
    Ok(Record {
        analysis,
        ..current
    })
}

async fn list_share_links(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    state.require_editor(&headers)?;
    let project_id = id.clone();
    run_db(&state, move |connection| {
        read_current_record(connection, &project_id)
    })
    .await?;
    let links = state.sessions.list_project_links(&id)?;
    Ok(Json(json!({"links":links})))
}

async fn issue_share_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    state.require_editor(&headers)?;
    let (revision, ttl) = parse_share_link_body(&body)?;
    let record = validated_handoff(&state, id.clone(), Some(revision)).await?;
    let link = state.sessions.issue_share_link(id.clone(), revision, ttl)?;
    let link_id = link.id.clone();
    let project_id = id.clone();
    let latest = run_db(&state, move |connection| {
        read_current_record(connection, &project_id)
    })
    .await?;
    if latest != record {
        let _ = state
            .sessions
            .revoke_project_link(&record.summary.id, &link_id);
        return Err(ApiError::conflict(
            "발급 도중 최신 revision이 변경되어 링크를 만들지 않음",
        ));
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id":link.id,
            "ticket":link.ticket,
            "revision":link.revision,
            "expiresAt":link.expires_at
        })),
    ))
}

async fn revoke_share_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath((id, link_id)): AxumPath<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    state.require_editor(&headers)?;
    let project_id = id.clone();
    run_db(&state, move |connection| {
        read_current_record(connection, &project_id)
    })
    .await?;
    state.sessions.revoke_project_link(&id, &link_id)?;
    Ok(Json(json!({"ok":true})))
}

fn parse_share_link_body(body: &[u8]) -> Result<(i64, Duration), ApiError> {
    let value = parse_strict_json(body)?;
    if !value.as_object().is_some_and(|object| {
        object.len() == 2
            && object.contains_key("revision")
            && object.contains_key("expiresInSeconds")
    }) {
        return Err(ApiError::invalid(
            "요청에는 revision과 expiresInSeconds만 포함해야 함",
        ));
    }
    let revision = value
        .get("revision")
        .and_then(Value::as_i64)
        .filter(|revision| *revision > 0)
        .ok_or_else(|| ApiError::invalid("revision은 양의 정수여야 함"))?;
    let expires_in_seconds = value
        .get("expiresInSeconds")
        .and_then(Value::as_u64)
        .filter(|seconds| (60..=24 * 60 * 60).contains(seconds))
        .ok_or_else(|| ApiError::invalid("expiresInSeconds는 60~86400 정수여야 함"))?;
    Ok((revision, Duration::from_secs(expires_in_seconds)))
}

async fn fallback(State(state): State<AppState>, request: Request) -> Response {
    if request.uri().path().starts_with("/api") {
        return ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "API 경로를 찾을 수 없음",
        )
        .into_response();
    }
    serve_static(request, state).await
}

async fn method_not_allowed(_request: Request) -> Response {
    ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
        "요청 방식을 지원하지 않음",
    )
    .into_response()
}

fn require_ready(analysis: &Value) -> Result<(), ApiError> {
    if analysis.get("ready").and_then(Value::as_bool) == Some(true) {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "not_ready",
            "근거 검증을 통과한 결과만 확정할 수 있음",
        ))
    }
}

fn require_revision(record: &Record, revision: i64) -> Result<(), ApiError> {
    if record.summary.revision != revision {
        return Err(ApiError::conflict(
            "저장본이 변경되어 최신 revision으로 다시 열어야 함",
        ));
    }
    Ok(())
}

fn require_draft_revision(record: &Record, revision: i64) -> Result<(), ApiError> {
    require_revision(record, revision)?;
    if record.summary.status != "draft" {
        return Err(ApiError::conflict("확정된 버전은 다시 확정할 수 없음"));
    }
    Ok(())
}

fn summary_for_project(
    id: String,
    revision: i64,
    status: &str,
    fields: [String; 4],
    updated_at: String,
) -> Result<Summary, ApiError> {
    let [title, region, dong, field] = fields;
    Ok(Summary {
        id,
        revision,
        status: status.to_owned(),
        updated_at,
        title,
        region,
        dong,
        field,
    })
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
