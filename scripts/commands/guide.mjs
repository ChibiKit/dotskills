import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { repoScanner } from "../lib/privacy-scan.mjs";
import { UsageError } from "./context.mjs";

const sections = ["Purpose", "Entry points", "Verification", "Invariants", "Common mistakes"];
const prompt = name => `Describe ${name.toLowerCase()} here.`;
const limit = 3072;
/** 대문자-숫자 꼴의 내부 티켓. 표준 이름은 뺀다. */
const ticket = /\b(?!(?:UTF|SHA|ISO|RFC|AES|CVE)-)[A-Z]{2,10}-\d+\b/g;
/** 이름표가 붙은 비밀값. KEY 와 TOKEN 은 앞말 없이 콜론을 쓰면 보통 설명문이라 = 일 때만 본다. */
const credential = /\b(?:(?:\w+[_-])?(?:secret|password|passwd)(?:_key)?|(?:\w+[_-])(?:key|token)|apikey)["'`*]{0,3}[ \t]*[:=][ \t]*["'`*]{0,3}[^\s"'`*]|\b(?:key|token)[ \t]*=[ \t]*\S|-----BEGIN [A-Z ]*PRIVATE KEY-----/gi;

export function guide(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { root: { type: "string", default: "." } } });
  } catch (error) { throw new UsageError(error.message); }
  const { positionals, values: { root } } = parsed;
  const [action] = positionals;
  if (!root || positionals.length !== 1 || !["init", "check"].includes(action)) {
    throw new UsageError("Run dotskills guide init or dotskills guide check [--root DIR]");
  }
  const file = path.join(root, "GUIDE.md");
  if (action === "init") {
    const template = sections.map(name => `## ${name}\n\n${prompt(name)}\n`).join("\n");
    try {
      fs.writeFileSync(file, template, { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      console.error("GUIDE.md already exists. Edit it in place.");
      return 1;
    }
    console.log("Created GUIDE.md. Replace the prompts and run dotskills guide check.");
    return 0;
  }
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > limit) {
    console.error(`Expected a regular GUIDE.md of at most ${limit} bytes. If missing, run dotskills guide init.`);
    return 1;
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
  const blocks = text.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
  const missing = sections.filter(name => !blocks.some(block => block.startsWith(name + "\n") && block.slice(name.length).trim()));
  const { scan, errors } = repoScanner(root);
  if (errors.length) throw new Error("Fix privacy configuration before checking GUIDE.md.");
  const unfinished = sections.some(name => text.includes(prompt(name)));
  if (unfinished) console.error("Replace all generated prompts in GUIDE.md with project details.");
  const findings = scan("GUIDE.md", text);
  const leaks = findings.length + (text.match(ticket) ?? []).length + (text.match(credential) ?? []).length;
  if (missing.length) console.error(`Add nonempty sections: ${missing.join(", ")}`);
  console.log(`GUIDE.md ${stat.size}/${limit} bytes LEAK_COUNT=${leaks}`);
  return missing.length || unfinished || leaks ? 1 : 0;
}
