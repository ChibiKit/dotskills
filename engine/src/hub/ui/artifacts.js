// Artifacts: a filterable gallery on the left and an isolated preview on the right.

const VIEWPORTS = [
  { name: "Desktop", width: 1280 },
  { name: "Tablet", width: 768 },
  { name: "Mobile", width: 390 },
];
const TEXT_PREVIEW_LIMIT = 512 * 1024;
const MIME_BY_EXTENSION = {
  html: "text/html", htm: "text/html", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  json: "application/json", txt: "text/plain", log: "text/plain", md: "text/markdown",
};
const TYPES = [["all", "All"], ["page", "Pages"], ["image", "Images"], ["text", "Reports"]];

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
    reader.onerror = () => reject(new Error("The file could not be read."));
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

  const gallery = h("ul.gallery", { "aria-label": "Artifact gallery" });
  const preview = h("section.preview", { "aria-label": "Preview" });
  const ownerSelect = (label) => h("select", { "aria-label": label, onchange: () => renderGallery() });
  const issueFilter = ownerSelect("Filter by issue");
  const specFilter = ownerSelect("Filter by spec");
  const typeButtons = TYPES.map(([value, label]) => h("button", { type: "button", "aria-pressed": String(value === type), onclick: (event) => {
    type = value;
    for (const button of typeButtons) button.setAttribute("aria-pressed", String(button === event.currentTarget));
    renderGallery();
  } }, label));

  root.append(
    h("div.gallery-pane", null,
      h("div.gallery-bar", null,
        h("input.search", { type: "search", placeholder: "Search artifacts", "aria-label": "Search artifacts", oninput: (event) => { search = event.target.value.toLowerCase(); renderGallery(); } }),
        h("button.btn.btn-primary", { type: "button", onclick: () => attempt(upload) }, "Upload"),
        h("div.segmented", { role: "group", "aria-label": "Artifact type" }, typeButtons),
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
    const [list, issueOptions, specOptions] = await Promise.all([api("GET", "/api/artifacts"), ctx.issueOptions("All issues"), ctx.specOptions("All specs")]);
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
      h("span.tile-meta", null, h("span.mono", null, artifact.issueId ?? "No issue"), h("span", null, ctx.formatBytes(artifact.sizeBytes)))))));
    if (!shown.length) gallery.append(h("li.list-empty", null, artifacts.length ? "No artifact matches these filters." : "No artifacts yet. Upload a mockup, an image or a report."));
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
      ? ctx.empty("This artifact does not exist", `Nothing is stored under ${openId}.`)
      : ctx.empty("Nothing to preview", "Uploaded pages open here in an isolated frame."));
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
        kind === "page" && h("div.segmented", { role: "group", "aria-label": "Viewport" }, viewportButtons()),
        h("a.btn", { href: rawUrl(artifact), download: artifact.title }, "Download")),
      body,
      h("dl.preview-meta", null, [
        ["SHA-256", h("span.hash", null, h("code", null, artifact.sha256), h("button.btn.btn-quiet", { type: "button", onclick: () => ctx.copyText(artifact.sha256) }, "Copy"))],
        ["Size", ctx.formatBytes(artifact.sizeBytes)],
        ["Type", artifact.mimeType],
        ["Added", h("span", null, artifact.createdBy ? `${artifact.createdBy}, ` : "", ctx.timeEl(artifact.createdAt))],
        ["Linked to", h("span.chips", null,
          artifact.issueId && h("a", { href: `#/board/${seg(artifact.issueId)}` }, artifact.issueId),
          artifact.specId && h("a", { href: `#/specs/${seg(artifact.specId)}` }, "Spec"),
          !artifact.issueId && !artifact.specId && "Nothing")],
      ].map(([label, value]) => h("div", null, h("dt", null, label), h("dd", null, value)))));
    switch (kind) {
      case "page": return renderFrame(artifact, body);
      case "image": return body.append(h("img", { src: rawUrl(artifact), alt: artifact.title }));
      case "text": return renderText(artifact, body);
      default: return body.append(ctx.empty("No preview for this type", "Download the file to open it."));
    }
  }

  const viewportButtons = () => {
    const buttons = VIEWPORTS.map((item) => h("button", { type: "button", "aria-pressed": String(item === viewport), onclick: () => {
      viewport = item;
      for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.width === String(item.width)));
      fitFrame();
    }, "data-width": item.width }, `${item.name} ${item.width}px`));
    return buttons;
  };

  function renderFrame(artifact, body) {
    // No allow-same-origin: the page gets an opaque origin and cannot read the token or call the API.
    const frame = h("iframe", { sandbox: "allow-scripts", referrerpolicy: "no-referrer", title: `Preview of ${artifact.title}`, src: rawUrl(artifact) });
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
    if (artifact.sizeBytes > TEXT_PREVIEW_LIMIT) return body.append(ctx.empty("This report is too long to preview", "Download it to read the whole file."));
    const response = await fetch(rawUrl(artifact));
    if (shownId !== artifact.id) return;
    if (!response.ok) return body.append(ctx.empty("This report could not be loaded", `The hub answered HTTP ${response.status}.`));
    let text = await response.text();
    if (artifact.mimeType.startsWith("application/json")) {
      try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* show it as it was stored */ }
    }
    body.append(h("pre.code", { tabindex: "0" }, text));
  }

  /* ---------- Upload ---------- */

  async function upload() {
    const [issueOptions, specOptions] = await Promise.all([ctx.issueOptions("No issue"), ctx.specOptions("No spec")]);
    ctx.formDialog({
      title: "Upload artifact",
      submitLabel: "Upload",
      fields: [
        { name: "file", label: "File", type: "file", required: true, accept: Object.keys(MIME_BY_EXTENSION).map((extension) => `.${extension}`).join(",") },
        { name: "title", label: "Title", hint: "Uses the file name when left empty." },
        { name: "issueId", label: "Issue", type: "select", options: issueOptions, value: issueFilter.value, half: true },
        { name: "specId", label: "Spec", type: "select", options: specOptions, value: specFilter.value, half: true },
      ],
      onSubmit: async ({ file, title = file.name, ...owner }) => {
        const mimeType = MIME_BY_EXTENSION[file.name.split(".").pop().toLowerCase()];
        if (!mimeType) throw new Error("Choose an HTML, SVG, PNG, JPEG, WebP, JSON, Markdown or text file.");
        const artifact = pick(await api("POST", "/api/artifacts", { ...owner, title, mimeType, contentBase64: await readBase64(file), createdBy: ctx.HUMAN }), "artifact");
        ctx.toast("Artifact uploaded");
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
