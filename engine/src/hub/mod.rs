//! `dotskills hub`: 명세·이슈·소유권·검수 증거를 SQLite 한 파일에 두는 작업 허브.
//!
//! `types` 는 값과 상태 전이 규칙(`glob` 은 경로 패턴의 겹침), `error` 는 오류, `schema` 는 표, `dag` 는 의존 그래프, `store` 는 읽고 쓰는 길(`store_tx` 는 그 연결과 트랜잭션, `sql` 은 그 부품, `base` 는 읽은 뒤로 바뀌었는지의 검사, `proof` 는 검수 증거가 지금도 유효한지의 검사, `commit` 은 그 증거가 가리키는 커밋),
//! `intel` 은 비슷한 명세 찾기와 규칙 충돌 판정(`clash` 는 그 설명), `brief` 는 에이전트에게 줄 지시 요약, `budget` 은 그 크기, `settings` 는 바꿀 수 있는 기본값, `checkpoint` 는 압축 직전 상태, `import_linear` 는 옮겨 오기다.
//! `cli`(`spec_cli` 는 명세의 판을 밝히는 인자)는 인자를, `server`·`api`·`sse` 는 루프백 HTTP 요청을 읽어 저장소를 부르기만 한다. `request` 는 요청 읽기, `routes` 는 경로마다 받는 메서드, `reply` 는 응답 쓰기, `replay` 는 같은 요청의 재전송, `pool` 은 서버가 다시 쓰는 연결이다. `artifacts` 는 첨부 파일, `guardrails` 는 훅 예외 설정 파일, `ui` 는 내장 화면이다. `workflow` 는 훅이 부르는 작업 흐름 검사(`guard-check`)다.
pub mod api;
pub mod artifacts;
pub mod base;
pub mod brief;
pub mod budget;
pub mod checkpoint;
pub mod clash;
pub mod cli;
mod commit;
pub mod dag;
mod scheduler;
mod recall;
mod delta_brief;
mod pregate;
mod daemon;
pub mod error;
mod glob;
pub mod guardrails;
pub mod import_linear;
pub mod intel;
mod lexicon;
mod nfc;
mod nfc_tables;
mod pool;
mod proof;
pub mod replay;
pub mod reply;
pub mod request;
mod routes;
pub mod schema;
pub mod server;
pub mod settings;
mod spec_cli;
mod sql;
pub mod sse;
pub mod store;
mod store_tx;
pub mod types;
pub mod workflow;

const USAGE: &str = "usage: dotskills hub init|next|pregate|recall|spec|issue|claim|event|stamp|artifact|brief|checkpoint|guard-check|import-linear|serve ...";

/// `hub` 뒤의 인자를 받아 종료 코드를 돌려준다.
pub fn run(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        Some("--help" | "-h" | "help") => {
            println!("{USAGE}");
            0
        }
        None => {
            eprintln!("{USAGE}");
            2
        }
        // 훅의 길이다. 저장소를 열지 않고 판정하며, 종료 코드의 뜻도 다르다.
        Some("guard-check") => workflow::run(&args[1..]),
        Some(_) => match cli::run_cli_with_serve(args, serve) {
            Ok(text) => {
                println!("{text}");
                0
            }
            Err(error) => {
                eprintln!("{error}");
                1
            }
        },
    }
}

fn serve(options: cli::ServeOptions) -> cli::Output {
    let config = server::ServerConfig { port: options.port, ..server::ServerConfig::new(options.db) };
    server::serve(config, options.open).map(|()| String::new()).map_err(|e| e.message().to_owned())
}
#[cfg(test)]
mod fast_tests;
