//! 허브의 명세 지능: 비슷한 명세, 규칙 충돌, 승인 게이트, 개정.
use dotskills::hub::intel::*;
use dotskills::hub::store::*;
use dotskills::hub::types::*;
use serde_json::{json, Value};
use tempfile::TempDir;

fn hub() -> (TempDir, HubStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = HubStore::open_root(dir.path()).unwrap();
    (dir, store)
}

fn propose(store: &mut HubStore, title: &str, north_star: &str, nodes: Value) -> ProposeSpecResult {
    store.propose_spec(&serde_json::from_value(json!({ "title": title, "northStar": north_star, "nodes": nodes })).unwrap()).unwrap()
}

fn approve(store: &mut HubStore, id: SpecId) -> HubResult<Spec> {
    store.update_spec(id, &SpecPatch { status: Some(SpecStatus::Approved), ..SpecPatch::default() })
}

/// `Never cache tokens in Redis` 를 정한 명세와 이를 어기는 명세.
fn clash(store: &mut HubStore) -> (NodeId, ProposeSpecResult) {
    let rule = json!([{ "kind": "Decision", "title": "Token storage", "body": "Never cache session tokens in Redis" }]);
    let old = propose(store, "Login hardening", "Keep credentials out of shared memory", rule).spec.unwrap();
    let node = store.list_spec_nodes(old.id).unwrap()[0].id;
    let wish = json!([{ "kind": "Requirement", "title": "Faster sign-in", "body": "Allow Redis to cache session tokens" }]);
    (node, propose(store, "Sign-in latency", "Cut waiting time at the door", wish))
}

#[test]
fn similar_spec_is_offered_instead_of_a_duplicate() {
    let (_dir, mut store) = hub();
    let first = propose(&mut store, "Offline search index", "Find documents without a network", json!([]));
    assert_eq!(first.action, ProposeAction::Created);
    let first = first.spec.unwrap();
    let _ = propose(&mut store, "Invoice export", "Accountants download monthly totals", json!([]));

    let again = propose(&mut store, "Search index for offline documents", "Look up files on a plane", json!([]));
    assert_eq!(again.action, ProposeAction::SimilarFound);
    assert!(again.spec.is_none());
    assert_eq!(again.similar.len(), 1);
    assert_eq!(again.similar[0].spec_id, first.id);
    assert!(again.similar[0].diff_summary.contains("plane"), "{}", again.similar[0].diff_summary);
    assert_eq!(serde_json::to_value(&again).unwrap()["action"], "similar_found");
    assert_eq!(store.list_specs().unwrap().len(), 2);

    let forced = json!({ "title": "Search index for offline documents", "northStar": "On a plane", "forceNew": true });
    let forced = store.propose_spec(&serde_json::from_value(forced).unwrap()).unwrap();
    assert_eq!(forced.action, ProposeAction::Created);
    assert_eq!(forced.similar.len(), 1);
}

#[test]
fn index_follows_edits_particles_and_deletes() {
    let (_dir, mut store) = hub();
    let id = propose(&mut store, "결제 영수증 보관", "영수증을 오래 보관한다", json!([])).spec.unwrap().id;
    assert_eq!(store.similar_specs("영수증 보관을 자동화", "결제 뒤 처리").unwrap()[0].spec_id, id);
    let change = json!({ "title": "지도 확대", "northStar": "화면을 크게 본다", "note": "방향 전환" });
    let _ = store.revise_spec(id, &serde_json::from_value(change).unwrap()).unwrap();
    assert!(store.similar_specs("영수증 보관을 자동화", "결제 뒤 처리").unwrap().is_empty());
    assert_eq!(store.similar_specs("지도 확대", "화면").unwrap().len(), 1);
    // FTS 문법 글자가 섞여도 오류가 나지 않는다.
    store.similar_specs("\" OR * NEAR( -x:", "'; DROP TABLE specs").unwrap();
    store.delete_spec(id, "x").unwrap();
    assert!(store.similar_specs("지도 확대", "화면").unwrap().is_empty());
    let db = rusqlite::Connection::open(store.path()).unwrap();
    assert_eq!(db.query_row("SELECT count(*) FROM hub_fts", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
}

#[test]
fn rule_conflict_blocks_approval_until_superseded() {
    let (_dir, mut store) = hub();
    let (rule, result) = clash(&mut store);
    assert_eq!(result.action, ProposeAction::ConflictDetected);
    let spec = result.spec.unwrap();
    let [found] = &result.conflicts[..] else { panic!("{:?}", result.conflicts) };
    assert_eq!((found.kind, found.status), (ConflictKind::RuleConflict, ConflictStatus::Open));
    assert_eq!((found.source_spec_id, found.target_node_id), (spec.id, Some(rule)));
    assert_eq!(serde_json::to_value(found).unwrap()["resolutionAction"], "");

    let error = approve(&mut store, spec.id).unwrap_err();
    assert_eq!(error, HubError::OpenRuleConflict { spec_id: spec.id, conflict_ids: vec![found.id] });
    assert_eq!(error.code(), "open_rule_conflict");
    assert_eq!(store.get_spec(spec.id).unwrap(), spec, "막힌 승인은 명세를 바꾸지 않는다");

    assert!(store.resolve_conflict(found.id, Resolution::Supersede, " ", "x").is_err());
    let done = store.resolve_conflict(found.id, Resolution::Supersede, "Tokens are encrypted now", "lead").unwrap();
    assert_eq!(done.superseded_node_id, Some(rule));
    assert_eq!(done.conflict.resolution_note, "Tokens are encrypted now");
    assert_eq!(done.conflict.resolution_action, Some(ResolutionAction::Supersede));
    assert!(done.conflict.resolved_at.is_some());
    let replaced = store.get_node(rule).unwrap();
    let source = store.list_spec_nodes(spec.id).unwrap()[0].id.to_string();
    assert_eq!((replaced.superseded, replaced.superseded_by), (true, Some(source)));
    assert!(store.resolve_conflict(found.id, Resolution::KeepExisting, "again", "x").is_err());

    assert_eq!(approve(&mut store, spec.id).unwrap().status, SpecStatus::Approved);
    assert!(store.list_conflicts(Some(spec.id), Some(ConflictStatus::Open)).unwrap().is_empty());
    assert_eq!(store.list_conflicts(None, Some(ConflictStatus::Resolved)).unwrap().len(), 1);
    let kinds: Vec<String> = store.events_since(0, 1000).unwrap().into_iter().map(|e| e.kind).collect();
    for kind in ["spec.proposed", "conflict.detected", "conflict.resolved", "spec.approved"] {
        assert!(kinds.iter().any(|k| k == kind), "{kind}");
    }
}

#[test]
fn kept_rule_is_not_asked_again_until_the_text_changes() {
    let (_dir, mut store) = hub();
    let (rule, result) = clash(&mut store);
    let id = result.spec.unwrap().id;
    let _ = store.resolve_conflict(result.conflicts[0].id, Resolution::KeepExisting, "Will use memory", "lead").unwrap();
    assert!(!store.get_node(rule).unwrap().superseded);
    approve(&mut store, id).unwrap();

    let node = store.list_spec_nodes(id).unwrap()[0].id;
    let change = json!({ "note": "scope", "updateNodes": [{ "id": node, "body": "Allow Redis to cache session tokens for one hour" }] });
    let revised = store.revise_spec(id, &serde_json::from_value(change).unwrap()).unwrap();
    assert_eq!(revised.conflicts.len(), 1);
    assert_eq!(revised.spec.status, SpecStatus::Review, "승인 뒤에 생긴 충돌은 승인을 거둔다");
    assert_eq!((revised.spec.version, revised.revision.version), (3, 3));
    assert_eq!(revised.revision.snapshot["spec"]["status"], "review");
    assert_eq!(revised.revision.snapshot["nodes"][0]["body"], "Allow Redis to cache session tokens for one hour");
    assert_eq!(store.list_revisions(id).unwrap().len(), 3);
    assert_eq!(approve(&mut store, id).unwrap_err().code(), "open_rule_conflict");
}

/// 서버가 남긴 메모는 종류와 노드를 따로 적는다. 사람이 같은 글을 적어도 그 표시는 없다.
#[test]
fn only_the_servers_own_note_names_the_node_it_changed() {
    let (_dir, mut store) = hub();
    let id = propose(&mut store, "결제", "빠르게", json!([])).spec.unwrap().id;
    let _ = store.revise_spec(id, &serde_json::from_value(json!({ "note": "NODE-1 updated", "northStar": "최근 이력" })).unwrap()).unwrap();
    approve(&mut store, id).unwrap();
    let node = store.add_node(&serde_json::from_value(json!({ "kind": "Goal", "title": "이력", "body": "", "specId": id })).unwrap()).unwrap().id;
    let patch = serde_json::from_value(json!({ "title": "이력 보기" })).unwrap();
    store.update_node(node, &patch, "lead").unwrap();
    store.delete_node(node, "lead").unwrap();

    let seen: Vec<_> = store.list_revisions(id).unwrap().iter().map(|r| json!([r.note, r.node_edited])).collect();
    let server = |change: &str| json!([format!("{node} {change}"), { "nodeId": node, "change": change }]);
    assert_eq!(seen[1], json!(["NODE-1 updated", null]));
    assert_eq!(seen[3..], [server("added"), server("updated"), server("deleted")]);
    let last = store.list_revisions(id).unwrap().pop().unwrap();
    assert_eq!(last.snapshot.as_object().unwrap().keys().collect::<Vec<_>>(), ["nodes", "spec"], "기록의 꼴은 그대로다");
}

#[test]
fn node_added_after_the_proposal_is_checked_at_approval() {
    let (_dir, mut store) = hub();
    let rule = json!([{ "kind": "Invariant", "title": "외부 네트워크 호출 금지", "body": "" }]);
    let _ = propose(&mut store, "오프라인 보장", "비행기에서도 동작", rule);
    let id = propose(&mut store, "통계 수집", "쓰임새를 안다", json!([])).spec.unwrap().id;
    let node = json!({ "kind": "Requirement", "title": "집계", "body": "외부 네트워크로 호출을 허용", "specId": id });
    store.add_node(&serde_json::from_value(node).unwrap()).unwrap();
    assert_eq!(approve(&mut store, id).unwrap_err().code(), "open_rule_conflict");
    assert_eq!(store.list_conflicts(Some(id), Some(ConflictStatus::Open)).unwrap().len(), 1);
    // 다시 시도해도 같은 충돌을 늘리지 않는다.
    assert_eq!(approve(&mut store, id).unwrap_err().code(), "open_rule_conflict");
    assert_eq!(store.list_conflicts(Some(id), None).unwrap().len(), 1);
}

#[test]
fn unrelated_or_agreeing_rules_do_not_conflict() {
    let (_dir, mut store) = hub();
    let rules = json!([
        { "kind": "NonGoal", "title": "Mobile layout", "body": "" },
        { "kind": "Constraint", "title": "Secrets", "body": "Must not log api keys" },
        { "kind": "Decision", "title": "배포 창", "body": "금요일 배포는 불가피하면 승인" }
    ]);
    let _ = propose(&mut store, "Desktop first", "One screen done well", rules);
    let nodes = json!([
        { "kind": "Requirement", "title": "Rotate api keys", "body": "Never log api keys" },
        { "kind": "Requirement", "title": "Dark theme", "body": "Allow choosing colours" },
        { "kind": "Requirement", "title": "금요일 배포", "body": "금요일 배포 허용" }
    ]);
    let result = propose(&mut store, "Settings page", "Users adjust preferences", nodes);
    assert_eq!(result.action, ProposeAction::Created, "{:?}", result.conflicts);
}

/// 규칙 하나를 둔 허브에 요구사항을 제안했을 때의 결과.
fn against(rule: &str, wish: &str) -> ProposeAction {
    let (_dir, mut store) = hub();
    let _ = propose(&mut store, "One", "Alpha", json!([{ "kind": "Invariant", "title": "R1", "body": rule }]));
    propose(&mut store, "Two", "Beta", json!([{ "kind": "Decision", "title": "D1", "body": wish }])).action
}

#[test]
fn conflicts_are_found_in_every_readme_language() {
    // 언어, 금지 낱말, 부정 구문, 같은 일을 허용하는 글
    let cases = [
        ("en", "Network calls are prohibited in the editor", "The editor must not make network calls", "Allow network calls in the editor"),
        ("ko", "편집기에서 네트워크 호출을 금지한다", "편집기에서 네트워크 호출을 하면 안 된다", "편집기에서 네트워크 호출을 허용한다"),
        ("ja", "エディターでのネットワーク通信を禁止する", "エディターでネットワーク通信をしてはならない", "エディターでのネットワーク通信を許可する"),
        ("zh-CN", "禁止在编辑器中发起网络请求", "编辑器不得发起网络请求", "允许在编辑器中发起网络请求"),
        ("zh-TW", "禁止在編輯器中發出網路請求", "編輯器不得發出網路請求", "允許在編輯器中發出網路請求"),
        ("es", "Prohibido hacer llamadas de red en el editor", "El editor no debe hacer llamadas de red", "Permitir hacer llamadas de red en el editor"),
        ("fr", "Les appels réseau sont interdits dans l’éditeur", "L’éditeur ne doit pas faire d’appels réseau", "Autoriser les appels réseau dans l’éditeur"),
        ("de", "Netzwerkaufrufe im Editor sind verboten", "Der Editor darf keine Netzwerkaufrufe starten", "Netzwerkaufrufe im Editor sind erlaubt"),
    ];
    for (language, forbid, negated, allow) in cases {
        for rule in [forbid, negated] {
            assert_eq!(against(rule, allow), ProposeAction::ConflictDetected, "{language}: {rule} / {allow}");
            assert_eq!(against(allow, rule), ProposeAction::ConflictDetected, "{language}: {allow} / {rule}");
        }
        assert_eq!(against(forbid, negated), ProposeAction::Created, "{language}: 둘 다 금지다");
    }
}

#[test]
fn words_that_only_look_like_a_ban_or_permission_do_not_conflict() {
    let cases = [
        ("편집기에서 네트워크 호출은 불가피하다", "편집기에서 네트워크 호출을 허용한다"),
        ("편집기에서 네트워크 호출을 금지하지 않는다", "편집기에서 네트워크 호출을 허용한다"),
        ("エディターでのネットワーク通信は不可欠だ", "エディターでのネットワーク通信を許可する"),
        ("エディターでネットワーク通信をしなければならない", "エディターでのネットワーク通信を許可する"),
        ("编辑器发起网络请求不可避免", "允许在编辑器中发起网络请求"),
        ("編輯器不得不發出網路請求", "允許在編輯器中發出網路請求"),
        ("Network calls are not forbidden in the editor", "Allow network calls in the editor"),
        ("No está prohibido hacer llamadas de red en el editor", "Permitir hacer llamadas de red en el editor"),
        ("Les appels réseau ne sont pas interdits dans l’éditeur", "Autoriser les appels réseau dans l’éditeur"),
        ("Netzwerkaufrufe im Editor sind nicht verboten", "Netzwerkaufrufe im Editor sind erlaubt"),
        // 같은 언어의 다른 일
        ("禁止在编辑器中发起网络请求", "允许用户导出每月账单"),
        ("エディターでのネットワーク通信を禁止する", "請求書の印刷を許可する"),
        ("Prohibido hacer llamadas de red en el editor", "Permitir exportar facturas cada mes"),
    ];
    for (rule, wish) in cases {
        assert_eq!(against(rule, wish), ProposeAction::Created, "{rule} / {wish}");
    }
}

/// 화면은 `message`·`summary` 를 읽지 않고 이 값들로 여덟 언어의 글을 만든다.
#[test]
fn conflicts_events_and_errors_carry_fields_a_screen_can_translate() {
    let (_dir, mut store) = hub();
    let (rule, result) = clash(&mut store);
    let (id, found) = (result.spec.unwrap().id, result.conflicts[0].clone());
    let text = found.clash.clone().expect("판정이 만든 충돌은 언제나 나뉜다");
    assert_eq!((text.rule_id, text.rule_kind), (rule, NodeKind::Decision));
    assert_eq!(text.to_string(), found.summary);

    let error = approve(&mut store, id).unwrap_err().to_json();
    assert_eq!((&error["specId"], &error["conflictIds"]), (&json!(id), &json!([found.id])));
    let _ = store.resolve_conflict(found.id, Resolution::Supersede, "새 규칙", "t").unwrap();
    for kind in ["conflict.detected", "conflict.resolved"] {
        let event = store.events_since(0, 100).unwrap().into_iter().find(|event| event.kind == kind).unwrap();
        assert_eq!((&event.payload["clash"], &event.payload["conflictId"]), (&json!(text), &json!(found.id)), "{kind}");
    }

    let issue = store.create_issue(&serde_json::from_value(json!({ "title": "t", "goal": "g" })).unwrap()).unwrap().id;
    let skipped = store.transition_issue(issue, IssueStatus::Done, "t").unwrap_err().to_json();
    assert_eq!((&skipped["from"], &skipped["to"]), (&json!("Todo"), &json!("Done")));
    for to in [IssueStatus::InProgress, IssueStatus::R1Review] {
        let _ = store.transition_issue(issue, to, "t").unwrap();
    }
    let unproven = store.transition_issue(issue, IssueStatus::R2Pass, "t").unwrap_err().to_json();
    assert_eq!((&unproven["code"], &unproven["reason"], &unproven["issueId"]), (&json!("proof_required"), &json!("needs_r2_pass"), &json!(issue)));
    let outside = store.claim(issue, "t", &["../x".into()], ClaimMode::Own).unwrap_err().to_json();
    assert_eq!((&outside["reason"], &outside["path"]), (&json!("path_parent_folder"), &json!("../x")));
    let blank = store.add_constraint(issue, " ", "b", "t").unwrap_err().to_json();
    assert_eq!((&blank["code"], &blank["reason"], &blank["field"]), (&json!("invalid_input"), &json!("empty_field"), &json!("title")));
}
