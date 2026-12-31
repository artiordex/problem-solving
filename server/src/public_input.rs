/*
 * 파일명: public_input.rs
 * 경로: server/src/public_input.rs
 * 목적: 편집자의 명시 요청으로 로컬 JSON 자료 검사를 수행하고 DB 기록 없이 미리보기만 반환함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

use super::{
    ApiError, AppState, engine_validation_error, parse_strict_json, run_analyzer, validate_project,
};
use axum::{Json, body::Bytes, extract::State, http::HeaderMap};
use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::{process::Command, sync::Semaphore, time::timeout};

static SLOTS: Semaphore = Semaphore::const_new(2);

pub(super) async fn preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    state.require_editor(&headers)?;
    let input = parse_strict_json(&body)?;
    let catalog = match input["action"].as_str() {
        Some("catalog") => true,
        Some("study" | "aggregate") => {
            validate_project(&input["project"])?;
            if input["project"]["mode"] != "public" {
                return Err(ApiError::invalid("공개자료 연구에만 추가할 수 있습니다"));
            }
            false
        }
        _ => return Err(ApiError::invalid("집계 또는 문헌을 선택하세요")),
    };
    if !input["text"].is_string() {
        return Err(ApiError::invalid("검토할 공개 JSON이 필요합니다"));
    }
    let _slot = SLOTS
        .try_acquire()
        .map_err(|_| ApiError::unavailable("다른 자료를 검토 중입니다. 잠시 뒤 다시 시도하세요"))?;
    let failed = || {
        ApiError::unavailable(
            "공개자료를 검사하지 못했습니다. 파일과 로컬 서버의 상태를 확인하세요",
        )
    };
    let mut child = Command::new(&state.config.python)
        .arg("-I")
        .arg(state.config.root.join("scripts/preview_public.py"))
        .current_dir(&state.config.root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed())?;
    let output = timeout(Duration::from_secs(20), run_analyzer(&mut child, &body))
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())?;
    let result = parse_strict_json(&output.stdout).map_err(|_| failed())?;
    if output.status.code() == Some(2) {
        return Err(engine_validation_error(&result));
    }
    if !output.status.success() {
        return Err(failed());
    }
    if catalog {
        if !result["papers"].as_array().is_some_and(|rows| {
            (1..=100).contains(&rows.len())
                && rows.iter().all(|row| {
                    row.as_object().is_some_and(|o| o.len() == 5)
                        && ["id", "title", "locator", "provider", "date"]
                            .iter()
                            .all(|k| row[*k].is_string())
                })
        }) {
            return Err(failed());
        }
    } else {
        validate_project(&result["project"]).map_err(|_| failed())?;
        if result["project"]["mode"] != "public" || !result["counts"].is_object() {
            return Err(failed());
        }
    }
    Ok(Json(result))
}
