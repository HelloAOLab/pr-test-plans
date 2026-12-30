import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  PLAN_FORMAT_VERSION,
  isExamplePlan,
  locationMismatches,
  normalizePlan,
  parsePlanRef,
  planPath,
  revisionsPath,
  sortRevisions,
  storageKey,
  toChecklistMarkdown,
  toResultsMarkdown,
  validatePlan,
} from "../lib/plan-format.js";

const examplePath = fileURLToPath(new URL("../plans/examples/note-shortcut/example.json", import.meta.url));
const example = () => JSON.parse(readFileSync(examplePath, "utf8"));
const groupedPath = fileURLToPath(new URL("../plans/examples/note-shortcut/example-3.json", import.meta.url));
const groupedExample = () => JSON.parse(readFileSync(groupedPath, "utf8"));
const cli = fileURLToPath(new URL("../tools/plan.mjs", import.meta.url));

const prPlan = (number, commit, generatedAt) => ({
  ...example(),
  title: `Plan for ${commit}`,
  generatedAt,
  pr: {
    repo: "HelloAOLab/seed-bible",
    number,
    url: `https://github.com/HelloAOLab/seed-bible/pull/${number}`,
    commit,
  },
});

test("the example plans are valid, in the old format and the current one", () => {
  assert.equal(example().version, 1);
  assert.deepEqual(validatePlan(example()), []);
  assert.equal(groupedExample().version, PLAN_FORMAT_VERSION);
  assert.deepEqual(validatePlan(groupedExample()), []);
});

test("missing required fields are each reported", () => {
  const errors = validatePlan({ version: 1, sections: [] });
  for (const field of ["project", "title", "summary", "generatedAt", "sections"]) {
    assert.ok(
      errors.some((e) => e.startsWith(field)),
      `expected an error for ${field}, got ${JSON.stringify(errors)}`
    );
  }
});

test("generatedAt needs a date, a time and a time zone", () => {
  for (const ok of ["2026-10-07T18:04:00Z", "2026-10-07T18:04Z", "2026-10-07T18:04:00.123-05:00"]) {
    assert.deepEqual(validatePlan({ ...example(), generatedAt: ok }), [], ok);
  }
  for (const bad of ["2026-10-07", "2026-10-07T18:04:00", "2026-13-45T99:99:00Z", "yesterday"]) {
    assert.ok(
      validatePlan({ ...example(), generatedAt: bad }).some((e) => e.startsWith("generatedAt")),
      bad
    );
  }
});

test("a test without steps or expected results is invalid", () => {
  const plan = example();
  plan.sections[0].tests[0].steps = [];
  plan.sections[0].tests[0].expected = [""];
  const errors = validatePlan(plan);
  assert.ok(errors.includes("sections[0].tests[0].steps: needs at least one step"));
  assert.ok(errors.includes("sections[0].tests[0].expected[0]: must be non-empty text"));
});

test("in version 2, every group needs steps and expected results", () => {
  const plan = groupedExample();
  const [first, second, third] = plan.sections[0].tests;
  first.groups = [{ steps: ["Tap verse 16."] }, { steps: [], expected: ["It opens."] }];
  second.groups = [];
  delete third.groups;
  assert.deepEqual(validatePlan(plan), [
    "sections[0].tests[0].groups[0].expected: needs at least one expected result. If there's nothing to check after these steps, move them to the start of the next group. If they only put things back at the end of a test, say what shows things are back to normal",
    "sections[0].tests[0].groups[1].steps: needs at least one step",
    "sections[0].tests[1].groups: needs at least one group of steps and expected results",
    "sections[0].tests[2].groups: needs at least one group of steps and expected results",
  ]);
});

test("steps, results and groups written in the wrong shape each say what's wrong", () => {
  const errorsFor = (groups) => {
    const plan = groupedExample();
    plan.sections[0].tests[0].groups = groups;
    return validatePlan(plan).map((e) => e.replace("sections[0].tests[0].", ""));
  };
  const steps = ["Click **Save**."];
  const expected = ["The box closes."];
  assert.deepEqual(errorsFor([{ steps, expected: "The box closes." }]), [
    'groups[0].expected: must be a list of text, like ["The note box closes."]',
  ]);
  assert.deepEqual(errorsFor([{ steps: "Click **Save**.", expected }]), [
    'groups[0].steps: must be a list of text, like ["Click **Save**."]',
  ]);
  assert.deepEqual(errorsFor([{ steps: ["Click **Save**.", " "], expected: [{ text: "It closes." }] }]), [
    "groups[0].steps[1]: must be non-empty text",
    "groups[0].expected[0]: must be non-empty text",
  ]);
  assert.deepEqual(errorsFor({ steps, expected }), ['groups: must be a list, like [{ "steps": [ … ], "expected": [ … ] }]']);
  assert.deepEqual(errorsFor([{ steps, expected }, null, "Click **Save**."]), [
    "groups[1]: must be an object with steps and expected",
    "groups[2]: must be an object with steps and expected",
  ]);
});

test("mixing the version 1 and version 2 ways to write a test is an error", () => {
  const plan = groupedExample();
  Object.assign(plan.sections[0].tests[0], { steps: ["Tap verse 16."], expected: ["It opens."] });
  assert.deepEqual(validatePlan(plan), [
    "sections[0].tests[0].steps: belongs inside groups in format version 2",
    "sections[0].tests[0].expected: belongs inside groups in format version 2",
  ]);
  const errors = validatePlan({ ...groupedExample(), version: 1 });
  assert.equal(errors[0], "sections[0].tests[0].groups: needs format version 2");
});

test("steps are numbered through the whole test, across its groups", () => {
  const plan = groupedExample();
  const group = (...steps) => ({ steps, expected: ["ok"] });
  plan.sections[0].tests[0].groups = [group("a", "b"), group("c"), group("d")];
  assert.deepEqual(
    normalizePlan(plan).tests[0].groups.map((g) => g.firstStep),
    [1, 3, 4]
  );
});

test("a version 1 test is kept together as one group", () => {
  const { steps, expected } = example().sections[0].tests[0];
  const [normalized] = normalizePlan(example()).tests;
  assert.deepEqual(normalized.groups, [{ steps, expected, firstStep: 1 }]);
  // An older app.js still saved in a browser reads these.
  assert.deepEqual([normalized.steps, normalized.expected], [steps, expected]);
});

test("sections can have their own setup, checked like the plan's", () => {
  const plan = example();
  assert.ok(plan.sections[0].setup?.length, "the example should show off section setup");
  plan.sections[1].setup = [{ title: "" }, { title: "Open a second browser", code: "" }];
  plan.sections[0].setup = "Sign in first";
  assert.deepEqual(
    validatePlan(plan).filter((e) => e.includes(".setup")),
    [
      "sections[0].setup: must be an array if given",
      "sections[1].setup[0].title: required",
      "sections[1].setup[1].code: must be a non-empty string if given",
    ]
  );
});

test("non-https links are rejected", () => {
  const plan = example();
  plan.links = [{ label: "Bad", url: "javascript:alert(1)" }];
  plan.preview = { url: "http://example.com" };
  const errors = validatePlan(plan);
  assert.ok(errors.some((e) => e.startsWith("links[0].url")));
  assert.ok(errors.some((e) => e.startsWith("preview.url")));
});

test("a plan from a newer format version gets one clear error", () => {
  const errors = validatePlan({ ...example(), version: PLAN_FORMAT_VERSION + 1 });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /only understands up to version/);
});

test("plan links name one revision or a whole pull request, without path tricks", () => {
  const exact = parsePlanRef("seed-bible/1234/abc1234");
  assert.equal(exact.id, "seed-bible/1234/abc1234");
  assert.equal(exact.subjectId, "seed-bible/1234");
  assert.equal(planPath(exact), "plans/seed-bible/1234/abc1234.json");
  assert.equal(revisionsPath(exact), "plans/seed-bible/1234/revisions.json");

  const latest = parsePlanRef("seed-bible/1234");
  assert.equal(latest.revision, null);
  assert.equal(latest.id, null);
  assert.equal(revisionsPath(latest), "plans/seed-bible/1234/revisions.json");

  for (const bad of ["", "seed-bible", "a/b/c/d", "../x", "a/../b", "a/b/..", ".hidden/1", "a/ b", "https://x/y", null]) {
    assert.equal(parsePlanRef(bad), null, String(bad));
  }
});

test("only plans under plans/examples/ count as examples", () => {
  assert.equal(isExamplePlan("examples/note-shortcut"), true);
  assert.equal(isExamplePlan("examples/note-shortcut/example-2"), true);
  assert.equal(isExamplePlan("seed-bible/1234"), false);
  assert.equal(isExamplePlan("seed-bible/examples/abc1234"), false);
  assert.equal(isExamplePlan("examples-old/1"), false);
  assert.equal(isExamplePlan("../examples/x"), false);
});

test("a plan stored somewhere that doesn't match its pull request is flagged", () => {
  const plan = prPlan(1234, "abc1234def", "2026-10-07T18:00:00Z");
  assert.deepEqual(locationMismatches(parsePlanRef("seed-bible/1234/abc1234"), plan), []);
  const wrong = locationMismatches(parsePlanRef("casualos/99/zzz"), plan);
  assert.equal(wrong.length, 3);
  assert.deepEqual(locationMismatches(parsePlanRef("examples/note-shortcut/example"), example()), []);
});

test("revisions sort newest first by time, across time zones", () => {
  const sorted = sortRevisions([
    { revision: "a", generatedAt: "2026-10-07T10:00:00Z" },
    { revision: "b", generatedAt: "2026-10-07T09:00:00-05:00" }, // 14:00 UTC
    { revision: "c", generatedAt: "2026-10-06T23:00:00Z" },
  ]);
  assert.deepEqual(
    sorted.map((r) => r.revision),
    ["b", "a", "c"]
  );
});

test("each revision keeps its own saved results", () => {
  assert.notEqual(storageKey("seed-bible/1234/aaaaaaa"), storageKey("seed-bible/1234/bbbbbbb"));
});

test("tests are numbered T1..Tn across sections in reading order", () => {
  const plan = normalizePlan(example());
  assert.deepEqual(
    plan.tests.map((t) => [t.id, t.title]),
    [
      ["T1", "Cmd+Enter or Ctrl+Enter saves the note"],
      ["T2", "Enter on its own still adds a new line"],
      ["T3", "The Save button still works"],
    ]
  );
});

test("copied results summarise, flag failures and keep multi-line notes", () => {
  const plan = normalizePlan(prPlan(1789, "0123456789abcdef", "2026-10-07T18:00:00Z"));
  const md = toResultsMarkdown(
    plan,
    {
      env: " Firefox on Linux ",
      results: {
        T1: { status: "pass", notes: "" },
        T2: { status: "fail", notes: "Box closed instead.\n\nOn Firefox." },
      },
    },
    { planUrl: "https://helloaolab.github.io/pr-test-plans/?plan=seed-bible/1789/0123456", date: "2026-10-07" }
  );
  assert.match(md, /^### 🧪 Manual test results: Plan for 0123456789abcdef/);
  assert.match(
    md,
    /\[Test plan\]\(https:\/\/helloaolab\.github\.io\/pr-test-plans\/\?plan=seed-bible\/1789\/0123456\) · HelloAOLab\/seed-bible#1789 · Plan written for commit `0123456` · Firefox on Linux · 2026-10-07/
  );
  assert.match(md, /\*\*3 tests:\*\* 1 passed · 1 failed · 1 not tested/);
  assert.match(md, /❌ \*\*Failed:\*\* T2/);
  assert.match(md, /- ❌ \*\*T2 · Enter on its own still adds a new line\*\*\n  > Box closed instead\.\n  >\n  > On Firefox\./);
  assert.match(md, /- ⬜ \*\*T3 · The Save button still works\*\* \(not tested\)/);
});

test("copied results warn when the device and browser weren't given", () => {
  const plan = normalizePlan(example());
  for (const env of [undefined, "", "  "]) {
    assert.match(toResultsMarkdown(plan, { env }), /\n\n> ⚠️ \*\*Device and browser not given\.\*\* .*\n\n/);
  }
  const given = toResultsMarkdown(plan, { env: "Safari on iPhone" }, { date: "2026-10-07" });
  assert.match(given, /\nSafari on iPhone · 2026-10-07\n/);
  assert.doesNotMatch(given, /⚠️/);
});

test("copied results warn about an old plan or the wrong build", () => {
  const plan = normalizePlan(prPlan(1789, "0123456789abcdef", "2026-10-07T18:00:00Z"));
  const copy = (planCheck, build) => toResultsMarkdown(plan, { env: "Chrome on Windows" }, { checks: { plan: planCheck, build } });
  const current = { status: "current" };
  const match = { status: "match", commit: "0123456" };

  const good = copy(current, match);
  assert.match(good, /Plan written for commit `0123456` · Tested on commit `0123456`/);
  assert.doesNotMatch(good, /⚠️/);

  const old = copy({ status: "outdated", head: { sha: "fedcba9876543210" } }, match);
  assert.match(old, /\n\n> ⚠️ \*\*This plan is for an older commit\.\*\* .*`0123456`.*`fedcba9`.*\n\n/);
  assert.match(copy(current, { status: "mismatch", commit: "aaaaaaabbb" }), /Plan written for commit `0123456` · Tested on commit `aaaaaaa`[^]*A different build was tested\.\*\* .*`aaaaaaa`/);
  assert.match(copy({ status: "unknown", newerRevision: null }, match), /Plan not checked/);
  assert.match(copy({ status: "unknown", newerRevision: { id: "x" } }, match), /There's a newer plan/);
  for (const status of ["empty", "unreadable"]) {
    const md = copy(current, { status });
    assert.match(md, /Build not confirmed/);
    assert.match(md, /Plan written for commit `0123456`/);
    assert.doesNotMatch(md, /Tested on commit/);
  }
});

test("copied results say when a plan for an older commit still applies", () => {
  const plan = normalizePlan(prPlan(1789, "0123456789abcdef", "2026-10-07T18:00:00Z"));
  const head = { sha: "fedcba9876543210" };
  const copy = (planCheck, build) => toResultsMarkdown(plan, { env: "Chrome on Windows" }, { checks: { plan: { head, ...planCheck }, build } });
  const newest = { status: "match", commit: "fedcba9", newest: true };

  const accepted = copy({ status: "accepted", reason: "Fixed a typo", changes: { commits: 1, files: 2 } }, newest);
  assert.match(accepted, /> ℹ️ .*tester says it still applies.* 1 commit changed 2 files\. Their reason: Fixed a typo\n/);
  assert.match(accepted, /Plan written for commit `0123456` · Tested on commit `fedcba9`/);
  assert.doesNotMatch(accepted, /⚠️/);

  const outdated = copy({ status: "outdated", changes: { commits: 3, files: 1 } }, newest);
  assert.match(outdated, /older commit\.\*\* .* 3 commits changed 1 file\./);
});

test("copied results say when the newest commit couldn't be checked again", () => {
  const plan = normalizePlan(prPlan(1789, "0123456789abcdef", "2026-10-07T18:00:00Z"));
  const copy = (planCheck) =>
    toResultsMarkdown(plan, {}, {
      checks: { plan: { head: { sha: "fedcba9876543210" }, unconfirmed: true, ...planCheck }, build: { status: "match" } },
    });
  const changes = { commits: 1, files: 2 };
  assert.match(copy({ status: "accepted", reason: "Typo", changes }), /when last checked[^]*⚠️ \*\*Newest commit not checked\.\*\* .*`fedcba9`/);
  assert.match(copy({ status: "outdated", changes }), /was at `fedcba9` when last checked\./);
});

test("plans without a commit get no commit warnings", () => {
  const md = toResultsMarkdown(normalizePlan(example()), { env: "Chrome on Windows" }, {
    checks: { plan: { status: "unknown" }, build: { status: "empty" } },
  });
  assert.doesNotMatch(md, /⚠️/);
});

test("the checklist lists every test as a task", () => {
  const md = toChecklistMarkdown(normalizePlan(example()));
  assert.equal(md.match(/^- \[ \] /gm).length, 3);
  assert.match(md, /^Open Seed Bible: https:\/\/seedbible\.org/);
  assert.match(md, /  First: You need the note from the first test\./);
  assert.match(
    md,
    /\*\*Saving with the keyboard\*\*\n\n_Before these tests:_\n\n1\. \*\*Use a computer with a keyboard\*\* These tests need a physical keyboard\..*\n\n- \[ \] \*\*T1 /
  );
});

test("the checklist puts each expected result under its own steps", () => {
  const plan = groupedExample();
  plan.sections[0].tests[0].groups = [
    { steps: ["Tap.", "Type."], expected: ["Save turns on."] },
    { steps: ["Click **Save**."], expected: ["The box closes.", "An icon appears."] },
  ];
  assert.match(
    toChecklistMarkdown(normalizePlan(plan)),
    /\*\*T1 .*\n  1\. Tap\.\n  2\. Type\.\n  - You should see: Save turns on\.\n  3\. Click \*\*Save\*\*\.\n  - You should see: The box closes\. An icon appears\.\n- \[ \] \*\*T2 /
  );
});

test("the checklist for a version 1 plan lists all steps, then all results", () => {
  const { steps, expected } = example().sections[0].tests[0];
  const lines = [...steps.map((s, i) => `  ${i + 1}. ${s}`), `  - You should see: ${expected.join(" ")}`];
  assert.ok(toChecklistMarkdown(normalizePlan(example())).includes(`\n${lines.join("\n")}\n`));
});

test("CLI validate fails on a bad plan and passes on a good one", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-"));
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify({ version: 1 }));
  const good = spawnSync(process.execPath, [cli, "validate", examplePath]);
  assert.equal(good.status, 0, good.stderr.toString());
  const res = spawnSync(process.execPath, [cli, "validate", bad]);
  assert.equal(res.status, 1);
  assert.match(res.stderr.toString(), /title: required/);
});

test("CLI index keeps every revision, points each PR at its newest, and skips bad files", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-"));
  const write = (rel, body) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), typeof body === "string" ? body : JSON.stringify(body));
  };
  write("seed-bible/1234/aaaaaaa.json", prPlan(1234, "aaaaaaa", "2026-10-01T12:00:00Z"));
  write("seed-bible/1234/bbbbbbb.json", prPlan(1234, "bbbbbbb", "2026-10-03T12:00:00Z"));
  write("seed-bible/1300/ccccccc.json", prPlan(1300, "ccccccc", "2026-10-02T12:00:00Z"));
  write("seed-bible/1300/ddddddd.json", prPlan(1300, "eeeeeee", "2026-10-02T13:00:00Z")); // wrong file name
  write("seed-bible/1400/broken.json", "{ not json");
  write("seed-bible/old-layout.json", prPlan(1, "fffffff", "2026-10-02T12:00:00Z"));

  const out = join(dir, "index.json");
  const res = spawnSync(process.execPath, [cli, "index", dir, out]);
  assert.equal(res.status, 0, res.stderr.toString());
  const log = res.stdout.toString();
  assert.match(log, /::warning file=.*broken\.json::Left out of the index/);
  assert.match(log, /::warning file=.*old-layout\.json::Left out of the index: plans must be stored at/);
  assert.match(log, /::warning file=.*ddddddd\.json::Stored in the wrong place\? file name "ddddddd" doesn't match pr\.commit/);

  const { plans } = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(
    plans.map((p) => [p.id, p.latest, p.revisionCount]),
    [
      ["seed-bible/1234", "seed-bible/1234/bbbbbbb", 2],
      ["seed-bible/1300", "seed-bible/1300/ddddddd", 2],
    ]
  );
  const { revisions } = JSON.parse(readFileSync(join(dir, "seed-bible/1234/revisions.json"), "utf8"));
  assert.deepEqual(
    revisions.map((r) => r.id),
    ["seed-bible/1234/bbbbbbb", "seed-bible/1234/aaaaaaa"]
  );

  // Rebuilding over its own output must not treat revisions.json or index.json as plans.
  const again = spawnSync(process.execPath, [cli, "index", dir, out]);
  assert.equal(again.status, 0);
  assert.doesNotMatch(again.stdout.toString(), /revisions\.json|index\.json::/);
});
