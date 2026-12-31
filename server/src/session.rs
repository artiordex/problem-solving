/*
=============================================================================
파일명: session.rs
경로: server/src/session.rs
목적: 탭 세션과 연구별 만료·취소 열람 링크를 서버 메모리에서 관리함
작성자: AI전략팀
작성일: 2026-12-27
수정일: 2026-12-27
=============================================================================
*/

use super::{ApiError, AppState, Role};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

const GLOBAL_TAB_LIMIT: usize = 64;
const SHARE_TAB_LIMIT: usize = 64;
const LINK_LIMIT: usize = 64;
const GLOBAL_TAB_TTL: Duration = Duration::from_secs(12 * 60 * 60);

#[derive(Clone, Copy, Eq, PartialEq)]
enum Kind {
    Launch,
    Session,
    ShareLink,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Scope {
    Global,
    Handoff {
        project_id: String,
        revision: i64,
        link_id: String,
        expires_at: String,
    },
}

#[derive(Clone)]
pub(super) struct Access {
    pub role: Role,
    pub scope: Scope,
}

#[derive(Clone)]
struct Grant {
    kind: Kind,
    access: Access,
    deadline: Instant,
}

#[derive(Default)]
pub(super) struct Sessions(Mutex<HashMap<String, Grant>>);

#[derive(Debug, Serialize)]
pub(super) struct LinkSummary {
    id: String,
    revision: i64,
    #[serde(rename = "expiresAt")]
    expires_at: String,
}

pub(super) struct IssuedLink {
    pub id: String,
    pub revision: i64,
    pub expires_at: String,
    pub ticket: String,
}

fn invalid() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "접근키 또는 연결 코드가 올바르지 않거나 만료되었습니다. 다시 연결하세요",
    )
}

fn capacity(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "session_limit", message)
}

impl Sessions {
    fn prune(grants: &mut HashMap<String, Grant>, now: Instant) {
        grants.retain(|_, grant| grant.deadline > now);
        let links = grants
            .values()
            .filter(|grant| grant.kind == Kind::ShareLink)
            .filter_map(|grant| match &grant.access.scope {
                Scope::Handoff { link_id, .. } => Some(link_id.clone()),
                Scope::Global => None,
            })
            .collect::<HashSet<_>>();
        grants.retain(|_, grant| match &grant.access.scope {
            Scope::Global => true,
            Scope::Handoff { link_id, .. } => links.contains(link_id),
        });
    }

    fn random_token(prefix: &str) -> String {
        format!(
            "{prefix}{}{}",
            Uuid::new_v4().simple(),
            Uuid::new_v4().simple()
        )
    }

    fn issue_launch(&self, role: Role) -> Result<String, ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        let now = Instant::now();
        Self::prune(&mut grants, now);
        let token = Self::random_token("launch_");
        grants.insert(
            token.clone(),
            Grant {
                kind: Kind::Launch,
                access: Access {
                    role,
                    scope: Scope::Global,
                },
                deadline: now + Duration::from_secs(60),
            },
        );
        Ok(token)
    }

    fn take_launch(&self, candidate: &str) -> Result<Role, ApiError> {
        if !candidate.starts_with("launch_") {
            return Err(invalid());
        }
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        Self::prune(&mut grants, Instant::now());
        let grant = grants.remove(candidate).ok_or_else(invalid)?;
        if grant.kind != Kind::Launch {
            return Err(invalid());
        }
        Ok(grant.access.role)
    }

    fn issue_session_locked(
        grants: &mut HashMap<String, Grant>,
        access: Access,
        parent_deadline: Option<Instant>,
        now: Instant,
    ) -> Result<String, ApiError> {
        let scoped = matches!(access.scope, Scope::Handoff { .. });
        let active = grants
            .values()
            .filter(|grant| grant.kind == Kind::Session && grant.access.role == access.role)
            .filter(|grant| matches!(grant.access.scope, Scope::Handoff { .. }) == scoped)
            .count();
        let limit = if scoped {
            SHARE_TAB_LIMIT
        } else {
            GLOBAL_TAB_LIMIT
        };
        if active >= limit {
            return Err(capacity(if scoped {
                "공유 링크 연결 탭이 64개입니다. 다른 탭을 닫고 다시 연결하세요"
            } else {
                "같은 역할의 연결 탭이 64개입니다. 다른 탭의 연결을 해제하세요"
            }));
        }
        let deadline = parent_deadline
            .map(|limit| limit.min(now + GLOBAL_TAB_TTL))
            .unwrap_or(now + GLOBAL_TAB_TTL);
        let token = Self::random_token("tab_");
        grants.insert(
            token.clone(),
            Grant {
                kind: Kind::Session,
                access,
                deadline,
            },
        );
        Ok(token)
    }

    fn issue_session(&self, role: Role) -> Result<String, ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        let now = Instant::now();
        Self::prune(&mut grants, now);
        Self::issue_session_locked(
            &mut grants,
            Access {
                role,
                scope: Scope::Global,
            },
            None,
            now,
        )
    }

    fn connect_share(&self, candidate: &str) -> Result<String, ApiError> {
        if !candidate.starts_with("share_") {
            return Err(invalid());
        }
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        let now = Instant::now();
        Self::prune(&mut grants, now);
        let grant = grants.get(candidate).cloned().ok_or_else(invalid)?;
        if grant.kind != Kind::ShareLink {
            return Err(invalid());
        }
        Self::issue_session_locked(&mut grants, grant.access, Some(grant.deadline), now)
    }

    pub(super) fn issue_share_link(
        &self,
        project_id: String,
        revision: i64,
        ttl: Duration,
    ) -> Result<IssuedLink, ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        let now = Instant::now();
        Self::prune(&mut grants, now);
        if grants
            .values()
            .filter(|grant| grant.kind == Kind::ShareLink)
            .count()
            >= LINK_LIMIT
        {
            return Err(capacity(
                "활성 열람 링크가 64개입니다. 기존 링크를 철회한 뒤 다시 발급하세요",
            ));
        }
        let expiry = Utc::now()
            + chrono::Duration::from_std(ttl)
                .map_err(|_| ApiError::invalid("링크 만료 시간이 올바르지 않음"))?;
        let expires_at = expiry.to_rfc3339_opts(SecondsFormat::Millis, true);
        let id = format!("link_{}", Uuid::new_v4().simple());
        let ticket = Self::random_token("share_");
        let access = Access {
            role: Role::Viewer,
            scope: Scope::Handoff {
                project_id,
                revision,
                link_id: id.clone(),
                expires_at: expires_at.clone(),
            },
        };
        grants.insert(
            ticket.clone(),
            Grant {
                kind: Kind::ShareLink,
                access,
                deadline: now + ttl,
            },
        );
        Ok(IssuedLink {
            id,
            revision,
            expires_at,
            ticket,
        })
    }

    pub(super) fn list_project_links(
        &self,
        project_id: &str,
    ) -> Result<Vec<LinkSummary>, ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        Self::prune(&mut grants, Instant::now());
        let mut links = grants
            .values()
            .filter(|grant| grant.kind == Kind::ShareLink)
            .filter_map(|grant| match &grant.access.scope {
                Scope::Handoff {
                    project_id: linked_project,
                    revision,
                    link_id,
                    expires_at,
                } if linked_project == project_id => Some(LinkSummary {
                    id: link_id.clone(),
                    revision: *revision,
                    expires_at: expires_at.clone(),
                }),
                _ => None,
            })
            .collect::<Vec<_>>();
        links.sort_by(|left, right| left.expires_at.cmp(&right.expires_at));
        Ok(links)
    }

    pub(super) fn revoke_project_link(
        &self,
        project_id: &str,
        link_id: &str,
    ) -> Result<(), ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        let ticket = grants
            .iter()
            .find_map(|(ticket, grant)| match &grant.access.scope {
                Scope::Handoff {
                    project_id: linked_project,
                    link_id: linked_id,
                    ..
                } if grant.kind == Kind::ShareLink
                    && linked_project == project_id
                    && linked_id == link_id =>
                {
                    Some(ticket.clone())
                }
                _ => None,
            });
        let Some(ticket) = ticket else {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "열람 링크를 찾을 수 없음",
            ));
        };
        grants.remove(&ticket);
        grants.retain(|_, grant| match &grant.access.scope {
            Scope::Handoff {
                link_id: linked_id, ..
            } => linked_id != link_id,
            Scope::Global => true,
        });
        Ok(())
    }

    pub(super) fn revoke_project_links(&self, project_id: &str) -> Result<(), ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        let link_ids = grants
            .values()
            .filter(|grant| grant.kind == Kind::ShareLink)
            .filter_map(|grant| match &grant.access.scope {
                Scope::Handoff {
                    project_id: linked_project,
                    link_id,
                    ..
                } if linked_project == project_id => Some(link_id.clone()),
                _ => None,
            })
            .collect::<HashSet<_>>();
        grants.retain(|_, grant| match &grant.access.scope {
            Scope::Handoff { link_id, .. } => !link_ids.contains(link_id),
            Scope::Global => true,
        });
        Ok(())
    }

    pub(super) fn resolve(&self, candidate: &str) -> Result<Access, ApiError> {
        let mut grants = self.0.lock().map_err(|_| invalid())?;
        Self::prune(&mut grants, Instant::now());
        let grant = grants.get(candidate).ok_or_else(invalid)?;
        if grant.kind != Kind::Session {
            return Err(invalid());
        }
        Ok(grant.access.clone())
    }
}

// 로컬 실행 도우미만 장기 키로 60초짜리 일회용 코드를 발급받음
pub(super) async fn launch(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let role = state.key_role(AppState::bearer(&headers)?)?;
    Ok(Json(json!({"ticket":state.sessions.issue_launch(role)?})))
}

pub(super) async fn connect(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let candidate = AppState::bearer(&headers)?;
    let token = if candidate.starts_with("launch_") {
        let role = state.sessions.take_launch(candidate)?;
        state.sessions.issue_session(role)?
    } else if candidate.starts_with("share_") {
        state.sessions.connect_share(candidate)?
    } else {
        let role = state.key_role(candidate)?;
        state.sessions.issue_session(role)?
    };
    Ok(Json(json!({"token":token})))
}

pub(super) async fn disconnect(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let candidate = AppState::bearer(&headers)?;
    if !candidate.starts_with("tab_") {
        return Err(invalid());
    }
    state
        .sessions
        .0
        .lock()
        .map_err(|_| invalid())?
        .remove(candidate);
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_tickets_are_single_use_and_role_scoped() {
        let sessions = Sessions::default();
        let ticket = sessions.issue_launch(Role::Viewer).unwrap();
        assert!(sessions.resolve(&ticket).is_err());
        assert_eq!(sessions.take_launch(&ticket).unwrap(), Role::Viewer);
        assert!(sessions.take_launch(&ticket).is_err());
    }

    #[test]
    fn share_ticket_sessions_are_scoped_reusable_and_revocable() {
        let sessions = Sessions::default();
        let link = sessions
            .issue_share_link("study-1".to_owned(), 7, Duration::from_secs(600))
            .unwrap();
        assert!(link.ticket.starts_with("share_"));
        assert_eq!(link.ticket.len(), "share_".len() + 64);
        assert!(!link.ticket.contains("study-1"));
        let first = sessions.connect_share(&link.ticket).unwrap();
        let second = sessions.connect_share(&link.ticket).unwrap();
        let access = sessions.resolve(&first).unwrap();
        assert_eq!(access.role, Role::Viewer);
        assert_eq!(
            access.scope,
            Scope::Handoff {
                project_id: "study-1".to_owned(),
                revision: 7,
                link_id: link.id.clone(),
                expires_at: link.expires_at.clone(),
            }
        );
        assert_eq!(sessions.list_project_links("study-1").unwrap().len(), 1);
        sessions.revoke_project_link("study-1", &link.id).unwrap();
        assert!(sessions.resolve(&first).is_err());
        assert!(sessions.resolve(&second).is_err());
        assert!(sessions.connect_share(&link.ticket).is_err());
        assert!(sessions.list_project_links("study-1").unwrap().is_empty());
    }

    #[test]
    fn shares_expire_and_scoped_tabs_do_not_consume_global_viewer_quota() {
        let sessions = Sessions::default();
        for _ in 0..GLOBAL_TAB_LIMIT {
            sessions.issue_session(Role::Viewer).unwrap();
        }
        let link = sessions
            .issue_share_link("study-2".to_owned(), 3, Duration::from_millis(1))
            .unwrap();
        let scoped = sessions.connect_share(&link.ticket).unwrap();
        assert_eq!(sessions.resolve(&scoped).unwrap().role, Role::Viewer);
        std::thread::sleep(Duration::from_millis(5));
        assert!(sessions.resolve(&scoped).is_err());
        assert!(sessions.list_project_links("study-2").unwrap().is_empty());
    }

    #[test]
    fn share_sessions_have_an_independent_64_tab_limit() {
        let sessions = Sessions::default();
        let link = sessions
            .issue_share_link("study-3".to_owned(), 1, Duration::from_secs(600))
            .unwrap();
        for _ in 0..SHARE_TAB_LIMIT {
            sessions.connect_share(&link.ticket).unwrap();
        }
        assert!(sessions.connect_share(&link.ticket).is_err());
        sessions.issue_session(Role::Viewer).unwrap();
    }
}
