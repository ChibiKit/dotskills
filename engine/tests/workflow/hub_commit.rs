//! Git 저장소 안의 허브는 그 저장소에 실제로 있는 커밋만 검수 증거로 받는다. 실제 저장소와 실제 실행 파일로 확인한다.
use super::gitrepo::Repo;
use super::hub_server::Server;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const NULL: &str = "0000000000000000000000000000000000000000";
const MISSING: &str = "1234567890abcdef1234567890abcdef12345678";

/// 허브 하나와, 명령을 실행할 폴더.
struct Hub<'a> {
    repo: &'a Repo,
    cwd: PathBuf,
    db: Option<PathBuf>,
}

impl<'a> Hub<'a> {
    /// `cwd` 의 기본 자리에 둔 허브.
    fn at(repo: &'a Repo, cwd: &Path) -> Self {
        Self::with(repo, cwd, None)
    }

    fn with(repo: &'a Repo, cwd: &Path, db: Option<PathBuf>) -> Self {
        let hub = Self { repo, cwd: cwd.to_owned(), db };
        hub.run("init").unwrap();
        hub
    }

    /// 성공하면 결과를, 실패하면 오류를 돌려준다.
    fn run(&self, command: &str) -> Result<Value, Value> {
        let mut args = vec!["hub", "--json"];
        if let Some(db) = &self.db {
            args.extend(["--db", db.to_str().unwrap()]);
        }
        args.extend(command.split(' '));
        let out = self.repo.cli(&self.cwd, &args);
        let read = |bytes: &[u8]| serde_json::from_slice(bytes).unwrap_or_else(|_| panic!("{command}: {}", String::from_utf8_lossy(&out.stderr)));
        if out.status.success() { Ok(read(&out.stdout)) } else { Err(read(&out.stderr)) }
    }

    /// 새 이슈를 `R1Review` 까지 옮긴다.
    fn issue(&self) -> String {
        let id = self.run("issue create --title Pay --goal Once").unwrap()["id"].as_str().unwrap().to_owned();
        for to in ["InProgress", "R1Review"] {
            self.run(&format!("issue move {id} --to {to}")).unwrap();
        }
        id
    }

    fn stamp(&self, id: &str, stage: &str, sha: &str) -> Result<Value, Value> {
        self.run(&format!("stamp --issue {id} --stage {stage} --sha {sha} --test-cmd check --test-summary pass --reviewer other --author agent"))
    }

    /// 검사하지 않던 허브가 남긴 기록처럼, 가장 새 스탬프의 커밋을 바꿔 적는다.
    fn record_as(&self, sha: &str) {
        let db = self.db.clone().unwrap_or_else(|| self.cwd.join(".dotskills/hub.sqlite"));
        Connection::open(db).unwrap().execute("UPDATE stamps SET commit_sha=?1 WHERE id=(SELECT max(id) FROM stamps)", [sha]).unwrap();
    }

    /// 할 수 있는 데까지 옮겨 보고 마지막 상태를 돌려준다.
    fn finish(&self, id: &str) -> String {
        for to in ["R2Pass", "Done"] {
            let _ = self.run(&format!("issue move {id} --to {to}"));
        }
        self.run(&format!("issue show {id}")).unwrap()["status"].as_str().unwrap().to_owned()
    }

    /// 새로 기록하든 이미 기록되어 있든 `sha` 로는 끝낼 수 없다.
    #[track_caller]
    fn refuses(&self, sha: &str, reason: &str) {
        let id = self.issue();
        let refused = self.stamp(&id, "R2Pass", sha);
        assert_eq!(self.finish(&id), "R1Review", "{sha} 로 끝냈다");
        let error = refused.expect_err(sha);
        assert_eq!((&error["code"], &error["reason"]), (&json!("invalid_input"), &json!(reason)), "{error}");

        let id = self.issue();
        self.stamp(&id, "R2Pass", &self.repo.head(&self.repo.dir)).unwrap();
        self.record_as(sha);
        assert_eq!(self.finish(&id), "R1Review", "이미 기록된 {sha} 로 끝냈다");
    }
}

#[test]
fn a_null_id_is_never_a_commit() {
    let repo = Repo::new("hub-null");
    let hub = Hub::at(&repo, &repo.dir);
    for zeros in [NULL, "0000000", &"0".repeat(64)] {
        hub.refuses(zeros, "bad_commit");
    }
    // 저장소 밖에서도 마찬가지다.
    let server = Server::new();
    let path = format!("/api/issues/{}/stamps", server.issue("Pay"));
    let stamp = json!({ "stage": "R2Pass", "commitSha": NULL, "testCmd": "check", "testSummary": "ok", "reviewerModel": "other", "authorModel": "agent", "verdict": "pass" });
    assert_eq!(server.post(&path, stamp).fails(400, "invalid_input")["reason"], "bad_commit");
}

#[test]
fn a_file_is_not_a_commit() {
    let repo = Repo::new("hub-blob");
    let hub = Hub::at(&repo, &repo.dir);
    let blob = repo.git(&repo.dir, &["rev-parse", "HEAD:README.md"]);
    hub.refuses(&blob, "unknown_commit");
    hub.refuses(&blob[..10], "unknown_commit");
}

#[test]
fn an_id_the_repository_does_not_have_is_not_a_commit() {
    let repo = Repo::new("hub-missing");
    let hub = Hub::at(&repo, &repo.dir);
    for sha in [MISSING, "deadbee"] {
        hub.refuses(sha, "unknown_commit");
    }
}

/// 나무, 주석 태그, 커밋 SHA 처럼 생긴 가지 이름도 커밋이 아니다.
#[test]
fn nothing_else_that_leads_to_a_commit_is_one() {
    let repo = Repo::new("hub-other");
    let hub = Hub::at(&repo, &repo.dir);
    repo.git(&repo.dir, &["tag", "-a", "v1", "-m", "v1"]);
    repo.git(&repo.dir, &["branch", "abcdef1"]);
    for name in ["HEAD^{tree}", "v1"] {
        hub.refuses(&repo.git(&repo.dir, &["rev-parse", name]), "unknown_commit");
    }
    hub.refuses("abcdef1", "unknown_commit");
}

#[test]
fn a_real_commit_finishes_the_issue_short_or_whole() {
    let repo = Repo::new("hub-real");
    let hub = Hub::at(&repo, &repo.dir);
    let head = repo.head(&repo.dir);
    for sha in [&head, &head[..7], &head.to_uppercase()] {
        let id = hub.issue();
        assert_eq!(hub.stamp(&id, "R2Pass", sha).unwrap()["commitSha"], head.as_str(), "어느 커밋인지 정해서 남긴다");
        assert_eq!(hub.finish(&id), "Done", "{sha}");
    }
    // 줄여 적은 채 남은 옛 기록도 같은 커밋이면 받는다.
    let id = hub.issue();
    hub.stamp(&id, "R2Pass", &head).unwrap();
    hub.record_as(&head[..7]);
    hub.stamp(&id, "R1Pass", &head).unwrap();
    assert_eq!(hub.finish(&id), "Done");

    // 새 커밋은 새로 검수한다.
    let id = hub.issue();
    hub.stamp(&id, "R2Pass", &head).unwrap();
    repo.write_stage(&repo.dir, &["docs/b.md"]);
    let next = repo.commit_nv(&repo.dir, "next");
    hub.stamp(&id, "R1Pass", &next).unwrap();
    assert_eq!(hub.finish(&id), "R1Review");
    hub.stamp(&id, "R2Pass", &next).unwrap();
    assert_eq!(hub.finish(&id), "Done");
}

/// 하위 폴더, 연결된 작업 트리, 다른 곳에 둔 데이터베이스에서도 그 저장소를 찾는다.
#[test]
fn the_repository_is_found_from_the_hub_or_the_working_folder() {
    let repo = Repo::new("hub-where");
    let tree = repo.worktree("side", "side");
    let outside = repo.root.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    for hub in [
        Hub::at(&repo, &repo.dir.join("docs")),
        Hub::at(&repo, &tree),
        Hub::with(&repo, &repo.dir, Some(outside.join("a.sqlite"))),
        Hub::with(&repo, &outside, Some(repo.dir.join("b.sqlite"))),
    ] {
        hub.refuses(MISSING, "unknown_commit");
        let id = hub.issue();
        hub.stamp(&id, "R2Pass", &repo.head(&repo.dir)).unwrap();
        assert_eq!(hub.finish(&id), "Done", "{}", hub.cwd.display());
    }
}

/// Git 으로 확인할 수 없으면 받지 않는다. 증거가 필요 없는 이동은 막지 않는다.
#[test]
fn a_repository_git_cannot_read_proves_nothing() {
    let repo = Repo::new("hub-broken");
    let hub = Hub::at(&repo, &repo.dir);
    let (id, head) = (hub.issue(), repo.head(&repo.dir));
    hub.stamp(&id, "R2Pass", &head).unwrap();
    std::fs::write(repo.dir.join(".git/config"), "[broken").unwrap();
    assert_eq!(hub.stamp(&id, "R1Pass", &head).unwrap_err()["code"], "io_error");
    assert_eq!(hub.finish(&id), "R1Review");
    hub.run(&format!("issue move {id} --to R1Fix")).unwrap();
}

#[test]
fn the_server_checks_the_same_commits() {
    let repo = Repo::new("hub-serve");
    let db = repo.dir.join(".dotskills/hub.sqlite");
    let server = Server::with(|config| config.db_path = db);
    let path = format!("/api/issues/{}", server.issue("Pay"));
    let stamp = |sha: &str| server.post(&format!("{path}/stamps"), json!({ "stage": "DoneProof", "commitSha": sha, "testCmd": "check", "testSummary": "ok", "reviewerModel": "other", "verdict": "pass" }));
    let head = repo.head(&repo.dir);
    for wrong in [repo.git(&repo.dir, &["rev-parse", "HEAD:README.md"]), MISSING.to_owned()] {
        assert_eq!(stamp(&wrong).fails(400, "invalid_input")["reason"], "unknown_commit");
    }
    assert_eq!(stamp(&head[..8]).data()["commitSha"], head.as_str());
}
