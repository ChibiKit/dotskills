// Artifacts: a filterable gallery on the left and an isolated preview on the right.
import { label, tr } from "./i18n.js";

const VIEWPORTS = [
  { name: "desktop", width: 1280 },
  { name: "tablet", width: 768 },
  { name: "mobile", width: 390 },
];
const TEXT_PREVIEW_LIMIT = 512 * 1024;
const MIME_BY_EXTENSION = {
  html: "text/html", htm: "text/html", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  json: "application/json", txt: "text/plain", log: "text/plain", md: "text/markdown",
};
const TYPES = ["all", "page", "image", "text"];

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
  let refreshTimer;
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
        h("input.search", { type: "search", placeholder: tr("artifacts.search"), "aria-label": tr("artifacts.search"), oninput: (event) => { search = event.target.value.toLowerCase(); renderGallery(); } }),
        h("button.btn.btn-primary", { type: "button", onclick: () => attempt(upload) }, tr("artifacts.upload")),
        h("div.segmented", { role: "group", "aria-label": tr("artifacts.type") }, typeButtons),
        h("div.gallery-selects", null, issueFilter, specFilter)),
      gallery),
    preview);
  new ResizeObserver(() => fitFrame()).observe(preview);

  const rawUrl = (artifact) => `/artifacts/${seg(artifact.id)}/raw`;

  /* ---------- Gallery ---------- */

  function setOptions(select, options) {
    const value = select.value;
    select.replaceChildren(...options.map((option) => h("option", { value: option.value }, option.label)));
    select.value = options.some((option) => option.value === value) ? value : "";
  }

  async function refresh() {
    const [list, issueOptions, specOptions] = await Promise.all([api("GET", "/api/artifacts"), ctx.issueOptions(tr("option.allIssues")), ctx.specOptions(tr("option.allSpecs"))]);
    artifacts = pick(list, "artifacts");
    setOptions(issueFilter, issueOptions);
    setOptions(specFilter, specOptions);
    renderGallery();
  }

  function renderGallery() {
    const shown = artifacts.filter((artifact) => (type === "all" || typeOf(artifact) === type)
      && (!issueFilter.value || artifact.issueId === issueFilter.value)
      && (!specFilter.value || artifact.specId === specFilter.value)
      && artifact.title.toLowerCase().includes(search));
    gallery.replaceChildren(...shown.map((artifact) => h("li", null, h("a.tile", { href: `#/artifacts/${seg(artifact.id)}`, "aria-current": artifact.id === openId ? "true" : undefined },
      h("span.tile-art", { "data-type": typeOf(artifact) }, typeOf(artifact) === "image"
        ? h("img", { src: rawUrl(artifact), alt: "", loading: "lazy" })
        : h("span.tile-format", null, fileLabel(artifact))),
      h("span.tile-title", null, artifact.title),
      h("span.tile-meta", null, h("span.mono", null, artifact.issueId ?? tr("option.noIssue")), h("span", null, ctx.formatBytes(artifact.sizeBytes)))))));
    if (!shown.length) gallery.append(h("li.list-empty", null, artifacts.length ? tr("artifacts.noMatch") : tr("artifacts.none")));
  }

  async function show(id) {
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
    const response = await fetch(rawUrl(artifact));
    if (shownId !== artifact.id) return;
    if (!response.ok) return body.append(ctx.empty(tr("artifacts.loadFailed"), tr("artifacts.loadFailedHint", { status: response.status })));
    let text = await response.text();
    if (artifact.mimeType.startsWith("application/json")) {
      try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* show it as it was stored */ }
    }
    body.append(h("pre.code", { tabindex: "0" }, text));
  }

  /* ---------- Upload ---------- */

  async function upload() {
    const [issueOptions, specOptions] = await Promise.all([ctx.issueOptions(tr("option.noIssue")), ctx.specOptions(tr("option.noSpec"))]);
    ctx.formDialog({
      title: tr("artifacts.uploadTitle"),
      submitLabel: tr("artifacts.upload"),
      fields: [
        { name: "file", label: tr("artifacts.file"), type: "file", required: true, accept: Object.keys(MIME_BY_EXTENSION).map((extension) => `.${extension}`).join(",") },
        { name: "title", label: tr("field.title"), hint: tr("artifacts.titleHint") },
        { name: "issueId", label: tr("field.issue"), type: "select", options: issueOptions, value: issueFilter.value, half: true },
        { name: "specId", label: tr("field.spec"), type: "select", options: specOptions, value: specFilter.value, half: true },
      ],
      onSubmit: async ({ file, title = file.name, ...owner }) => {
        const mimeType = MIME_BY_EXTENSION[file.name.split(".").pop().toLowerCase()];
        if (!mimeType) throw ctx.problem(tr("artifacts.badType"));
        const contentBase64 = await readBase64(file).catch(() => { throw ctx.problem(tr("artifacts.unreadable")); });
        const artifact = pick(await api("POST", "/api/artifacts", { ...owner, title, mimeType, contentBase64, createdBy: ctx.HUMAN }), "artifact");
        ctx.toast(tr("artifacts.uploaded"));
        ctx.go("artifacts", artifact.id);
      },
    });
  }

  function onEvent(event) {
    if (root.hidden || !event.kind.startsWith("artifact.")) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (!root.hidden) refresh().catch(() => {}); }, 250);
  }

  return { show, refresh, onEvent };
}
