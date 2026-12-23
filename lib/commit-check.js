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
 * Every commit that could be in whatever a tester pastes, likeliest first: a
 * sha, an app's version text like "v1.9.0 (<sha>)", or a preview link ending in
 * the sha. Dates and build numbers look like short shas too, so words with no
 * letters come last.
 */
export function findCommits(text) {
  const found = String(text ?? "")
    .toLowerCase()
    // Underscores stay attached, so a branch like feature_1234567 isn't a sha.
    .split(/[^0-9a-z_]+/)
    .filter((word) => SHA_RE.test(word));
  // A full sha can't be anything else, so nothing else matters next to one.
  const full = found.filter((word) => word.length === 40);
  if (full.length) return full;
  const onlyDigits = (word) => /^\d+$/.test(word);
  return [...found.filter((word) => !onlyDigits(word)), ...found.filter(onlyDigits)];
}

/** GitHub's API address for a plan's pull request, or null if it can't be built safely. */
export function pullRequestApiUrl(pr) {
  if (!pr?.commit || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]*[A-Za-z0-9_-]$/.test(pr.repo)) return null;
  return `https://api.github.com/repos/${pr.repo}/pulls/${pr.number}`;
}

/** GitHub's addresses for what changed between a plan's commit and `sha`, or null. */
export function comparisonUrls(pr, sha) {
  if (!pullRequestApiUrl(pr) || !SHA_RE.test(sha)) return null;
  const range = `${pr.repo}/compare/${pr.commit}...${sha}`;
  // per_page limits the commits listed; every changed file is still included.
  return { api: `https://api.github.com/repos/${range}?per_page=1`, page: `https://github.com/${range}` };
}

/** The parts of GitHub's pull request response the page uses, or null if it isn't one. */
export function readPullRequest(body) {
  const sha = body?.head?.sha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) return null;
  return { sha, open: body.state === "open" };
}

// Projects whose documentation isn't part of what gets tested. Leave a project
// out if its documentation is a product: bible-api's docs folder is a website.
const DOCS_ARE_SEPARATE = new Set(["HelloAOLab/seed-bible"]);

// Files that can't change what a tester sees. Deliberately narrow: calling a
// real change harmless is worse than asking a person to look. docs/ and test/
// only count at the top of a repo, since an app can have a folder named docs,
// and code inside docs/ always counts as a real change.
function isDocsOrTest(path, repo) {
  const isTest =
    /^tests?\//.test(path) || /(^|\/)__tests__\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
  if (isTest || !DOCS_ARE_SEPARATE.has(repo)) return isTest;
  return /\.md$/i.test(path) || /^docs\/.*\.(txt|png|jpe?g|gif|webp|svg|pdf)$/i.test(path);
}

// GitHub lists at most this many files, so a full list may be missing some.
const MAX_COMPARED_FILES = 300;

/**
 * Sums up GitHub's comparison of two commits: how many commits, and how many
 * changed files aren't documentation or tests. Null when that can't be known,
 * such as after a rewritten branch history or a very large change.
 */
export function readComparison(body, repo) {
  if (body?.status !== "ahead" || !Number.isInteger(body.total_commits) || !Array.isArray(body.files)) return null;
  if (body.files.length >= MAX_COMPARED_FILES) return null;
  const appFiles = body.files.filter((f) =>
    // A file moved out of the app counts as an app change.
    [f?.filename, f?.previous_filename ?? f?.filename].some((path) => !isDocsOrTest(String(path), repo))
  );
  return { commits: body.total_commits, appFiles: appFiles.length };
}

/**
 * Compares a plan with its pull request. `head` comes from readPullRequest, or
 * is null when GitHub couldn't be reached. `changes` comes from readComparison,
 * or is null when it isn't known what changed. `accepted` is the tester's own
 * { commit, reason } for using the plan anyway. `revisions` is newest first.
 *
 * - "current": the plan is for the newest commit.
 * - "unaffected": it isn't, but only documentation or tests changed since.
 * - "accepted": it isn't, but the tester says it still applies to that commit.
 * - "outdated": it isn't. `headRevision` is the plan that is, if there is one,
 *   and `canAccept` is whether the tester may say it still applies.
 * - "unknown": GitHub couldn't be asked.
 *
 * `lastCheckFailed` means `head` is from an earlier check. An old "up to date"
 * can't be trusted then, so it's "unknown". A plan known to be behind still is,
 * but is marked `unconfirmed`, because there may be even newer commits.
 *
 * `newerRevision` is the newest plan when that isn't this one. It may be out of
 * date too.
 */
export function checkPlan({ id, commit, head, changes = null, accepted = null, lastCheckFailed = false, revisions = [] }) {
  const position = revisions.findIndex((r) => r.id === id);
  const newerRevision = position > 0 ? revisions[0] : null;
  if (!head) return { status: "unknown", newerRevision };
  if (sameCommit(commit, head.sha)) {
    return lastCheckFailed ? { status: "unknown", newerRevision } : { status: "current", head };
  }
  const headRevision = revisions.find((r) => sameCommit(r.commit, head.sha)) ?? null;
  const result = { head, changes, headRevision, newerRevision, unconfirmed: lastCheckFailed };
  if (changes?.appFiles === 0) return { status: "unaffected", ...result };
  // A plan written since is always a better choice than an older one, and
  // nobody can judge changes the page couldn't sum up for them.
  const canAccept = head.open && Boolean(changes) && !headRevision && !newerRevision;
  // Only for the commit they looked at: another push asks again.
  if (canAccept && accepted?.reason?.trim() && sameCommit(accepted.commit, head.sha)) {
    return { status: "accepted", reason: accepted.reason.trim(), ...result };
  }
  return { status: "outdated", canAccept, ...result };
}

/**
 * Compares the build a tester says they're running with the plan's commit:
 * "empty", "unreadable" (no commit in the text), "match" or "mismatch".
 * `plan` is the result of checkPlan. When the plan still applies to the pull
 * request's newest commit, that build is a match too. `newest` marks a build
 * that is the newest commit rather than the plan's own.
 */
export function checkBuild(planCommit, text, plan = null) {
  if (!String(text ?? "").trim()) return { status: "empty" };
  const commits = findCommits(text);
  const planned = commits.find((c) => sameCommit(c, planCommit));
  if (planned) return { status: "match", commit: planned, newest: false };
  const newestCommit = commits.find((c) => sameCommit(c, plan?.head?.sha));
  // A number among other text is more likely a date than a different commit.
  const isNumberInText = (c) => /^\d{7,39}$/.test(c) && c !== String(text).trim();
  const commit = newestCommit ?? commits.find((c) => !isNumberInText(c));
  if (!commit) return { status: "unreadable" };
  const newest = Boolean(newestCommit);
  const applies = plan?.status === "unaffected" || plan?.status === "accepted";
  return { status: newest && applies ? "match" : "mismatch", commit, newest };
}
