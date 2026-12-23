/**
 * hardcode-check — 소스 코드 쓰기/수정 시 위험한 하드코딩(비밀/토큰, 개인 PC 절대 경로 등)을 감지한다.
 * 문서(.md), 테스트(*test*, tests/), 잠금파일은 제외해 오탐을 막는다.
 */
import path from "node:path";

const CODE_EXT = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".rs", ".go", ".ps1", ".sh", ".toml", ".yaml", ".yml", ".json",
]);

export function isCheckableTarget(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  const norm = filePath.replace(/\\/g, "/");
  const lower = norm.toLowerCase();
  const ext = path.posix.extname(lower);
  if (!CODE_EXT.has(ext)) return false;
  if (
    /(?:^|\/)(?:tests?|__tests__|fixtures?|mocks?|examples?|docs?)\//i.test(lower) ||
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(lower) ||
    /(?:^|\/)(?:package-lock\.json|cargo\.lock|pnpm-lock\.yaml)$/i.test(lower)
  ) {
    return false;
  }
  return true;
}

const RULES = [
  {
    name: "비밀·API 키 하드코딩",
    re: /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    name: "키/토큰 리터럴 대입",
    re: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'][A-Za-z0-9_.-]{16,}["']/i,
  },
  {
    name: "개인 PC 사용자 홈 절대 경로 하드코딩",
    re: /["'`](?:[A-Za-z]:[/\\]{1,2}Users[/\\]{1,2}[^/"'`\s\\]+|\/Users\/[^/"'`\s]+)[/\\]/,
  },
];

function isCommentLine(line) {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("#") || t.startsWith("*") || t.startsWith("/*");
}

function hasSafePlaceholder(line) {
  return /(?:process\.env|os\.environ|\$env:|os\.homedir|example|placeholder|dummy|sample|<[^>]+>)/i.test(line);
}

export function findHardcoding(filePath, content) {
  if (!isCheckableTarget(filePath) || typeof content !== "string" || !content) return [];
  const hits = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || isCommentLine(line) || hasSafePlaceholder(line)) continue;
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        hits.push({ line: i + 1, rule: rule.name, sample: line.trim().slice(0, 120) });
        if (hits.length >= 5) return hits;
      }
    }
  }
  return hits;
}
