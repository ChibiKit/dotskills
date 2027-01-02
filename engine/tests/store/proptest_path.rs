//! `PathPattern` 의 속성 시험: 어떤 글이 와도 멈추지 않고, 겹침은 대칭이며, 품은 경로를 놓치지 않는다.
use dotskills::hub::types::PathPattern;
use proptest::prelude::*;

/// 글롭 글자를 많이 섞은 조각. 무작위 글자만으로는 괄호와 별표가 좀처럼 이어지지 않는다.
fn glob_segment() -> impl Strategy<Value = String> {
    let piece = prop_oneof![
        4 => "[a-cA-C.]{1,3}",
        1 => Just("*".to_owned()),
        1 => Just("?".to_owned()),
        1 => Just("[a-c]".to_owned()),
        1 => Just("[!b]".to_owned()),
        1 => Just("{a,bc}".to_owned()),
        1 => "[가-나éß]",
    ];
    prop_oneof![
        1 => Just("**".to_owned()),
        6 => prop::collection::vec(piece, 1..4).prop_map(|pieces| pieces.concat()).prop_filter("폴더 표기가 아닌 조각", |text| text != "." && text != ".."),
    ]
}

fn pattern() -> impl Strategy<Value = PathPattern> {
    (prop::collection::vec(glob_segment(), 1..5), prop::option::of("[a-bA-B]{1,2}")).prop_map(|(parts, symbol)| {
        let path = parts.join("/");
        symbol.map_or(path.clone(), |symbol| format!("{path}::{symbol}")).parse().expect("올바른 패턴")
    })
}

/// 확장자가 없어 디렉터리일 수 있는 평범한 이름.
fn folder() -> impl Strategy<Value = Vec<String>> {
    prop::collection::vec("[a-z]{1,4}", 1..4)
}

fn parse(text: &str) -> PathPattern {
    text.parse().expect("올바른 패턴")
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 512, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn any_text_parses_or_fails_without_panic(a in any::<String>(), b in r"[\[\]{}*?,!^\-:./\\a-c가]{0,24}") {
        for text in [&a, &b] {
            let Ok(parsed) = text.parse::<PathPattern>() else { continue };
            // 정규화한 표기를 다시 읽으면 그대로다. DB 에 적은 값이 읽을 때 바뀌지 않는다.
            prop_assert_eq!(&parse(parsed.as_str()), &parsed);
            prop_assert!(parsed.overlaps(&parsed), "{} 가 자신과 겹치지 않는다", parsed);
        }
    }

    #[test]
    fn overlap_is_symmetric(a in pattern(), b in pattern(), dirs in prop::collection::vec(any::<bool>(), 2)) {
        // 어느 쪽이 실제 디렉터리인지가 어떻게 섞여도 순서는 답을 바꾸지 않는다.
        let is_dir = |path: &str| (dirs[0] && a.as_str().starts_with(path)) || (dirs[1] && b.as_str().starts_with(path));
        prop_assert_eq!(a.overlaps_in(&b, is_dir), b.overlaps_in(&a, is_dir), "{} / {}", a, b);
        prop_assert_eq!(a.overlaps(&b), b.overlaps(&a), "{} / {}", a, b);
    }

    #[test]
    fn overlap_ignores_case(a in pattern(), b in pattern()) {
        prop_assume!(a.as_str().is_ascii() && b.as_str().is_ascii());
        // 대소문자를 가리지 않는 파일 시스템에서는 같은 파일이다.
        prop_assert_eq!(a.overlaps(&b), parse(&a.as_str().to_ascii_uppercase()).overlaps(&b), "{} / {}", a, b);
    }

    #[test]
    fn a_folder_contains_everything_below(base in folder(), below in folder(), ext in prop::option::of("[a-z]{1,3}")) {
        let (dir, mut file) = (base.join("/"), [base.clone(), below].concat().join("/"));
        if let Some(ext) = ext { file = format!("{file}.{ext}"); }
        for holder in [dir.clone(), format!("{dir}/**"), "**".to_owned(), format!("./{dir}/")] {
            prop_assert!(parse(&holder).overlaps(&parse(&file)), "{} 가 {} 를 놓쳤다", holder, file);
            prop_assert!(parse(&file).overlaps(&parse(&holder)), "{} 가 {} 를 놓쳤다", file, holder);
        }
    }

    #[test]
    fn a_known_directory_contains_what_is_below_even_if_named_like_a_file(name in "[a-z]{1,4}\\.[a-z]{1,3}", below in "[a-z]{1,4}") {
        let (dir, file) = (parse(&name), parse(&format!("{name}/{below}")));
        prop_assert!(dir.overlaps_in(&file, |path| path == name));
    }

    #[test]
    fn widening_a_segment_keeps_the_overlap(parts in folder(), at in any::<prop::sample::Index>(), ext in "[a-z]{1,3}") {
        let file = format!("{}.{ext}", parts.join("/"));
        let index = at.index(parts.len());
        for wild in ["*", "**", "?*", "{zz,*}"] {
            let mut wider: Vec<&str> = file.split('/').collect();
            wider[index] = wild;
            let wider = wider.join("/");
            prop_assert!(parse(&wider).overlaps(&parse(&file)), "{} 가 {} 를 놓쳤다", wider, file);
        }
    }

    #[test]
    fn different_plain_files_never_overlap(a in folder(), b in folder()) {
        prop_assume!(a != b);
        let (a, b) = (format!("{}.rs", a.join("/")), format!("{}.rs", b.join("/")));
        prop_assert!(!parse(&a).overlaps(&parse(&b)), "{} / {}", a, b);
        let (x, y) = (parse(&format!("{a}::x")), parse(&format!("{a}::y")));
        prop_assert!(!x.overlaps(&y), "{} / {}", x, y);
    }
}
