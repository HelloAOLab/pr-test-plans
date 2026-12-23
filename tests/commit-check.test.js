import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkBuild,
  checkPlan,
  parseCommit,
  pullRequestApiUrl,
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
    assert.equal(parseCommit(text), expected, String(text));
  }
});

test("a build matches, doesn't match, or can't be read", () => {
  assert.deepEqual(checkBuild(OLD, "  "), { status: "empty" });
  assert.deepEqual(checkBuild(OLD, "the latest one"), { status: "unreadable" });
  assert.deepEqual(checkBuild(OLD, "v1.9.0 · 750da28"), { status: "match", commit: "750da28" });
  assert.deepEqual(checkBuild(OLD, NEW), { status: "mismatch", commit: NEW });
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
