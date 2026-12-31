/*
 * 파일명: review.rs
 * 경로: server/src/review.rs
 * 목적: 연결 근거와 관측값이 바뀐 경우 영향 범위를 산출하고 버전별 재검토를 강제함
 * 작성자: AI전략팀
 * 작성일: 2026-12-27
 * 수정일: 2026-12-27
 */

use super::{ApiError, Record};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Reason {
    Source,
    Context,
    Baseline,
    Estimate,
    Comparison,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Item {
    key: String,
    reason: Reason,
    since: i64,
}

fn rows<'a>(project: &'a Value, group: &str) -> BTreeMap<&'a str, &'a Value> {
    project[group]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["id"].as_str().map(|id| (id, row)))
        .collect()
}

fn present(project: &Value, key: &str) -> bool {
    if key == "decision" {
        return project["decision"]["optionId"]
            .as_str()
            .is_some_and(|s| !s.is_empty());
    }
    let Some((group, id)) = key.split_once('/') else {
        return false;
    };
    matches!(group, "zones" | "causes" | "options")
        && project[group]
            .as_array()
            .is_some_and(|list| list.iter().any(|r| r["id"] == id))
}

pub(super) fn validate(items: &[Item], project: &Value, revision: i64) -> bool {
    let mut unique = BTreeSet::new();
    items.len() <= 251
        && items.iter().all(|it| {
            it.since >= 1
                && it.since <= revision
                && present(project, &it.key)
                && unique.insert(&it.key)
        })
}

pub(super) fn affected(before: &Record, next: &Value) -> Vec<Item> {
    let prev = &before.project;
    let since = before.summary.revision + 1;
    let mut pending = BTreeMap::new();
    if before.summary.status == "draft" {
        for item in &before.review {
            if present(next, &item.key) {
                pending.insert(item.key.clone(), item.clone());
            }
        }
    }
    let old_sources = rows(prev, "sources");
    let new_sources = rows(next, "sources");
    let changed_source = |old: &Value, new: &Value| {
        let current = new["sourceId"].as_str().unwrap_or_default();
        old["sourceId"] != new["sourceId"]
            || (!current.is_empty() && old_sources.get(current) != new_sources.get(current))
    };
    let geography = ["region", "dong", "boundary", "date", "denominator"]
        .iter()
        .any(|k| prev[*k] != next[*k]);
    let context = geography || prev["problem"] != next["problem"] || prev["field"] != next["field"];
    let old_zones = rows(prev, "zones");
    let new_zones = rows(next, "zones");
    let baseline = old_zones != new_zones;
    let mut zone_change = geography || baseline;
    let causes_changed = rows(prev, "causes") != rows(next, "causes");
    let had_selection = prev["decision"]["optionId"]
        .as_str()
        .is_some_and(|s| !s.is_empty());
    let mut implication = false;
    // 1차 관측 근거가 바뀌면 기존 구역별 수치는 보존하되 이를 사용한 추정도 재검토함
    for group in ["zones", "causes", "options"] {
        let previous = rows(prev, group);
        for (id, new) in rows(next, group) {
            let key = format!("{group}/{id}");
            let Some(old) = previous.get(id) else {
                // 새 초안 입력은 이전 선택안에 영향을 줄 때만 기존 재검토 규칙에 넣음
                if !had_selection {
                    continue;
                }
                let reason = match group {
                    "zones" => Some(Reason::Baseline),
                    "causes" => Some(Reason::Context),
                    "options" => Some(Reason::Estimate),
                    _ => None,
                };
                if let Some(reason) = reason {
                    if group == "zones" {
                        zone_change = true;
                    }
                    implication = true;
                    pending.insert(key.clone(), Item { key, reason, since });
                }
                continue;
            };
            let cause_changed = group == "causes"
                && (old["text"] != new["text"] || old["question"] != new["question"]);
            // reach는 관측 구역값과 분리된 대안별 추정 입력임
            let reach_changed = group == "options" && old["reach"] != new["reach"];
            let reason = if changed_source(old, new) {
                Some(Reason::Source)
            } else if geography || (group != "zones" && context) || cause_changed {
                Some(Reason::Context)
            } else if (group == "zones" && *old != new) || (group == "options" && zone_change) {
                Some(Reason::Baseline)
            } else if reach_changed
                || (group == "options"
                    && (old["assumption"] != new["assumption"]
                        || old["limitation"] != new["limitation"]
                        || prev["period"] != next["period"]
                        || old["period"] != new["period"]))
            {
                Some(Reason::Estimate)
            } else {
                None
            };
            if let Some(reason) = reason {
                if group == "zones" {
                    zone_change = true;
                }
                implication = true;
                pending.insert(key.clone(), Item { key, reason, since });
            }
        }
    }
    if had_selection
        && present(next, "decision")
        && (implication
            || zone_change
            || prev["budget"] != next["budget"]
            || prev["period"] != next["period"]
            || rows(prev, "options") != rows(next, "options")
            || causes_changed
            || prev["decision"]["optionId"] != next["decision"]["optionId"])
    {
        let key = "decision".to_string();
        pending.insert(
            key.clone(),
            Item {
                key,
                reason: Reason::Comparison,
                since,
            },
        );
    }
    pending.into_values().collect()
}

pub(super) fn for_copy(before: &Record, next: &Value) -> Vec<Item> {
    affected(before, next)
        .into_iter()
        .map(|mut item| {
            item.since = 1;
            item
        })
        .collect()
}

pub(super) fn require_ack(items: &[Item], received: &[String]) -> Result<(), ApiError> {
    let keys: BTreeSet<_> = items.iter().map(|it| &it.key).collect();
    let ack: BTreeSet<_> = received.iter().collect();
    if keys != ack || received.len() != keys.len() {
        return Err(ApiError::invalid(
            "근거나 비교 조건이 변경되었습니다. 영향받은 항목을 모두 다시 확인하세요",
        ));
    }
    Ok(())
}
