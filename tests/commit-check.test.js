import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkBuild,
  checkPlan,
  comparisonUrls,
  findCommits,
  pullRequestApiUrl,
  readComparison,
  readPullRequest,
  sameCommit,
} from "../lib/commit-check.js";

const OLD = "750da2863535cefe07143610979bf9d17a560340";
const NEW = "6651251b8ff9ce21867ca7e4a0ecc2c7ee1fd0ca";

test("short and full shas of one commit are the same commit", () => {
  assert.equal(sameCommit(OLD, "750da28"), true);
  assert.equal(sameCommit("750DA28", OLD), true);
  assert.equal(sameCommit(OLD, NEW), false);
  assert.equal(sameCommit(OLD, "750da2"), false, "too short to be sure");
  assert.equal(sameCommit(undefined, undefined), false);
});

test("the commit is found in whatever a tester pastes", () => {
  for (const [text, expected] of [
    [`v1.9.0 (${OLD})`, OLD],
    ["v1.9.0 · 750da28", "750da28"],
    [`  ${OLD.toUpperCase()}\n`, OLD],
    [`https://alpha.seedbible.org/b/feature_1234567/${OLD}/en/today`, OLD],
    [`https://alpha.seedbible.org/b/1234567/${OLD}`, OLD],
    ["https://alpha.seedbible.org/b/feature_1234567", null],
    ["v1.9.0 (unknown)", null],
    ["750da2", null],
    ["", null],
    [undefined, null],
  ]) {
    assert.equal(findCommits(text)[0] ?? null, expected, String(text));
  }
});

test("a build matches, doesn't match, or can't be read", () => {
  assert.deepEqual(checkBuild(OLD, "  "), { status: "empty" });
  assert.deepEqual(checkBuild(OLD, "the latest one"), { status: "unreadable" });
  assert.deepEqual(checkBuild(OLD, "v1.9.0 · 750da28"), { status: "match", commit: "750da28", newest: false });
  assert.deepEqual(checkBuild(OLD, NEW), { status: "mismatch", commit: NEW, newest: false });
});

test("dates and build numbers next to the commit don't hide it", () => {
  assert.equal(checkBuild(OLD, "v1.9.0 build 20261223 (750da28)").status, "match");
  assert.equal(checkBuild(OLD, "20261223-750da28").status, "match");
  assert.deepEqual(checkBuild(OLD, "build 20261223 (6651251b)"), { status: "mismatch", commit: "6651251b", newest: false });
  assert.equal(checkBuild(OLD, "https://x.dev/b/fix-1234567/").status, "unreadable");
  // Some real shas have no letters.
  assert.equal(checkBuild("1234567" + "a".repeat(33), "v1.9.0 · 1234567").status, "match");
  assert.equal(checkBuild(OLD, " 1234567 ").status, "mismatch");
});

test("the newest build is right only while the plan still applies to it", () => {
  const head = { sha: NEW, open: true };
  for (const status of ["unaffected", "accepted"]) {
    assert.deepEqual(checkBuild(OLD, NEW, { status, head }), { status: "match", commit: NEW, newest: true });
    assert.equal(checkBuild(OLD, "abcdef1", { status, head }).status, "mismatch");
    assert.equal(checkBuild(OLD, OLD, { status, head }).status, "match");
  }
  assert.deepEqual(checkBuild(OLD, NEW, { status: "outdated", head }), { status: "mismatch", commit: NEW, newest: true });
});

test("a plan is current only when it's for the pull request's newest commit", () => {
  const revisions = [
    { id: "seed-bible/1/bbbbbbb", commit: "bbbbbbb" },
    { id: "seed-bible/1/750da28", commit: OLD },
  ];
  const check = (sha, list = revisions) =>
    checkPlan({ id: "seed-bible/1/750da28", commit: OLD, head: sha && { sha, open: true }, revisions: list });

  assert.equal(check(OLD).status, "current");

  const noPlan = check(NEW);
  assert.equal(noPlan.status, "outdated");
  assert.equal(noPlan.headRevision, null);
  assert.equal(noPlan.newerRevision.id, "seed-bible/1/bbbbbbb");

  const withPlan = check(NEW, [{ id: "seed-bible/1/6651251", commit: NEW }, ...revisions]);
  assert.equal(withPlan.headRevision.id, "seed-bible/1/6651251");

  // GitHub unreachable: never reported as up to date.
  assert.equal(check(null).status, "unknown");
  assert.equal(check(null).newerRevision.id, "seed-bible/1/bbbbbbb");
  assert.equal(check(NEW, []).status, "outdated");
});

test("documentation and tests don't count as app changes; anything else does", () => {
  const count = (repo, files) =>
    readComparison({ status: "ahead", total_commits: 2, files: files.map((f) => (typeof f === "string" ? { filename: f } : f)) }, repo).appFiles;
  const appFiles = (...files) => count("HelloAOLab/seed-bible", files);
  assert.equal(
    appFiles("README.md", "docs/setup.png", "test/unit/a.ts", "tests/b.js", "src/a.test.tsx", "src/__tests__/c.ts", "lib/d.spec.mjs"),
    0
  );
  for (const file of ["src/app.tsx", "src/docs/Page.tsx", "docs/.vuepress/components/Home.vue", "docs/page.mdx", "src/test/x.ts", "i18n/en.json", ".github/workflows/cd.yml", "package.json"]) {
    assert.equal(appFiles("README.md", file), 1, file);
  }
  assert.equal(appFiles({ filename: "docs/old.ts", previous_filename: "src/old.ts" }), 1, "moved out of the app");

  // Elsewhere documentation may be the product, like bible-api's docs website.
  assert.equal(count("HelloAOLab/bible-api", ["docs/guide.md", "README.md", "docs/a.png"]), 3);
  assert.equal(count("HelloAOLab/bible-api", ["test/a.ts", "src/b.test.ts"]), 0);
});

test("a comparison that may be incomplete isn't trusted", () => {
  const files = (n) => Array.from({ length: n }, () => ({ filename: "README.md" }));
  assert.deepEqual(readComparison({ status: "ahead", total_commits: 1, files: files(299) }, "HelloAOLab/seed-bible"), { commits: 1, appFiles: 0 });
  for (const bad of [
    null,
    { message: "Not Found" },
    { status: "ahead", total_commits: 1 },
    { status: "ahead", total_commits: 1, files: files(300) },
    { status: "diverged", total_commits: 1, files: files(1) },
    { status: "behind", total_commits: 0, files: [] },
  ]) {
    assert.equal(readComparison(bad), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test("a plan still applies after harmless changes, or when a tester says so with a reason", () => {
  const id = "seed-bible/1/750da28";
  const own = { id, commit: OLD };
  const check = (extra) =>
    checkPlan({ id, commit: OLD, head: { sha: NEW, open: true }, changes: { commits: 1, appFiles: 2 }, revisions: [own], ...extra });
  const accepted = { commit: NEW, reason: " Fixed a typo " };

  assert.equal(check({ changes: { commits: 1, appFiles: 0 } }).status, "unaffected");
  assert.equal(check().canAccept, true);
  assert.equal(check({ accepted }).status, "accepted");
  assert.equal(check({ accepted }).reason, "Fixed a typo");

  for (const [why, extra] of [
    ["no reason", { accepted: { commit: NEW, reason: "  " } }],
    ["another push since", { accepted: { ...accepted, commit: "abcdef1" } }],
    ["not known what changed", { accepted, changes: null }],
    ["a plan for the newest commit exists", { accepted, revisions: [{ id: "seed-bible/1/6651251", commit: NEW }, own] }],
    ["a newer plan exists", { accepted, revisions: [{ id: "seed-bible/1/bbbbbbb", commit: "bbbbbbb" }, own] }],
    ["the pull request is closed", { accepted, head: { sha: NEW, open: false } }],
  ]) {
    assert.equal(check(extra).status, "outdated", why);
  }
  assert.equal(check({ changes: null }).canAccept, false);
});

test("after a failed check, nothing is reported as confirmed", () => {
  const id = "seed-bible/1/750da28";
  const check = (sha, extra) =>
    checkPlan({ id, commit: OLD, head: { sha, open: true }, revisions: [{ id, commit: OLD }], lastCheckFailed: true, ...extra });
  assert.equal(check(OLD).status, "unknown", "an old 'up to date' can't be trusted");

  const changes = { commits: 1, appFiles: 2 };
  const accepted = { commit: NEW, reason: "Typo" };
  for (const [status, extra] of [
    ["outdated", { changes }],
    ["accepted", { changes, accepted }],
    ["unaffected", { changes: { commits: 1, appFiles: 0 } }],
  ]) {
    const result = check(NEW, extra);
    assert.equal(result.status, status);
    assert.equal(result.unconfirmed, true, status);
    assert.equal(check(NEW, { ...extra, lastCheckFailed: false }).unconfirmed, false, status);
  }
});

test("comparison addresses are only built from safe parts", () => {
  const pr = { repo: "HelloAOLab/seed-bible", number: 1, commit: OLD };
  assert.deepEqual(comparisonUrls(pr, NEW), {
    api: `https://api.github.com/repos/HelloAOLab/seed-bible/compare/${OLD}...${NEW}?per_page=1`,
    page: `https://github.com/HelloAOLab/seed-bible/compare/${OLD}...${NEW}`,
  });
  assert.equal(comparisonUrls(pr, "main"), null);
  assert.equal(comparisonUrls({ ...pr, repo: "a/.." }, NEW), null);
});

test("only a real pull request response counts as an answer", () => {
  assert.deepEqual(readPullRequest({ state: "open", head: { sha: NEW } }), { sha: NEW, open: true });
  assert.deepEqual(readPullRequest({ state: "closed", head: { sha: NEW } }), { sha: NEW, open: false });
  for (const bad of [null, {}, { message: "API rate limit exceeded" }, { head: { sha: "<b>x</b>" } }]) {
    assert.equal(readPullRequest(bad), null);
  }
});

test("the GitHub address is only built from a safe repo name and a plan with a commit", () => {
  const pr = { repo: "HelloAOLab/seed-bible", number: 2421, commit: OLD };
  assert.equal(pullRequestApiUrl(pr), "https://api.github.com/repos/HelloAOLab/seed-bible/pulls/2421");
  assert.equal(pullRequestApiUrl({ ...pr, commit: undefined }), null);
  assert.equal(pullRequestApiUrl(undefined), null);
  for (const repo of ["../user", "a/..", "a/b?x=1", "a/b#c", "a/b/c"]) {
    assert.equal(pullRequestApiUrl({ ...pr, repo }), null, repo);
  }
});
