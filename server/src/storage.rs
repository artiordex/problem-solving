// 파일명: storage.rs
// 경로: server/src/storage.rs
// 목적: SQLite 버전과 최신 요약을 원자적으로 저장하고 읽을 때 일치 여부를 검사함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use super::{
    ApiError, AppState, Record, Summary,
    contract::{project_fields, validate_analysis},
    local::{set_existing_file_permissions, set_file_mode},
};
use axum::http::StatusCode;
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    path::Path,
    time::Duration,
};
use tracing::warn;

pub(super) fn summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Summary> {
    Ok(Summary {
        id: row.get(0)?,
        revision: row.get(1)?,
        status: row.get(2)?,
        updated_at: row.get(3)?,
        title: row.get(4)?,
        region: row.get(5)?,
        dong: row.get(6)?,
        field: row.get(7)?,
    })
}

pub(super) async fn run_db<T, F>(state: &AppState, operation: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, ApiError> + Send + 'static,
{
    let path = state.db_path.clone();
    tokio::task::spawn_blocking(move || {
        let mut connection = open_connection(&path)?;
        operation(&mut connection)
    })
    .await
    .map_err(|_| ApiError::unavailable("SQLite 작업을 완료할 수 없음"))?
}

pub(super) fn initialize_database(path: &Path) -> Result<(), ApiError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => {}
        Ok(_) => {
            return Err(ApiError::unavailable(
                "SQLite 경로는 심볼릭 링크가 아닌 일반 파일이어야 함",
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            set_file_mode(&mut options, 0o600);
            match options.open(path) {
                Ok(file) => drop(file),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    let metadata = fs::symlink_metadata(path)
                        .map_err(|_| ApiError::unavailable("SQLite 경로를 확인할 수 없음"))?;
                    if !metadata.file_type().is_file() {
                        return Err(ApiError::unavailable(
                            "SQLite 경로는 심볼릭 링크가 아닌 일반 파일이어야 함",
                        ));
                    }
                }
                Err(error) => {
                    return Err(ApiError::unavailable(format!(
                        "SQLite 파일 생성 실패: {error}"
                    )));
                }
            }
        }
        Err(_) => return Err(ApiError::unavailable("SQLite 경로를 확인할 수 없음")),
    }
    set_existing_file_permissions(path)
        .map_err(|_| ApiError::unavailable("SQLite 파일 권한 설정 실패"))?;
    let mut connection = open_connection(path)?;
    connection
        .pragma_update(None, "journal_mode", "WAL")
        .map_err(db_error)?;
    connection
        .pragma_update(None, "synchronous", "FULL")
        .map_err(db_error)?;
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS projects (
                 id TEXT PRIMARY KEY,
                 current_revision INTEGER NOT NULL CHECK (current_revision > 0),
                 status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed')),
                 updated_at TEXT NOT NULL,
                 title TEXT NOT NULL,
                 region TEXT NOT NULL,
                 dong TEXT NOT NULL,
                 field TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS projects_updated_at_idx ON projects(updated_at DESC, id ASC);
             CREATE TABLE IF NOT EXISTS versions (
                 project_id TEXT NOT NULL,
                 revision INTEGER NOT NULL CHECK (revision > 0),
                 status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed')),
                 updated_at TEXT NOT NULL,
                 title TEXT NOT NULL,
                 region TEXT NOT NULL,
                 dong TEXT NOT NULL,
                 field TEXT NOT NULL,
                 project_json TEXT NOT NULL,
                 analysis_json TEXT NOT NULL,
                 review_json TEXT NOT NULL DEFAULT '[]',
                 PRIMARY KEY (project_id, revision),
                 FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT
             );
             CREATE INDEX IF NOT EXISTS versions_history_idx ON versions(project_id, revision DESC);
             CREATE TRIGGER IF NOT EXISTS versions_no_update
                 BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT, 'version history is immutable'); END;
             CREATE TRIGGER IF NOT EXISTS versions_no_delete
                 BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'version history is immutable'); END;
             CREATE TRIGGER IF NOT EXISTS projects_no_delete
                 BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'project records are retained'); END;",
        )
        .map_err(db_error)?;
    // 기존 판정과 입력 원문은 보존하고 새 초안에서만 재검토 항목을 수집함
    let migration = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    let has_review: bool = migration
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('versions') WHERE name='review_json')",
            [],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if !has_review {
        migration
            .execute(
                "ALTER TABLE versions ADD COLUMN review_json TEXT NOT NULL DEFAULT '[]'",
                [],
            )
            .map_err(db_error)?;
    }
    migration.commit().map_err(db_error)?;
    Ok(())
}

fn open_connection(path: &Path) -> Result<Connection, ApiError> {
    // 새 파일 생성은 초기화에서만 허용해 저장 매체가 사라졌을 때 빈 DB로 작업을 계속하지 않음
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(db_error)?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(db_error)?;
    connection
        .pragma_update(None, "foreign_keys", "ON")
        .map_err(db_error)?;
    connection
        .pragma_update(None, "synchronous", "FULL")
        .map_err(db_error)?;
    Ok(connection)
}

pub(super) fn check_current_versions(connection: &mut Connection) -> Result<(), ApiError> {
    // 대형 입력과 이력 본문을 읽지 않고 최신 버전과 보관함 요약만 대조함
    let inconsistent: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects p LEFT JOIN versions v
         ON v.project_id=p.id AND v.revision=p.current_revision
         WHERE v.revision IS NULL OR v.status!=p.status OR v.title!=p.title
         OR v.region!=p.region OR v.dong!=p.dong OR v.field!=p.field OR v.updated_at!=p.updated_at
         OR EXISTS(SELECT 1 FROM versions n WHERE n.project_id=p.id AND n.revision>p.current_revision))",
        [],
        |row| row.get(0),
    ).map_err(db_error)?;
    if inconsistent {
        return Err(ApiError::unavailable(
            "보관함 요약과 최신 기록이 다릅니다. 백업과 이력 검사를 확인하세요",
        ));
    }
    Ok(())
}

pub(super) fn save_new_record(
    connection: &mut Connection,
    record: &Record,
) -> Result<Option<Record>, ApiError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    // 새 연구의 응답이 유실돼도 동일 요청은 최초 저장본과 일치할 때만 재사용함
    let existing: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1)",
            params![record.summary.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if existing {
        let current = read_current_record(&transaction, &record.summary.id)?;
        if current.summary.revision != 1
            || current.summary.status != "draft"
            || current.project != record.project
            || current.analysis != record.analysis
            || current.review != record.review
        {
            return Err(ApiError::conflict(
                "같은 생성 요청의 저장 내용이 변경되었습니다. 연구 보관함에서 최신 기록을 확인하세요",
            ));
        }
        return Ok(Some(current));
    }
    transaction
        .execute(
            "INSERT INTO projects (id, current_revision, status, updated_at, title, region, dong, field)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                record.summary.id,
                record.summary.revision,
                record.summary.status,
                record.summary.updated_at,
                record.summary.title,
                record.summary.region,
                record.summary.dong,
                record.summary.field
            ],
        )
        .map_err(db_error)?;
    insert_version(&transaction, record)?;
    transaction.commit().map_err(db_error)?;
    Ok(None)
}

pub(super) fn append_record(
    connection: &mut Connection,
    id: &str,
    expected_revision: i64,
    expected_status: &str,
    record: &Record,
) -> Result<(), ApiError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    let current: Option<(i64, String)> = transaction
        .query_row(
            "SELECT current_revision, status FROM projects WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    match current {
        None => return Err(not_found("프로젝트를 찾을 수 없음")),
        Some((revision, status)) if revision != expected_revision || status != expected_status => {
            return Err(ApiError::conflict(
                "저장본이 변경되어 새 버전을 만들 수 없음",
            ));
        }
        Some(_) => {}
    }
    if record.summary.revision != expected_revision + 1 {
        return Err(ApiError::conflict("새 revision 순서가 올바르지 않음"));
    }
    insert_version(&transaction, record)?;
    transaction
        .execute(
            "UPDATE projects SET current_revision = ?2, status = ?3, updated_at = ?4, title = ?5,
             region = ?6, dong = ?7, field = ?8 WHERE id = ?1 AND current_revision = ?9 AND status = ?10",
            params![
                id,
                record.summary.revision,
                record.summary.status,
                record.summary.updated_at,
                record.summary.title,
                record.summary.region,
                record.summary.dong,
                record.summary.field,
                expected_revision,
                expected_status
            ],
        )
        .map_err(db_error)?;
    transaction.commit().map_err(db_error)
}

fn insert_version(
    transaction: &rusqlite::Transaction<'_>,
    record: &Record,
) -> Result<(), ApiError> {
    let project_json = serde_json::to_string(&record.project)
        .map_err(|_| ApiError::unavailable("Project JSON을 저장할 수 없음"))?;
    let analysis_json = serde_json::to_string(&record.analysis)
        .map_err(|_| ApiError::unavailable("Analysis JSON을 저장할 수 없음"))?;
    let review_json = serde_json::to_string(&record.review)
        .map_err(|_| ApiError::unavailable("재검토 목록을 저장할 수 없음"))?;
    transaction
        .execute(
            "INSERT INTO versions (project_id, revision, status, updated_at, title, region, dong, field, project_json, analysis_json, review_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                record.summary.id,
                record.summary.revision,
                record.summary.status,
                record.summary.updated_at,
                record.summary.title,
                record.summary.region,
                record.summary.dong,
                record.summary.field,
                project_json,
                analysis_json,
                review_json
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

pub(super) fn read_current_record(connection: &Connection, id: &str) -> Result<Record, ApiError> {
    read_record_query(
        connection,
        "SELECT v.project_id, v.revision, v.status, v.updated_at, v.title, v.region, v.dong, v.field, v.project_json, v.analysis_json, v.review_json
         FROM projects p JOIN versions v ON v.project_id = p.id AND v.revision = p.current_revision WHERE p.id = ?1",
        params![id],
    )
}

pub(super) fn read_record(
    connection: &Connection,
    id: &str,
    revision: i64,
) -> Result<Record, ApiError> {
    read_record_query(
        connection,
        "SELECT project_id, revision, status, updated_at, title, region, dong, field, project_json, analysis_json, review_json
         FROM versions WHERE project_id = ?1 AND revision = ?2",
        params![id, revision],
    )
}

fn read_record_query<P>(
    connection: &Connection,
    sql: &str,
    parameters: P,
) -> Result<Record, ApiError>
where
    P: rusqlite::Params,
{
    let result = connection
        .query_row(sql, parameters, |row| {
            let summary = Summary {
                id: row.get(0)?,
                revision: row.get(1)?,
                status: row.get(2)?,
                updated_at: row.get(3)?,
                title: row.get(4)?,
                region: row.get(5)?,
                dong: row.get(6)?,
                field: row.get(7)?,
            };
            let project: String = row.get(8)?;
            let analysis: String = row.get(9)?;
            let review: String = row.get(10)?;
            Ok((summary, project, analysis, review))
        })
        .optional()
        .map_err(db_error)?;
    let Some((summary, project, analysis, review)) = result else {
        return Err(not_found("버전을 찾을 수 없음"));
    };
    let project = serde_json::from_str(&project)
        .map_err(|_| ApiError::unavailable("저장된 Project JSON이 손상됨"))?;
    let analysis: Value = serde_json::from_str(&analysis)
        .map_err(|_| ApiError::unavailable("저장된 Analysis JSON이 손상됨"))?;
    let damaged =
        || ApiError::unavailable("연구 원본·요약·분석이 일치하지 않습니다. 백업을 확인하세요");
    let review: Vec<super::review::Item> = serde_json::from_str(&review).map_err(|_| damaged())?;
    if !super::review::validate(&review, &project, summary.revision) {
        return Err(damaged());
    }
    let fields = project_fields(&project).map_err(|_| damaged())?;
    if fields
        != [
            &summary.title,
            &summary.region,
            &summary.dong,
            &summary.field,
        ]
        .map(String::as_str)
        || project["schema"] != 1
        || !matches!(project["mode"].as_str(), Some("synthetic" | "public"))
        || (summary.status == "confirmed" && analysis["ready"] != true)
    {
        return Err(damaged());
    }
    validate_analysis(&project, &analysis).map_err(|_| damaged())?;
    Ok(Record {
        summary,
        project,
        analysis,
        review,
    })
}

pub(super) fn db_error(error: rusqlite::Error) -> ApiError {
    warn!(error = %error, "sqlite operation failed");
    ApiError::unavailable("SQLite 작업을 완료할 수 없음")
}

pub(super) fn not_found(message: &str) -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", message)
}
