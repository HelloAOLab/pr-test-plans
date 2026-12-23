// Checks that a tester has the right plan and the right build: is the plan for
// the pull request's newest commit, and is the build being tested the one the
// plan describes? Pure logic with no page or network code, so Node can test it.

const SHA_RE = /^[0-9a-f]{7,40}$/;

/** True if two shas, short or full, name the same commit. */
export function sameCommit(a, b) {
  const [x, y] = [a, b].map((s) => String(s ?? "").toLowerCase());
  return SHA_RE.test(x) && SHA_RE.test(y) && (x.startsWith(y) || y.startsWith(x));
}

/**
 * Finds the commit in whatever a tester pastes: a sha, an app's version text
 * like "v1.9.0 (<sha>)", or a preview link ending in the sha. Null if none.
 */
export function parseCommit(text) {
  const found = String(text ?? "")
    .toLowerCase()
    // Underscores stay attached, so a branch like feature_1234567 isn't a sha.
    .split(/[^0-9a-z_]+/)
    .filter((word) => SHA_RE.test(word));
  // A full sha beats something that only looks like a short one.
  return found.sort((a, b) => b.length - a.length)[0] ?? null;
}

/** GitHub's API address for a plan's pull request, or null if it can't be built safely. */
export function pullRequestApiUrl(pr) {
  if (!pr?.commit || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]*[A-Za-z0-9_-]$/.test(pr.repo)) return null;
  return `https://api.github.com/repos/${pr.repo}/pulls/${pr.number}`;
}

/** The parts of GitHub's pull request response the page uses, or null if it isn't one. */
export function readPullRequest(body) {
  const sha = body?.head?.sha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) return null;
  return { sha, open: body.state === "open" };
}

/**
 * Compares a plan with its pull request. `head` comes from readPullRequest, or
 * is null when GitHub couldn't be reached. `revisions` is newest first.
 *
 * - "current": the plan is for the newest commit.
 * - "outdated": it isn't. `headRevision` is the plan that is, if there is one.
 * - "unknown": GitHub couldn't be asked.
 *
 * `newerRevision` is the newest plan when that isn't this one. It may be out of
 * date too.
 */
export function checkPlan({ id, commit, head, revisions = [] }) {
  const position = revisions.findIndex((r) => r.id === id);
  const newerRevision = position > 0 ? revisions[0] : null;
  if (!head) return { status: "unknown", newerRevision };
  if (sameCommit(commit, head.sha)) return { status: "current", head };
  return {
    status: "outdated",
    head,
    headRevision: revisions.find((r) => sameCommit(r.commit, head.sha)) ?? null,
    newerRevision,
  };
}

/**
 * Compares the build a tester says they're running with the plan's commit:
 * "empty", "unreadable" (no commit in the text), "match" or "mismatch".
 */
export function checkBuild(planCommit, text) {
  if (!String(text ?? "").trim()) return { status: "empty" };
  const commit = parseCommit(text);
  if (!commit) return { status: "unreadable" };
  return { status: sameCommit(commit, planCommit) ? "match" : "mismatch", commit };
}
