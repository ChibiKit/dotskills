/**
 * shared-skill — 큰 스킬을 <DOTSKILLS_HOME>/shared-skills/<이름> 한 곳에만 두고 호스트의 스킬 폴더는 그곳을 가리키는 링크로 만든다.
 *
 * Windows 는 관리자 권한이 필요 없는 디렉터리 정션을, 그 밖에서는 심볼릭 링크를 쓴다. 링크를 지울 때는 링크만 지우고 그 너머의 파일은 건드리지 않는다.
 * 만들 수 없거나(다른 파일 시스템·권한) 그 자리에 우리 것이 아닌 파일이 있으면 만들지 않고 이유를 돌려준다. 부르는 쪽이 전처럼 복사한다.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dotskillsHome, pathKey } from "../dotskills-config.mjs";

export const sharedSkillDir = (name, options) => path.join(dotskillsHome(options), "shared-skills", name);
export const isLink = (file) => { try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; } };
/** link 가 target 을 가리키는 링크인지. target 이 지워진 뒤에도 답한다. */
export const linksTo = (link, target) => isLink(link) && pathKey(path.resolve(path.dirname(link), fs.readlinkSync(link))) === pathKey(target);

/**
 * 링크 하나만 지운다. 링크가 아니면 아무것도 지우지 않고 예외를 낸다.
 * 지우지 못해도 재귀 삭제로 넘어가지 않는다. 링크 너머의 원본은 다른 호스트나 사용자가 쓴다.
 */
export function removeLink(link) {
  if (!isLink(link)) throw new Error("링크가 아니라 지우지 않습니다");
  try { fs.unlinkSync(link); } catch (error) {
    if (process.platform !== "win32") throw error;
    // Windows 의 정션은 폴더로도 지울 수 있다. rmdir 은 링크만 떼고, 그 사이 진짜 폴더로 바뀌었으면 비어 있지 않아 거절된다.
    try { fs.rmdirSync(link); } catch { throw error; }
  }
}

/** 폴더 안에 우리가 놓은 파일 말고 다른 것(사용자 파일·링크)이 하나도 없는지. */
function onlyOurs(dir, isOwned) {
  return fs.readdirSync(dir, { withFileTypes: true }).every((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? onlyOurs(file, isOwned) : entry.isFile() && isOwned(file);
  });
}

/**
 * link 자리에 target 을 가리키는 링크를 놓는다. 전에 우리가 복사해 둔 폴더는 링크로 바꾸고, 도중에 실패하면 그 폴더를 되돌린다.
 * @param make 링크를 만드는 함수. 시험이 만들 수 없는 환경을 흉내 낼 때 바꾼다
 * @returns {{linked:boolean, changed:boolean, reason?:string}} linked 가 false 면 reason 이 이유다
 */
export function linkFolder({ link, target, isOwned, dry = false, make = fs.symlinkSync }) {
  const refuse = (reason) => ({ linked: false, changed: false, reason });
  if (linksTo(link, target)) return { linked: true, changed: false };
  if (isLink(link)) return refuse("다른 곳을 가리키는 링크가 있습니다");
  const present = fs.existsSync(link);
  if (present && !(fs.statSync(link).isDirectory() && onlyOurs(link, isOwned))) return refuse("설치기가 놓지 않은 파일이 있습니다");
  if (dry) return { linked: true, changed: true };
  const aside = `${link}.old-${process.pid}-${Date.now()}-${randomBytes(6).toString("hex")}`;
  let moved = false;
  try {
    fs.mkdirSync(path.dirname(link), { recursive: true });
    if (present) { fs.renameSync(link, aside); moved = true; }
    make(target, link, "junction");
    // 네트워크 드라이브를 가리키는 정션처럼, 만들어지지만 열리지 않는 링크를 거른다.
    if (!fs.readFileSync(path.join(link, "SKILL.md")).equals(fs.readFileSync(path.join(target, "SKILL.md")))) throw new Error("링크로 읽은 내용이 다릅니다");
  } catch (error) {
    if (isLink(link)) removeLink(link);
    if (moved) fs.renameSync(aside, link);
    return refuse(error.message);
  }
  if (moved) fs.rmSync(aside, { recursive: true, force: true });
  return { linked: true, changed: true };
}
