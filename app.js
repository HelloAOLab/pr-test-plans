import {
  checkBuild,
  checkPlan,
  comparisonUrls,
  pullRequestApiUrl,
  readComparison,
  readPullRequest,
  sameCommit,
} from "./lib/commit-check.js";
import {
  STATUSES,
  STATUS_ORDER,
  describeChanges,
  isExamplePlan,
  normalizePlan,
  parsePlanRef,
  planPath,
  revisionsPath,
  shortSha,
  storageKey,
  toResultsMarkdown,
  validatePlan,
  // Browsers save each file separately, so right after a deploy a new app.js could
  // be paired with an older plan-format.js. Raise this number whenever app.js
  // needs something the older file doesn't provide.
} from "./lib/plan-format.js?v=2";

const app = document.getElementById("app");

// Plan text is plain text plus `code`, **bold** and bare https links; never raw HTML.
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function fmt(s) {
  return String(s)
    .split(/(`[^`]+`)/)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
      return esc(part)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(
          /https:\/\/[^\s<>"]*[^\s<>".,;:!?)]/g,
          (url) => `<a href="${url}" target="_blank" rel="noopener">${url}</a>`
        );
    })
    .join("");
}
function el(tag, attrs, html) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) node.setAttribute(k, v);
  if (html !== undefined) node.innerHTML = html;
  return node;
}
function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
// Project-specific directions, by pull request repo. Other projects get
// general wording.
const PROJECT_HELP = {
  "HelloAOLab/seed-bible": {
    newPlanSteps: (prLink) => [
      `Make sure the code is ready to test. Another change would make the new plan out of date too.`,
      `Open the ${prLink} and choose <strong>Convert to draft</strong>.`,
      `Choose <strong>Ready for review</strong>. That starts a new test plan and code review.`,
      `Wait for the test plan comment on the pull request to update, then open the link in it.`,
    ],
    findBuild:
      "In the Seed Bible you're testing, open <strong>Settings</strong>, scroll to the bottom and select the version number. That copies it, so you can paste it here.",
  },
};

const devMode = new URLSearchParams(location.search).get("dev") === "true";

// Keeps ?dev=true on the way back home so the examples stay listed.
function homeUrl() {
  return devMode ? `${location.pathname}?dev=true` : location.pathname;
}
// Links within the site; planUrl() below is the clean one pasted into PRs.
function planHref(id) {
  return `?plan=${id}${devMode ? "&dev=true" : ""}`;
}
function planUrl(id) {
  return `${location.origin}${location.pathname}?plan=${id}`;
}

function renderSetupSteps(steps) {
  const ol = el("ol", { class: "setup" });
  for (const step of steps) {
    const li = el("li");
    li.appendChild(el("p", { class: "setup-title" }, fmt(step.title)));
    if (step.body) li.appendChild(el("p", null, fmt(step.body)));
    if (step.code) {
      const pre = el("pre");
      const code = el("code");
      code.textContent = step.code;
      pre.appendChild(code);
      li.appendChild(pre);
    }
    ol.appendChild(li);
  }
  return ol;
}

function showProblem(title, message, details) {
  document.title = `${title} · HelloAO Test Plans`;
  app.replaceChildren();
  const box = el("div", { class: "problem" });
  box.appendChild(el("p", { class: "eyebrow" }, `<a href="${esc(homeUrl())}">HelloAO Test Plans</a>`));
  box.appendChild(el("h1", null, esc(title)));
  box.appendChild(el("p", { class: "intro" }, message));
  if (details?.length) {
    const ul = el("ul");
    for (const d of details) ul.appendChild(el("li", null, esc(d)));
    box.appendChild(ul);
  }
  app.appendChild(box);
}

// ─── Home page: list of every published plan ────────────────────────────────

async function showHome() {
  app.replaceChildren();
  const header = el("header");
  header.appendChild(el("p", { class: "eyebrow" }, "HelloAO"));
  header.appendChild(el("h1", null, "Test Plans"));
  header.appendChild(
    el(
      "p",
      { class: "summary" },
      "Step-by-step manual test plans for HelloAO pull requests. Open one, work through the checklist, and copy your results back to the pull request."
    )
  );
  app.appendChild(header);

  const sec = el("section");
  sec.appendChild(el("h2", null, "Recent plans"));
  const field = el("div", { class: "field" });
  field.appendChild(el("label", { for: "plan-filter" }, "Find a plan"));
  const filter = el("input", {
    type: "search",
    id: "plan-filter",
    placeholder: "Project, pull request number or title",
    autocomplete: "off",
  });
  field.appendChild(filter);
  sec.appendChild(field);
  const list = el("ul", { class: "plan-list" });
  sec.appendChild(list);
  const empty = el("p", { class: "intro" });
  sec.appendChild(empty);
  app.appendChild(sec);

  let plans = [];
  try {
    const res = await fetch("plans/index.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(String(res.status));
    plans = (await res.json()).plans ?? [];
    if (!devMode) plans = plans.filter((p) => !isExamplePlan(p.id));
  } catch {
    empty.textContent = "The list of plans couldn't be loaded. A direct link to a plan still works.";
    filter.disabled = true;
    return;
  }

  const render = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = plans.filter((p) =>
      [p.project, p.title, p.latest, p.pr ? `#${p.pr.number} ${p.pr.number}` : ""]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
    list.replaceChildren(
      ...shown.map((p) => {
        const li = el("li");
        const a = el("a", { href: planHref(p.latest) });
        a.appendChild(el("span", { class: "plan-title" }, esc(p.title)));
        const bits = [p.project];
        if (p.pr) bits.push(`PR ${p.pr.number}`);
        bits.push(when(p.generatedAt));
        if (p.revisionCount > 1) bits.push(`${p.revisionCount} revisions`);
        a.appendChild(el("span", { class: "plan-meta" }, esc(bits.join(" · "))));
        li.appendChild(a);
        return li;
      })
    );
    empty.textContent = shown.length
      ? ""
      : plans.length
        ? "No plans match that search."
        : "No plans have been published yet.";
  };
  filter.addEventListener("input", render);
  render();
}

// ─── Plan page ───────────────────────────────────────────────────────────────

// Every revision of the plan's subject, newest first, or null if the list
// isn't available (e.g. local preview before `npm run index`).
async function loadRevisions(ref) {
  try {
    // no-cache: revalidate so a just-published revision shows up right away.
    const res = await fetch(revisionsPath(ref), { cache: "no-cache" });
    if (!res.ok) return null;
    const list = (await res.json()).revisions;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function showNotFound(name) {
  showProblem(
    "Plan not found",
    `There's no plan called <code>${esc(name)}</code> yet. New plans take a minute or two to publish, so if you were just sent this link, reload the page shortly.`
  );
}

async function showPlan(refText) {
  const ref = parsePlanRef(refText);
  if (!ref) {
    showProblem(
      "That link doesn't point to a plan",
      `Plan links look like <code>?plan=seed-bible/1234</code>. Check the link you were given, or <a href="${esc(homeUrl())}">browse all plans</a>.`
    );
    return;
  }

  const revisions = await loadRevisions(ref);
  let id = ref.id;
  if (!id) {
    // A link without a revision opens the newest one. Pin the address to that
    // revision so a reload never swaps the plan out from under a tester.
    if (!revisions?.length) {
      showNotFound(ref.subjectId);
      return;
    }
    id = revisions[0].id;
    history.replaceState(null, "", planHref(id));
  }

  let raw;
  try {
    const res = await fetch(planPath(parsePlanRef(id)), { cache: "no-cache" });
    if (res.status === 404) {
      showNotFound(id);
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    raw = await res.json();
  } catch (err) {
    showProblem(
      "The plan couldn't be loaded",
      "Check your connection and reload the page.",
      [String(err.message ?? err)]
    );
    return;
  }

  const errors = validatePlan(raw);
  if (errors.length) {
    showProblem(
      "This plan has problems",
      "The plan file is missing information the page needs. Let whoever shared the link know, and include the list below.",
      errors
    );
    return;
  }
  renderPlan(id, normalizePlan(raw), revisions ?? []);
}

function renderPlan(id, plan, revisions) {
  document.title = plan.pr
    ? `PR ${plan.pr.number} Test Plan · ${plan.project}`
    : `${plan.title} · ${plan.project}`;

  const STORE_KEY = storageKey(id);
  let storageOk = true;
  const blank = () => ({ env: "", build: "", stillApplies: null, results: {} });
  const load = () => {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
      if (!s || typeof s !== "object") return blank();
      return {
        env: typeof s.env === "string" ? s.env : "",
        build: typeof s.build === "string" ? s.build : "",
        stillApplies:
          typeof s.stillApplies?.commit === "string" && typeof s.stillApplies.reason === "string"
            ? s.stillApplies
            : null,
        results: s.results && typeof s.results === "object" ? s.results : {},
      };
    } catch {
      storageOk = false;
      return blank();
    }
  };
  const state = load();

  const storageNotice = el("p", { class: "notice" });
  storageNotice.textContent =
    "This browser isn't letting the page save your progress, so your results will be lost if you reload. Copy your results before you leave the page.";
  const renderStorageNotice = () => {
    storageNotice.hidden = storageOk;
  };
  const save = () => {
    try {
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify({ ...state, savedAt: new Date().toISOString() })
      );
      storageOk = true;
    } catch {
      storageOk = false;
    }
    renderStorageNotice();
  };
  const result = (tid) => state.results[tid] ?? { status: "", notes: "" };
  const setResult = (tid, patch) => {
    const next = { ...result(tid), ...patch };
    if (!next.status && !next.notes) delete state.results[tid];
    else state.results[tid] = next;
    save();
  };
  // Plans that don't name a commit have nothing to compare, so no checks.
  const checksCommits = Boolean(plan.pr?.commit);
  let head = null;
  let lastCheckFailed = false;
  let comparison = null; // { sha, changes }: what changed between the plan's commit and sha
  let waitingForGitHub = false; // from asking for the newest commit until the answer or an error
  const planCheck = (unconfirmed = lastCheckFailed) =>
    checkPlan({
      id,
      commit: plan.pr?.commit,
      head,
      changes: comparison && comparison.sha === head?.sha ? comparison.changes : null,
      accepted: state.stillApplies,
      lastCheckFailed: unconfirmed,
      revisions,
    });
  const buildCheck = () => checkBuild(plan.pr?.commit, state.build, planCheck());
  const markdown = (unconfirmed) =>
    toResultsMarkdown(plan, state, {
      planUrl: planUrl(id),
      date: today(),
      checks: checksCommits ? { plan: planCheck(unconfirmed), build: buildCheck() } : undefined,
    });

  // Header
  app.replaceChildren(storageNotice);
  renderStorageNotice();
  const header = el("header");
  header.appendChild(
    el(
      "p",
      { class: "eyebrow" },
      `<a href="${esc(homeUrl())}">HelloAO Test Plans</a> · ${esc(plan.project)}`
    )
  );
  header.appendChild(el("h1", null, fmt(plan.title)));
  const bits = [];
  if (plan.pr) {
    bits.push(
      `<a href="${esc(plan.pr.url)}" target="_blank" rel="noopener">Pull request ${esc(plan.pr.number)}</a>`
    );
  }
  for (const l of plan.links ?? []) {
    bits.push(`<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`);
  }
  if (plan.pr?.branch) bits.push(`Branch <code>${esc(plan.pr.branch)}</code>`);
  if (plan.pr?.commit) bits.push(`Commit <code>${esc(shortSha(plan.pr.commit))}</code>`);
  bits.push(`Written ${esc(when(plan.generatedAt))}`);
  header.appendChild(el("p", { class: "meta" }, bits.map((b) => `<span>${b}</span>`).join("")));

  // The tester's reply sits inside the notice it answers, but outside the part
  // that's rewritten and read out by screen readers when the status changes.
  const planNotice = el("div", { id: "plan-check" }, '<div class="notice-text" role="status"></div>');
  const acceptBox = renderAcceptBox();
  planNotice.appendChild(acceptBox);
  header.appendChild(planNotice);
  const historyEl = el("details", { class: "history" });
  header.appendChild(historyEl);
  function renderHistory() {
    historyEl.hidden = revisions.length < 2;
    const ul = el("ul");
    revisions.forEach((r, i) => {
      const label = `${esc(when(r.generatedAt))}${r.commit ? ` · commit <code>${esc(shortSha(r.commit))}</code>` : ""}${i === 0 ? " · newest" : ""}`;
      ul.appendChild(
        el("li", null, r.id === id ? `${label} <strong>(this plan)</strong>` : `<a href="${esc(planHref(r.id))}">${label}</a>`)
      );
    });
    historyEl.replaceChildren(
      el("summary", null, `All ${revisions.length} plans for this pull request`),
      ul
    );
  }
  renderHistory();
  header.appendChild(el("p", { class: "summary" }, fmt(plan.summary)));
  header.appendChild(
    el(
      "p",
      { class: "intro" },
      "Work through the tests in order and mark each one. To undo a result, click it again. Your results save in this browser as you go, so you can close the page and come back. When you're done, choose <strong>Copy results</strong> and paste them into a comment on the pull request."
    )
  );
  app.appendChild(header);

  // Setup
  const buildNotice = el("p", { class: "notice", role: "status" });
  const setupSec = el("section", { id: "setup" });
  setupSec.appendChild(el("h2", null, "Before you start"));
  if (plan.preview) {
    const p = el("p");
    p.appendChild(
      el(
        "a",
        { class: "link-button", href: plan.preview.url, target: "_blank", rel: "noopener" },
        `${esc(plan.preview.label ?? "Open the preview")} ↗`
      )
    );
    setupSec.appendChild(p);
  }
  if (plan.setup?.length) setupSec.appendChild(renderSetupSteps(plan.setup));
  setupSec.appendChild(renderTestedOnBox());
  app.appendChild(setupSec);

  // For small changes that don't affect the tests, so a typo fix doesn't need a
  // whole new plan. The reason is required because reviewers see it.
  // `reviewing` is the commit the tester was shown. If someone pushes while
  // they're reading or typing, they must look again before vouching for it.
  let reviewing = null;
  function renderAcceptBox() {
    const box = el("form", { class: "notice-reply", id: "accept-check" });
    box.appendChild(el("h3", null, "Or is it only a small change?"));
    box.appendChild(
      el(
        "p",
        { class: "intro" },
        "If you've looked at what changed and none of it affects these tests, you can keep using this plan. Your reason goes in the results you copy."
      )
    );
    const field = el("div", { class: "field" });
    field.appendChild(el("label", { for: "accept-reason" }, "Why does this plan still apply?"));
    const input = el("input", {
      type: "text",
      id: "accept-reason",
      placeholder: "e.g. It only fixed a typo in a label",
      autocomplete: "off",
      required: "",
    });
    field.appendChild(input);
    box.appendChild(field);
    box.appendChild(el("p", { id: "accept-changed", role: "alert" }));
    box.appendChild(el("div", null, '<button type="submit">This plan still applies</button>'));
    box.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!input.value.trim()) {
        input.value = "";
        input.reportValidity();
        return;
      }
      if (reviewing !== head.sha) {
        renderChecks();
        document.getElementById("see-changes")?.focus();
        return;
      }
      state.stillApplies = { commit: reviewing, reason: input.value.trim() };
      input.value = "";
      save();
      renderChecks();
      document.getElementById("accept-undo")?.focus();
    });
    return box;
  }
  function renderAcceptBoxState(canAccept) {
    acceptBox.hidden = !canAccept;
    if (!canAccept) return;
    reviewing ??= head.sha;
    const message = document.getElementById("accept-changed");
    const text =
      reviewing === head.sha
        ? ""
        : `The code changed again while this page was open, and it's now at ${code(head.sha)}. Select See what changed above and look again before you confirm.`;
    if (message.innerHTML !== text) message.innerHTML = text;
    message.hidden = !text;
  }
  const onSeeChanges = (event) => {
    if (event.target.id !== "see-changes" || !planCheck().canAccept) return;
    reviewing = head.sha;
    renderChecks();
  };
  planNotice.addEventListener("click", onSeeChanges);
  planNotice.addEventListener("auxclick", onSeeChanges); // middle-click: open in a new tab
  planNotice.addEventListener("click", (event) => {
    if (event.target.id !== "accept-undo") return;
    document.getElementById("accept-reason").value = state.stillApplies?.reason ?? "";
    state.stillApplies = null;
    save();
    renderChecks();
    document.getElementById("accept-reason").focus();
  });

  function renderTestedOnBox() {
    const box = el("div", { class: "check-box", id: "build-check" });
    box.appendChild(el("h3", null, "What are you testing on?"));
    if (checksCommits) {
      box.appendChild(
        el(
          "p",
          { class: "intro" },
          `This plan is for commit <code>${esc(shortSha(plan.pr.commit))}</code>. ${
            PROJECT_HELP[plan.pr.repo]?.findBuild ??
            "Paste the commit of the build you're testing, or its preview link if the link includes the commit."
          }`
        )
      );
      const field = el("div", { class: "field" });
      field.appendChild(el("label", { for: "tester-build" }, "Which build are you testing?"));
      const input = el("input", {
        type: "text",
        id: "tester-build",
        placeholder: "Paste the version or commit here",
        autocomplete: "off",
        spellcheck: "false",
      });
      input.value = state.build;
      input.addEventListener("input", () => {
        state.build = input.value;
        save();
        renderChecks();
      });
      field.appendChild(input);
      box.appendChild(field);
      box.appendChild(buildNotice);
    }

    const field = el("div", { class: "field", id: "device-check" });
    field.appendChild(
      el(
        "label",
        { for: "tester-env" },
        'Device and browser <span class="hint">(where you\'re running the tests)</span>'
      )
    );
    const input = el("input", {
      type: "text",
      id: "tester-env",
      placeholder: "e.g. Chrome on Windows, Safari on iPhone",
      autocomplete: "off",
    });
    input.value = state.env;
    input.addEventListener("input", () => {
      state.env = input.value;
      save();
      refreshPreview();
    });
    field.appendChild(input);
    box.appendChild(field);
    return box;
  }

  // Tests
  plan.sections.forEach((s, i) => {
    const sec = el("section", { id: `section-${i + 1}` });
    sec.appendChild(el("h2", null, fmt(s.title)));
    if (s.intro) sec.appendChild(el("p", { class: "intro" }, fmt(s.intro)));
    if (s.setup?.length) {
      const box = el("div", { class: "section-setup" });
      box.appendChild(el("p", { class: "label" }, "Before these tests"));
      box.appendChild(renderSetupSteps(s.setup));
      sec.appendChild(box);
    }
    for (const t of s.tests) sec.appendChild(renderTest(t));
    app.appendChild(sec);
  });

  function renderTest(t) {
    const r = result(t.id);
    const art = el("article", { class: "test", id: t.id });
    const head = el("div", { class: "test-head" });
    head.appendChild(el("span", { class: "test-id" }, esc(t.id)));
    head.appendChild(el("h3", null, fmt(t.title)));
    head.appendChild(el("span", { class: "pill", "data-pill": t.id }));
    art.appendChild(head);
    if (t.why) art.appendChild(el("p", { class: "why" }, fmt(t.why)));
    if (t.before) art.appendChild(el("p", { class: "before" }, `<strong>First:</strong> ${fmt(t.before)}`));

    for (const g of t.groups) {
      const steps = el("div");
      if (g.firstStep === 1) steps.appendChild(el("p", { class: "label" }, "Steps"));
      const ol = el("ol", { start: g.firstStep });
      for (const s of g.steps) ol.appendChild(el("li", null, fmt(s)));
      steps.appendChild(ol);
      art.appendChild(steps);

      // Version 1 plans keep the flat layout: their results aren't tied to steps.
      const exp = el("div", plan.version >= 2 ? { class: "group-expected" } : null);
      exp.appendChild(el("p", { class: "label" }, "You should see"));
      const ul = el("ul");
      for (const s of g.expected) ul.appendChild(el("li", null, fmt(s)));
      exp.appendChild(ul);
      art.appendChild(exp);
    }

    const fs = el("fieldset", { class: "status" });
    fs.appendChild(
      el("legend", { class: "sr" }, `Result for ${esc(t.id)}. Select the chosen result again to clear it.`)
    );
    for (const key of STATUS_ORDER) {
      const label = el("label");
      const input = el("input", { type: "radio", name: `${t.id}-status`, id: `${t.id}-${key}`, value: key });
      input.checked = r.status === key;
      input.addEventListener("change", () => {
        if (!input.checked) return;
        setResult(t.id, { status: key });
        refresh();
      });
      // Radios can't normally be unselected. A click (or Space) on the
      // already-chosen result fires no change event, and the saved status
      // still matches, so treat it as "clear this result".
      input.addEventListener("click", () => {
        if (result(t.id).status !== key) return;
        input.checked = false;
        setResult(t.id, { status: "" });
        refresh();
        toast(`Cleared the result for ${t.id}. Your notes were kept.`);
      });
      label.appendChild(input);
      label.appendChild(el("span", null, STATUSES[key].label));
      fs.appendChild(label);
    }
    art.appendChild(fs);

    const notes = el("div", { class: "field" });
    notes.appendChild(el("label", { for: `${t.id}-notes` }, 'Notes <span class="hint">(optional)</span>'));
    const ta = el("textarea", {
      id: `${t.id}-notes`,
      rows: "2",
      placeholder: "What did you see? Anything odd, slow or confusing?",
    });
    ta.value = r.notes ?? "";
    ta.addEventListener("input", () => {
      setResult(t.id, { notes: ta.value });
      refreshPreview();
    });
    notes.appendChild(ta);
    art.appendChild(notes);
    return art;
  }

  // Not covered
  if (plan.notCovered?.length) {
    const sec = el("section", { id: "not-covered" });
    sec.appendChild(el("h2", null, "Not covered by this plan"));
    sec.appendChild(
      el(
        "p",
        { class: "intro" },
        "These parts of the change can't be checked by using the app, or are already covered by automated tests."
      )
    );
    const ul = el("ul", { class: "plain" });
    for (const s of plan.notCovered) ul.appendChild(el("li", null, fmt(s)));
    sec.appendChild(ul);
    app.appendChild(sec);
  }

  // Finish
  const finish = el("section", { id: "finish" });
  finish.appendChild(el("h2", null, "Share your results"));
  finish.appendChild(
    el(
      "p",
      { class: "intro" },
      "Copy your results and paste them into a comment on the pull request. Tests you didn't get to are listed as not tested."
    )
  );
  const finishNotice = el("div", { id: "finish-check", tabindex: "-1" });
  finish.appendChild(finishNotice);
  const actions = el("div", { class: "finish-actions" });
  const copy2 = el("button", { type: "button", class: "primary", id: "copy-btn-2" }, "Copy results");
  const clearBtn = el("button", { type: "button", class: "danger", id: "clear-btn" }, "Clear my results");
  actions.append(copy2, clearBtn);
  finish.appendChild(actions);
  const previewDetails = el("details", { class: "preview" });
  previewDetails.appendChild(el("summary", null, "Show the text that gets copied"));
  const previewArea = el("textarea", { id: "results-preview", readonly: "", rows: "12" });
  previewDetails.appendChild(previewArea);
  finish.appendChild(previewDetails);
  app.appendChild(finish);

  // Behaviour
  const toastEl = document.getElementById("toast");
  let toastTimer;
  const toast = (msg) => {
    toastEl.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.textContent = ""), 6000);
  };

  function setNotice(node, kind, html) {
    node.className = `notice ${kind}`;
    const text = node.querySelector(":scope > .notice-text") ?? node;
    // Unchanged text is left alone so screen readers don't repeat it.
    if (text.dataset.shown === html) return;
    text.dataset.shown = html;
    text.innerHTML = html;
  }

  const code = (sha) => `<code>${esc(shortSha(sha))}</code>`;
  const planLink = (revision, text) => `<a href="${esc(planHref(revision.id))}">${text}</a>`;

  function renderPlanNotice(check) {
    planNotice.hidden = false;
    const newer = check.newerRevision;
    const newerPlan = newer
      ? `<strong>There's a newer plan.</strong> This one was written for an earlier version of the change. A new plan was written ${esc(when(newer.generatedAt))}${newer.commit ? ` for commit ${code(newer.commit)}` : ""}. Your results on this page are kept. ${planLink(newer, "Open the newest plan")}`
      : "";
    if (!checksCommits) {
      planNotice.hidden = !newer;
      if (newer) setNotice(planNotice, "", newerPlan);
      return;
    }
    const prLink = `<a href="${esc(plan.pr.url)}" target="_blank" rel="noopener">pull request</a>`;

    if (check.status === "current") {
      setNotice(planNotice, "good", `This plan is up to date. It matches the newest commit on the pull request, ${code(check.head.sha)}.`);
      return;
    }
    if (check.status === "unknown") {
      if (waitingForGitHub) setNotice(planNotice, "plain", "Checking whether this plan is up to date…");
      else {
        setNotice(
          planNotice,
          "",
          newer
            ? `<p>${newerPlan}</p><p>The page couldn't ask GitHub whether the pull request has changed again since then.</p>`
            : `<p><strong>Couldn't check whether this plan is up to date.</strong> GitHub didn't answer, or it has been asked too many times in the last hour. Before you test, open the ${prLink} and make sure its newest commit is ${code(plan.pr.commit)}.</p>`
        );
      }
      return;
    }

    const parts = [];
    const urls = comparisonUrls(plan.pr, check.head.sha);
    const seeChanges = urls
      ? `<a id="see-changes" href="${esc(urls.page)}" target="_blank" rel="noopener">See what changed</a>`
      : "";
    const at = check.unconfirmed
      ? `was at ${code(check.head.sha)} when last checked`
      : `${check.head.open ? "is now" : "ended"} at ${code(check.head.sha)}`;
    const versions = `This plan was written for commit ${code(plan.pr.commit)}, but the pull request ${at}.`;
    const unconfirmed = check.unconfirmed
      ? `<p><strong>Couldn't check for newer commits just now.</strong> GitHub didn't answer, or it has been asked too many times in the last hour. Make sure the ${prLink} is still at ${code(check.head.sha)}.</p>`
      : "";
    if (check.status === "accepted") {
      setNotice(
        planNotice,
        "",
        `<p><strong>You said this plan still applies.</strong> ${versions} Since then, ${describeChanges(check.changes)}. ${seeChanges}</p><p>Your reason: ${esc(check.reason)}</p>${unconfirmed}<p><button type="button" id="accept-undo">I changed my mind</button></p>`
      );
      return;
    }
    if (!check.head.open) {
      parts.push(
        `<p><strong>This pull request is closed, and this isn't a plan for its final code.</strong> ${versions}</p>`
      );
      if (check.headRevision) parts.push(`<p>${planLink(check.headRevision, "Open the plan for the final code")}</p>`);
      else if (newer) {
        parts.push(
          `<p>${planLink(newer, "Open the newest plan")}${newer.commit ? `, written for ${code(newer.commit)}` : ""}. It isn't for the final code either, but it's closer.</p>`
        );
      }
      setNotice(planNotice, "", parts.join(""));
      return;
    }
    parts.push(
      `<p class="notice-title">${check.changes ? "The code has changed since this plan was written" : "Stop: this plan is out of date"}</p>`,
      `<p>${versions}${check.changes ? ` Since then, ${describeChanges(check.changes)}.` : ""} ${seeChanges}</p>`
    );
    if (check.headRevision) {
      parts.push(
        `<p><strong>${planLink(check.headRevision, "Open the plan for the newest code")}</strong>. Your results on this page are kept.</p>`
      );
    } else if (newer) {
      // The newest plan runs its own check, and says what to do if it's old too.
      parts.push(
        `<p><strong>${planLink(newer, "Open the newest plan")}</strong>${newer.commit ? `, written for ${code(newer.commit)}` : ""}. The code has changed since that one too, but it's closer. Your results on this page are kept.</p>`
      );
    } else {
      const steps = PROJECT_HELP[plan.pr.repo]?.newPlanSteps(prLink);
      parts.push(
        `<p>There's no plan for the newest code yet. ${steps ? `${check.canAccept ? "If the changes affect these tests, get a new one" : "To get one"}:` : `Ask the author of the ${prLink} for a new one before you test.`}</p>`
      );
      if (steps) {
        parts.push(
          `<ol>${steps.map((s) => `<li>${s}</li>`).join("")}</ol>`,
          `<p>If someone has already done this, the new plan may still be on its way.</p>`
        );
      }
    }
    setNotice(planNotice, "serious", parts.join(""));
  }

  function renderBuildNotice(check, planStatus) {
    if (check.status === "empty") {
      setNotice(buildNotice, "plain", "");
    } else if (check.status === "unreadable") {
      setNotice(
        buildNotice,
        "",
        "There's no commit in that text. A commit is 7 to 40 characters, using only the numbers 0–9 and the letters a–f."
      );
    } else if (check.status === "match") {
      setNotice(
        buildNotice,
        "good",
        check.newest && lastCheckFailed
          ? "Right build, as far as the page can tell. It was the newest commit when last checked, and this plan still applies to it."
          : check.newest
            ? "Right build. It's the pull request's newest commit, and this plan still applies to it."
            : "Right build. It matches this plan."
      );
    } else if (check.newest) {
      setNotice(
        buildNotice,
        "serious",
        `<strong>This plan is for an older build than yours.</strong> You're testing ${lastCheckFailed ? `${code(check.commit)}, which was the newest commit when last checked` : `the newest commit, ${code(check.commit)}`}, but this plan is for ${code(plan.pr.commit)}. <a href="#plan-check">See what to do</a>`
      );
    } else {
      const own = revisions.find((r) => sameCommit(r.commit, check.commit));
      const next = [];
      if (own) next.push(planLink(own, "Open the plan for the build you're testing"));
      // Don't send anyone to the old build when the plan itself is out of date.
      if (plan.preview && planStatus !== "outdated") {
        next.push(
          `<a href="${esc(plan.preview.url)}" target="_blank" rel="noopener">Open the build this plan is for</a>`
        );
      }
      setNotice(
        buildNotice,
        "serious",
        `<strong>Wrong build for this plan.</strong> You're testing ${code(check.commit)}, but this plan is for ${code(plan.pr.commit)}, so your results may not be right. ${next.join(" · ")}`
      );
    }
  }

  // The button in the bar is always in reach, so it mustn't skip the list of
  // things to check: it only copies once that list is empty.
  const barCopyBtn = document.getElementById("copy-btn");
  function reviewOrCopy() {
    if (!thingsToCheck().length && !firstAnswerPending()) {
      copyResults();
      return;
    }
    finish.scrollIntoView({ block: "start" });
    finishNotice.focus({ preventScroll: true });
  }

  // Nothing is known about the plan yet, so the page can't call it ready.
  const firstAnswerPending = () => checksCommits && waitingForGitHub && planCheck().status === "unknown";

  // What's missing from the results or might make them unreliable, as HTML.
  function thingsToCheck() {
    const items = [];
    const unmarked = plan.tests.filter((t) => !result(t.id).status);
    if (unmarked.length === plan.tests.length) items.push("<strong>No tests are marked yet.</strong>");
    else if (unmarked.length) {
      const links = unmarked.map((t) => `<a href="#${esc(t.id)}">${esc(t.id)}</a>`).join(", ");
      items.push(
        `<strong>${unmarked.length === 1 ? "1 test isn't marked" : `${unmarked.length} tests aren't marked`}:</strong> ${links}`
      );
    }
    if (!state.env.trim()) {
      items.push(
        '<strong>You haven\'t said what device and browser you used.</strong> <a href="#device-check">Add your device</a>'
      );
    }
    if (!checksCommits) return items;

    const build = buildCheck();
    if (build.status === "empty") {
      items.push('<strong>You haven\'t said which build you tested.</strong> <a href="#build-check">Add your build</a>');
    } else if (build.status === "unreadable") {
      items.push('<strong>The build you entered doesn\'t include a commit.</strong> <a href="#build-check">Fix your build</a>');
    } else if (build.status === "mismatch") {
      items.push(
        `<strong>You tested a different build.</strong> You tested ${code(build.commit)}, but this plan is for ${code(plan.pr.commit)}. <a href="#build-check">See details</a>`
      );
    }

    const check = planCheck();
    if (check.status === "outdated") {
      items.push('<strong>This plan is for an older commit.</strong> <a href="#plan-check">See details</a>');
    } else if ((check.status === "unknown" || check.unconfirmed) && !waitingForGitHub) {
      items.push('<strong>The page couldn\'t check for newer commits.</strong> <a href="#plan-check">See details</a>');
    }
    return items;
  }

  function renderFinishNotice() {
    const items = thingsToCheck();
    const checking = firstAnswerPending();
    barCopyBtn.textContent = items.length || checking ? "Review and copy" : "Copy results";
    if (items.length) {
      setNotice(
        finishNotice,
        "",
        `<p><strong>Before you copy</strong></p><ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul><p>You can still copy your results. They'll mention anything left on this list.</p>`
      );
    } else if (checking) {
      setNotice(finishNotice, "plain", "Checking whether this plan is up to date…");
    } else {
      setNotice(
        finishNotice,
        "good",
        `<p>Ready to copy. Every test is marked${checksCommits ? " and your build is confirmed" : ""}.</p>`
      );
    }
  }

  function renderChecks() {
    const forPlan = planCheck();
    renderPlanNotice(forPlan);
    renderAcceptBoxState(Boolean(forPlan.canAccept));
    const alerts = [];
    if (checksCommits) {
      const forBuild = buildCheck();
      renderBuildNotice(forBuild, forPlan.status);
      if (forPlan.status === "outdated" && forPlan.head.open) {
        alerts.push(
          `${forPlan.changes ? "The code has changed since this plan was written." : "This plan is out of date."} <a href="#plan-check">What to do</a>`
        );
      }
      if (forBuild.status === "mismatch") {
        alerts.push('You\'re testing a different build. <a href="#build-check">See details</a>');
      }
    }
    const bar = document.getElementById("bar-alert");
    bar.hidden = !alerts.length;
    bar.innerHTML = alerts.map((a) => `⚠️ ${a}`).join("<br>");
    refreshPreview();
  }

  // Throws if GitHub is unreachable, too slow, or refuses.
  async function askGitHub(url, read) {
    const res = await fetch(url, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-cache",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return read(await res.json());
  }
  // Worth asking again soon: a dropped connection or GitHub having trouble. Not
  // a refusal, which would only use up more of the hourly limit.
  const isBriefProblem = (err) => !err.status || err.status >= 500;

  // GitHub allows 60 of these an hour per internet connection, and testers
  // switch tabs constantly, so callers say how old an answer they can accept.
  const apiUrl = pullRequestApiUrl(plan.pr);
  let lastCheck = 0;
  let running = null;
  let retrySoon = false;
  function checkForNewCommits(maxAgeMs) {
    if (!apiUrl) return Promise.resolve();
    if (running) return running;
    if (Date.now() - lastCheck < (retrySoon ? Math.min(maxAgeMs, 15 * 1000) : maxAgeMs)) return Promise.resolve();
    lastCheck = Date.now();
    waitingForGitHub = true;
    running = (async () => {
      // Doesn't depend on GitHub's answer, so don't make copying wait for both.
      const revisionsLoaded = Promise.race([loadRevisions(parsePlanRef(id)), wait(4000)]);
      let latest = null;
      let brief = false;
      try {
        latest = await askGitHub(apiUrl, readPullRequest);
      } catch (err) {
        // Offline, blocked or too slow: reported as "couldn't check".
        brief = isBriefProblem(err);
      }
      if (latest) head = latest;
      lastCheckFailed = !latest;
      waitingForGitHub = false;
      // What changed between two commits never changes, so ask once per commit.
      if (head && checkPlan({ id, commit: plan.pr.commit, head }).status !== "current" && comparison?.sha !== head.sha) {
        try {
          comparison = { sha: head.sha, changes: await askGitHub(comparisonUrls(plan.pr, head.sha).api, readComparison) };
        } catch (err) {
          brief ||= isBriefProblem(err);
          // Not known what changed: keeps the strongest warning, and asks again next time.
        }
      }
      retrySoon = brief;
      const newRevisions = await revisionsLoaded;
      if (newRevisions?.length) {
        revisions = newRevisions;
        renderHistory();
      }
      running = null;
      renderChecks();
    })();
    return running;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForNewCommits(5 * 60 * 1000);
  });
  window.addEventListener("online", () => {
    if (retrySoon) checkForNewCommits(0);
  });

  async function copyResults() {
    const check = checkForNewCommits(60 * 1000);
    if (running) toast("Checking for newer commits, then copying…");
    let copiedUnchecked = false;
    const text = Promise.race([check, wait(3000)]).then(() => {
      // Copy what's known rather than keep them waiting. If GitHub hasn't
      // answered yet, only this copy says so: the check carries on.
      copiedUnchecked = waitingForGitHub;
      previewArea.value = markdown(copiedUnchecked || lastCheckFailed);
      return previewArea.value;
    });
    const copied = () => {
      if (copiedUnchecked) {
        toast("Copied, but the check for newer commits hadn't finished. To include its answer, copy again in a few seconds.");
        return;
      }
      const count = thingsToCheck().length;
      toast(
        count
          ? `Copied, but there ${count === 1 ? "is 1 thing" : `are ${count} things`} to check. See "Before you copy" at the bottom of the page.`
          : "Copied. Paste it into a comment on the pull request."
      );
    };
    // Browsers only allow copying right after a click. Handing over a promise
    // keeps that permission while the check above finishes.
    try {
      const blob = text.then((md) => new Blob([md], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      copied();
      return;
    } catch {
      // Not supported here: use the older ways below.
    }
    const md = await text;
    const fallback = () => {
      previewDetails.open = true;
      previewArea.focus();
      previewArea.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      if (ok) copied();
      else toast("Your browser blocked copying. The text is selected below; press Ctrl+C (or Cmd+C on Mac) to copy it.");
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(md)
        .then(copied, fallback);
    } else {
      fallback();
    }
  }

  let armTimer;
  const disarm = () => {
    clearBtn.dataset.armed = "false";
    clearBtn.textContent = "Clear my results";
  };
  clearBtn.addEventListener("click", () => {
    if (clearBtn.dataset.armed !== "true") {
      clearBtn.dataset.armed = "true";
      clearBtn.textContent = "Click again to clear every result";
      clearTimeout(armTimer);
      armTimer = setTimeout(disarm, 4000);
      return;
    }
    clearTimeout(armTimer);
    disarm();
    state.results = {};
    state.build = "";
    save();
    const buildInput = document.getElementById("tester-build");
    if (buildInput) buildInput.value = "";
    renderChecks();
    for (const t of plan.tests) {
      for (const k of STATUS_ORDER) document.getElementById(`${t.id}-${k}`).checked = false;
      document.getElementById(`${t.id}-notes`).value = "";
    }
    refresh();
    toast("Cleared your results. Your device and browser were kept.");
  });

  function nextUntested() {
    const t = plan.tests.find((t) => !result(t.id).status);
    if (!t) return;
    document.getElementById(t.id).scrollIntoView({ block: "start" });
    document.getElementById(`${t.id}-pass`).focus({ preventScroll: true });
  }

  function refreshPreview() {
    previewArea.value = markdown();
    renderFinishNotice();
  }

  function refresh() {
    const c = { pass: 0, fail: 0, blocked: 0, skip: 0 };
    for (const t of plan.tests) {
      const s = result(t.id).status;
      if (s in c) c[s] += 1;
    }
    const done = STATUS_ORDER.reduce((n, k) => n + c[k], 0);
    const total = plan.tests.length;
    document.getElementById("next-btn").hidden = done === total;
    document.getElementById("progress-label").innerHTML = [
      `<strong>${done} of ${total} tested</strong>`,
      ...STATUS_ORDER.filter((k) => c[k]).map((k) => `<span>${c[k]} ${STATUSES[k].word}</span>`),
    ].join("");
    document.getElementById("meter").innerHTML = STATUS_ORDER.map((k) =>
      c[k] ? `<span class="m-${k}" style="width:${(100 * c[k]) / total}%"></span>` : ""
    ).join("");
    for (const t of plan.tests) {
      const pill = document.querySelector(`[data-pill="${t.id}"]`);
      const s = result(t.id).status;
      pill.dataset.status = s || "";
      pill.textContent = STATUSES[s]?.pill ?? "Not tested";
    }
    refreshPreview();
  }

  copy2.addEventListener("click", copyResults);
  barCopyBtn.addEventListener("click", reviewOrCopy);
  document.getElementById("next-btn").addEventListener("click", nextUntested);
  document.getElementById("bar").hidden = false;
  checkForNewCommits(0);
  refresh();
  renderChecks();
}

// The saved choice is applied by the inline script in index.html before first
// paint; this only keeps the dropdown and storage in step with it.
const THEME_KEY = "pr-test-plans:theme";
const themeSelect = document.getElementById("theme-select");
themeSelect.value = document.documentElement.dataset.theme ?? "system";
themeSelect.addEventListener("change", () => {
  const choice = themeSelect.value;
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the choice still applies until the page is closed.
  }
});

const planId = new URLSearchParams(location.search).get("plan");
if (planId === null) showHome();
else showPlan(planId);
