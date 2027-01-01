// Turns what the server reports (events, rule conflicts, errors) into messages in the chosen language.
// Every message is built from codes and fields. Text the server sends is shown as it came only when nothing here knows it.
import { label, number, sayable, tr, trn } from "./i18n.js";

const isText = (value) => typeof value === "string" && value !== "";
const raw = (text) => text ?? "";

/* ---------- Conflicts ---------- */

/** Why a rule conflict exists. `clash` is missing when a person wrote the summary. */
export const clashText = (clash, summary) => (clash
  ? tr("clash.rule", { source: clash.sourceText, kind: label("nodeKind", clash.ruleKind), id: clash.ruleId, rule: clash.ruleText })
  : raw(summary));

const fileClash = (held) => tr("clash.files", { requested: held.requested_pattern, held: held.conflicting_pattern, agent: held.conflicting_agent, issue: held.conflicting_issue_id });

/** What two specs share and where they differ. */
export function comparison({ specId, shared, onlyProposed, onlyExisting, diffSummary }) {
  if (!shared) return raw(diffSummary);
  const lines = [
    shared.length > 0 && tr("compare.shared", { words: shared.join(", ") }),
    onlyProposed.length > 0 && tr("compare.onlyProposed", { words: onlyProposed.join(", ") }),
    onlyExisting.length > 0 && tr("compare.onlyExisting", { id: specId, words: onlyExisting.join(", ") }),
  ].filter(Boolean);
  return () => lines.map((line) => line()).join("; ");
}

/* ---------- Activity ---------- */

/** A stamp of a failed stage never counts as a pass, even when its verdict says so. */
export const stampVerdict = ({ stage, verdict }) => (stage.endsWith("Fail") ? "fail" : verdict);

const EVENT_TEXT = {
  "issue.status": ({ from, to }) => isText(from) && isText(to) && (() => `${label("status", from)()} → ${label("status", to)()}`),
  "stamp.recorded": ({ stage, verdict }) => isText(stage) && isText(verdict) && (() => `${label("stampRound", stage.replace(/(?:Pass|Fail)$/, ""))()} ${label("verdict", stampVerdict({ stage, verdict }))()}`),
  "claim.conflict": (held) => isText(held.conflicting_pattern) && fileClash(held),
  "claim.released": ({ count }) => Number.isInteger(count) && trn("eventText.released", count),
  "conflict.detected": ({ clash }) => clash && clashText(clash),
  "conflict.resolved": ({ clash }) => clash && clashText(clash),
  checkpoint: ({ headSha, dirtyFiles, dirtyFilesOmitted = 0, note }) => {
    if (!Array.isArray(dirtyFiles)) return undefined;
    const head = isText(headSha) ? () => headSha : tr("eventText.noCommit");
    const files = trn("eventText.changedFiles", dirtyFiles.length + dirtyFilesOmitted);
    return () => (isText(note) ? `${note} (${head()}, ${files()})` : `${head()}, ${files()}`);
  },
};

/** The server writes `Constraint added: <title>` and sends the kind and the change beside it. */
function nodeChange({ nodeKind, change }, summary) {
  const prefix = `${nodeKind} ${change}: `;
  return isText(change) && summary.startsWith(prefix)
    && label("nodeChange", change, { kind: label("nodeKind", nodeKind), title: summary.slice(prefix.length) });
}

export function eventText({ kind, summary, payload }) {
  const fields = payload ?? {};
  return (Object.hasOwn(EVENT_TEXT, kind) && EVENT_TEXT[kind](fields)) || nodeChange(fields, raw(summary)) || raw(summary);
}

/**
 * A note is a person's own words, even when they read like the server's. The server marks the notes it writes for a
 * block with `nodeEdited`. It writes `created` and `proposed` only on a spec's first version; a person's note always
 * comes with a later one.
 */
export function revisionNote({ note, version, nodeEdited }) {
  if (nodeEdited) return label("revisionNote", nodeEdited.change, { id: nodeEdited.nodeId });
  return version === 1 && (note === "created" || note === "proposed") ? label("revisionNote", note) : raw(note);
}

/* ---------- Errors ---------- */

/** The title of these errors already says everything the server's English sentence does, unless a `reason` comes with it. */
const TITLE_ONLY = new Set([
  "bad_request", "csrf_invalid", "origin_forbidden", "host_forbidden", "method_not_allowed", "request_timeout", "length_required",
  "payload_too_large", "unsupported_mime", "headers_too_large", "busy", "already_resolved", "STALE_BRIEF", "verify_failed",
]);

const ERROR_FIELDS = {
  from: (value) => label("status", value), to: (value) => label("status", value), status: (value) => label("status", value),
  field: (value) => label("field", value),
  conflictIds: (value) => value.join(", "),
  minimum_tokens: (value) => number(value), maxBytes: (value) => number(value),
  maxPaths: (value) => number(value), maxChars: (value) => number(value), count: (value) => number(value),
};

/** What to say after the title of an error: a message, the server's own words, or nothing. */
export function errorDetail({ code, reason, message, ...fields }) {
  if (TITLE_ONLY.has(code) && !reason) return undefined;
  if (code === "claim_conflict" && fields.conflict) return fileClash(fields.conflict);
  if (code === "cycle_detected" && fields.cycle) return fields.cycle.join(" → ");
  if (code === "not_found" && fields.id) return fields.id;
  const vars = Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, ERROR_FIELDS[name]?.(value) ?? value]));
  const name = reason ?? code;
  return sayable("errorDetail", name, vars) ? label("errorDetail", name, vars) : raw(message);
}
