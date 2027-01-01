// tmpc2 계약 시험 공용 도구(시험 파일이 아니다). 구현 과제는 이 폴더를 고칠 수 없다.
// 모든 시험은 `DOTSKILLS_HOME`·`TEMP`·`TMP`·`TMPDIR` 를 시험 폴더로 돌려 실제 설정·실제 임시 폴더를 건드리지 않는다.
#![allow(dead_code)]
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{Duration, SystemTime};

pub const NOW: &str = "2026-11-21T12:00:00Z";
pub const NOW_EPOCH: u64 = 1_795_262_400;
pub const DAY: u64 = 86_400;

pub fn now_time() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(NOW_EPOCH)
}
pub fn ago(secs: u64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(NOW_EPOCH - secs)
}

/// 시험마다 따로 쓰는 빈 폴더(CARGO_TARGET_TMPDIR 아래).
pub fn sandbox(tag: &str) -> PathBuf {
    // 여러 시험 파일이 한 프로세스에서 돌아 꼬리표만으로는 겹칠 수 있다.
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("tmpc2-{}-{}-{}", tag, std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).expect("create sandbox");
    crate::scratch::remove_later(&d);
    d
}

/// 시험 폴더 안의 `root`(정리 대상 루트), `home`(DOTSKILLS_HOME), `os-tmp`(TEMP 대신) 세 폴더.
pub struct Box3 {
    pub base: PathBuf,
    pub root: PathBuf,
    pub home: PathBuf,
    pub os_tmp: PathBuf,
}
pub fn box3(tag: &str) -> Box3 {
    let base = sandbox(tag);
    let b = Box3 { root: base.join("root"), home: base.join("home"), os_tmp: base.join("os-tmp"), base };
    for d in [&b.root, &b.home, &b.os_tmp] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(
        b.config_file(),
        serde_json::json!({ "protect": [b.base.join("_box_keep")] }).to_string(),
    )
    .unwrap();
    b
}
impl Box3 {
    pub fn state_file(&self) -> PathBuf {
        self.home.join("state").join("tmp-clean.json")
    }
    pub fn config_file(&self) -> PathBuf {
        self.home.join("tmp-clean.json")
    }
    /// 이 PC 만의 이름 규칙(`state/local.json`).
    pub fn write_local(&self, value: serde_json::Value) {
        fs::create_dir_all(self.home.join("state")).unwrap();
        fs::write(self.home.join("state").join("local.json"), value.to_string()).unwrap();
    }
    /// `tmp-clean` 실행. 바깥 환경 영향을 막기 위해 관련 환경변수를 모두 시험 폴더로 돌리거나 지운다.
    pub fn run(&self, args: &[&str]) -> Output {
        self.run_env(args, &[])
    }
    pub fn run_env(&self, args: &[&str], envs: &[(&str, &str)]) -> Output {
        self.command(args, envs).output().expect("run dotskills tmp-clean")
    }
    /// 다른 작업 폴더에서 실행(프로젝트 설정 확인용).
    pub fn run_in(&self, dir: &Path, args: &[&str]) -> Output {
        self.command(args, &[]).current_dir(dir).output().expect("run dotskills tmp-clean")
    }
    fn command(&self, args: &[&str], envs: &[(&str, &str)]) -> Command {
        let mut c = Command::new(env!("CARGO_BIN_EXE_dotskills"));
        c.arg("tmp-clean").args(args);
        c.env("DOTSKILLS_HOME", &self.home);
        for k in ["TEMP", "TMP", "TMPDIR"] {
            c.env(k, &self.os_tmp);
        }
        for k in ["ACCEPT_TMP", "CHECKLIST_TMP", "DOC_CODE_TMP", "DOTSKILLS_TEST_TMP"] {
            c.env_remove(k);
        }
        for (k, v) in envs {
            c.env(k, v);
        }
        c
    }
}

pub fn out(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}
pub fn err(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}
pub fn code(o: &Output) -> i32 {
    o.status.code().unwrap_or(-1)
}

/// 수정 시각을 바꾼다. 폴더도 바꾼다(Windows 는 BACKUP_SEMANTICS + 속성 쓰기 권한이 필요하다).
pub fn set_mtime(path: &Path, t: SystemTime) {
    let mut o = OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.access_mode(0x0100).share_mode(7).custom_flags(0x0200_0000);
    }
    #[cfg(not(windows))]
    {
        o.read(true);
    }
    let f = o.open(path).unwrap_or_else(|e| panic!("open {}: {e}", path.display()));
    f.set_modified(t).unwrap_or_else(|e| panic!("set_modified {}: {e}", path.display()));
}
/// 폴더 안 모든 항목과 폴더 자신의 수정 시각을 `t` 로(안쪽부터).
pub fn set_tree_mtime(dir: &Path, t: SystemTime) {
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            let ft = e.file_type().unwrap();
            if ft.is_dir() && !ft.is_symlink() {
                set_tree_mtime(&p, t);
            } else if !ft.is_symlink() {
                set_mtime(&p, t);
            }
        }
    }
    set_mtime(dir, t);
}

/// `root/name/sub/a.txt`·`root/name/b.txt` 를 만들고 모든 수정 시각을 `age_secs` 전으로 맞춘다.
pub fn mk_tree(root: &Path, name: &str, age_secs: u64) -> PathBuf {
    let d = root.join(name);
    fs::create_dir_all(d.join("sub")).unwrap();
    fs::write(d.join("sub").join("a.txt"), b"a").unwrap();
    fs::write(d.join("b.txt"), b"b").unwrap();
    set_tree_mtime(&d, ago(age_secs));
    d
}

/// 윈도우 `\\?\` 접두를 붙인 경로(다른 OS 는 그대로).
pub fn verbatim(p: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let s = p.to_string_lossy().replace('/', "\\");
        if s.starts_with(r"\\?\") {
            return PathBuf::from(s);
        }
        PathBuf::from(format!(r"\\?\{s}"))
    }
    #[cfg(not(windows))]
    {
        p.to_path_buf()
    }
}

/// 디렉터리 링크(윈도우 junction, 그 밖 symlink)를 만든다.
pub fn make_dir_link(link: &Path, target: &Path) {
    #[cfg(windows)]
    {
        // mklink 는 `/` 가 든 경로를 거부한다(CARGO_TARGET_DIR 이 슬래시로 적힌 게이트에서 실패) — 역슬래시로 바꿔 넘긴다.
        let back = |p: &Path| p.to_string_lossy().replace('/', "\\");
        let st = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(back(link))
            .arg(back(target))
            .output()
            .expect("mklink");
        assert!(st.status.success(), "mklink /J failed: {}", String::from_utf8_lossy(&st.stderr));
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link).expect("symlink");
    }
}
