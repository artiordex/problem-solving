// 파일명: api.rs
// 경로: server/tests/api.rs
// 목적: Axum API, SQLite, 인증 및 실패 응답을 임시 로컬 환경에서 검증함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use std::{fs, path::PathBuf, time::Duration};

use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use ksolve::{AppConfig, build_router};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

const PORT: u16 = 8765;
const HOST: &str = "127.0.0.1:8765";

fn configured_app() -> (TempDir, AppConfig) {
    let directory = tempfile::tempdir().expect("temp directory");
    let root = directory.path().to_path_buf();
    fs::create_dir_all(root.join("engine")).expect("engine directory");
    fs::create_dir_all(root.join("fixtures")).expect("fixtures directory");
    fs::create_dir_all(root.join("web/dist")).expect("static directory");
    fs::write(
        root.join("engine/evaluate.py"),
        "import json, sys\np = json.load(sys.stdin)\nready = p.get('ready', True)\nissues = [] if ready else [{'step':'project','path':'project','code':'blocked','message':'검증 보류','blocking':True}]\noptions = [{'id': o['id'], 'verified': False, 'affordable': None, 'reached': None, 'remaining': None, 'equity': None, 'zones': [{'id': z['id'], 'reached': None, 'remaining': None, 'rate': None} for z in p['zones']]} for o in p['options']]\nprint(json.dumps({'ready': ready, 'issues': issues, 'baseline': {'total': None, 'unserved': None, 'rate': None}, 'options': options}))\n",
    )
    .expect("test evaluator");
    fs::write(
        root.join("fixtures/demo.json"),
        r#"{"title":"데모","region":"서울","dong":"중앙동","field":"폭염","ready":true}"#,
    )
    .expect("demo fixture");
    fs::write(
        root.join("web/dist/index.html"),
        "<!doctype html><title>Ksolve</title>",
    )
    .expect("static index");
    let config = AppConfig {
        root,
        data_dir: directory.path().join("data"),
        port: PORT,
        python: PathBuf::from("python3"),
    };
    (directory, config)
}

fn token(config: &AppConfig, role: &str) -> String {
    fs::read_to_string(config.data_dir.join(format!("{role}.key"))).expect("test auth key")
}

fn request(method: &str, path: &str, token: Option<&str>, body: String) -> Request<Body> {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, HOST);
    if let Some(token) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    builder.body(Body::from(body)).expect("request")
}

async fn response_json(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 512 * 1024)
        .await
        .expect("response body");
    let value = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({"raw": String::from_utf8_lossy(&bytes)}));
    (status, value)
}

fn project(title: &str) -> Value {
    json!({
        "schema": 1,
        "mode": "synthetic",
        "title": title,
        "region": "서울",
        "dong": "중앙동",
        "field": "폭염",
        "problem": "폭염 취약 주민의 쉼터 접근 공백",
        "zones": [],
        "options": [],
        "ready": true
    })
}

#[tokio::test]
async fn project_lifecycle_preserves_versions_and_roles_after_restart() {
    let (_directory, config) = configured_app();
    let app = build_router(config.clone()).expect("build app");
    let editor = token(&config, "editor");
    let viewer = token(&config, "viewer");

    let response = app
        .clone()
        .oneshot(request("GET", "/api/health", None, String::new()))
        .await
        .expect("health response");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::X_CONTENT_TYPE_OPTIONS],
        "nosniff"
    );
    assert_eq!(
        response.headers()[header::CONTENT_SECURITY_POLICY],
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );

    let response = app
        .clone()
        .oneshot(request("GET", "/api/projects", None, String::new()))
        .await
        .expect("unauthorized response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let response = app
        .clone()
        .oneshot(request(
            "POST",
            "/api/projects",
            Some(&viewer),
            json!({"project": project("초안")}).to_string(),
        ))
        .await
        .expect("viewer response");
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let (status, created) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/projects",
                Some(&editor),
                json!({"project": project("초안")}).to_string(),
            ))
            .await
            .expect("create response"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["revision"], 1);
    assert_eq!(created["status"], "draft");
    assert_eq!(created["analysis"]["ready"], true);
    let id = created["id"].as_str().expect("project id").to_owned();

    let mut changed_mode = project("모드 변경");
    changed_mode["mode"] = json!("public");
    let response = app
        .clone()
        .oneshot(request(
            "PUT",
            &format!("/api/projects/{id}"),
            Some(&editor),
            json!({"revision": 1, "project": changed_mode}).to_string(),
        ))
        .await
        .expect("immutable mode response");
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let (status, update) = response_json(
        app.clone()
            .oneshot(request(
                "PUT",
                &format!("/api/projects/{id}"),
                Some(&editor),
                json!({"revision": 1, "project": project("수정 초안")}).to_string(),
            ))
            .await
            .expect("update response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(update["revision"], 2);
    assert_eq!(update["status"], "draft");

    let response = app
        .clone()
        .oneshot(request(
            "PUT",
            &format!("/api/projects/{id}"),
            Some(&editor),
            json!({"revision": 1, "project": project("stale")}).to_string(),
        ))
        .await
        .expect("stale response");
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let (status, history) = response_json(
        app.clone()
            .oneshot(request(
                "GET",
                &format!("/api/projects/{id}/history"),
                Some(&viewer),
                String::new(),
            ))
            .await
            .expect("history response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history["versions"].as_array().expect("versions").len(), 2);
    assert_eq!(history["versions"][0]["revision"], 2);

    let (status, old) = response_json(
        app.clone()
            .oneshot(request(
                "GET",
                &format!("/api/projects/{id}/history/1"),
                Some(&viewer),
                String::new(),
            ))
            .await
            .expect("old version response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(old["project"]["title"], "초안");

    let (status, confirmed) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                &format!("/api/projects/{id}/finalize"),
                Some(&editor),
                json!({"revision": 2}).to_string(),
            ))
            .await
            .expect("finalize response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(confirmed["revision"], 3);
    assert_eq!(confirmed["status"], "confirmed");

    let response = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/finalize"),
            Some(&editor),
            json!({"revision": 3}).to_string(),
        ))
        .await
        .expect("repeat finalize response");
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let (status, handoff) = response_json(
        app.clone()
            .oneshot(request(
                "GET",
                &format!("/api/projects/{id}/handoff"),
                Some(&viewer),
                String::new(),
            ))
            .await
            .expect("handoff response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(handoff["status"], "confirmed");
    assert_eq!(handoff["analysis"]["ready"], true);

    let historical_project = old["project"].clone();
    let (status, restored) = response_json(
        app.clone()
            .oneshot(request(
                "PUT",
                &format!("/api/projects/{id}"),
                Some(&editor),
                json!({"revision": 3, "project": historical_project}).to_string(),
            ))
            .await
            .expect("non-destructive restore response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(restored["revision"], 4);
    assert_eq!(restored["status"], "draft");

    let restarted = build_router(config.clone()).expect("restart app");
    let (status, persisted) = response_json(
        restarted
            .oneshot(request(
                "GET",
                &format!("/api/projects/{id}"),
                Some(&viewer),
                String::new(),
            ))
            .await
            .expect("persisted record response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(persisted["revision"], 4);
    assert_eq!(persisted["status"], "draft");
}

#[tokio::test]
async fn host_origin_body_and_duplicate_json_guards_fail_closed() {
    let (_directory, config) = configured_app();
    let app = build_router(config).expect("build app");

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/health")
                .header(header::HOST, "evil.example:8765")
                .body(Body::empty())
                .expect("host request"),
        )
        .await
        .expect("host response");
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/evaluate")
                .header(header::HOST, HOST)
                .header(header::ORIGIN, "http://evil.example:8765")
                .body(Body::from(project("cross-origin").to_string()))
                .expect("origin request"),
        )
        .await
        .expect("origin response");
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/health")
                .header(header::HOST, HOST)
                .header(header::ORIGIN, "http://127.0.0.1:8765")
                .body(Body::empty())
                .expect("same-origin request"),
        )
        .await
        .expect("same-origin response");
    assert_eq!(response.status(), StatusCode::OK);

    let too_large = "x".repeat(256 * 1024 + 1);
    let response = app
        .clone()
        .oneshot(request("POST", "/api/evaluate", None, too_large))
        .await
        .expect("oversize response");
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);

    let duplicate =
        r#"{"title":"first","title":"second","region":"서울","dong":"중앙동","field":"폭염"}"#;
    let response = app
        .oneshot(request("POST", "/api/evaluate", None, duplicate.to_owned()))
        .await
        .expect("duplicate response");
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn demo_static_and_analysis_endpoints_share_project_contract() {
    let (_directory, config) = configured_app();
    let app = build_router(config).expect("build app");

    let (status, demo) = response_json(
        app.clone()
            .oneshot(request("GET", "/api/demo", None, String::new()))
            .await
            .expect("demo response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(demo["title"], "데모");

    let (status, analysis) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/evaluate",
                None,
                project("평가").to_string(),
            ))
            .await
            .expect("evaluate response"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(analysis["ready"], true);
    assert_eq!(analysis["issues"], json!([]));

    let response = app
        .oneshot(request("GET", "/", None, String::new()))
        .await
        .expect("static response");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "text/html; charset=utf-8"
    );
}

#[cfg(unix)]
#[test]
fn startup_preserves_shared_directory_and_rejects_linked_or_duplicate_credentials() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let directory = tempfile::tempdir().expect("temp directory");
    let static_root = directory.path().join("web/dist");
    fs::create_dir_all(&static_root).expect("static root");
    let nested_data = static_root.join("private-state");
    let nested_config = AppConfig {
        root: directory.path().to_path_buf(),
        data_dir: nested_data.clone(),
        port: PORT,
        python: PathBuf::from("python3"),
    };
    assert!(build_router(nested_config).is_err());
    assert!(!nested_data.exists());

    let shared = directory.path().join("shared");
    fs::create_dir(&shared).expect("shared directory");
    fs::set_permissions(&shared, fs::Permissions::from_mode(0o750)).expect("shared permissions");
    let shared_config = AppConfig {
        root: directory.path().to_path_buf(),
        data_dir: shared.clone(),
        port: PORT,
        python: PathBuf::from("python3"),
    };
    assert!(build_router(shared_config).is_err());
    assert_eq!(
        fs::metadata(&shared)
            .expect("shared metadata")
            .permissions()
            .mode()
            & 0o777,
        0o750
    );

    let linked_data = directory.path().join("linked-data");
    fs::create_dir(&linked_data).expect("linked data directory");
    fs::set_permissions(&linked_data, fs::Permissions::from_mode(0o700))
        .expect("private permissions");
    let key_target = directory.path().join("key-target");
    fs::write(&key_target, "a".repeat(64)).expect("key target");
    symlink(&key_target, linked_data.join("editor.key")).expect("key symlink");
    let linked_config = AppConfig {
        root: directory.path().to_path_buf(),
        data_dir: linked_data,
        port: PORT,
        python: PathBuf::from("python3"),
    };
    assert!(build_router(linked_config).is_err());

    let duplicate_data = directory.path().join("duplicate-keys");
    fs::create_dir(&duplicate_data).expect("duplicate-key directory");
    fs::set_permissions(&duplicate_data, fs::Permissions::from_mode(0o700))
        .expect("private permissions");
    fs::write(duplicate_data.join("editor.key"), "b".repeat(64)).expect("editor key");
    fs::write(duplicate_data.join("viewer.key"), "b".repeat(64)).expect("viewer key");
    let duplicate_config = AppConfig {
        root: directory.path().to_path_buf(),
        data_dir: duplicate_data,
        port: PORT,
        python: PathBuf::from("python3"),
    };
    assert!(build_router(duplicate_config).is_err());

    let linked_db_data = directory.path().join("linked-db");
    fs::create_dir(&linked_db_data).expect("linked-db directory");
    fs::set_permissions(&linked_db_data, fs::Permissions::from_mode(0o700))
        .expect("private permissions");
    let db_target = directory.path().join("db-target");
    fs::write(&db_target, "preserve target").expect("database target");
    symlink(&db_target, linked_db_data.join("ksolve.sqlite3")).expect("database symlink");
    let linked_db_config = AppConfig {
        root: directory.path().to_path_buf(),
        data_dir: linked_db_data,
        port: PORT,
        python: PathBuf::from("python3"),
    };
    assert!(build_router(linked_db_config).is_err());
    assert_eq!(
        fs::read_to_string(db_target).expect("database target content"),
        "preserve target"
    );
}

#[tokio::test]
async fn malformed_analysis_and_handoff_drift_fail_closed() {
    let directory = tempfile::tempdir().expect("temp directory");
    let root = directory.path().to_path_buf();
    fs::create_dir_all(root.join("engine")).expect("engine directory");
    fs::write(
        root.join("engine/evaluate.py"),
        "import json\nprint(json.dumps({'ready': True}))\n",
    )
    .expect("malformed evaluator");
    let config = AppConfig {
        root: root.clone(),
        data_dir: root.join("malformed-data"),
        port: PORT,
        python: PathBuf::from("python3"),
    };
    let app = build_router(config).expect("malformed app");
    let (status, error) = response_json(
        app.oneshot(request(
            "POST",
            "/api/evaluate",
            None,
            project("불완전 응답").to_string(),
        ))
        .await
        .expect("malformed analysis response"),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error["error"]["code"], "service_unavailable");

    let directory = tempfile::tempdir().expect("drift temp directory");
    let root = directory.path().to_path_buf();
    fs::create_dir_all(root.join("engine")).expect("drift engine directory");
    fs::write(
        root.join("engine/evaluate.py"),
        "import json, pathlib, sys\np = json.load(sys.stdin)\nf = pathlib.Path('.calls')\nn = int(f.read_text()) + 1 if f.exists() else 1\nf.write_text(str(n))\nprint(json.dumps({'ready': True, 'issues': [{'step':'project','path':'project.note','code':'note','message':str(n),'blocking':False}], 'baseline': {'total': None, 'unserved': None, 'rate': None}, 'options': []}))\n",
    )
    .expect("drifting evaluator");
    let config = AppConfig {
        root: root.clone(),
        data_dir: root.join("drift-data"),
        port: PORT,
        python: PathBuf::from("python3"),
    };
    let app = build_router(config.clone()).expect("drifting app");
    let editor = token(&config, "editor");
    let viewer = token(&config, "viewer");
    let (status, created) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/projects",
                Some(&editor),
                json!({"project": project("저장 분석")}).to_string(),
            ))
            .await
            .expect("drift create"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let id = created["id"].as_str().expect("id");
    let confirmed = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/finalize"),
            Some(&editor),
            json!({"revision": 1}).to_string(),
        ))
        .await
        .expect("drift finalize");
    assert_eq!(confirmed.status(), StatusCode::OK);
    let (status, handoff_error) = response_json(
        app.oneshot(request(
            "GET",
            &format!("/api/projects/{id}/handoff"),
            Some(&viewer),
            String::new(),
        ))
        .await
        .expect("drift handoff"),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(handoff_error["error"]["code"], "revision_conflict");
}

#[tokio::test]
async fn handoff_rechecks_latest_version_after_analysis() {
    let directory = tempfile::tempdir().expect("temp directory");
    let root = directory.path().to_path_buf();
    fs::create_dir_all(root.join("engine")).expect("engine directory");
    fs::write(
        root.join("engine/evaluate.py"),
        "import json, pathlib, sys, time\np = json.load(sys.stdin)\nf = pathlib.Path('.calls')\nn = int(f.read_text()) + 1 if f.exists() else 1\nf.write_text(str(n))\nif n == 3: time.sleep(0.3)\nprint(json.dumps({'ready': True, 'issues': [], 'baseline': {'total': None, 'unserved': None, 'rate': None}, 'options': []}))\n",
    )
    .expect("delayed evaluator");
    let config = AppConfig {
        root: root.clone(),
        data_dir: root.join("data"),
        port: PORT,
        python: PathBuf::from("python3"),
    };
    let app = build_router(config.clone()).expect("app");
    let editor = token(&config, "editor");
    let viewer = token(&config, "viewer");
    let (status, created) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/projects",
                Some(&editor),
                json!({"project": project("초기")}).to_string(),
            ))
            .await
            .expect("create"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let id = created["id"].as_str().expect("id").to_owned();
    let finalized = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/finalize"),
            Some(&editor),
            json!({"revision": 1}).to_string(),
        ))
        .await
        .expect("finalize");
    assert_eq!(finalized.status(), StatusCode::OK);

    let handoff_app = app.clone();
    let handoff_path = format!("/api/projects/{id}/handoff");
    let handoff_task = tokio::spawn(async move {
        handoff_app
            .oneshot(request("GET", &handoff_path, Some(&viewer), String::new()))
            .await
            .expect("handoff")
    });
    let counter = root.join(".calls");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while tokio::time::Instant::now() < deadline {
        if tokio::fs::read_to_string(&counter).await.ok().as_deref() == Some("3") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(tokio::fs::read_to_string(&counter).await.unwrap(), "3");

    let updated = app
        .oneshot(request(
            "PUT",
            &format!("/api/projects/{id}"),
            Some(&editor),
            json!({"revision": 2, "project": project("동시 수정")}).to_string(),
        ))
        .await
        .expect("concurrent update");
    assert_eq!(updated.status(), StatusCode::OK);
    let handoff_response = handoff_task.await.expect("handoff task");
    assert_eq!(handoff_response.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn share_link_grants_only_one_confirmed_handoff_and_revoke_closes_tabs() {
    let (_directory, config) = configured_app();
    let app = build_router(config.clone()).expect("app");
    let editor = token(&config, "editor");
    let viewer = token(&config, "viewer");
    let (status, created) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/projects",
                Some(&editor),
                json!({"project": project("공유 대상")}).to_string(),
            ))
            .await
            .expect("create"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let id = created["id"].as_str().expect("id").to_owned();

    let response = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/share-links"),
            Some(&editor),
            json!({"revision": 1, "expiresInSeconds": 600}).to_string(),
        ))
        .await
        .expect("draft link response");
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let finalized = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/finalize"),
            Some(&editor),
            json!({"revision": 1}).to_string(),
        ))
        .await
        .expect("finalize");
    assert_eq!(finalized.status(), StatusCode::OK);

    let response = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/share-links"),
            Some(&editor),
            json!({"revision": 1, "expiresInSeconds": 60}).to_string(),
        ))
        .await
        .expect("stale link response");
    assert_eq!(response.status(), StatusCode::CONFLICT);

    let (status, issued) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                &format!("/api/projects/{id}/share-links"),
                Some(&editor),
                json!({"revision": 2, "expiresInSeconds": 600}).to_string(),
            ))
            .await
            .expect("issue share link"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let link_id = issued["id"].as_str().expect("link id").to_owned();
    let ticket = issued["ticket"].as_str().expect("share ticket").to_owned();
    assert!(ticket.starts_with("share_"));
    assert_eq!(ticket.len(), "share_".len() + 64);
    assert_eq!(issued["revision"], 2);
    assert!(issued["expiresAt"].as_str().unwrap().ends_with('Z'));

    let restarted = build_router(config.clone()).expect("restarted app");
    let response = restarted
        .oneshot(request(
            "POST",
            "/api/session",
            Some(&ticket),
            String::new(),
        ))
        .await
        .expect("share ticket after restart");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let (status, links) = response_json(
        app.clone()
            .oneshot(request(
                "GET",
                &format!("/api/projects/{id}/share-links"),
                Some(&editor),
                String::new(),
            ))
            .await
            .expect("list share links"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(links["links"].as_array().unwrap().len(), 1);
    assert_eq!(links["links"][0]["id"], link_id);
    assert!(links["links"][0].get("ticket").is_none());

    let (status, connected) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/session",
                Some(&ticket),
                String::new(),
            ))
            .await
            .expect("connect share ticket"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let scoped_token = connected["token"].as_str().expect("tab token").to_owned();
    assert!(scoped_token.starts_with("tab_"));
    let (status, session) = response_json(
        app.clone()
            .oneshot(request(
                "GET",
                "/api/session",
                Some(&scoped_token),
                String::new(),
            ))
            .await
            .expect("share session"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(session["role"], "viewer");
    assert_eq!(session["scope"]["type"], "handoff");
    assert_eq!(session["scope"]["projectId"], id);
    assert_eq!(session["scope"]["revision"], 2);
    assert_eq!(session["scope"]["expiresAt"], issued["expiresAt"]);

    let (status, handoff) = response_json(
        app.clone()
            .oneshot(request(
                "GET",
                &format!("/api/projects/{id}/handoff/2"),
                Some(&scoped_token),
                String::new(),
            ))
            .await
            .expect("scoped handoff"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(handoff["revision"], 2);
    assert_eq!(handoff["status"], "confirmed");

    for (method, path, body) in [
        ("GET", "/api/projects".to_owned(), String::new()),
        ("GET", format!("/api/projects/{id}"), String::new()),
        ("GET", format!("/api/projects/{id}/history"), String::new()),
        ("GET", format!("/api/projects/{id}/handoff"), String::new()),
        (
            "GET",
            format!("/api/projects/{id}/handoff/1"),
            String::new(),
        ),
        (
            "POST",
            "/api/projects".to_owned(),
            json!({"project": project("금지된 쓰기")}).to_string(),
        ),
        (
            "PUT",
            format!("/api/projects/{id}"),
            json!({"revision": 2, "project": project("금지된 쓰기")}).to_string(),
        ),
    ] {
        let response = app
            .clone()
            .oneshot(request(method, &path, Some(&scoped_token), body))
            .await
            .expect("blocked scoped request");
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{method} {path}");
    }

    let response = app
        .clone()
        .oneshot(request(
            "GET",
            &format!("/api/projects/{id}/handoff/2"),
            Some(&viewer),
            String::new(),
        ))
        .await
        .expect("global viewer cannot use scoped route");
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let (status, disconnected) = response_json(
        app.clone()
            .oneshot(request(
                "DELETE",
                "/api/session",
                Some(&scoped_token),
                String::new(),
            ))
            .await
            .expect("disconnect scoped session"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(disconnected["ok"], true);

    let response = app
        .clone()
        .oneshot(request(
            "DELETE",
            &format!("/api/projects/{id}/share-links/{link_id}"),
            Some(&editor),
            String::new(),
        ))
        .await
        .expect("revoke share link");
    assert_eq!(response.status(), StatusCode::OK);
    let response = app
        .clone()
        .oneshot(request(
            "POST",
            "/api/session",
            Some(&ticket),
            String::new(),
        ))
        .await
        .expect("revoked ticket");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let response = app
        .oneshot(request(
            "GET",
            &format!("/api/projects/{id}/handoff/2"),
            Some(&scoped_token),
            String::new(),
        ))
        .await
        .expect("revoked tab session");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn new_revision_invalidates_link_and_scoped_tab_session() {
    let (_directory, config) = configured_app();
    let app = build_router(config.clone()).expect("app");
    let editor = token(&config, "editor");
    let (status, created) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/projects",
                Some(&editor),
                json!({"project": project("복원 대상")}).to_string(),
            ))
            .await
            .expect("create"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let id = created["id"].as_str().expect("id").to_owned();
    let confirmed = app
        .clone()
        .oneshot(request(
            "POST",
            &format!("/api/projects/{id}/finalize"),
            Some(&editor),
            json!({"revision": 1}).to_string(),
        ))
        .await
        .expect("finalize");
    assert_eq!(confirmed.status(), StatusCode::OK);
    let (link_status, link) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                &format!("/api/projects/{id}/share-links"),
                Some(&editor),
                json!({"revision": 2, "expiresInSeconds": 600}).to_string(),
            ))
            .await
            .expect("issue link"),
    )
    .await;
    assert_eq!(link_status, StatusCode::CREATED);
    let (_, connected) = response_json(
        app.clone()
            .oneshot(request(
                "POST",
                "/api/session",
                link["ticket"].as_str(),
                String::new(),
            ))
            .await
            .expect("connect link"),
    )
    .await;
    let scoped = connected["token"].as_str().expect("tab token");
    let changed = project("복원 후 새 버전");
    let response = app
        .clone()
        .oneshot(request(
            "PUT",
            &format!("/api/projects/{id}"),
            Some(&editor),
            json!({"revision": 2, "project": changed}).to_string(),
        ))
        .await
        .expect("append new draft");
    assert_eq!(response.status(), StatusCode::OK);
    let response = app
        .clone()
        .oneshot(request(
            "GET",
            &format!("/api/projects/{id}/handoff/2"),
            Some(scoped),
            String::new(),
        ))
        .await
        .expect("invalidated scope");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let (status, links) = response_json(
        app.oneshot(request(
            "GET",
            &format!("/api/projects/{id}/share-links"),
            Some(&editor),
            String::new(),
        ))
        .await
        .expect("empty link list"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(links["links"], json!([]));
}
