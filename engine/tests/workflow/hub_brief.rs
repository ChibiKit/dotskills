//! 명령줄의 이슈 선택과 경로 목록, 브리프의 예산과 체크포인트 복원.
use super::hub_cli::{run_cli, Hub};
use serde_json::{json, Value};

/// `HUB-1` 만 진행 중인 이슈 둘.
fn two_issues() -> Hub {
    let h = Hub::init();
    h.ok("issue create --title T --goal G");
    h.ok("issue create --title Other --goal G");
    h.ok("issue move HUB-1 --to InProgress");
    h
}

#[test]
fn a02_commas_inside_braces_belong_to_the_glob() {
    let h = two_issues();
    let patterns = |list: &str| -> Vec<Value> {
        let held = h.call(&["claim", "--issue", "HUB-1", "--agent", "dev", "--owns", list]).unwrap();
        h.ok("claim --issue HUB-1 --agent dev --release");
        held.as_array().unwrap().iter().map(|c| c["pattern"].clone()).collect()
    };
    assert_eq!(patterns("src/{a,b}.rs"), ["src/{a,b}.rs"]);
    assert_eq!(patterns("docs/x.md, src/{a,{b,c}}.rs ,tests/*"), ["docs/x.md", "src/{a,{b,c}}.rs", "tests/*"]);
    assert_eq!(patterns("a.rs,,b.rs"), ["a.rs", "b.rs"]);
    let broken = h.call(&["claim", "--issue", "HUB-1", "--agent", "dev", "--owns", "src/{a,b.rs"]);
    assert_eq!(broken.unwrap_err()["code"], "invalid_path");
    let lists = ["--owns", "src/{a,b}.rs", "--reads", "{x,y}/z", "--fails", "one,two"];
    let made = h.call(&[&["issue", "create", "--title", "T", "--goal", "G"], &lists[..]].concat()).unwrap();
    assert_eq!((&made["owns"], &made["reads"], &made["fails"]), (&json!(["src/{a,b}.rs"]), &json!(["{x,y}/z"]), &json!(["one", "two"])));
}

#[test]
fn c01_issue_option_and_word_choose_the_same_issue() {
    let h = two_issues();
    for form in ["HUB-2", "--issue HUB-2"] {
        assert_eq!(h.ok(&format!("brief {form}"))["issue"]["id"], "HUB-2");
        assert_eq!(h.ok(&format!("checkpoint {form} --note n --agent dev"))["issueId"], "HUB-2");
    }
    assert_eq!(h.ok("brief")["issue"]["id"], "HUB-1", "고르지 않으면 진행 중인 이슈다");
    let saved = || h.db().query_row("SELECT count(*) FROM events", [], |r| r.get::<_, i64>(0)).unwrap();
    let before = saved();
    for both in [
        "brief HUB-1 --issue HUB-2", "checkpoint HUB-1 --issue HUB-2 --note n", "issue show HUB-1 --issue HUB-2", "issue move HUB-1 --issue HUB-2 --to Canceled",
    ] {
        h.err(both, "invalid_arguments");
    }
    h.err("brief --issue HUB-2 --agent dev", "invalid_arguments");
    h.err("checkpoint --issue HUB-9 --note n", "not_found");
    assert!(run_cli(&h.args("checkpoint --issue nope --note n")).is_err());
    assert_eq!(saved(), before);
}

#[test]
fn c02_a_manual_checkpoint_keeps_its_summary() {
    let h = two_issues();
    let latest = |payload: Option<&str>| {
        let mut words = vec!["event", "--kind", "checkpoint", "--issue", "HUB-1", "--agent", "qa", "--summary", "새 결정"];
        words.extend(payload.into_iter().flat_map(|p| ["--payload", p]));
        h.call(&words).unwrap();
        let found = h.ok("brief HUB-1 --budget-tokens 1")["latestCheckpoint"].clone();
        assert_eq!(h.ok("brief HUB-1 --budget-tokens 10000")["latestCheckpoint"], found);
        found
    };
    for payload in [None, Some("{}"), Some(r#"{"note":""}"#), Some(r#"{"note":null}"#)] {
        assert_eq!(latest(payload)["note"], "새 결정", "{payload:?}");
    }
    let extra = latest(Some(r#"{"phase":"write"}"#));
    assert_eq!((&extra["note"], &extra["phase"]), (&json!("새 결정"), &json!("write")));
    assert_eq!(latest(Some(r#"{"note":"직접 쓴 메모"}"#))["note"], "직접 쓴 메모");
    let odd = latest(Some(r#"{"note":7}"#));
    assert_eq!((&odd["note"], &odd["payload"]["note"]), (&json!("새 결정"), &json!(7)));
    // 명령이 남긴 빈 메모는 비어 있다는 뜻이다.
    h.ok("checkpoint HUB-1 --auto");
    assert_eq!(h.ok("brief HUB-1")["latestCheckpoint"]["note"], "");
}

#[test]
fn c02_only_a_real_brief_hash_marks_a_command_checkpoint() {
    let h = two_issues();
    for hash in [json!(null), json!(""), json!(" "), json!(7), json!(false), json!({}), json!([]), json!("none")] {
        for note in [json!(""), json!("  "), json!(null)] {
            let payload = json!({ "note": note, "briefHash": hash, "extra": 1 }).to_string();
            let words = ["event", "--kind", "checkpoint", "--issue", "HUB-1", "--agent", "qa", "--summary", "manual", "--payload", &payload];
            h.call(&words).unwrap();
            let latest = h.ok("brief HUB-1 --budget-tokens 1")["latestCheckpoint"].clone();
            assert_eq!((&latest["note"], &latest["extra"]), (&json!("manual"), &json!(1)), "{payload}");
            assert_eq!(latest.get("briefHash"), Some(&hash), "{payload}");
        }
    }
}

#[test]
fn c03_the_reported_minimum_is_enough() {
    let h = two_issues();
    let accepts = |format: &str, budget: &str| {
        let args = h.args(&format!("brief HUB-1 --strict-budget --format {format} {budget}"));
        run_cli(&args).map(|_| ()).map_err(|e| serde_json::from_str::<Value>(&e).unwrap()["minimum_tokens"].as_u64().unwrap())
    };
    // 길이를 한 글자씩 늘려 자릿수가 바뀌는 경계를 모두 지난다.
    for size in (1..40).chain((3300..3420).step_by(3)) {
        h.db().execute("UPDATE issues SET goal=?1 WHERE id='HUB-1'", ["g".repeat(size)]).unwrap();
        for format in ["json", "compact"] {
            let least = accepts(format, "--budget-tokens 1").unwrap_err();
            assert_eq!(accepts(format, &format!("--budget-tokens {least}")), Ok(()), "{format} {size} {least}");
            assert!(accepts(format, &format!("--budget-tokens {}", least - 1)).is_err(), "{format} {size}: {least} 보다 작아도 된다");

            // 창 크기로 정한 예산도 안내값만큼 되면 통과한다.
            let least = accepts(format, "--context-window 20 --budget-ratio 0.05").unwrap_err();
            let window = |size: u64| format!("--context-window {size} --budget-ratio 0.05");
            for budget in [format!("--budget-tokens {least}"), window(least * 20), window(least * 20 + 19)] {
                assert_eq!(accepts(format, &budget), Ok(()), "{format} {size} {budget}");
            }
        }
    }
}

#[test]
fn c04_a_decimal_ratio_is_multiplied_exactly() {
    let h = two_issues();
    let budget = |window: &str, ratio: &str| {
        let brief = h.ok(&format!("brief HUB-1 --context-window {window} --budget-ratio {ratio}"));
        brief["budget_tokens"].as_u64().unwrap()
    };
    for (window, ratio, want) in [
        ("100", "0.29", 29),
        ("100000", "0.0003", 30),
        ("1000000", "0.0157", 15_700),
        ("1000000", "1.57e-2", 15_700),
        ("1000000", "157E-4", 15_700),
        ("9007199254740995", "1", 9_007_199_254_740_995),
        ("9007199254740995", "1.000", 9_007_199_254_740_995),
        ("18446744073709551615", "0.5", 9_223_372_036_854_775_807),
        ("18446744073709551615", "1", u64::MAX),
        ("18446744073709551615", "0.99999999999999999999", u64::MAX - 1),
        // 보정값을 더하면 올라가 버리는, 정수 바로 아래의 값
        ("100", "0.28999999999999999999", 28),
        ("1", "5e-324", 0),
        ("1", "1e-500", 0),
    ] {
        assert_eq!(budget(window, ratio), want, "{window} x {ratio}");
    }
    for step in 100..=500u64 {
        assert_eq!(budget("200000", &format!("0.{step:04}")), step * 20);
    }
    for bad in ["0", "-0.0", "-1", "NaN", "Inf", "1.01", "1.0000000000000000000001", "1e1", "0x1", "."] {
        h.err(&format!("brief HUB-1 --context-window 100 --budget-ratio {bad}"), "invalid_input");
    }
    assert_eq!(h.ok("brief HUB-1 --context-window 100 --budget-ratio 5e-2")["budget_ratio"], json!(0.05));
}

#[test]
fn c04_long_ratios_are_neither_cut_nor_rounded() {
    let h = two_issues();
    let brief = |window: &str, ratio: &str| h.call(&["brief", "HUB-1", "--context-window", window, "--budget-ratio", ratio]);
    let zeros = |n: usize| "0".repeat(n);
    for length in [17, 20, 37, 38, 39, 40, 400, 2000] {
        // 1/3 보다 아주 조금 크거나 작다.
        let (over, under) = (format!("0.{}4", "3".repeat(length)), format!("0.{}", "3".repeat(length)));
        let most = format!("0.{}", "9".repeat(length + 3));
        for (window, ratio, want) in [
            ("3", over.as_str(), 1), ("357", over.as_str(), 119), ("3", under.as_str(), 0), ("357", under.as_str(), 118),
            ("18446744073709551615", most.as_str(), u64::MAX - 1),
            ("18446744073709551615", &format!("1.{}", zeros(length)), u64::MAX),
            ("18446744073709551615", &format!("1{}e-{length}", zeros(length)), u64::MAX),
            ("100", &format!("0.{}29e{length}", zeros(length)), 29),
            ("100", &format!("29{}E-{}", zeros(length), length + 2), 29),
        ] {
            assert_eq!(brief(window, ratio).unwrap()["budget_tokens"], want, "{window} x {ratio}");
        }
        for bad in [format!("1.{}1", zeros(length)), format!("0.{}", zeros(length)), format!("-0.{}1", zeros(length)), format!("0.{}1x", zeros(length))] {
            assert_eq!(brief("3", &bad).unwrap_err()["code"], "invalid_input", "{bad}");
        }
    }
    // 지수가 정수형을 넘어도 범위를 올바로 가린다.
    let huge = "9".repeat(30);
    let tiny = brief("18446744073709551615", &format!("1e-{huge}")).unwrap();
    assert_eq!(tiny["budget_tokens"], 0);
    assert!(tiny["budget_ratio"].as_f64().unwrap() > 0.0);
    for bad in [format!("1e{huge}"), format!("0.1e+{huge}"), format!("0e{huge}"), format!("0e-{huge}")] {
        assert_eq!(brief("3", &bad).unwrap_err()["code"], "invalid_input", "{bad}");
    }
}

#[test]
fn c03_a_long_ratio_accepts_the_reported_minimum() {
    let h = two_issues();
    let ratio = format!("0.{}4", "3".repeat(38));
    let accepts = |window: u64| {
        let args = h.args(&format!("brief HUB-1 --strict-budget --context-window {window} --budget-ratio {ratio}"));
        run_cli(&args).map(|_| ()).map_err(|e| serde_json::from_str::<Value>(&e).unwrap()["minimum_tokens"].as_u64().unwrap())
    };
    let least = accepts(1).unwrap_err();
    assert_eq!(accepts(least * 3), Ok(()), "{least}");
    assert!(accepts(least * 3 - 1).is_err());
}

#[test]
fn c04_the_settings_file_keeps_every_digit() {
    let h = two_issues();
    let budget = |config: &str| {
        std::fs::write(h.0.path().join(".dotskills/hub.config.json"), config).unwrap();
        h.ok("brief HUB-1 --context-window 100")["budget_tokens"].as_u64().unwrap()
    };
    let over = format!(r#"{{"contextWindow":3,"briefBudgetRatio":0.{}4}}"#, "3".repeat(60));
    for (config, want) in [
        (r#"{"briefBudgetRatio":0.099999999999999999}"#, 9),
        (r#"{"hub":{"briefBudgetRatio":0.099999999999999999}}"#, 9),
        (r#"{ "briefBudgetRatio" : 9.9999999999999999E-2 , "port" : 1 }"#, 9),
        (r#"{"brief\u0042udgetRatio":0.099999999999999999}"#, 9),
        (r#"{"note":"\"briefBudgetRatio\":0.5, {","x":[{"briefBudgetRatio":0.5}],"briefBudgetRatio":0.1}"#, 10),
        (r#"{"briefBudgetRatio":0.5,"briefBudgetRatio":0.099999999999999999}"#, 9),
        (r#"{"briefBudgetRatio":1}"#, 100),
        (&over, 33),
        // 틀린 값은 없는 것으로 보고 기본값 0.02 를 쓴다.
        (r#"{"briefBudgetRatio":1.00000000000000000001}"#, 2),
        (r#"{"briefBudgetRatio":0}"#, 2),
        (r#"{"briefBudgetRatio":-0.1}"#, 2),
        (r#"{"briefBudgetRatio":"0.1"}"#, 2),
        (r#"{"briefBudgetRatio":null}"#, 2),
        (r#"{"briefBudgetRatio":[0.1]}"#, 2),
        (r#"{"briefBudgetRatio":.1}"#, 2),
        (r#"{"briefBudgetRatio":0.1"#, 2),
    ] {
        assert_eq!(budget(config), want, "{config}");
    }
    budget(&over);
    assert_eq!(h.ok("brief HUB-1")["budget_tokens"], 1);
}

#[test]
fn c04_a_number_too_big_for_f64_does_not_reset_the_other_settings() {
    let h = two_issues();
    let set = |config: &str| std::fs::write(h.0.path().join(".dotskills/hub.config.json"), config).unwrap();
    let budget = |config: &str| {
        set(config);
        h.ok("brief HUB-1 --context-window 100")["budget_tokens"].as_u64().unwrap()
    };
    for (config, want) in [
        (r#"{"other":1e309,"briefBudgetRatio":0.099999999999999999}"#, 9),
        (r#"{"briefBudgetRatio":0.099999999999999999,"other":1e309}"#, 9),
        (r#"{"nested":{"briefBudgetRatio":1e400},"briefBudgetRatio":0.099999999999999999}"#, 9),
        (r#"{"other":1e400,"hub":{"briefBudgetRatio":0.099999999999999999}}"#, 9),
        (r#"{"other":[-1E+999,{"x":1e309}],"briefBudgetRatio":0.1}"#, 10),
        // 큰 수가 그 칸 자신이면 그 칸만 기본값 0.02 를 쓴다.
        (r#"{"briefBudgetRatio":1e309}"#, 2),
        (r#"{"briefBudgetRatio":0.1,"hub":{"briefBudgetRatio":1e309}}"#, 2),
        // 다른 곳의 같은 이름은 읽지 않는다.
        (r#"{"other":1e309,"nested":{"briefBudgetRatio":0.5}}"#, 2),
        (r#"{"other":1e309,"note":"\"briefBudgetRatio\":0.5"}"#, 2),
        (r#"{"other":1e309,"briefBudgetRatio":"0.1"}"#, 2),
        (r#"{"other":1e309,"briefBudgetRatio":["0.1"]}"#, 2),
        (r#"{"other":1e309,"briefBudgetRatio":0}"#, 2),
        (r#"{"other":1e309,"briefBudgetRatio":-0.1}"#, 2),
        (r#"{"other":1e309,"briefBudgetRatio":1.5}"#, 2),
    ] {
        assert_eq!(budget(config), want, "{config}");
    }
    // 문법이 틀린 파일은 큰 수가 있든 없든 통째로 쓰지 않는다.
    for broken in [
        r#""briefBudgetRatio":0.1,"x":N"#, r#"{"briefBudgetRatio":0.1,"x":N"#, r#"{"briefBudgetRatio":0.1,"x":N,}"#, r#"{"briefBudgetRatio":0.1,"x":[N,]}"#,
        r#"{"briefBudgetRatio":0.1,"x":N]"#, r#"{"briefBudgetRatio":0.1 "x":N}"#, r#"{"briefBudgetRatio":0.1,"x":N} 1"#, r#"{"briefBudgetRatio":0.1,N:1}"#,
        r#"{"briefBudgetRatio":0.1,"x":0N}"#, r#"{"briefBudgetRatio":0.1,"x":+N}"#, r#"{"briefBudgetRatio":0.1,"x":N.}"#, r#"{"briefBudgetRatio":0.1,"x":N-1}"#,
        r#"{"briefBudgetRatio":0.1,"x":--N}"#, r#"{"briefBudgetRatio":0.1,"x":N N}"#, r#"{"briefBudgetRatio":0.1,"x":N"a"}"#, r#"{"briefBudgetRatio":0.1,"x":"N}"#,
        r#"{"briefBudgetRatio":0.1,"x":N,"y":"\q"}"#, r#"{"briefBudgetRatio":0.1,"x":N,"y":"\ud800"}"#, r#"{"briefBudgetRatio":0.1,"x":N,"y":truE}"#,
    ] {
        for number in ["1", "1e309"] {
            let config = broken.replace('N', number);
            assert_eq!(budget(&config), 2, "{config}");
        }
    }
    // 다른 칸도 그대로 읽는다. 목록 속 숫자는 낱말이 아니다.
    set(r#"{"other":1e309,"contextWindow":50000,"briefBudgetRatio":0.1,"similarLimit":2,"forbidWords":["redlisted",7],"allowWords":["greenlit"]}"#);
    assert_eq!(h.ok("brief HUB-1")["budget_tokens"], 5000);
    let settings = dotskills::hub::settings::Settings::beside(&h.0.path().join(".dotskills/hub.sqlite"));
    assert_eq!((settings.forbid_words(), settings.allow_words()), (vec!["redlisted".to_owned()], vec!["greenlit".to_owned()]));
    assert_eq!(settings.similar_limit().get(), 2);
}
