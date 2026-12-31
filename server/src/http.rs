// 파일명: http.rs
// 경로: server/src/http.rs
// 목적: 로컬 요청의 허용 출처·본문 한도·캐시와 정적 자산을 관리함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use super::{ApiError, AppState};
use axum::{
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::{
    path::{Component, Path},
    time::{Duration, Instant},
};
use tokio::time::timeout;
use tracing::info;

const BODY_LIMIT: usize = 256 * 1024;
const BODY_DRAIN_LIMIT: usize = 1024 * 1024;
const BODY_DRAIN_TIMEOUT: Duration = Duration::from_millis(300);

pub(super) async fn serve_static(request: Request, state: AppState) -> Response {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return ApiError::new(StatusCode::NOT_FOUND, "not_found", "경로를 찾을 수 없음")
            .into_response();
    }
    let root = state.static_root.clone();
    match tokio::fs::symlink_metadata(&root).await {
        Ok(metadata) if metadata.file_type().is_dir() => {}
        _ => return StatusCode::NOT_FOUND.into_response(),
    }
    let relative = request.uri().path().trim_start_matches('/');
    let mut target = root.clone();
    let mut safe = true;
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => target.push(part),
            Component::CurDir if relative.is_empty() => {}
            _ => safe = false,
        }
    }
    if !safe {
        return StatusCode::NOT_FOUND.into_response();
    }
    if target.is_dir() || relative.is_empty() {
        target = root.join("index.html");
    }
    if !target.exists() && target.extension().is_none() {
        target = root.join("index.html");
    }
    match tokio::fs::symlink_metadata(&target).await {
        Ok(metadata) if metadata.file_type().is_file() => {}
        _ => return StatusCode::NOT_FOUND.into_response(),
    }
    let canonical_root = match tokio::fs::canonicalize(&root).await {
        Ok(path) if path.starts_with(&state.config.root) => path,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let canonical_target = match tokio::fs::canonicalize(&target).await {
        Ok(path) if path.starts_with(&canonical_root) => path,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let content_type = match target.extension().and_then(|extension| extension.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("txt") => "text/plain; charset=utf-8",
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let body = if request.method() == Method::HEAD {
        Body::empty()
    } else {
        match tokio::fs::read(canonical_target).await {
            Ok(bytes) => Body::from(bytes),
            Err(_) => return StatusCode::NOT_FOUND.into_response(),
        }
    };
    let mut response = Response::new(body);
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    // Vite가 내용별로 다른 이름을 붙인 정적 자산만 재사용함
    if relative.starts_with("assets/")
        && matches!(
            target.extension().and_then(|v| v.to_str()),
            Some("woff2" | "js" | "css" | "svg")
        )
        && target
            .file_stem()
            .and_then(|v| v.to_str())
            .is_some_and(|stem| stem.as_bytes().iter().rev().nth(8) == Some(&b'-'))
    {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=31536000, immutable"),
        );
    }
    response
}

pub(super) async fn request_guard(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Response {
    let started = Instant::now();
    let method = request.method().clone();
    let route = route_label(request.uri().path());
    let error = check_host_and_origin(&request, state.config.port);
    let mut response = if let Err(error) = error {
        error.into_response()
    } else {
        let (parts, body) = request.into_parts();
        match timeout(BODY_DRAIN_TIMEOUT, to_bytes(body, BODY_DRAIN_LIMIT)).await {
            Ok(Ok(bytes)) if bytes.len() <= BODY_LIMIT => {
                request = Request::from_parts(parts, Body::from(bytes));
                next.run(request).await
            }
            Ok(Ok(_)) | Ok(Err(_)) | Err(_) => ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "body_too_large",
                "요청 본문은 256 KiB 이하여야 함",
            )
            .into_response(),
        }
    };
    add_security_headers(response.headers_mut());
    info!(method = %method, route, status = response.status().as_u16(), elapsed_ms = started.elapsed().as_millis(), "http request");
    response
}

fn add_security_headers(headers: &mut HeaderMap) {
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        ),
    );
    headers.insert(
        header::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
}

fn route_label(path: &str) -> &'static str {
    match path {
        "/api/health" => "health",
        "/api/readiness" => "readiness",
        "/api/public-input" => "public_input",
        "/api/advisory" => "advisory",
        "/api/demo" => "demo",
        "/api/evaluate" => "evaluate",
        "/api/session" => "session",
        "/api/launch" => "launch",
        "/api/projects" => "projects",
        _ if path.starts_with("/api/projects/") => {
            let segment_count = path.trim_start_matches('/').split('/').count();
            match segment_count {
                3 => "project",
                4 if path.ends_with("/finalize") => "project_finalize",
                4 if path.ends_with("/history") => "project_history",
                4 if path.ends_with("/handoff") => "project_handoff",
                4 if path.ends_with("/share-links") => "share_links",
                5 if path.contains("/share-links/") => "revoke_share_link",
                5 if path.contains("/handoff/") => "handoff_version",
                5 if path.contains("/history/") => "project_history_version",
                6 if path.ends_with("/copy") => "copy_project",
                _ => "project_other",
            }
        }
        _ if path.starts_with("/api") => "api_other",
        _ => "static",
    }
}

fn check_host_and_origin(request: &Request, expected_port: u16) -> Result<(), ApiError> {
    let Some(host) = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "invalid_host",
            "로컬 Host만 허용함",
        ));
    };
    if !allowed_authority(host, expected_port) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "invalid_host",
            "로컬 Host만 허용함",
        ));
    }
    if let Some(origin) = request.headers().get(header::ORIGIN) {
        let origin = origin.to_str().map_err(|_| {
            ApiError::new(
                StatusCode::FORBIDDEN,
                "invalid_origin",
                "동일 출처 요청만 허용함",
            )
        })?;
        if origin != format!("http://127.0.0.1:{expected_port}") {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "invalid_origin",
                "동일 출처 요청만 허용함",
            ));
        }
    }
    Ok(())
}

fn allowed_authority(authority: &str, expected_port: u16) -> bool {
    authority == format!("127.0.0.1:{expected_port}")
}
