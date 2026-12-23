// 검수 대기열 보존 시험(Astra A-3·결정 #22): tmp-clean 은 review-queue 와 검수 증거 파일이 든 폴더를 지우지 않는다.
// tmpclean_safe.rs 는 시험 이름·순서가 고정된 계약 파일이라(dsclippy1 d05) 새 시험은 이 파일에 둔다.
mod tmpclean_common;

use std::fs;
use tmpclean_common::*;

const OLD: u64 = 5 * DAY;

#[test]
fn s14_review_queue_and_evidence_are_never_would_remove() {
    // Astra A-3·결정 #22: 검수 대기열 폴더와 그 증거 파일은 접두·나이·all 기준이 맞아도 지우지 않는다.
    let b = box3("s14");
    b.write_local(serde_json::json!({ "protectTmpclean": ["review-queue"] }));
    let r = b.root.to_str().unwrap().to_owned();
    let queue = mk_tree(&b.root, "review-queue", OLD);
    let inner = mk_tree(&queue, "ds03-inner", OLD);
    let mut evidence = Vec::new();
    for (dir, file) in [("ds03-ev-log", "events.log"), ("ds03-ev-hist", "review-history.json"), ("ds03-ev-reply", "h55-reply.txt")] {
        let d = mk_tree(&b.root, dir, OLD);
        fs::write(d.join("sub").join(file), b"x").unwrap();
        set_tree_mtime(&d, ago(OLD));
        evidence.push(d);
    }
    let plain = mk_tree(&b.root, "ds03-plain", OLD);
    let check = |o: &std::process::Output| {
        assert_eq!(code(o), 0, "{}", err(o));
        let v: serde_json::Value = serde_json::from_str(out(o).trim()).expect("stdout 은 JSON 한 개");
        let would = v["wouldRemove"].to_string().to_lowercase();
        assert!(!would.contains("review-queue"), "review-queue 는 wouldRemove 에 없다: {would}");
        assert!(!would.contains("ds03-ev-"), "증거 파일이 든 폴더는 wouldRemove 에 없다: {would}");
        would
    };
    // 접두로 직접 겨냥해도, 대기열 폴더 자체를 루트로 줘도 후보가 되지 않는다.
    let would = check(&b.run(&["--root", &r, "--prefix", "review", "--prefix", "ds03-", "--days", "1", "--dry-run", "--json", "--now", NOW]));
    assert!(would.contains("ds03-plain"), "보호 대상이 아닌 폴더는 그대로 후보다: {would}");
    check(&b.run(&["--root", queue.to_str().unwrap(), "--dry-run", "--json", "--now", NOW]));
    fs::write(b.config_file(), serde_json::json!({ "protect": [b.base.join("_box_keep")], "roots": [{ "path": r, "all": true, "days": 1 }] }).to_string()).unwrap();
    check(&b.run(&["--dry-run", "--json", "--now", NOW]));
    let o = b.run(&["--root", &r, "--prefix", "review", "--prefix", "ds03-", "--days", "1", "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(queue.exists() && inner.exists(), "review-queue 는 실제 실행에서도 남는다");
    assert!(evidence.iter().all(|d| d.exists()), "증거 파일이 든 폴더는 남는다");
    assert!(!plain.exists(), "보호 대상이 아닌 폴더는 지운다");
    let listed = out(&b.run(&["--list-protected"])).to_lowercase();
    for needle in ["review-queue", "events.log", "review-history.json", "-reply.txt"] {
        assert!(listed.contains(needle), "--list-protected 에 {needle} 가 없다:\n{listed}");
    }
}
