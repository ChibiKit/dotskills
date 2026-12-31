//! 셸 명령에서 파일 읽기·diff 는 원문으로 두고 빌드·시험·로그 출력만 바꾸는지 본다.
use super::*;

/// 11KB 로그를 낸 셸 명령을 기본 임계값(8KB)으로 처리한다. `true`면 요약으로 교체됐다.
pub(super) fn claude_replaces_command(tool: &str, command: &str) -> bool {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let big = "line output sample\n".repeat(600);
    let mut payload = claude_payload(tool, &claude_bash_response(&big, ""));
    payload["tool_input"] = json!({ "command": command });
    let out = hook::process_hook(&payload.to_string(), Some("claude"), &db, 8192, 48);
    if out == json!({}) {
        assert!(!db.exists(), "원문을 유지하면 저장하지 않아야 한다: {command}");
        return false;
    }
    let st = store::stats(&db).unwrap();
    assert_eq!(st.total_runs, 1, "{command}");
    let saved = st.total_saved_bytes;
    let summary = out["hookSpecificOutput"]["updatedToolOutput"]["stdout"].as_str().unwrap();
    assert!(summary.contains("dotskills context search --run r_"), "{command}");
    assert_eq!(saved, (big.len() - summary.len()) as i64, "{command}");
    true
}

#[test]
fn claude_keeps_original_for_file_reads_and_diffs() {
    for command in [
        "cat foo.rs",
        "CAT foo.rs",
        "/usr/bin/cat foo.rs",
        "sed -n '1,200p' bar.ts",
        "head -400 a.md",
        "tail -n +20 a.md",
        "nl -ba a.rs",
        "awk 'NR>10 && NR<900 { print; }' a.rs",
        "bat --plain a.rs",
        "LC_ALL=C FOO=\"a b\" cat foo.rs",
        "timeout 30 cat foo.rs",
        "cd repo && cat foo.rs",
        "cat foo.rs 2>/dev/null | head -500",
        "cat foo.rs 2>&1",
        "cargo test; cat foo.rs",
        "# don't stop\ncat foo.rs",
        "for f in *.rs; do cat \"$f\"; done",
        "(cd repo; cat foo.rs)",
        "{ cat foo.rs; }",
        "find src -name '*.rs' -exec cat {} +",
        "git ls-files | xargs -d '\\n' cat",
        "bash -lc 'cd repo && cat foo.rs'",
        "cat > gen.mjs <<'EOF'\nit's text\nEOF\ncat foo.rs",
        "git diff",
        "git -C repo diff a..b",
        "git -C \"my repo\" -c core.pager=cat --no-pager diff",
        "GIT_PAGER=cat git show abc123",
        "git.exe blame src/main.rs",
        "git diff a..b | grep '^+'",
    ] {
        assert!(!claude_replaces_command("Bash", command), "원문 유지: {command}");
    }
    for command in [
        "Get-Content baz.json",
        "get-content -Raw C:\\repo\\baz.json",
        "gc baz.json | Select-Object -First 500",
        "type baz.json",
        "$env:A = 'b'; Get-Content baz.json",
        "$x = Get-Content baz.json; $x",
        "(Get-Content baz.json)[0..500]",
        "Get-ChildItem *.rs | ForEach-Object { Get-Content $_ }",
        "foreach ($f in $files) {gc $f}",
        "Set-Location \"C:\\repo\\\"; Get-Content baz.json",
        "git -C repo show abc123",
    ] {
        assert!(!claude_replaces_command("PowerShell", command), "원문 유지: {command}");
    }
}

#[test]
fn claude_still_replaces_build_test_and_log_output() {
    for command in [
        "cargo test",
        "cargo clippy --all-targets -- -D warnings",
        "npm test",
        "npx vitest run",
        "npx tsc --noEmit",
        "python -m pytest -q",
        "go test ./...",
        "git log --stat",
        "git -C repo status",
        "git log --grep diff",
        "cargo test 2>&1 | tail -500",
        "npm test | sed 's/x/y/' | head -500",
        "RUST_LOG=debug cargo test show diff cat",
        "echo \"cat foo.rs; git diff\" && npm test",
        "cat > gen.mjs <<'EOF'\ncat foo.rs\nEOF\nnode gen.mjs",
        "cat a.txt b.txt > c.txt && cargo test",
        "bash -c 'cargo test'",
        "",
    ] {
        assert!(claude_replaces_command("Bash", command), "요약 교체: {command}");
    }
    assert!(claude_replaces_command("PowerShell", "cargo test | Select-Object -Last 500"));
    assert!(claude_replaces_command("PowerShell", "$env:CI = '1'; npm test"));
}

/// 교차검수에서 놓친 것으로 확인된 읽기: 파이프 뒤, 대입문, 명령 치환, 선행 리디렉션.
#[test]
fn claude_keeps_original_for_reads_hidden_by_shell_syntax() {
    for command in [
        // 파이프 뒤에서도 파일 인자나 Git 열람은 직접 읽는다.
        "true | cat a.rs",
        "true | sed -n \"1,320p\" a.rs",
        "true | sed -ne '1,320p' a.rs",
        "true | sed -e 's/a/b/' a.rs",
        "true | head -n 500 a.rs",
        "true | tail -n +1 -- a.rs",
        "true | awk -F: '{print}' a.rs",
        "true | nl -ba a.rs",
        "true | cat < a.rs",
        "true |\n  cat a.rs",
        "true |& cat a.rs",
        "true | git -C \"$repo\" diff 22555c3b 223df957 -- engine/tests",
        "true | git show abc123",
        // 명령 치환
        "printf \"%s\\n\" \"$(cat a.rs)\"",
        "printf \"%s\\n\" \"$(printf '%s' \"$(cat \"a b.rs\")\")\"",
        "out=$(cat a.rs); printf \"%s\\n\" \"$out\"",
        "out=\"$(git diff a..b)\"; echo \"$out\"",
        "echo `cat a.rs`",
        "echo \"`git show abc123`\"",
        "diff <(git show a:x.rs) <(git show b:x.rs)",
        // 리디렉션
        "2>/dev/null cat a.rs",
        "2> /dev/null cat a.rs",
        "< a.rs cat",
        "git 2>/dev/null diff",
        "cat a.rs >&2",
        "cat a.rs > /dev/stderr",
        // 묶음·실행 형태
        "(git diff)",
        "{ git diff; } 2>&1",
        "case $x in a) cat a.rs;; esac",
        "git -C \"$(pwd)\" diff",
        "git -C ${repo} diff",
        "sudo -u me cat a.rs",
        "eval \"cat a.rs\"",
        "bash <<'EOF'\ncat a.rs\nEOF",
        "echo $((1<<2))\ncat a.rs",
        "echo $'it\\'s'; cat a.rs",
        // 끝나지 않은 따옴표는 해석할 수 없으므로 원문을 둔다.
        "cargo test 'unclosed",
    ] {
        assert!(!claude_replaces_command("Bash", command), "원문 유지: {command}");
    }
    for command in [
        "Get-ChildItem a.rs | type",
        "Get-ChildItem a.rs | cat",
        "Get-ChildItem a.rs |\n  Get-Content",
        "$s=Get-Content -Raw a.rs; $s",
        "$s= Get-Content -Raw a.rs; $s",
        "$s =Get-Content -Raw a.rs; $s",
        "$s=(Get-Content -Raw a.rs); $s",
        "$s = (Get-Content -Raw a.rs); $s",
        "$s+=cat a.rs; $s",
        "[string]$s=Get-Content -Raw a.rs; $s",
        "$d=git -C \"$repo\" diff 22555c3b 223df957 -- engine/tests; $d",
        "$d=(git diff); $d",
        "Write-Output \"$(Get-Content -Raw a.rs)\"",
        "Write-Output (Get-Content -Raw a.rs)",
        "$t=[string]::Join(\"`n\",(gc a.rs)); $t",
        "Get-ChildItem *.rs | %{gc $_}",
        "& {git diff}",
        "git -C ${repo} diff",
        "$m = @'\nit's text\n'@\nGet-Content a.rs",
        "Write-Output @\"\nsay \"hi\" $(gc a.rs)\n\"@",
        "<# don't #> Get-Content a.rs",
        "2>$null git diff",
    ] {
        assert!(!claude_replaces_command("PowerShell", command), "원문 유지: {command}");
    }
}

#[test]
fn claude_still_replaces_filters_and_literals() {
    for command in [
        "cargo test |& tail -500",
        "cargo test |\ntail -500",
        "cargo test | # 마지막만\n  tail -500",
        "cargo test 2>&1 | tail -n 500",
        "cargo test 2>&1 | tail -n500",
        "cargo test 2>&1 | head -c 20000",
        "cargo test | cat",
        "cargo test | cat -",
        "cargo test | cat -n | sed -n '1,500p'",
        "cargo test | sed -E -e 's/a/b/' -e 's/c/d/'",
        "cargo test | awk -v n=1 '{ print $n }'",
        "cargo test | (tail -500)",
        "cargo test | { tail -500; }",
        "echo 'cat a.rs'; cargo test",
        "echo '$(cat a.rs)'; cargo test",
        "echo \"\\$(cat a.rs)\"; cargo test",
        "echo cat; cargo test",
        "echo cat a.rs; cargo test",
        "out=$(date); cargo test",
        "2>/dev/null cargo test",
        "cargo test > /dev/null; npm test 2>&1",
        "echo \"$(cat a.rs)\" > b.rs; cargo test",
    ] {
        assert!(claude_replaces_command("Bash", command), "요약 교체: {command}");
    }
    for command in [
        "$r=cargo test; $r",
        "$r=(cargo test 2>&1); $r",
        "Write-Output 'Get-Content a.rs'; npm test",
        "$c='cat a.rs'; npm test",
        "cargo test 2>&1 |\n  Select-Object -Last 500",
    ] {
        assert!(claude_replaces_command("PowerShell", command), "요약 교체: {command}");
    }
}

/// 기대와 다르게 판정한 명령을 한 번에 모두 보여 준다.
pub(super) fn assert_replacement(tool: &str, replaced: bool, commands: &[&str]) {
    let wrong: Vec<_> = commands
        .iter()
        .filter(|command| claude_replaces_command(tool, command) != replaced)
        .collect();
    assert!(wrong.is_empty(), "{tool} 교체={replaced}여야 한다: {wrong:#?}");
}

#[test]
fn prefix_options_consume_values_per_program() {
    assert_replacement("Bash", false, &[
        "sudo --non-interactive git diff",
        "sudo -n git diff",
        "sudo -s git diff",
        "sudo -k git diff",
        "sudo -E -H git diff",
        "sudo -i git diff",
        "sudo -n -u user git diff",
        "sudo -nu user git diff",
        "sudo -u user git diff",
        "sudo -uuser git diff",
        "sudo --user user git diff",
        "sudo --user=user git diff",
        "sudo -g staff -p 'pw: ' -- git diff",
        "sudo -n cat a.rs",
        "sudo -n git -C repo show HEAD:a.rs",
        "sudo -n env LANG=C nice -n 10 cat a.rs",
        "nice -n 10 cat a.rs",
        "nice -n10 cat a.rs",
        "nice -10 cat a.rs",
        "nice cat a.rs",
        "timeout 5 git diff",
        "timeout $LIMIT git diff",
        "timeout -s KILL 5 git diff",
        "timeout -k 1s 5s git diff",
        "timeout --signal KILL 5 git diff",
        "timeout --foreground 5 git diff",
        "env -i cat a.rs",
        "env -u HOME -C repo git diff",
        "env -S 'git diff'",
        "env -S git diff",
        "stdbuf -o L cat a.rs",
        "stdbuf -oL cat a.rs",
        "time -p cat a.rs",
        "exec -a name cat a.rs",
    ]);
    assert_replacement("Bash", true, &[
        "sudo -n cargo test",
        "sudo -s cargo test",
        "sudo -k cargo test",
        "sudo -u user cargo test",
        // 옵션 값이 읽기 명령과 이름이 같아도 실행되는 명령이 아니다.
        "sudo -u cat cargo test",
        "nice -n 10 cargo test",
        "timeout -s KILL 5 cargo test",
        "timeout 5 cargo test",
        "env -u HOME cargo test",
        "env -S 'cargo test'",
        "stdbuf -oL cargo test",
        "cargo test | sudo -n tail -500",
    ]);
}

#[test]
fn shell_option_clusters_expose_the_inner_command() {
    assert_replacement("Bash", false, &[
        "bash -c 'cat a.rs'",
        "bash -e -c 'cat a.rs'",
        "bash -ec 'cat a.rs'",
        "bash -ce 'cat a.rs'",
        "bash -c -e 'cat a.rs'",
        "sh -euxc 'git diff'",
        "bash -euo pipefail -c 'cat a.rs'",
        "bash -euoc pipefail 'cat a.rs'",
        "bash --norc -ec 'cat a.rs'",
        "bash --rcfile x.rc -ec 'cat a.rs'",
        "bash +e -c 'cat a.rs'",
        "bash -ec 'cat \"$1\"' _ a.rs",
        "sudo -n bash -ec 'cat a.rs'",
        "bash -ec \"bash -xc 'cat a.rs'\"",
        "powershell -NoProfile -Command Get-Content a.rs",
        "cmd //c type a.rs",
    ]);
    assert_replacement("Bash", true, &[
        "bash -ec 'cargo test'",
        "sh -euxc 'cargo test'",
        "bash -euo pipefail -c 'cargo test 2>&1 | tail -500'",
        // 스크립트 뒤의 인자는 셸 옵션이 아니다.
        "bash run-tests.sh -c 'cat a.rs'",
        "bash -e run-tests.sh",
    ]);
}

#[test]
fn powershell_hashtable_values_are_commands() {
    assert_replacement("PowerShell", false, &[
        "$o=@{patch=Get-Content -Raw a.rs}; $o.patch",
        "$o = @{ patch = Get-Content -Raw a.rs }; $o.patch",
        "$o=[pscustomobject]@{patch=Get-Content -Raw a.rs}; $o.patch",
        "[pscustomobject]@{patch=Get-Content -Raw a.rs}",
        "[ordered]@{a=1; patch=git diff}",
        "@{\n  a = 1\n  'the patch' = git diff\n}",
        "@{a=@{b=1; patch=gc a.rs}; c=2}",
        "@{a=@{b=1}; patch=gc a.rs}",
        "@{patch=(Get-Content -Raw a.rs)}",
    ]);
    assert_replacement("PowerShell", true, &[
        "$o=@{out=cargo test}; $o.out",
        "[pscustomobject]@{out=cargo test}",
        // 키 이름과 문자열 값은 실행되지 않는다.
        "$o=@{cat=1; type=cargo test}; $o.type",
        "$o=@{hint='cat a.rs'; out=npm test}; $o.out",
        "$o=@{a=1}; cargo test --config key=cat",
    ]);
}

#[test]
fn bash_file_substitution_is_a_read() {
    assert_replacement("Bash", false, &[
        "printf \"%s\\n\" \"$(<a.rs)\"",
        "echo $(< a.rs)",
        "echo \"$( < \"a b.rs\" )\"",
        "echo `<a.rs`",
        "out=$(<a.rs); echo \"$out\"",
        "echo \"$(printf '%s' \"$(<a.rs)\")\"",
        "bash -ec 'echo \"$(<a.rs)\"'",
    ]);
    assert_replacement("Bash", true, &[
        "echo \"$(date)\"; cargo test",
        "echo '$(<a.rs)'; cargo test",
        "echo \"\\$(<a.rs)\"; cargo test",
        "echo $((1<2)); cargo test",
        "echo \"$(<a.rs)\" > b.rs; cargo test",
        // 치환 밖에서 입력만 여는 명령은 아무것도 출력하지 않는다.
        "< a.rs; cargo test",
        "cargo test < input.txt",
    ]);
}
