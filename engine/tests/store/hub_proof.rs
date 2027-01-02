//! 끝낼 수 있는 증거인가: 가장 새 판정, 검수한 커밋, 검수한 내용이 모두 지금과 맞아야 한다.
use dotskills::hub::store::*;
use dotskills::hub::types::*;
use rusqlite::Connection;
use serde_json::json;
use tempfile::TempDir;

struct Case {
    store: HubStore,
    id: IssueId,
    _dir: TempDir,
}

impl Case {
    /// 승인된 명세에 묶인 이슈를 `R1Review` 까지 옮긴다.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut store = HubStore::open_root(dir.path()).unwrap();
        let spec = store.create_spec(&serde_json::from_value(json!({ "title": "Checkout", "northStar": "Nobody pays twice" })).unwrap()).unwrap().id;
        let approve = SpecPatch { status: Some(SpecStatus::Approved), ..SpecPatch::default() };
        store.update_spec(spec, &approve).unwrap();
        let new = NewIssue { title: "Pay".into(), goal: "Retry once".into(), spec_id: Some(spec), ..NewIssue::default() };
        let id = store.create_issue(&new).unwrap().id;
        for step in [IssueStatus::InProgress, IssueStatus::R1Review] {
            store.transition_issue(id, step, "agent").unwrap();
        }
        Self { _dir: dir, store, id }
    }

    /// 통과한 2차 검수까지 마친 이슈.
    fn passed() -> Self {
        let mut case = Self::new();
        case.stamp(StampStage::R2Pass, "abc1234", StampVerdict::Pass);
        case.to(IssueStatus::R2Pass).unwrap();
        case
    }

    fn stamp(&mut self, stage: StampStage, sha: &str, verdict: StampVerdict) {
        self.stamp_by(stage, sha, verdict, "model-b");
    }

    fn stamp_by(&mut self, stage: StampStage, sha: &str, verdict: StampVerdict, reviewer: &str) {
        self.try_stamp(stage, sha, verdict, reviewer).unwrap();
    }

    fn try_stamp(&mut self, stage: StampStage, sha: &str, verdict: StampVerdict, reviewer: &str) -> HubResult<Stamp> {
        let new = NewStamp {
            stage,
            commit_sha: sha.into(),
            test_cmd: "cargo test".into(),
            test_summary: "ok".into(),
            reviewer_model: reviewer.into(),
            author_model: "model-a".into(),
            artifact_sha256: String::new(),
            verdict,
            notes: String::new(),
        };
        self.store.add_stamp(self.id, &new)
    }

    /// 커밋을 검사하지 않던 허브가 남긴 기록처럼, 가장 새 스탬프의 커밋을 그대로 바꿔 적는다.
    fn recorded_as(&mut self, sha: &str) {
        let db = Connection::open(self.store.path()).unwrap();
        db.execute("UPDATE stamps SET commit_sha=?1 WHERE id=(SELECT max(id) FROM stamps)", [sha]).unwrap();
    }

    fn edit(&mut self, patch: IssuePatch) {
        self.store.update_issue(self.id, &patch, "lead").unwrap();
    }

    fn to(&mut self, status: IssueStatus) -> HubResult<Issue> {
        self.store.transition_issue(self.id, status, "agent")
    }

    #[track_caller]
    fn refused(&mut self, why: &str) {
        let before = self.store.get_issue(self.id).unwrap().status;
        assert_eq!(self.to(IssueStatus::Done).expect_err(why).code(), "proof_required", "{why}");
        assert_eq!(self.store.get_issue(self.id).unwrap().status, before, "{why}");
    }

    #[track_caller]
    fn done(&mut self, why: &str) {
        assert_eq!(self.to(IssueStatus::Done).unwrap_or_else(|e| panic!("{why}: {e}")).status, IssueStatus::Done);
    }

    /// 검수 내용을 적지 않던 v2.0.2 의 파일로 되돌리고 다시 연다. 행은 그대로다.
    fn as_v202(&mut self) {
        let db = Connection::open(self.store.path()).unwrap();
        db.execute_batch("ALTER TABLE stamps DROP COLUMN brief_scope_hash").unwrap();
        self.store = HubStore::open(self.store.path()).unwrap();
    }
}

use StampStage::*;
use StampVerdict::{Fail, Pass};

#[test]
fn a_newer_failure_outweighs_an_older_pass() {
    for (stage, verdict) in [(R2Fail, Fail), (R2Pass, Fail), (R1Fail, Fail), (R1Pass, Fail), (DoneProof, Fail)] {
        let mut case = Case::passed();
        case.stamp(stage, "abc1234", verdict);
        case.refused(&format!("{stage} {verdict}"));
        case.stamp(R2Pass, "abc1234", Pass);
        case.done(&format!("{stage} {verdict} 뒤의 새 R2Pass"));
    }
}

#[test]
fn a_failed_second_review_is_cleared_only_by_another_second_review() {
    let mut case = Case::passed();
    case.stamp(R2Fail, "abc1234", Fail);
    case.stamp(DoneProof, "abc1234", Pass);
    case.refused("DoneProof 는 실패한 검수를 대신하지 않는다");
    case.stamp(R1Pass, "abc1234", Pass);
    case.refused("1차 통과도 마찬가지다");
    case.stamp_by(R2Pass, "abc1234", Pass, "model-a");
    case.refused("작성자 자신의 통과도 마찬가지다");
    case.stamp(R2Pass, "abc1234", Pass);
    case.done("다른 모델의 새 통과");
}

#[test]
fn the_second_review_state_needs_the_same_current_pass() {
    let mut case = Case::new();
    case.stamp(R2Pass, "abc1234", Pass);
    case.stamp(R2Fail, "abc1234", Fail);
    assert_eq!(case.to(IssueStatus::R2Pass).unwrap_err().code(), "proof_required");
    case.stamp(R2Pass, "abc1234", Pass);
    case.to(IssueStatus::R2Pass).unwrap();
}

#[test]
fn a_changed_brief_outdates_the_pass() {
    type Change = fn(&mut Case);
    let changes: [(&str, Change); 4] = [
        ("goal", |case| case.edit(IssuePatch { goal: Some("Retry never".into()), ..IssuePatch::default() })),
        ("verify_cmd", |case| case.edit(IssuePatch { verify_cmd: Some("cargo test pay".into()), ..IssuePatch::default() })),
        ("constraint", |case| drop(case.store.add_constraint(case.id, "No loops", "It looped", "lead").unwrap())),
        ("approved spec", |case| {
            let spec = case.store.get_issue(case.id).unwrap().spec_id.unwrap();
            let change = serde_json::from_value(json!({ "northStar": "Nobody pays three times", "note": "new aim" })).unwrap();
            let _ = case.store.revise_spec(spec, &change).unwrap();
        }),
    ];
    for (what, change) in changes {
        let mut case = Case::passed();
        change(&mut case);
        case.refused(what);
        case.stamp(R2Pass, "abc1234", Pass);
        case.done(what);
    }
}

/// 진행 상황은 검수한 내용이 아니다. 바뀌어도 다시 검수하지 않는다.
#[test]
fn progress_does_not_outdate_the_pass() {
    let mut case = Case::passed();
    case.edit(IssuePatch { assignee: Some("someone".into()), priority: Some(IssuePriority::P0), ..IssuePatch::default() });
    let _ = case.store.claim(case.id, "agent", &["src/*".to_owned()], ClaimMode::Own).unwrap();
    let _ = case.store.release_claims(case.id, None).unwrap();
    case.stamp(R1Pass, "abc1234", Pass);
    case.done("담당·우선순위·소유·상태");
}

#[test]
fn a_pass_covers_only_the_commit_it_names() {
    let mut case = Case::passed();
    case.stamp(R1Pass, "def5678", Pass);
    case.refused("새 커밋은 2차 검수를 받지 않았다");
    case.stamp(R2Pass, "def5678", Pass);
    case.stamp(R1Pass, "DEF567890ab", Pass);
    case.done("줄여 적은 SHA 는 같은 커밋이다");

    let mut case = Case::passed();
    case.stamp(DoneProof, "fed9999", Pass);
    case.done("병합 커밋에 남긴 DoneProof");
}

/// 내용의 해시가 없는 옛 스탬프는, 기록한 뒤로 이슈나 명세를 고치지 않았을 때만 그대로 받는다.
#[test]
fn a_stamp_from_an_older_hub_counts_until_the_task_changes() {
    let mut case = Case::passed();
    case.as_v202();
    case.done("고치지 않았다");

    let mut case = Case::passed();
    case.edit(IssuePatch { goal: Some("Retry never".into()), ..IssuePatch::default() });
    case.as_v202();
    case.refused("올리기 전에 고쳤다");

    let mut case = Case::passed();
    case.as_v202();
    case.store.add_constraint(case.id, "No loops", "It looped", "lead").unwrap();
    case.refused("올린 뒤에 고쳤다");
    case.stamp(R2Pass, "abc1234", Pass);
    case.done("새로 검수했다");

    let mut case = Case::passed();
    case.stamp(R2Fail, "abc1234", Fail);
    case.as_v202();
    case.refused("옛 기록도 가장 새 판정을 따른다");
}

/// 옛 허브에 있던 스탬프도 담당·우선순위·상위 이슈만 바꾼 것으로는 밀려나지 않는다.
#[test]
fn progress_does_not_outdate_a_stamp_from_an_older_hub() {
    let progress = || IssuePatch { assignee: Some("someone".into()), priority: Some(IssuePriority::P0), ..IssuePatch::default() };
    for before in [true, false] {
        let mut case = Case::passed();
        let parent = case.store.create_issue(&NewIssue { title: "Parent".into(), goal: "g".into(), ..NewIssue::default() }).unwrap().id;
        if !before {
            case.as_v202();
        }
        case.edit(progress());
        case.edit(IssuePatch { parent_id: Some(Some(parent)), ..IssuePatch::default() });
        if before {
            case.as_v202();
        }
        case.done("진행 상황만 바꿨다");
    }

    let mut case = Case::passed();
    case.edit(IssuePatch { goal: Some("Retry never".into()), ..progress() });
    case.as_v202();
    case.refused("내용도 함께 바꿨다");

    // 무엇을 바꿨는지 적지 않던 허브의 편집은 내용을 바꾼 것으로 친다.
    let mut case = Case::passed();
    case.edit(progress());
    Connection::open(case.store.path()).unwrap().execute("UPDATE events SET payload_json='{}' WHERE kind='issue.updated'", []).unwrap();
    case.as_v202();
    case.refused("무엇을 바꿨는지 알 수 없다");
    case.stamp(R2Pass, "abc1234", Pass);
    case.done("새로 검수했다");
}

/// `abc1234` 로 시작하는 서로 다른 두 커밋.
fn two_commits() -> [String; 2] {
    ["a", "b"].map(|rest| format!("abc1234{}", rest.repeat(33)))
}

#[test]
fn a_stamp_must_name_a_commit() {
    let mut case = Case::new();
    for wrong in ["not-a-commit", "a", "abc123", "HEAD", "abc1234 def5678", "ａｂｃ１２３４", &"a".repeat(65)] {
        for stage in [R1Pass, R2Pass, DoneProof] {
            let error = case.try_stamp(stage, wrong, Pass, "model-b").expect_err(wrong);
            assert_eq!(error.code(), "invalid_input", "{wrong}");
        }
    }
    assert!(case.store.list_stamps(case.id).unwrap().is_empty());
    for good in ["abc1234", " ABC1234 ", &"a".repeat(40), &"a".repeat(64)] {
        case.stamp(R1Pass, good, Pass);
    }
}

/// 검사하지 않던 허브가 남긴 값은 지우지 않되, 증거로도 치지 않는다.
#[test]
fn a_recorded_value_that_names_no_commit_proves_nothing() {
    for wrong in ["not-a-commit", "a", "abc123"] {
        let mut case = Case::new();
        case.stamp(R2Pass, "abc1234", Pass);
        case.recorded_as(wrong);
        assert_eq!(case.to(IssueStatus::R2Pass).expect_err(wrong).code(), "proof_required");
        case.stamp(R2Pass, "abc1234", Pass);
        case.to(IssueStatus::R2Pass).unwrap();
        case.recorded_as(wrong);
        case.stamp(R1Pass, &format!("a{}", "b".repeat(39)), Pass);
        case.refused(wrong);
    }
    for unknown in ["not-a-commit", "a", ""] {
        let mut case = Case::passed();
        case.stamp(R1Pass, "abc1234", Pass);
        case.recorded_as(unknown);
        case.refused("뒤의 기록이 어느 커밋인지 알 수 없다");
        case.stamp(R2Pass, "abc1234", Pass);
        case.done("새로 검수했다");
    }
}

#[test]
fn a_short_commit_that_fits_two_commits_needs_new_proof() {
    let [first, second] = two_commits();
    // 증거 뒤에 둘이 나타난다.
    let mut case = Case::passed();
    case.stamp(R1Pass, &first, Pass);
    case.stamp(R1Pass, &second, Pass);
    case.refused("증거의 abc1234 가 어느 쪽인지 알 수 없다");
    case.stamp(R2Pass, "abc1234", Pass);
    case.refused("줄인 값으로 다시 적어도 마찬가지다");
    case.stamp(R2Pass, &second, Pass);
    case.done("어느 커밋인지 밝혔다");

    // 증거는 온전하지만 뒤의 기록이 줄여 적었다.
    let mut case = Case::new();
    case.stamp(R1Pass, &first, Pass);
    case.stamp(R2Pass, &second, Pass);
    case.to(IssueStatus::R2Pass).unwrap();
    case.stamp(R1Pass, "abc1234", Pass);
    case.refused("뒤의 abc1234 가 어느 쪽인지 알 수 없다");
}
