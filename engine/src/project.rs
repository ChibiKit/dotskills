use std::{fs, path::PathBuf, process::Command};

pub const PRE: &str = r##"#!/bin/sh
# dotskills guard — `dotskills project init` 이 만든 파일입니다. 직접 고치지 마세요(다시 실행하면 원래대로 돌아옵니다).
case "$0" in *commit-msg) set -- guard commit --msg-file "$1" ;; *) set -- guard commit ;; esac
command -v node >/dev/null 2>&1 || { echo 'dotskills guard: node 없음. 설치: node scripts/install.mjs' >&2; exit 1; }
node -e '
const fs=require("fs"),cp=require("child_process"),path=require("path");
const args=process.argv.slice(1), bins=args.splice(0,5).map(p=>process.platform==="win32"?p.replace(/^\/([a-z])\//i,(_,d)=>d+":/"):p), deadline=Date.now()+500;
function run(bin,ms){return new Promise(resolve=>{
 let proc,err="",done=false,decided;
 const finish=(result)=>{if(done)return;done=true;clearTimeout(timer);if(proc.stderr)proc.stderr.destroy();resolve(result)};
 const kill=()=>{if(!proc.pid)return;if(process.platform==="win32")cp.spawnSync("taskkill",["/pid",String(proc.pid),"/T","/F"],{stdio:"ignore",windowsHide:true,timeout:1000});else try{process.kill(-proc.pid,"SIGKILL")}catch{};try{proc.kill("SIGKILL")}catch{}};
 try{const sh=process.platform==="win32"&&!/\.exe$/i.test(bin);proc=cp.spawn(sh?"sh":bin,sh?["-c", "exec \"$@\"", "sh",bin,...args]:args,{stdio:["ignore","ignore","pipe"],detached:process.platform!=="win32",windowsHide:true})}catch{return resolve({error:true})}
 const timer=setTimeout(()=>{
  if(decided)finish({...decided,err});
  else {kill();finish({timeout:true});}
 },ms);
 proc.stderr.on("data",chunk=>{if(err.length<1048576)err+=chunk.toString()});
 proc.on("error",()=>finish({error:true}));
 proc.on("exit",(status,signal)=>{
  if(!signal&&(status===0||status===1))decided={status,signal};
  else finish({status,signal,err});
 });
 proc.on("close",(status,signal)=>finish({status,signal,err}));
 })}
(async()=>{for(let bin of bins){if(!bin)continue;if(process.platform==="win32"&&!fs.existsSync(bin)&&fs.existsSync(bin+".exe"))bin+=".exe";try{if(!fs.statSync(bin).isFile())continue}catch{continue}let ms=deadline-Date.now();if(ms<=0)process.exit(3);let r=await run(bin,ms);if(r.timeout)process.exit(3);if(!r.error&&!r.signal&&(r.status===0||r.status===1)){if(r.err)process.stderr.write(r.err);process.exitCode=r.status;return}}process.exit(Date.now()>=deadline?3:2)})().catch(()=>process.exit(2));
' "$(command -v dotskills 2>/dev/null)" "$HOME/.dotskills/bin/dotskills.exe" "$HOME/.dotskills/bin/dotskills" "$HOME/.dotskills/bin/dotskills.prev.exe" "$HOME/.dotskills/bin/dotskills.prev" "$@"
rc=$?
[ "$rc" -eq 0 ] && exit 0
[ "$rc" -eq 1 ] && exit 1
reason='없음 또는 실행 실패'
[ "$rc" -eq 3 ] && reason='시간 초과'
git diff --cached --name-only -z | node -e '
const fs=require("fs"),path=require("path"),cp=require("child_process");
const root=process.cwd(),file=path.join(root,".dotskills/project.json");
if(!fs.existsSync(file))process.exit(0);
let cfg;try{cfg=JSON.parse(fs.readFileSync(file,"utf8").replace(/^\ufeff/,""));if(!cfg||Array.isArray(cfg)||typeof cfg!=="object"||["impl_paths","exempt_paths"].some(k=>cfg[k]!==undefined&&(!Array.isArray(cfg[k])||cfg[k].some(x=>typeof x!=="string"))))throw 0;}catch{console.error("dotskills guard: project.json 오류. 설치: node scripts/install.mjs");process.exit(1)}
const norm=x=>{let a=[];for(const p of x.replace(/\\/g,"/").toLowerCase().split("/")){if(!p||p===".")continue;if(p===".."){if(!a.length)return "";a.pop()}else a.push(p)}return a.join("/")};
function glob(p,s){p=p.replace(/\\/g,"/");if(p.endsWith("/"))p+="**";p=norm(p);s=norm(s);if(!p||!s)return false;function match(a,b){if(!a.length)return !b.length;if(a[0]==="**")return a.length===1?b.some(Boolean):match(a.slice(1),b)||(b.length>0&&match(a,b.slice(1)));let re="^"+Array.from(a[0],c=>c==="*"?"[^/]*":c==="?"?"[^/]":c.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("")+"$";return b.length>0&&new RegExp(re,"u").test(b[0])&&match(a.slice(1),b.slice(1))}return match(p.split("/"),s.split("/"))}
const files=fs.readFileSync(0,"utf8").split("\0").filter(Boolean).filter(f=>(cfg.impl_paths||[]).some(p=>glob(p,f))&&!(cfg.exempt_paths||[]).some(p=>glob(p,f)));
if(!files.length)process.exit(0);
try{let branch=cp.execFileSync("git",["symbolic-ref","--short","HEAD"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();if(/^(dt|sw)\//.test(branch))process.exit(0)}catch{}
try{let dir=cp.execFileSync("git",["rev-parse","--git-dir"],{encoding:"utf8"}).trim();if(fs.existsSync(path.resolve(root,dir,"MERGE_HEAD")))process.exit(0)}catch{}
console.error("dotskills guard: 엔진을 쓸 수 없어("+process.argv[1]+") 구현 경로를 막습니다:\n"+files.map(f=>"  "+f).join("\n")+"\n설치: node scripts/install.mjs");process.exit(1);
' "$reason"
"##;
pub const MSG: &str = PRE;
const AGENT: &str = "<!-- dotskills:dual-track:begin -->\n모든 구현은 dual-track 으로만 한다. 이 저장소는 `dotskills guard`(git 훅)로 강제하며, 구현 경로는 `.dotskills/project.json` 에 있다.\n<!-- dotskills:dual-track:end -->";
const ATTR: &str = "# dotskills:dual-track:begin\n.githooks/* -text\n# dotskills:dual-track:end";
fn home() -> PathBuf {
    std::env::var_os("DOTSKILLS_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(
                std::env::var_os("USERPROFILE")
                    .or_else(|| std::env::var_os("HOME"))
                    .unwrap_or_default(),
            )
            .join(".dotskills")
        })
}
fn block(old: &str, text: &str, begin: &str, end: &str) -> String {
    let nl = if old.contains("\r\n") { "\r\n" } else { "\n" };
    let text = text.replace('\n', nl);
    if old.is_empty() {
        return format!("{text}{nl}");
    }
    if let Some(a) = old.find(begin) {
        if let Some(b) = old[a + begin.len()..].find(end) {
            let z = a + begin.len() + b + end.len();
            return format!("{}{text}{}", &old[..a], &old[z..]);
        }
    }
    format!(
        "{}{}{nl}{text}{nl}",
        old,
        if old.ends_with('\n') { "" } else { nl }
    )
}
fn arr(a: &[String]) -> String {
    if a.is_empty() {
        return "[]".into();
    }
    format!(
        "[\n{}\n  ]",
        a.iter()
            .map(|s| format!("    {}", serde_json::to_string(s).unwrap()))
            .collect::<Vec<_>>()
            .join(",\n")
    )
}
type FileChange = (PathBuf, Option<Vec<u8>>, Vec<u8>);

fn apply_changes(
    root: &std::path::Path,
    changes: &[FileChange],
    same: bool,
) -> Result<(), String> {
    let mut prepared = Vec::new();
    let mut applied: Vec<usize> = Vec::new();
    let mut directories = Vec::new();
    let permissions: Vec<_> = changes.iter().map(|(path, _, _)| fs::metadata(path).ok().map(|m| m.permissions())).collect();
    let result = (|| -> Result<(), String> {
        for (idx, (path, old, new)) in changes.iter().enumerate() {
            if old.as_ref() == Some(new) {
                continue;
            }
            let parent = path.parent().ok_or("io: invalid path")?;
            if !parent.exists() {
                fs::create_dir_all(parent).map_err(|e| format!("io: {e}"))?;
                directories.push(parent.to_path_buf());
            }
            let temp = path.with_extension(format!("dotskills-tmp-{}", std::process::id()));
            prepared.push((idx, temp.clone()));
            fs::write(&temp, new).map_err(|e| format!("io: {e}"))?;
            #[cfg(unix)]
            if idx == 1 || idx == 2 {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&temp, fs::Permissions::from_mode(0o755))
                    .map_err(|e| format!("io: {e}"))?;
            }
        }
        for (idx, temp) in &prepared {
            let (path, old, _) = &changes[*idx];
            let current = match fs::read(path) {
                Ok(bytes) => Some(bytes),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(format!("io: {e}")),
            };
            if current != *old {
                return Err("io: file changed".into());
            }
            fs::rename(temp, path).map_err(|e| format!("io: {e}"))?;
            applied.push(*idx);
        }
        if !same {
            let status = Command::new("git")
                .current_dir(root)
                .args(["config", "--local", "core.hooksPath", ".githooks"])
                .status()
                .map_err(|e| format!("io: {e}"))?;
            if !status.success() {
                return Err("io: git config failed".into());
            }
        }
        Ok(())
    })();
    if result.is_err() {
        let mut failed = Vec::new();
        for idx in applied.iter().rev() {
            let (path, old, _) = &changes[*idx];
            let restored = if let Some(bytes) = old {
                fs::write(path, bytes).and_then(|()| match &permissions[*idx] {
                    Some(mode) => fs::set_permissions(path, mode.clone()),
                    None => Ok(()),
                })
            } else {
                fs::remove_file(path)
            };
            if restored.is_err() { failed.push(path.clone()); }
        }
        for (_, temp) in &prepared {
            if temp.exists() && fs::remove_file(temp).is_err() { failed.push(temp.clone()); }
        }
        for dir in directories.iter().rev() {
            if dir.exists() && fs::remove_dir(dir).is_err() { failed.push(dir.clone()); }
        }
        if !failed.is_empty() {
            let paths = failed.iter().map(|p| format!("\n  {}", p.strip_prefix(root).unwrap_or(p).display())).collect::<String>();
            return Err(format!("rollback-failed: restoration failed{paths}"));
        }
    }
    result
}

fn run_inner(args: &[String]) -> Result<(), String> {
    if args.first().map(String::as_str) != Some("init") {
        return Err("usage: expected init".into());
    }
    let mut dest = None;
    let mut imp = Vec::new();
    let mut exempt = Vec::new();
    let mut contract = Vec::new();
    let mut i = 1;
    while i < args.len() {
        let a = &args[i];
        if a.starts_with('-') {
            if i + 1 >= args.len() || args[i + 1].is_empty() || args[i + 1].starts_with("--") {
                return Err("usage: missing value".into());
            }
            let v = args[i + 1].clone();
            match a.as_str() {
                "--impl" => imp.push(v),
                "--exempt" => exempt.push(v),
                "--contract" => contract.push(v),
                _ => return Err("usage: unknown option".into()),
            };
            i += 2;
        } else {
            if dest.replace(PathBuf::from(a)).is_some() {
                return Err("usage: extra argument".into());
            }
            i += 1;
        }
    }
    let root = dest.ok_or("usage: repository required")?;
    if !root.is_dir() || !root.join(".git").exists() {
        return Err("usage: repository required".into());
    }
    let git_dir = Command::new("git")
        .current_dir(&root)
        .args(["rev-parse", "--git-dir"])
        .output()
        .map_err(|e| format!("io: {e}"))?;
    if !git_dir.status.success() {
        return Err("usage: repository required".into());
    }
    let cfg =
        crate::guard::load_project(&root).map_err(|e| format!("{}: {}", e.code, e.message))?;
    if cfg.is_none() && imp.is_empty() {
        return Err("usage: implementation path required".into());
    }
    if exempt.is_empty() {
        exempt = ["docs/**", "*.md", ".dotskills/**", ".githooks/**"]
            .iter()
            .map(|s| s.to_string())
            .collect();
    }
    let name = root
        .file_name()
        .ok_or("usage: invalid name")?
        .to_string_lossy();
    let json=format!("{{\n  \"version\": 1,\n  \"name\": {},\n  \"impl_paths\": {},\n  \"exempt_paths\": {},\n  \"contract_paths\": {},\n  \"tools\": {{}}\n}}\n",serde_json::to_string(&*name).unwrap(),arr(&imp),arr(&exempt),arr(&contract));
    let names = [
        ".dotskills/project.json",
        ".githooks/pre-commit",
        ".githooks/commit-msg",
        "AGENTS.md",
        "CLAUDE.md",
        ".gitattributes",
    ];
    let mut changes = Vec::new();
    for (n, rel) in names.iter().enumerate() {
        let p = root.join(rel);
        let old = match fs::read(&p) {
            Ok(b) => Some(b),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(format!("io: {e}")),
        };
        let new = match n {
            0 if old.is_some() => old.clone().unwrap(),
            0 => json.as_bytes().to_vec(),
            1 => PRE.as_bytes().to_vec(),
            2 => MSG.as_bytes().to_vec(),
            _ => {
                let s = std::str::from_utf8(old.as_deref().unwrap_or_default())
                    .map_err(|e| format!("io: {e}"))?;
                let (b, start, end) = if n == 5 {
                    (
                        ATTR,
                        "# dotskills:dual-track:begin",
                        "# dotskills:dual-track:end",
                    )
                } else {
                    (
                        AGENT,
                        "<!-- dotskills:dual-track:begin -->",
                        "<!-- dotskills:dual-track:end -->",
                    )
                };
                block(s, b, start, end).into_bytes()
            }
        };
        changes.push((p, old, new));
    }
    let current = Command::new("git")
        .current_dir(&root)
        .args(["config", "--local", "--get", "core.hooksPath"])
        .output()
        .map_err(|e| format!("io: {e}"))?;
    let same = String::from_utf8_lossy(&current.stdout).trim() == ".githooks";
    let backup = home().join("backups/project-init").join(format!(
        "{}-{}",
        name,
        chrono::Utc::now().format("%Y%m%dT%H%M%SZ")
    ));
    for (idx, (p, old, new)) in changes.iter().enumerate() {
        if old.as_ref() == Some(new) {
            continue;
        }
        if fs::read(p).ok() != *old {
            return Err("io: file changed".into());
        }
        if let Some(bytes) = old {
            let b = backup.join(names[idx]);
            fs::create_dir_all(b.parent().unwrap()).map_err(|e| format!("io: {e}"))?;
            fs::write(b, bytes).map_err(|e| format!("io: {e}"))?;
        }
    }
    apply_changes(&root, &changes, same)?;
    for (idx, (_, old, new)) in changes.iter().enumerate() {
        println!(
            "{} {}",
            if old.as_ref() == Some(new) {
                "unchanged"
            } else if old.is_some() {
                "updated"
            } else {
                "created"
            },
            names[idx]
        );
    }
    println!("{} core.hooksPath", if same { "unchanged" } else { "set" });
    Ok(())
}
pub fn run(args: &[String]) -> i32 {
    if args.first().is_some_and(|x| x == "--help" || x == "-h")
        || args.first().is_some_and(|x| x == "init")
            && args.get(1).is_some_and(|x| x == "--help" || x == "-h")
    {
        println!("dotskills project\n  init <repository>");
        return 0;
    }
    match run_inner(args) {
        Ok(()) => 0,
        Err(e) => {
            let (code, msg) = e.split_once(": ").unwrap_or(("io", &e));
            eprintln!("error[{code}]: {msg}");
            if code == "rollback-failed" { 1 } else { 2 }
        }
    }
}
