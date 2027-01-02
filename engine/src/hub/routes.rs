//! 경로마다 받는 메서드의 단일 원천. `server` 와 `api` 는 이 표를 통과한 요청만 처리한다.
use super::{
    request::Method::{self, Delete, Get, Patch, Post, Put},
    server::{not_found, ApiError, ApiResult},
};

/// 조각 하나에 무엇이 와도 맞는다.
const ANY: &str = "*";

/// 위에서부터 처음 맞는 줄을 쓴다. `HEAD` 는 `GET` 이 있는 줄에서 언제나 함께 받는다.
const ROUTES: &[(&[&str], &[Method])] = &[
    (&[], &[Get]),
    (&["assets", ANY], &[Get]),
    (&["assets", "locales", ANY], &[Get]),
    (&["artifacts", ANY, "raw"], &[Get]),
    (&["api", "health"], &[Get]),
    (&["api", "guardrails"], &[Get, Put]),
    (&["api", "specs"], &[Get, Post]),
    (&["api", "specs", "propose"], &[Post]),
    (&["api", "specs", ANY], &[Get, Patch]),
    (&["api", "specs", ANY, "revise"], &[Post]),
    (&["api", "specs", ANY, "nodes"], &[Post]),
    (&["api", "specs", ANY, "generate-issues"], &[Post]),
    (&["api", "nodes", ANY], &[Patch, Delete]),
    (&["api", "conflicts"], &[Get]),
    (&["api", "conflicts", ANY, "resolve"], &[Post]),
    (&["api", "issues"], &[Get, Post]),
    (&["api", "issues", "next"], &[Post]),
    (&["api", "issues", ANY], &[Get, Patch]),
    (&["api", "issues", ANY, "claims"], &[Post, Delete]),
    (&["api", "issues", ANY, "stamps"], &[Post]),
    (&["api", "issues", ANY, "constraints"], &[Post]),
    (&["api", "issues", ANY, "brief"], &[Get]),
    (&["api", "artifacts"], &[Get, Post]),
    (&["api", "artifacts", ANY, "raw"], &[Get]),
    (&["api", "events"], &[Get]),
    (&["api", "events", "stream"], &[Get]),
];

fn fits(pattern: &[&str], path: &[&str]) -> bool {
    pattern.len() == path.len() && pattern.iter().zip(path).all(|(want, part)| *want == ANY || want == part)
}

/// 없는 경로는 404, 있는 경로에 받지 않는 메서드가 오면 `Allow` 를 실은 405.
pub(super) fn check(method: Method, path: &[&str]) -> ApiResult<()> {
    let Some((_, methods)) = ROUTES.iter().find(|(pattern, _)| fits(pattern, path)) else {
        return Err(not_found("route", &format!("/{}", path.join("/"))));
    };
    if methods.contains(&method) {
        return Ok(());
    }
    Err(ApiError::method_not_allowed(methods.iter().map(|method| method.allow()).collect::<Vec<_>>().join(", ")))
}
