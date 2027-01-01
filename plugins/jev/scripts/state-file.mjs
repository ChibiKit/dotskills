/** state-file — 밖으로 나갈 파일을 읽는 한 곳. 비밀 파일은 읽기 전에 막고, 본문에 섞인 비밀은 보낼 때 가려진다고 알린다. */
import fs from "node:fs";
import path from "node:path";
import { mask } from "./llm-text.mjs";

// .env* · *.env · 키와 인증서 · credentials* · SSH 개인 키. 윈도우가 무시하는 끝의 점·공백과 스트림 이름(:)은 떼고 본다.
const SECRET_NAME = /^\.env|\.(?:env|pem|key|p12|pfx)$|^credentials|^id_(?:rsa|dsa|ecdsa|ed25519)$/i;
const isSecret = file => SECRET_NAME.test(path.basename(file).replace(/(?<=.):.*$/, "").replace(/[.\s]+$/, ""));

export class SecretFileError extends Error {}

/** 비밀 파일이면 SecretFileError 를 던진다. 다른 이름의 링크로 가리켜도 실제 파일의 이름으로 막는다. */
export function readOutgoingFile(file) {
  let real = file;
  try { real = fs.realpathSync.native(file); } catch { /* 없는 파일이나 파이프다. 아래 읽기가 오류를 낸다 */ }
  if (isSecret(file) || isSecret(real)) throw new SecretFileError(`비밀 파일이라 보내지 않는다: ${path.basename(file)} (.env*·*.pem·*.key·credentials* 등). 판단에 필요한 내용만 다른 파일에 옮겨 적는다.`);
  const text = fs.readFileSync(file, "utf8");
  if (mask(text) !== text) console.error(`[jev] ${path.basename(file)} 에 키나 토큰으로 보이는 값이 있다. 그 값은 가리고 보낸다.`);
  return text;
}
