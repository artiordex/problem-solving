// 파일명: contract.rs
// 경로: server/src/contract.rs
// 목적: 요청 JSON 중복 필드와 분석·저장 응답의 스키마 및 구역 일치를 검증함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use super::ApiError;
use axum::http::StatusCode;
use serde::{
    Deserialize,
    de::{self, MapAccess, SeqAccess, Visitor},
};
use serde_json::Value;

pub(super) fn parse_project_body(body: &[u8], key: &str, wrapped: bool) -> Result<Value, ApiError> {
    let value = parse_strict_json(body)?;
    let project = if wrapped {
        let object = value
            .as_object()
            .ok_or_else(|| ApiError::bad_request("JSON 객체가 필요함"))?;
        if object.len() != 1 || !object.contains_key(key) {
            return Err(ApiError::invalid("요청에는 project 필드만 포함해야 함"));
        }
        object
            .get(key)
            .cloned()
            .ok_or_else(|| ApiError::bad_request("project 필드가 필요함"))?
    } else {
        value
    };
    validate_project(&project)?;
    Ok(project)
}

pub(super) fn parse_update_body(body: &[u8]) -> Result<(i64, Value), ApiError> {
    let value = parse_strict_json(body)?;
    let object = value
        .as_object()
        .ok_or_else(|| ApiError::bad_request("JSON 객체가 필요함"))?;
    if object.len() != 2 || !object.contains_key("revision") || !object.contains_key("project") {
        return Err(ApiError::invalid(
            "요청에는 revision과 project만 포함해야 함",
        ));
    }
    let revision = object
        .get("revision")
        .and_then(Value::as_i64)
        .filter(|revision| *revision > 0)
        .ok_or_else(|| ApiError::invalid("revision은 양의 정수여야 함"))?;
    let project = object
        .get("project")
        .cloned()
        .ok_or_else(|| ApiError::bad_request("project 필드가 필요함"))?;
    validate_project(&project)?;
    Ok((revision, project))
}

pub(super) fn parse_revision_body(body: &[u8]) -> Result<(i64, Vec<String>), ApiError> {
    let value = parse_strict_json(body)?;
    let object = value
        .as_object()
        .ok_or_else(|| ApiError::bad_request("JSON 객체가 필요함"))?;
    if !object.contains_key("revision") || object.keys().any(|k| k != "revision" && k != "reviewed")
    {
        return Err(ApiError::invalid(
            "요청에는 revision과 선택 항목 reviewed만 포함해야 함",
        ));
    }
    let reviewed = match object.get("reviewed") {
        None => Vec::new(),
        Some(value) => value
            .as_array()
            .filter(|a| a.len() <= 251)
            .ok_or_else(|| ApiError::invalid("재검토 목록 형식을 확인하세요"))?
            .iter()
            .map(|k| {
                k.as_str()
                    .filter(|s| s.len() <= 48)
                    .map(str::to_string)
                    .ok_or_else(|| ApiError::invalid("재검토 대상이 올바르지 않습니다"))
            })
            .collect::<Result<Vec<_>, _>>()?,
    };
    let revision = value
        .get("revision")
        .and_then(Value::as_i64)
        .filter(|revision| *revision > 0)
        .ok_or_else(|| ApiError::invalid("revision은 양의 정수여야 함"))?;
    Ok((revision, reviewed))
}

pub(super) fn parse_strict_json(body: &[u8]) -> Result<Value, ApiError> {
    serde_json::from_slice::<UniqueJson>(body)
        .map(|value| value.0)
        .map_err(|error| {
            if error.to_string().contains("duplicate JSON key") {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_json",
                    "JSON 객체에 중복 필드가 있음",
                )
            } else {
                ApiError::bad_request("JSON 본문을 읽을 수 없음")
            }
        })
}

struct UniqueJson(Value);

impl<'de> Deserialize<'de> for UniqueJson {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct UniqueVisitor;

        impl<'de> Visitor<'de> for UniqueVisitor {
            type Value = UniqueJson;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("JSON 값")
            }

            fn visit_bool<E>(self, value: bool) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::Bool(value)))
            }

            fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::Number(value.into())))
            }

            fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::Number(value.into())))
            }

            fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E>
            where
                E: de::Error,
            {
                serde_json::Number::from_f64(value)
                    .map(|number| UniqueJson(Value::Number(number)))
                    .ok_or_else(|| E::custom("JSON number is not finite"))
            }

            fn visit_str<E>(self, value: &str) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::String(value.to_owned())))
            }

            fn visit_string<E>(self, value: String) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::String(value)))
            }

            fn visit_none<E>(self) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::Null))
            }

            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::Null))
            }

            fn visit_some<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
            where
                D: serde::Deserializer<'de>,
            {
                UniqueJson::deserialize(deserializer)
            }

            fn visit_seq<A>(self, mut sequence: A) -> Result<Self::Value, A::Error>
            where
                A: SeqAccess<'de>,
            {
                let mut values = Vec::new();
                while let Some(value) = sequence.next_element::<UniqueJson>()? {
                    values.push(value.0);
                }
                Ok(UniqueJson(Value::Array(values)))
            }

            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: MapAccess<'de>,
            {
                let mut values = serde_json::Map::new();
                while let Some((key, value)) = map.next_entry::<String, UniqueJson>()? {
                    if values.contains_key(&key) {
                        return Err(de::Error::custom("duplicate JSON key"));
                    }
                    values.insert(key, value.0);
                }
                Ok(UniqueJson(Value::Object(values)))
            }
        }

        deserializer.deserialize_any(UniqueVisitor)
    }
}

pub(super) fn validate_project(project: &Value) -> Result<(), ApiError> {
    if !project.is_object() {
        return Err(ApiError::invalid("Project는 JSON 객체여야 함"));
    }
    let _ = project_fields(project)?;
    Ok(())
}

pub(super) fn project_fields(project: &Value) -> Result<[String; 4], ApiError> {
    let names = ["title", "region", "dong", "field"];
    let mut values = Vec::with_capacity(names.len());
    for name in names {
        let value = project
            .get(name)
            .and_then(Value::as_str)
            .filter(|value| value.chars().count() <= 200)
            .ok_or_else(|| ApiError::invalid(format!("{name}은 200자 이하 문자열이어야 함")))?;
        values.push(value.to_owned());
    }
    values
        .try_into()
        .map_err(|_| ApiError::invalid("요약 정보를 읽을 수 없음"))
}

pub(super) fn validate_analysis(project: &Value, analysis: &Value) -> Result<(), ApiError> {
    let invalid = || ApiError::unavailable("분석 엔진 Analysis 응답의 구조가 올바르지 않음");
    if !has_exact_keys(analysis, &["ready", "issues", "baseline", "options"]) {
        return Err(invalid());
    }
    let Some(ready) = analysis.get("ready").and_then(Value::as_bool) else {
        return Err(invalid());
    };
    let Some(issues) = analysis.get("issues").and_then(Value::as_array) else {
        return Err(invalid());
    };
    let mut has_blocking_issue = false;
    for issue in issues {
        if !has_exact_keys(issue, &["step", "path", "code", "message", "blocking"])
            || !["step", "path", "code", "message"]
                .iter()
                .all(|key| issue.get(key).and_then(Value::as_str).is_some())
        {
            return Err(invalid());
        }
        let Some(blocking) = issue.get("blocking").and_then(Value::as_bool) else {
            return Err(invalid());
        };
        has_blocking_issue |= blocking;
    }
    if ready == has_blocking_issue {
        return Err(invalid());
    }

    let Some(baseline) = analysis.get("baseline") else {
        return Err(invalid());
    };
    if !has_exact_keys(baseline, &["total", "unserved", "rate"])
        || !is_optional_count(baseline.get("total"))
        || !is_optional_count(baseline.get("unserved"))
        || !is_optional_rate(baseline.get("rate"))
    {
        return Err(invalid());
    }

    let Some(project_options) = project.get("options").and_then(Value::as_array) else {
        return Err(invalid());
    };
    let Some(project_zones) = project.get("zones").and_then(Value::as_array) else {
        return Err(invalid());
    };
    let Some(options) = analysis.get("options").and_then(Value::as_array) else {
        return Err(invalid());
    };
    if options.len() != project_options.len() {
        return Err(invalid());
    }
    for (result, source) in options.iter().zip(project_options) {
        if !has_exact_keys(
            result,
            &[
                "id",
                "verified",
                "affordable",
                "reached",
                "remaining",
                "equity",
                "zones",
            ],
        ) || result.get("id") != source.get("id")
            || result.get("verified").and_then(Value::as_bool).is_none()
            || !is_optional_bool(result.get("affordable"))
            || !is_optional_count(result.get("reached"))
            || !is_optional_count(result.get("remaining"))
            || !is_optional_rate(result.get("equity"))
        {
            return Err(invalid());
        }
        let Some(zone_results) = result.get("zones").and_then(Value::as_array) else {
            return Err(invalid());
        };
        if zone_results.len() != project_zones.len() {
            return Err(invalid());
        }
        for (zone_result, source_zone) in zone_results.iter().zip(project_zones) {
            if !has_exact_keys(zone_result, &["id", "reached", "remaining", "rate"])
                || zone_result.get("id") != source_zone.get("id")
                || !is_optional_count(zone_result.get("reached"))
                || !is_optional_count(zone_result.get("remaining"))
                || !is_optional_rate(zone_result.get("rate"))
            {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

fn has_exact_keys(value: &Value, keys: &[&str]) -> bool {
    value.as_object().is_some_and(|object| {
        object.len() == keys.len() && keys.iter().all(|key| object.contains_key(*key))
    })
}

fn is_optional_count(value: Option<&Value>) -> bool {
    value.is_some_and(|value| value.is_null() || value.as_u64().is_some())
}

fn is_optional_rate(value: Option<&Value>) -> bool {
    value.is_some_and(|value| {
        value.is_null()
            || value
                .as_f64()
                .is_some_and(|number| (0.0..=100.0).contains(&number))
    })
}

fn is_optional_bool(value: Option<&Value>) -> bool {
    value.is_some_and(|value| value.is_null() || value.as_bool().is_some())
}

pub(super) fn engine_validation_error(response: &Value) -> ApiError {
    if !has_exact_keys(response, &["error"]) {
        return ApiError::unavailable("분석 엔진 검증 오류 응답의 구조가 올바르지 않음");
    }
    let Some(detail) = response.get("error") else {
        return ApiError::unavailable("분석 엔진 검증 오류 응답의 구조가 올바르지 않음");
    };
    if !has_exact_keys(detail, &["code", "message"]) {
        return ApiError::unavailable("분석 엔진 검증 오류 응답의 구조가 올바르지 않음");
    }
    let code = detail.get("code").and_then(Value::as_str);
    let message = detail.get("message").and_then(Value::as_str);
    match (code, message) {
        (Some(code), Some(message))
            if !code.is_empty()
                && code.len() <= 64
                && code
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
                && message.chars().count() <= 300 =>
        {
            ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, code, message.to_owned())
        }
        _ => ApiError::unavailable("분석 엔진이 검증 오류를 올바르게 반환하지 않음"),
    }
}
