// Pattern matches are applied before the residual entropy check. More specific
// containers come first so a value is replaced once, with its surrounding text intact.
const patterns = [
  ["pem", /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g, 0],
  ["conn-string", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mariadb):\/\/[^\s/:@]+:([^\s@/]+)@/gi, 1],
  ["env-secret", /(?<![A-Za-z0-9_])(?:[A-Za-z_][A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)|KEY|SECRET|TOKEN|PASSWORD|PASSWD)=(?:"([^"\s\[\]]{8,})"|'([^'\s\[\]]{8,})'|([^\s"'\[\]]{8,}))/gi, 1],
  ["env-secret", /(?<![A-Za-z0-9_])password:\s*([^\s"'\[\]]{8,})/gi, 1],
  ["anthropic-key", /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/g, 0],
  ["openai-key", /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{32,}/g, 0],
  ["github-token", /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g, 0],
  ["aws-key", /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9])/g, 0],
  ["bearer", /\bBearer ([A-Za-z0-9._~+/=\-]{20,})(?![A-Za-z0-9._~+/=\-\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F])/g, 1],
  ["jwt", /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, 0],
];

function hasHighEntropy(text) {
  for (const match of text.matchAll(/[A-Za-z0-9+/_=\-]{40,}/g)) {
    const value = match[0];
    if (/^[0-9a-f]+$/.test(value)) continue;
    if (value.includes("/") && value.split("/").every(part => part.length < 40 || /^[0-9a-f]+$/i.test(part))) continue;
    if (!/[A-Z]/.test(value) || !/[a-z]/.test(value) || !/[0-9]/.test(value)) continue;
    const counts = new Map();
    for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
    let entropy = 0;
    for (const count of counts.values()) {
      const probability = count / value.length;
      entropy -= probability * Math.log2(probability);
    }
    if (entropy >= 4) return true;
  }
  return false;
}

export function redact(text) {
  const kinds = new Set();
  let result = text;
  for (const [kind, pattern, group] of patterns) {
    result = result.replace(pattern, (...args) => {
      const full = args[0];
      const value = group === 0 ? full : args.slice(1, -2).find(part => part !== undefined);
      kinds.add(kind);
      const index = group === 0 ? 0 : full.lastIndexOf(value);
      return full.slice(0, index) + `[REDACTED:${kind}]` + full.slice(index + value.length);
    });
  }
  const rejected = hasHighEntropy(result);
  return { text: result, kinds: [...kinds].sort(), rejected, reason: rejected ? "high-entropy" : null };
}
