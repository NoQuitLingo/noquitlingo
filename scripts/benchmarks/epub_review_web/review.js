"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  manifest: null,
  view: "fixes",
  page: 0,
  selected: null,
  token: 0,
  feedback: {},
};
const labels = {
  pass: "Historical pass",
  fail: "Historical fail",
  incomplete: "Historical incomplete",
  not_completed: "Historical not completed",
  missing: "Missing record",
  not_run: "Latest replay not run",
  failed: "Latest import failed",
  accepted_no_preview: "Accepted — no preview",
};
const PAGE = 50;
const el = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (className) n.className = className;
  return n;
};
const json = (value) => JSON.stringify(value, null, 2);
const short = (value) => (value ? value.slice(0, 12) : "—");
async function load(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}: ${url}`);
  return response.json();
}
function link(text, href) {
  const n = el("a", text);
  n.href = href;
  n.target = "_blank";
  n.rel = "noopener";
  return n;
}
function disclosure(title, content) {
  const d = el("details");
  d.append(el("summary", title), content);
  return d;
}
function badge(text, mode = "") {
  return el("span", text, `badge ${mode}`);
}
function key() {
  return `epub-review:${state.manifest.bundle_id}`;
}
function persist() {
  try {
    localStorage.setItem(key(), json(state.feedback));
    return true;
  } catch {
    $("error").hidden = false;
    $("error").textContent =
      "Browser storage unavailable. Export feedback before closing this page.";
    return false;
  }
}
function feedback(id) {
  const saved = state.feedback[id] || { verdict: "", note: "" };
  const box = el("section", undefined, "feedback");
  box.append(el("h3", "Your feedback"));
  const select = el("select");
  select.setAttribute("aria-label", "Your verdict");
  for (const [v, text] of [
    ["", "Not reviewed"],
    ["looks-good", "Looks good for this scope"],
    ["needs-work", "Needs work"],
    ["question", "I have a question"],
    ["more-evidence", "Need more evidence"],
  ]) {
    const o = el("option", text);
    o.value = v;
    select.append(o);
  }
  select.value = saved.verdict;
  const note = el("textarea");
  note.setAttribute("aria-label", "Your review notes");
  note.placeholder = "What should change, or what do you want clarified?";
  note.value = saved.note;
  note.rows = 3;
  const status = el(
    "small",
    saved.verdict || saved.note
      ? "Saved in this browser"
      : "No verdict prefilled",
  );
  const save = () => {
    state.feedback[id] = {
      verdict: select.value,
      note: note.value,
      recorded_at: new Date().toISOString(),
    };
    status.textContent = persist()
      ? "Saved in this browser — export to share"
      : "Not saved — export before closing";
  };
  select.addEventListener("change", save);
  note.addEventListener("input", save);
  box.append(select, note, status);
  return box;
}
function filters() {
  const options =
    state.view === "fixes"
      ? [
          ["all", "All fixes"],
          ["correctness", "Parsed-output fixes"],
          ["performance", "Performance / unchanged output"],
          ["renderer", "Reader rendering"],
          ["persistence", "Saved-state / migration"],
          ["missing", "No paired preview"],
        ]
      : [
          ["all", "All original books"],
          ["examples", "Books with targeted comparisons"],
          ["fail", "Historical failures"],
          ["incomplete", "Historical incomplete"],
          ["not_completed", "Historical not completed"],
          ["failed", "Latest candidate failures"],
          ["not_run", "Latest replay not run"],
        ];
  $("filter").replaceChildren();
  for (const [value, text] of options) {
    const o = el("option", text);
    o.value = value;
    $("filter").append(o);
  }
}
function items() {
  const q = $("search").value.toLowerCase().trim(),
    filter = $("filter").value;
  const rows =
    state.view === "fixes" ? state.manifest.fixes : state.manifest.books;
  return rows.filter((r) => {
    if (
      q &&
      !`${r.title} ${r.id || ""} ${r.sha256 || ""} ${(r.commits || []).join(" ")}`
        .toLowerCase()
        .includes(q)
    )
      return false;
    if (filter === "all") return true;
    if (state.view === "fixes")
      return filter === "missing"
        ? !r.cases.some((c) => c.paired)
        : r.kind === filter;
    if (filter === "examples") return r.cases.length > 0;
    if (["failed", "not_run"].includes(filter))
      return r.candidate_status === filter;
    return r.baseline_status === filter;
  });
}
function renderQueue() {
  const rows = items(),
    pages = Math.max(1, Math.ceil(rows.length / PAGE));
  state.page = Math.min(state.page, pages - 1);
  $("queue-count").textContent =
    `${rows.length.toLocaleString()} ${state.view === "fixes" ? "fixes" : "books"} found`;
  $("queue").replaceChildren();
  for (const r of rows.slice(state.page * PAGE, (state.page + 1) * PAGE)) {
    const id = r.id || r.sha256;
    const b = el(
      "button",
      undefined,
      `queue-item${state.selected === id ? " selected" : ""}`,
    );
    b.append(
      el("strong", r.title),
      el(
        "small",
        state.view === "fixes"
          ? `${r.kind} · ${r.cases.length} examples`
          : `C${r.cohort} · ${labels[r.baseline_status]} · ${r.cases.length} repair examples`,
      ),
    );
    b.addEventListener("click", () =>
      state.view === "fixes" ? showFix(r.id) : showBook(r.sha256),
    );
    $("queue").append(b);
  }
  $("prev-page").disabled = state.page === 0;
  $("next-page").disabled = state.page + 1 >= pages;
  $("page-label").textContent = `${state.page + 1} / ${pages}`;
}
function switchView(view) {
  state.view = view;
  state.page = 0;
  $("search").value = "";
  $("fix-tab").setAttribute("aria-pressed", view === "fixes");
  $("book-tab").setAttribute("aria-pressed", view === "books");
  filters();
  renderQueue();
}
function renderText(block) {
  const p = el("div", undefined, "parsed-text");
  const chars = Array.from(block.text);
  const cap = 12000,
    length = Math.min(chars.length, cap);
  const spans = (block.inline_spans || []).filter(
    (s) =>
      Number.isInteger(s.start) &&
      Number.isInteger(s.end) &&
      s.start >= 0 &&
      s.end <= chars.length,
  );
  const bounds = [
    ...new Set([
      0,
      length,
      ...spans.flatMap((s) => [
        Math.min(s.start, length),
        Math.min(s.end, length),
      ]),
    ]),
  ].sort((a, b) => a - b);
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i],
      b = bounds[i + 1];
    const n = el("span", chars.slice(a, b).join(""));
    const kinds = new Set(
      spans.filter((s) => s.start <= a && s.end >= b).map((s) => s.kind),
    );
    if (kinds.has("strong")) n.style.fontWeight = "700";
    if (kinds.has("emphasis") || kinds.has("italic"))
      n.style.fontStyle = "italic";
    if (kinds.has("underline")) n.style.textDecoration = "underline";
    if (kinds.has("superscript")) {
      n.style.verticalAlign = "super";
      n.style.fontSize = ".8em";
    }
    if (kinds.has("subscript")) {
      n.style.verticalAlign = "sub";
      n.style.fontSize = ".8em";
    }
    p.append(n);
  }
  if (chars.length > cap)
    p.append(
      el(
        "small",
        "Preview clipped; download raw JSON for the full stored block.",
        "muted",
      ),
    );
  return p;
}
function renderBlock(block, changed, counterpart) {
  const box = el("article", undefined, `block${changed ? " changed" : ""}`);
  box.append(
    el(
      "small",
      `Block ${block.index + 1} · ${block.kind}${changed ? " · DIFFERENT" : ""}`,
    ),
    renderText(block),
  );
  if (block.sentences.length) {
    const sentences = el("div", undefined, "sentences");
    for (const [i, sentence] of block.sentences.entries()) {
      const differs =
        changed &&
        !(counterpart?.sentences || []).some(
          (other) =>
            other.start === sentence.start &&
            other.end === sentence.end &&
            other.text === sentence.text,
        );
      const line = el("div", undefined, differs ? "changed-sentence" : "");
      line.append(
        el(
          "small",
          `${i + 1} [${sentence.start}, ${sentence.end})${differs ? " · DIFFERENT" : ""}`,
        ),
        el("span", sentence.text),
      );
      sentences.append(line);
    }
    const stored = disclosure(
      `Stored sentences (${block.sentences.length})`,
      sentences,
    );
    stored.open = !!changed;
    box.append(stored);
  }
  box.append(
    disclosure(
      "Source coordinate and inline spans",
      el(
        "pre",
        json({
          path: block.source_path,
          range: block.source_range,
          inline_spans: block.inline_spans,
        }),
      ),
    ),
  );
  return box;
}
async function showCase(caseId, host) {
  const request = Number(host.dataset.request || 0) + 1;
  host.dataset.request = String(request);
  host.replaceChildren(el("p", "Loading saved comparison…"));
  try {
    const c = await load(`cases/${caseId}.json`);
    if (!host.isConnected || host.dataset.request !== String(request)) return;
    host.replaceChildren(el("h3", c.title), el("p", c.scope, "scope"));
    if (c.note) host.append(el("p", c.note));
    host.append(
      badge(
        c.paired
          ? c.equal
            ? "Identical selected saved output"
            : "Stored before / after differ"
          : "Incomplete pair — do not infer a result",
        c.paired ? "good" : "warn",
      ),
    );
    const controls = el("div", undefined, "case-controls");
    const only = el("input");
    only.type = "checkbox";
    only.checked = !!c.changed_blocks?.length;
    const label = el("label");
    label.append(only, document.createTextNode(" Show changed blocks only"));
    controls.append(label);
    host.append(controls);
    const pair = el("div", undefined, "pair");
    host.append(pair);
    const draw = () => {
      pair.replaceChildren();
      for (const name of ["before", "after"]) {
        const s = c[name],
          pane = el("section", undefined, "side");
        pane.append(
          el("h4", s.label || name),
          el("p", s.identity || "", "muted"),
        );
        if (!s.available) pane.append(el("p", s.reason, "unavailable"));
        else {
          pane.append(link("Download selected saved JSON", s.raw_url));
          const blocks = s.blocks.filter(
            (b) => !only.checked || c.changed_blocks.includes(b.index),
          );
          if (!blocks.length)
            pane.append(
              el(
                "p",
                s.blocks.length
                  ? "No changed blocks in this selection."
                  : "This receipt contains observations, not retained parsed blocks.",
                "muted",
              ),
            );
          for (const block of blocks.slice(0, 60))
            pane.append(
              renderBlock(
                block,
                c.changed_blocks?.includes(block.index),
                c[name === "before" ? "after" : "before"].blocks?.find(
                  (other) => other.index === block.index,
                ),
              ),
            );
          if (blocks.length > 60)
            pane.append(
              el(
                "p",
                `${blocks.length - 60} additional blocks are in the raw JSON; this is a bounded preview.`,
                "muted",
              ),
            );
          if (s.observation) pane.append(el("pre", json(s.observation)));
          pane.append(
            disclosure(
              "Exact retained-file provenance",
              el("pre", json(s.provenance)),
            ),
          );
        }
        pair.append(pane);
      }
    };
    only.addEventListener("change", draw);
    draw();
    if (c.metrics)
      host.append(
        disclosure(
          "Recorded benchmark / mechanism observations (not a new measurement)",
          el("pre", json(c.metrics)),
        ),
      );
    host.append(
      el(
        "p",
        "Preview renders stored text and known inline styles only. It is not the production Web/Native reader or a glyph-fidelity verdict.",
        "muted",
      ),
      feedback(`case:${c.id}`),
    );
  } catch (e) {
    if (host.isConnected && host.dataset.request === String(request))
      host.replaceChildren(el("p", e.message, "unavailable"));
  }
}
function showFix(id) {
  const fix = state.manifest.fixes.find((f) => f.id === id);
  if (!fix) return;
  state.token++;
  state.selected = id;
  if (state.view !== "fixes") switchView("fixes");
  const main = $("detail");
  main.replaceChildren(
    el("h2", fix.title),
    badge(fix.kind),
    el("p", fix.scope, "scope"),
  );
  const rationale = el("div", undefined, "rationale");
  for (const [heading, value] of [
    ["Why this was a problem", fix.why],
    ["How it was fixed", fix.how],
  ]) {
    const section = el("section");
    section.append(el("h3", heading), el("p", value));
    rationale.append(section);
  }
  main.append(rationale, el("p", `Review: ${fix.review_for}`, "scope"));
  const commitBox = el("div");
  for (const p of fix.patches)
    commitBox.append(
      link(`Implementation ${short(p.commit)}`, p.url),
      document.createTextNode(" "),
    );
  main.append(disclosure("Commits and implementation patches", commitBox));
  if (fix.cases.length) {
    const select = el("select");
    select.setAttribute("aria-label", "Comparison example");
    for (const c of fix.cases) {
      const o = el("option", `${c.title} · ${c.scope}`);
      o.value = c.id;
      select.append(o);
    }
    const host = el("section", undefined, "comparison");
    select.addEventListener("change", () => showCase(select.value, host));
    main.append(select, host);
    showCase(select.value, host);
  } else
    main.append(
      el(
        "p",
        "No paired parsed-output preview is retained/enrolled for this repair. Read its exact receipt below; this is not an invitation to approve missing visual evidence.",
        "unavailable",
      ),
    );
  const refs = el("ul");
  for (const e of fix.evidence) {
    const li = el("li");
    li.append(link(e.label, e.url));
    refs.append(li);
  }
  main.append(
    disclosure("Supporting retained evidence", refs),
    feedback(`fix:${id}`),
  );
  renderQueue();
  location.hash = `fix/${id}`;
}
async function showBook(sha) {
  const request = ++state.token;
  state.selected = sha;
  if (state.view !== "books") switchView("books");
  $("detail").replaceChildren(el("p", "Loading book record…"));
  try {
    const book = await load(`books/${sha}.json`);
    if (request !== state.token) return;
    const main = $("detail");
    main.replaceChildren(
      el("h2", book.title),
      el(
        "p",
        `Cohort ${book.cohort} · historical parser ${book.versions?.parser ?? "?"} / unit ${book.versions?.unit ?? "?"}`,
        "muted",
      ),
      el("code", sha),
    );
    const pair = el("div", undefined, "pair");
    for (const [name, side] of [
      ["Historical benchmark", book.baseline],
      ["Latest candidate", book.candidate],
    ]) {
      const p = el("section", undefined, "side");
      p.append(
        el("h3", name),
        badge(
          labels[side.status] || side.status,
          ["failed", "fail"].includes(side.status) ? "warn" : "",
        ),
        el("p", side.scope),
        el(
          "p",
          side.preview_note ||
            "No complete current-book parsed preview is enrolled.",
          "unavailable",
        ),
      );
      if (side.observation)
        p.append(
          disclosure(
            "Actual bounded import refusal / receipt",
            el("pre", json(side.observation)),
          ),
        );
      if (side.outcomes)
        p.append(
          disclosure(
            "Historical host outcomes and archive provenance",
            el("pre", json(side.outcomes)),
          ),
        );
      pair.append(p);
    }
    main.append(pair);
    if (book.cases.length) {
      main.append(
        el(
          "h3",
          "Targeted repair comparisons — not a full current-book replay",
        ),
      );
      for (const c of book.cases) {
        const b = el("button", c.title);
        b.addEventListener("click", () => {
          showFix(c.fix);
          const select = main.querySelector(
            'select[aria-label="Comparison example"]',
          );
          if (select) {
            select.value = c.case;
            select.dispatchEvent(new Event("change"));
          }
        });
        main.append(b);
      }
    }
    main.append(
      disclosure(
        "Aliases and source membership",
        el("pre", json({ aliases: book.aliases, bytes: book.bytes })),
      ),
      feedback(`book:${sha}`),
    );
    renderQueue();
    location.hash = `book/${sha}`;
  } catch (e) {
    if (request === state.token)
      $("detail").replaceChildren(el("p", e.message, "unavailable"));
  }
}
async function start() {
  const m = (state.manifest = await load("manifest.json"));
  $("title").textContent = m.title;
  try {
    state.feedback = JSON.parse(localStorage.getItem(key()) || "{}");
  } catch {
    state.feedback = {};
  }
  const cards = [
    [m.source_count.toLocaleString(), "Original benchmark books"],
    [m.commit_count, "Repair commits"],
    [m.fixes.length, "Review topics"],
    [m.full_current_parsed_pairs, "Full latest-candidate parsed pairs"],
  ];
  for (const [n, label] of cards) {
    const card = el("div");
    card.append(el("strong", String(n)), el("span", label));
    $("summary").append(card);
  }
  $("boundary").textContent =
    `${m.scope_notes.join(" ")} Historical: ${json(m.historical_counts)}. Latest: ${json(m.candidate_counts)}.`;
  $("fix-tab").addEventListener("click", () => switchView("fixes"));
  $("book-tab").addEventListener("click", () => switchView("books"));
  $("search").addEventListener("input", () => {
    state.page = 0;
    renderQueue();
  });
  $("filter").addEventListener("change", () => {
    state.page = 0;
    renderQueue();
  });
  $("prev-page").addEventListener("click", () => {
    state.page--;
    renderQueue();
  });
  $("next-page").addEventListener("click", () => {
    state.page++;
    renderQueue();
  });
  $("export").addEventListener("click", () => {
    const blob = new Blob(
      [
        json({
          schema: "epub-repair-review-feedback-v1",
          bundle_id: m.bundle_id,
          candidate: m.candidate,
          entries: state.feedback,
        }),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      a = link("", url);
    a.download = "epub-review-feedback.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  switchView("fixes");
  const [kind, id] = location.hash.slice(1).split("/");
  if (kind === "book" && m.books.some((b) => b.sha256 === id))
    await showBook(id);
  else if (m.fixes.length)
    showFix(
      kind === "fix" && m.fixes.some((f) => f.id === id) ? id : m.fixes[0].id,
    );
  else {
    switchView("books");
    $("detail").replaceChildren(
      el("p", "No repair topics enrolled. Browse the saved benchmark records."),
    );
  }
}
start().catch((e) => {
  $("error").hidden = false;
  $("error").textContent =
    `Review could not load: ${e.message}. Open the private launch URL printed by the local server.`;
});
