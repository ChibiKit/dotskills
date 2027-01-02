//! 검수 증거가 지금도 유효한가. 통과한 적이 있다는 것만으로는 이슈를 끝낼 수 없다.
//!
//! 가장 새 증거 하나만 보고, 다음을 모두 지켜야 한다.
//! - 판정: 그 뒤로 풀리지 않은 실패가 없다. 실패는 같은 단계의 새 통과나, 다른 모델이 한 새 `R2Pass` 로만 풀린다(`clears`).
//! - 커밋: 그 뒤의 스탬프가 다른 커밋을 가리키지 않는다. 가리키면 그 커밋은 아직 그 검수를 받지 않았다.
//! - 내용: 스탬프에 적힌 내용의 해시(`brief_scope_hash`)가 지금과 같다.
//!
//! 옛 스탬프(v2.0.2 까지)에는 해시가 없다. 지어내 채우지 않고 `None` 으로 두며, 그 스탬프를 기록한 뒤로
//! 이슈의 내용이나 이어진 명세를 고친 이벤트가 없을 때만 받는다. 담당자만 바꿔도 같은 이벤트가 남아 거절될 수 있는데,
//! 그때는 스탬프를 새로 기록하면 된다. 판정과 커밋은 옛 스탬프도 똑같이 지킨다.
use super::brief;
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
    pub(super) fn of(conn: &Connection, issue: &Issue) -> HubResult<Self> {
        let stamps = stamps(conn, issue.id)?;
        let holds = |proves: fn(&Stamp) -> bool| match standing(&stamps, proves) {
            Some(stamp) => fits(conn, issue, stamp),
            None => Ok(false),
        };
        Ok(Self { r2: holds(Stamp::proves_r2)?, done: holds(|s| s.proves_r2() || s.proves_done())? })
    }
}

/// 오래된 것부터 놓인 스탬프에서, 뒤의 기록에 밀려나지 않은 가장 새 증거.
fn standing(stamps: &[Stamp], proves: fn(&Stamp) -> bool) -> Option<&Stamp> {
    let proof = stamps.iter().rfind(|stamp| proves(stamp))?;
    let after = |stamp: &Stamp| stamps.iter().filter(move |other| other.id > stamp.id).collect::<Vec<_>>();
    // 증거보다 앞선 실패도 본다. `DoneProof` 는 그 전에 실패한 검수를 대신하지 못한다.
    let failed = stamps.iter().filter(|s| s.verdict == StampVerdict::Fail).any(|fail| !after(fail).into_iter().any(|s| clears(s, fail.stage)));
    let moved = after(proof).into_iter().any(|later| !same_commit(&later.commit_sha, &proof.commit_sha));
    (!failed && !moved).then_some(proof)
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

/// 줄여 적은 SHA 는 앞부분이 같으면 같은 커밋이다. 비어 있으면 어느 커밋인지 말하지 않은 것이라 견주지 않는다.
fn same_commit(later: &str, proof: &str) -> bool {
    let (later, proof) = (later.trim().to_ascii_lowercase(), proof.trim().to_ascii_lowercase());
    later.starts_with(&proof) || proof.starts_with(&later)
}

/// 스탬프를 기록할 때의 내용이 지금과 같은가.
fn fits(conn: &Connection, issue: &Issue, stamp: &Stamp) -> HubResult<bool> {
    match &stamp.brief_scope_hash {
        Some(seen) => Ok(*seen == brief::scope_hash(conn, issue)?),
        None => Ok(!edited_since(conn, issue, stamp)?),
    }
}

/// 스탬프를 기록한 이벤트를 찾지 못하면 그 뒤를 알 수 없으므로 모든 편집을 뒤의 것으로 친다.
fn edited_since(conn: &Connection, issue: &Issue, stamp: &Stamp) -> HubResult<bool> {
    let sql = "SELECT EXISTS(SELECT 1 FROM events WHERE
        seq>coalesce((SELECT max(seq) FROM events WHERE issue_id=?1 AND kind='stamp.recorded' AND json_extract(payload_json,'$.id')=?2),0)
        AND ((issue_id=?1 AND kind IN ('issue.updated','constraint.added'))
          OR (spec_id=?3 AND kind IN ('spec.approved','spec.revised','spec.updated','constraint.added','conflict.resolved'))))";
    Ok(conn.query_row(sql, params![issue.id, stamp.id, issue.spec_id], |r| r.get(0))?)
}
