// 파일명: main.rs
// 경로: server/src/main.rs
// 목적: Ksolve를 loopback 주소에서 실행함
// 작성자: AI전략팀
// 작성일: 2026-12-27
// 수정일: 2026-12-27

use std::net::SocketAddr;

use ksolve::{AppConfig, build_router};
use tokio::net::TcpListener;
use tracing::info;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt().with_target(false).init();
    let config = AppConfig::from_env()?;
    let port = config.port;
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    // 사용 중인 포트로 잘못 실행해도 다른 자료 폴더를 만들거나 이전하지 않음
    let listener = TcpListener::bind(address).await?;
    let app = build_router(config)?;
    info!(address = %address, "Ksolve local server ready");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => (),
                _ = term.recv() => (),
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
