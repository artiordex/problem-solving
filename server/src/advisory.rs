/*
 * 파일명: advisory.rs
 * 경로: server/src/advisory.rs
 * 목적: 편집자 요청에서만 선택한 근거를 로컬 제안기로 전달하고 검토 가능한 초안을 반환함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

use super::{ApiError, AppState, engine_validation_error, parse_strict_json, run_analyzer};
use axum::{Json, body::Bytes, extract::State, http::HeaderMap};
use serde_json::{Value, json};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{process::Command, sync::Semaphore, time::timeout};

// 제안 생성은 진단·저장 작업과 동시성 한도를 공유하지 않음
static SLOTS: Semaphore = Semaphore::const_new(1);
const MODEL: &str = "gpt-oss:20b";

fn interpreter(state: &AppState) -> Option<PathBuf> {
    if std::env::var("KSOLVE_LOCAL_AI").as_deref() != Ok("1") {
        return None;
    }
    let configured = std::env::var_os("KSOLVE_TOOLKIT_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| state.config.python.clone());
    if configured.is_absolute() && configured.is_file() {
        Some(configured)
    } else {
        None
    }
}

pub(super) async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    state.require_editor(&headers)?;
    Ok(Json(
        json!({"enabled":interpreter(&state).is_some(),"model":MODEL}),
    ))
}

fn valid_response(result: &Value, ids: &[Value]) -> bool {
    let Some(ideas) = result["ideas"].as_array() else {
        return false;
    };
    result["model"] == MODEL
        && result.as_object().is_some_and(|v| v.len() == 2)
        && ideas.len() == ids.len()
        && ideas.iter().zip(ids).all(|(idea, id)| {
            idea.as_object().is_some_and(|v| v.len() == 8)
                && idea["sourceId"] == *id
                && [
                    "group",
                    "hypothesis",
                    "question",
                    "name",
                    "assumption",
                    "limitation",
                    "pilot",
                ]
                .iter()
                .all(|k| {
                    idea[*k]
                        .as_str()
                        .is_some_and(|v| !v.trim().is_empty() && v.chars().count() <= 180)
                })
        })
}

pub(super) async fn suggest(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    state.require_editor(&headers)?;
    let Some(python) = interpreter(&state) else {
        return Err(ApiError::unavailable(
            "로컬 제안 도구가 설정되지 않았습니다",
        ));
    };
    let input = parse_strict_json(&body)?;
    let ids = input["sourceIds"]
        .as_array()
        .filter(|v| (1..=2).contains(&v.len()) && v.iter().all(Value::is_string))
        .ok_or_else(|| ApiError::invalid("근거 자료를 한두 건 선택하세요"))?;
    if !input.as_object().is_some_and(|v| v.len() == 2) || !input["project"].is_object() {
        return Err(ApiError::invalid("제안 요청 형식을 확인하세요"));
    }
    let unavailable = || {
        ApiError::unavailable(
            "로컬 제안 도구를 실행하지 못했습니다. Toolkit과 로컬 모델 상태를 확인하세요",
        )
    };
    let _slot = SLOTS.try_acquire().map_err(|_| {
        ApiError::unavailable("다른 제안을 만들고 있습니다. 잠시 뒤 다시 시도하세요")
    })?;
    let mut child = Command::new(python)
        .env_clear()
        .env("KSOLVE_LOCAL_AI", "1")
        .env("PATH", "/usr/bin:/bin")
        .arg("-I")
        .arg(state.config.root.join("engine/advisory.py"))
        .current_dir(&state.config.root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| unavailable())?;
    let output = timeout(Duration::from_secs(100), run_analyzer(&mut child, &body))
        .await
        .map_err(|_| {
            ApiError::unavailable("로컬 제안 요청 시간이 초과되었습니다. 입력은 그대로입니다")
        })?
        .map_err(|_| unavailable())?;
    if output.stdout.len() > 32768 {
        return Err(unavailable());
    }
    let result = parse_strict_json(&output.stdout).map_err(|_| unavailable())?;
    if output.status.code() == Some(2) {
        return Err(engine_validation_error(&result));
    }
    if !output.status.success() || !valid_response(&result, ids) {
        return Err(unavailable());
    }
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suggestion_cannot_return_budget_or_unselected_source() {
        let ids = vec![json!("trial")];
        let mut payload = json!({"model":MODEL,"ideas":[{
          "group":"이동","hypothesis":"거리가 멀 수 있음","question":"더 먼 곳일까?",
          "name":"방문형 쉼터","assumption":"이동할 수 있음","limitation":"거리 미확인",
          "pilot":"두 곳을 비교함","sourceId":"trial"
        }]});
        assert!(valid_response(&payload, &ids));
        assert!(!valid_response(&payload, &[json!("other")]));
        payload["ideas"][0]["cost"] = json!(20);
        assert!(!valid_response(&payload, &ids));
    }
}
