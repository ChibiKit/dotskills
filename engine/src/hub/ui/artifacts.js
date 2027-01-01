// Artifacts: a filterable gallery on the left and an isolated preview on the right.
import { fold, label, number, tr } from "./i18n.js";

const VIEWPORTS = [
  { name: "desktop", width: 1280 },
  { name: "tablet", width: 768 },
  { name: "mobile", width: 390 },
];
const TEXT_PREVIEW_LIMIT = 512 * 1024;
/** The same names as `mime` in cli.rs, so a file is accepted in both places or in neither. */
const MIME_BY_EXTENSION = {
  html: "text/html", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  json: "application/json", txt: "text/plain", md: "text/markdown",
};
const TYPES = ["all", "page", "image", "text"];
/** Used when /api/health does not answer with `artifactLimit`. The same as ARTIFACT_BODY_LIMIT of server.rs. */
const BODY_LIMIT = 20 * 1024 * 1024;
const MAX_INDENT = 200;

/** The type a file name stands for. A name without an extension (`txt`) and a hidden file (`.md`) have none. */
export function mimeOf(name) {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return Object.hasOwn(MIME_BY_EXTENSION, extension) ? MIME_BY_EXTENSION[extension] : undefined;
}

/** The largest file that fits in one request of `bodyLimit` bytes next to `fields`. Base64 writes every 3 bytes as 4. */
export function fileLimit(fields, bodyLimit = BODY_LIMIT) {
  const around = new TextEncoder().encode(JSON.stringify({ ...fields, contentBase64: "" })).length;
  return Math.max(0, Math.floor((bodyLimit - around) / 4) * 3);
}

/** Indents JSON without reading its values: a parsed number would be rounded, and the report must show what was stored. */
export function indentJson(text) {
  try { JSON.parse(text); } catch { return text; }
  let out = "";
  let depth = 0;
  const line = () => `\n${"  ".repeat(depth)}`;
  const tokens = text.match(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s{}[\],:"]+/g);
  for (const [at, token] of tokens.entries()) {
    if (token === "{" || token === "[") {
      if (++depth > MAX_INDENT) return text;
      out += /^[}\]]$/.test(tokens[at + 1]) ? token : token + line();
    } else if (token === "}" || token === "]") {
      depth--;
      out += /^[{[]$/.test(tokens[at - 1]) ? token : line() + token;
    } else if (token === ",") out += token + line();
    else out += token === ":" ? ": " : token;
  }
  return out;
}

/** Pages and SVG can carry scripts, so they are only ever shown inside the sandboxed frame. */
function typeOf({ mimeType }) {
  const mime = mimeType.split(";")[0].trim().toLowerCase();
  if (mime === "text/html" || mime === "image/svg+xml") return "page";
  if (["image/png", "image/jpeg", "image/webp"].includes(mime)) return "image";
  if (mime.startsWith("text/") || mime === "application/json") return "text";
  return "other";
}

const fileLabel = ({ mimeType }) => mimeType.split(";")[0].split("/").pop().replace("+xml", "").toUpperCase();

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function createArtifactsView(root, ctx) {
  const { h, api, pick, seg, attempt } = ctx;
  let artifacts = [];
  let type = "all";
  let search = "";
  let openId;
  let shownId;
  let listsAsked = 0; // lists are numbered as they are asked for, so an older answer never replaces a newer one
  let listTaken = 0;
  let viewport = VIEWPORTS[0];
  let fitFrame = () => {};

  const gallery = h("ul.gallery", { "aria-label": tr("artifacts.gallery") });
  const preview = h("section.preview", { "aria-label": tr("artifacts.preview") });
  const ownerSelect = (name) => h("select", { "aria-label": name, onchange: () => renderGallery() });
  const issueFilter = ownerSelect(tr("artifacts.byIssue"));
  const specFilter = ownerSelect(tr("artifacts.bySpec"));
  const typeButtons = TYPES.map((value) => h("button", { type: "button", "aria-pressed": String(value === type), onclick: (event) => {
    type = value;
    for (const button of typeButtons) button.setAttribute("aria-pressed", String(button === event.currentTarget));
    renderGallery();
  } }, label("artifactType", value)));

  root.append(
    h("div.gallery-pane", null,
      h("div.gallery-bar", null,
        h("input.search", { type: "search", placeholder: tr("artifacts.search"), "aria-label": tr("artifacts.search"), oninput: (event) => { search = fold(event.target.value); renderGallery(); } }),
        h("button.btn.btn-primary", { type: "button", onclick: () => attempt(() => ctx.openOnce(upload)) }, tr("artifacts.upload")),
        h("div.segmented", { role: "group", "aria-label": tr("artifacts.type") }, typeButtons),
        h("div.gallery-selects", null, issueFilter, specFilter)),
      gallery),
    preview);
  new ResizeObserver(() => fitFrame()).observe(preview);

  const rawUrl = (artifact) => `/artifacts/${seg(artifact.id)}/raw`;

  /* ---------- Gallery ---------- */

  function setOptions(select, options) {
    ctx.redraw(select, options, () => {
      const value = select.value;
      select.replaceChildren(...options.map((option) => h("option", { value: option.value }, option.label)));
      select.value = options.some((option) => option.value === value) ? value : "";
    });
  }

  async function refresh() {
    const asked = ++listsAsked;
    const [list, issueOptions, specOptions] = await Promise.all([api("GET", "/api/artifacts"), ctx.issueOptions(tr("option.allIssues")), ctx.specOptions(tr("option.allSpecs"))]);
    if (asked < listTaken) return;
    listTaken = asked;
    artifacts = pick(list, "artifacts");
    setOptions(issueFilter, issueOptions);
    setOptions(specFilter, specOptions);
    renderGallery();
  }

  function renderGallery() {
    const shown = artifacts.filter((artifact) => (type === "all" || typeOf(artifact) === type)
      && (!issueFilter.value || artifact.issueId === issueFilter.value)
      && (!specFilter.value || artifact.specId === specFilter.value)
      && fold(artifact.title).includes(search));
    ctx.redraw(gallery, [shown, artifacts.length, openId], () => drawGallery(shown));
  }

  function drawGallery(shown) {
    const scroll = gallery.scrollTop;
    gallery.replaceChildren(...shown.map((artifact) => h("li", null, h("a.tile", { href: `#/artifacts/${seg(artifact.id)}`, "data-key": `artifact:${artifact.id}`, "aria-current": artifact.id === openId ? "true" : undefined },
      h("span.tile-art", { "data-type": typeOf(artifact) }, typeOf(artifact) === "image"
        ? h("img", { src: rawUrl(artifact), alt: "", loading: "lazy" })
        : h("span.tile-format", null, fileLabel(artifact))),
      h("span.tile-title", null, artifact.title),
      h("span.tile-meta", null, h("span.mono", null, artifact.issueId ?? tr("option.noIssue")), h("span", null, ctx.formatBytes(artifact.sizeBytes)))))));
    if (!shown.length) gallery.append(h("li.list-empty", null, artifacts.length ? tr("artifacts.noMatch") : tr("artifacts.none")));
    gallery.scrollTop = scroll;
  }

  async function show(id) {
    try {
      await open(id);
    } catch (error) {
      live.soon();
      throw error;
    }
  }

  async function open(id) {
    openId = id;
    await refresh();
    if (openId !== id) return;
    openId = id ?? artifacts[0]?.id;
    renderGallery();
    const artifact = artifacts.find((item) => item.id === openId);
    if (artifact) return renderPreview(artifact);
    shownId = undefined;
    fitFrame = () => {};
    preview.replaceChildren(openId
      ? ctx.empty(tr("artifacts.missing"), tr("artifacts.missingHint", { id: openId }))
      : ctx.empty(tr("artifacts.empty"), tr("artifacts.emptyHint")));
  }

  /* ---------- Preview ---------- */

  async function renderPreview(artifact) {
    if (shownId === artifact.id) return; // artifacts never change, so keep the running page
    shownId = artifact.id;
    fitFrame = () => {};
    const kind = typeOf(artifact);
    const body = h("div.preview-body", { "data-type": kind });
    preview.replaceChildren(
      h("header.preview-head", null,
        h("h2", null, artifact.title),
        kind === "page" && h("div.segmented", { role: "group", "aria-label": tr("artifacts.viewport") }, viewportButtons()),
        h("a.btn", { href: rawUrl(artifact), download: artifact.title }, tr("artifacts.download"))),
      body,
      h("dl.preview-meta", null, [
        ["SHA-256", h("span.hash", null, h("code", null, artifact.sha256), h("button.btn.btn-quiet", { type: "button", onclick: () => ctx.copyText(artifact.sha256) }, tr("action.copy")))],
        [tr("artifacts.size"), ctx.formatBytes(artifact.sizeBytes)],
        [tr("artifacts.mime"), artifact.mimeType],
        [tr("artifacts.added"), h("span", null, artifact.createdBy ? `${artifact.createdBy}, ` : "", ctx.timeEl(artifact.createdAt))],
        [tr("artifacts.linkedTo"), h("span.chips", null,
          artifact.issueId && h("a", { href: `#/board/${seg(artifact.issueId)}` }, artifact.issueId),
          artifact.specId && h("a", { href: `#/specs/${seg(artifact.specId)}` }, tr("field.spec")),
          !artifact.issueId && !artifact.specId && tr("artifacts.linkedNone"))],
      ].map(([name, value]) => h("div", null, h("dt", null, name), h("dd", null, value)))));
    switch (kind) {
      case "page": return renderFrame(artifact, body);
      case "image": return body.append(h("img", { src: rawUrl(artifact), alt: artifact.title }));
      case "text": return renderText(artifact, body);
      default: return body.append(ctx.empty(tr("artifacts.noPreview"), tr("artifacts.noPreviewHint")));
    }
  }

  const viewportButtons = () => {
    const buttons = VIEWPORTS.map((item) => h("button", { type: "button", "aria-pressed": String(item === viewport), onclick: () => {
      viewport = item;
      for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.width === String(item.width)));
      fitFrame();
    }, "data-width": item.width }, label("viewport", item.name), ` ${item.width}px`));
    return buttons;
  };

  function renderFrame(artifact, body) {
    // No allow-same-origin: the page gets an opaque origin and cannot read the token or call the API.
    const frame = h("iframe", { sandbox: "allow-scripts", referrerpolicy: "no-referrer", title: tr("artifacts.frame", { title: artifact.title }), src: rawUrl(artifact) });
    const box = h("div.frame-box", null, frame);
    body.append(box);
    fitFrame = () => {
      const scale = Math.min(1, body.clientWidth / viewport.width);
      frame.style.width = `${viewport.width}px`;
      frame.style.height = `${body.clientHeight / scale}px`;
      frame.style.transform = `scale(${scale})`;
      box.style.width = `${viewport.width * scale}px`;
      box.style.height = `${body.clientHeight}px`;
    };
    fitFrame();
  }

  async function renderText(artifact, body) {
    if (artifact.sizeBytes > TEXT_PREVIEW_LIMIT) return body.append(ctx.empty(tr("artifacts.tooLong"), tr("artifacts.tooLongHint")));
    let hint = tr("error.networkDetail");
    let text;
    try {
      const response = await fetch(rawUrl(artifact));
      if (response.ok) text = await response.text();
      else hint = tr("artifacts.loadFailedHint", { status: response.status });
    } catch { /* the hint already says that the hub did not answer */ }
    if (!body.isConnected) return; // another artifact is on the page now
    if (text === undefined) {
      shownId = undefined; // not shown, so choosing it again loads it again
      body.append(ctx.empty(tr("artifacts.loadFailed"), hint, ctx.retryButton(() => renderPreview(artifact))));
      return;
    }
    body.append(h("pre.code", { tabindex: "0" }, artifact.mimeType.startsWith("application/json") ? indentJson(text) : text));
  }

  /* ---------- Upload ---------- */

  /** The size this server takes, or nothing when it does not say. The server checks the size again, so a guess loses nothing. */
  const serverLimit = () => api("GET", "/api/health").then((health) => (Number.isSafeInteger(health?.artifactLimit) && health.artifactLimit > 0 ? health.artifactLimit : undefined), () => undefined);

  async function upload() {
    const [issueOptions, specOptions, bodyLimit] = await Promise.all([ctx.issueOptions(tr("option.noIssue")), ctx.specOptions(tr("option.noSpec")), serverLimit()]);
    const create = ctx.creation();
    ctx.formDialog({
      title: tr("artifacts.uploadTitle"),
      submitLabel: tr("artifacts.upload"),
      fields: [
        { name: "file", label: tr("artifacts.file"), type: "file", required: true, accept: Object.keys(MIME_BY_EXTENSION).map((extension) => `.${extension}`).join(","), hint: tr("artifacts.fileHint", { limit: ctx.formatBytes(fileLimit({}, bodyLimit)) }) },
        { name: "title", label: tr("field.title"), hint: tr("artifacts.titleHint") },
        { name: "issueId", label: tr("field.issue"), type: "select", options: issueOptions, value: issueFilter.value, half: true },
        { name: "specId", label: tr("field.spec"), type: "select", options: specOptions, value: specFilter.value, half: true },
      ],
      onSubmit: async ({ file, title = file.name, ...owner }) => {
        const mimeType = mimeOf(file.name);
        if (!mimeType) throw ctx.problem(tr("artifacts.badType"));
        const fields = { ...owner, title, mimeType, createdBy: ctx.HUMAN };
        const limit = fileLimit(fields, bodyLimit);
        if (file.size > limit) throw ctx.problem(tr("artifacts.tooLarge", { size: number(file.size), limit: number(limit) }));
        const contentBase64 = await readBase64(file).catch(() => { throw ctx.problem(tr("artifacts.unreadable")); });
        const artifact = pick(await create("/api/artifacts", { ...fields, contentBase64 }), "artifact");
        ctx.toast(tr("artifacts.uploaded"));
        ctx.go("artifacts", artifact.id);
      },
    });
  }

  const live = ctx.refresher("artifacts", async () => {
    if (root.hidden) return; // show() reads everything again
    if (shownId) await refresh();
    else await open(openId); // it was missing, or there was nothing to show
  }, 250);

  // Issues and specs are the choices of the two filters.
  function onEvent(event) {
    if (!root.hidden && /^(artifact|issue|spec|linear)\./.test(event.kind)) live.soon();
  }

  return { show, onEvent };
}
