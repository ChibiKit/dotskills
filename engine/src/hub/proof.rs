//! 검수 증거가 지금도 유효한가. 통과한 적이 있다는 것만으로는 이슈를 끝낼 수 없다.
//!
//! 가장 새 증거 하나만 보고, 다음을 모두 지켜야 한다.
//! - 판정: 그 뒤로 풀리지 않은 실패가 없다. 실패는 같은 단계의 새 통과나, 다른 모델이 한 새 `R2Pass` 로만 풀린다(`clears`).
//! - 커밋: 그 뒤의 스탬프가 모두 같은 커밋을 가리킨다. 다른 커밋이면 그 커밋은 아직 그 검수를 받지 않았다.
//!   허브가 Git 저장소 안에 있으면 그 저장소에서 찾은 커밋만 센다(`commit`). 커밋이 아닌 값이거나, 줄여 적은 값이 이 이슈에 적힌 서로 다른 커밋에 맞으면 같은 커밋인지 알 수 없어 새 증거를 받는다.
//! - 내용: 스탬프에 적힌 내용의 해시(`brief_scope_hash`)가 지금과 같다.
//!
//! 옛 스탬프(v2.0.2 까지)에는 해시가 없다. 지어내 채우지 않고 `None` 으로 두며, 그 스탬프를 기록한 뒤로
//! 이슈의 내용이나 이어진 명세를 고친 이벤트가 없을 때만 받는다. 이슈의 편집은 이벤트에 적힌 `scopeChanged` 로 가린다.
//! 다음은 내용이 그대로여도 알 수 없어 거절하므로, 다시 검수해 스탬프를 새로 기록해야 한다.
//! - 스탬프 뒤에 옛 허브에서 이슈를 고쳤다. 담당자나 우선순위만 바꿨어도 이벤트에 무엇을 바꿨는지 적혀 있지 않다.
//! - 스탬프 뒤에 이어진 명세나 그 노드를 고쳤다. 체크 표시나 판 번호만 바뀌어도 그렇다.
//!
//! 판정과 커밋은 옛 스탬프도 똑같이 지킨다.
use super::brief;
use super::commit::CommitSource;
use super::sql::stamps;
use super::types::*;
use rusqlite::{params, Connection};

/// 상태 이동을 뒷받침하는 증거. 만들 때 모두 확인하므로, 이 값이 있으면 지금 유효하다.
#[must_use]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Evidence {
    pub(super) r2: bool,
    pub(super) done: bool,
}

impl Evidence {
    pub(super) fn of(conn: &Connection, issue: &Issue, source: &CommitSource) -> HubResult<Self> {
        let stamps = stamps(conn, issue.id)?;
        // 기록할 때 확인한 커밋도 다시 찾는다. 확인하지 않던 허브가 남겼거나 그사이 저장소에서 사라졌을 수 있다.
        let commits = source.confirm(&stamps.iter().map(Stamp::commit).collect::<Vec<_>>())?;
        let holds = |proves: fn(&Stamp) -> bool| match standing(&stamps, &commits, proves) {
            Some(stamp) => fits(conn, issue, stamp),
            None => Ok(false),
        };
        Ok(Self { r2: holds(Stamp::proves_r2)?, done: holds(|s| s.proves_r2() || s.proves_done())? })
    }
}

/// 오래된 것부터 놓인 스탬프에서, 뒤의 기록에 밀려나지 않은 가장 새 증거. `commits` 는 스탬프마다 확인한 커밋이다.
fn standing<'a>(stamps: &'a [Stamp], commits: &[Option<CommitId>], proves: fn(&Stamp) -> bool) -> Option<&'a Stamp> {
    let at = stamps.iter().rposition(proves)?;
    let after = |stamp: &Stamp| stamps.iter().filter(move |other| other.id > stamp.id).collect::<Vec<_>>();
    // 증거보다 앞선 실패도 본다. `DoneProof` 는 그 전에 실패한 검수를 대신하지 못한다.
    let failed = stamps.iter().filter(|s| s.verdict == StampVerdict::Fail).any(|fail| !after(fail).into_iter().any(|s| clears(s, fail.stage)));
    let known: Vec<CommitId> = commits.iter().flatten().cloned().collect();
    let resolve = |commit: &'_ Option<CommitId>| commit.as_ref().and_then(|commit| commit.resolve(&known)).cloned();
    let proven = resolve(&commits[at])?;
    let moved = commits[at + 1..].iter().any(|later| resolve(later).as_ref() != Some(&proven));
    (!failed && !moved).then_some(&stamps[at])
}

/// `pass` 가 앞선 `failed` 단계의 실패를 푸는가.
fn clears(pass: &Stamp, failed: StampStage) -> bool {
    pass.proves_r2()
        || match failed {
            StampStage::R1Pass | StampStage::R1Fail => pass.stage == StampStage::R1Pass && pass.verdict == StampVerdict::Pass,
            StampStage::R2Pass | StampStage::R2Fail => false,
            StampStage::DoneProof => pass.proves_done(),
        }
}

/// 스탬프를 기록할 때의 내용이 지금과 같은가.
fn fits(conn: &Connection, issue: &Issue, stamp: &Stamp) -> HubResult<bool> {
    match &stamp.brief_scope_hash {
        Some(seen) => Ok(*seen == brief::scope_hash(conn, issue)?),
        None => Ok(!edited_since(conn, issue, stamp)?),
    }
}

/// 스탬프를 기록한 이벤트를 찾지 못하면 그 뒤를 알 수 없으므로 모든 편집을 뒤의 것으로 친다.
/// 상위 이슈만 옮긴 이벤트에는 `scopeChanged` 대신 `parentId` 가 적힌다. 어느 쪽도 없으면 내용을 고친 것으로 친다.
fn edited_since(conn: &Connection, issue: &Issue, stamp: &Stamp) -> HubResult<bool> {
    let sql = "SELECT EXISTS(SELECT 1 FROM events WHERE
        seq>coalesce((SELECT max(seq) FROM events WHERE issue_id=?1 AND kind='stamp.recorded' AND json_extract(payload_json,'$.id')=?2),0)
        AND ((issue_id=?1 AND kind='constraint.added')
          OR (issue_id=?1 AND kind='issue.updated' AND coalesce(json_extract(payload_json,'$.scopeChanged'),1)
              AND json_type(payload_json,'$.parentId') IS NULL)
          OR (spec_id=?3 AND kind IN ('spec.approved','spec.revised','spec.updated','constraint.added','conflict.resolved'))))";
    Ok(conn.query_row(sql, params![issue.id, stamp.id, issue.spec_id], |r| r.get(0))?)
}
