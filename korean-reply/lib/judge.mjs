export function realUserText(entry) {
  if (entry?.type !== "user" || entry.isMeta === true) return null;
  const content = entry.message?.content;
  const isFeedback = text => text.trimStart().startsWith("Stop hook feedback:");
  if (typeof content === "string") {
    return content.startsWith("<") || isFeedback(content) ? null : content;
  }
  if (!Array.isArray(content) || content.some(block => block?.type === "tool_result")) return null;
  const blocks = content.filter(block => block?.type === "text");
  if (!blocks.length) return null;
  const texts = blocks.map(block => block.text).filter(text => typeof text === "string");
  return isFeedback(texts.join("")) ? null : texts.join("\n");
}

export function isRealUserMessage(entry) {
  return realUserText(entry) !== null;
}

export function textsSinceLastUser(lines) {
  const texts = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (isRealUserMessage(entry)) break;
    if (entry?.type === "assistant" && Array.isArray(entry.message?.content)) {
      for (const b of entry.message.content) if (b?.type === "text" && b.text) texts.unshift(b.text);
    }
  }
  return texts;
}

export function prose(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[A-Za-z]:[\\/][^\s)]*/g, " ")
    .replace(/(?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)+/g, " ")
    .replace(/\b[\w-]+\.(?:py|ts|tsx|js|mjs|rs|ps1|cmd|md|json|toml|txt|log|yml|html)\b/g, " ")
    .replace(/\b[a-z]+[A-Z_]\w*\b/g, " ")
    .replace(/\b[0-9a-f]{7,40}\b/g, " ");
}

export function judge(text) {
  const p = prose(text);
  const hangul = (p.match(/[\uAC00-\uD7A3]/g) || []).length;
  const latin = (p.match(/[A-Za-z]/g) || []).length;
  const words = p.match(/\b[A-Za-z]{2,}\b/g) || [];
  let verdict = "ok";
  if (!hangul) {
    const proseWords = words.filter(word => word.length > 2 && word !== word.toUpperCase());
    verdict = proseWords.length ? "block" : "unknown";
  } else if (latin >= 40 && hangul / (hangul + latin) < 0.5) verdict = "block";
  return { verdict, block: verdict === "block", hangul, latin };
}
