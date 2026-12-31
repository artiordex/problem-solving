// 파일명: local.rs
// 경로: server/src/local.rs
// 목적: 로컬 경로·키 파일·저장소 권한 및 정적 파일과의 격리를 관리함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
};

pub(super) fn load_or_create_key(path: &Path) -> Result<String, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if !metadata.file_type().is_file() {
                return Err(format!("인증 키가 일반 파일이 아님: {}", path.display()));
            }
            let value =
                fs::read_to_string(path).map_err(|error| format!("인증 키 읽기 실패: {error}"))?;
            let token = value.trim_end_matches(['\r', '\n']);
            if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(format!("인증 키 형식 오류: {}", path.display()));
            }
            set_existing_file_permissions(path)
                .map_err(|error| format!("인증 키 권한 설정 실패: {error}"))?;
            Ok(token.to_ascii_lowercase())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut random = [0u8; 32];
            getrandom::getrandom(&mut random)
                .map_err(|error| format!("인증 키 난수 생성 실패: {error}"))?;
            let token = random
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>();
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            set_file_mode(&mut options, 0o600);
            match options.open(path) {
                Ok(mut file) => {
                    file.write_all(token.as_bytes())
                        .map_err(|error| format!("인증 키 쓰기 실패: {error}"))?;
                    file.sync_all()
                        .map_err(|error| format!("인증 키 동기화 실패: {error}"))?;
                    Ok(token)
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    load_or_create_key(path)
                }
                Err(error) => Err(format!("인증 키 생성 실패: {error}")),
            }
        }
        Err(error) => Err(format!("인증 키 확인 실패: {error}")),
    }
}

pub(super) fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0u8, |difference, (left, right)| difference | (left ^ right))
        == 0
}

pub(super) fn canonical_candidate(path: &Path) -> std::io::Result<PathBuf> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    let mut probe = normalized;
    let mut suffix = Vec::new();
    loop {
        match fs::canonicalize(&probe) {
            Ok(mut canonical) => {
                for part in suffix.iter().rev() {
                    canonical.push(part);
                }
                return Ok(canonical);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(name) = probe.file_name() else {
                    return Err(error);
                };
                suffix.push(name.to_os_string());
                let Some(parent) = probe.parent() else {
                    return Err(error);
                };
                probe = parent.to_path_buf();
            }
            Err(error) => return Err(error),
        }
    }
}

pub(super) fn paths_overlap(left: &Path, right: &Path) -> bool {
    left.starts_with(right) || right.starts_with(left)
}

pub(super) fn ensure_private_data_directory(path: &Path) -> std::io::Result<()> {
    let created = match fs::create_dir(path) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            match fs::create_dir(path) {
                Ok(()) => true,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => false,
                Err(error) => return Err(error),
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(error) => return Err(error),
    };
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.file_type().is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "데이터 경로가 디렉터리가 아니거나 심볼릭 링크임",
        ));
    }
    if created {
        set_directory_permissions(path)?;
    } else if !directory_is_private(&metadata) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "기존 데이터 디렉터리에 그룹 또는 다른 사용자 접근 권한이 있음",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn set_directory_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn set_directory_permissions(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn directory_is_private(metadata: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let mode = metadata.permissions().mode();
    mode & 0o700 == 0o700 && mode & 0o077 == 0
}

#[cfg(not(unix))]
fn directory_is_private(metadata: &fs::Metadata) -> bool {
    !metadata.permissions().readonly()
}

#[cfg(unix)]
pub(super) fn set_existing_file_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
pub(super) fn set_existing_file_permissions(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
pub(super) fn set_file_mode(options: &mut OpenOptions, mode: u32) {
    use std::os::unix::fs::OpenOptionsExt;
    options.mode(mode);
}

#[cfg(not(unix))]
pub(super) fn set_file_mode(_options: &mut OpenOptions, _mode: u32) {}
