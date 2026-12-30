# HelloAO Test Plans

Step-by-step manual test plans for HelloAO pull requests, published at **https://helloaolab.github.io/pr-test-plans/**.

A test plan walks someone through checking a change by hand, written so that anyone can follow it, not just developers. Testers mark each test Pass, Fail, Blocked or Skip, add notes, and copy their results as markdown to paste back into the pull request. Results save in the tester's browser, so they can stop and come back.

Plans are usually written by the `routine-pr-human-review-plan` Claude Code skill in each project's repo, but you can write or edit one by hand too.

## How it works

- Each plan is a JSON file at **`plans/<repo>/<pr>/<commit>.json`**: the repository name (without `HelloAOLab/`), the pull request number, and the first 7 characters of the commit the plan was written for. For example, `plans/seed-bible/1234/abc1234.json`.
- **A pull request can have many plans, one per commit.** When new commits come in and a new plan is written, it's added next to the old ones. Old plans are never overwritten, so links posted earlier keep working and testers partway through an older plan don't lose their place.
- There are two kinds of link:
  - `?plan=seed-bible/1234/abc1234` opens that exact plan.
  - `?plan=seed-bible/1234` opens the newest plan for the pull request. The page then switches the address to the exact plan it opened, so reloading never swaps the plan out from under a tester.
- An older plan shows a notice linking to the newest one, and every plan with more than one revision lists all of them.
- **The page checks that testers have the right plan and the right build** (for plans whose `pr` has a `commit`):
  - It asks GitHub for the pull request's newest commit when the page opens, when the tester comes back to the tab (at most every 5 minutes), and when they copy results. If the plan is for an older commit, a large warning says how much has changed, and links to the right plan or explains how to get one.
  - Not every change needs a new plan. For a change that doesn't affect the tests, like a typo fix or a documentation update, a tester can choose **This plan still applies** and give a reason, which goes in the copied results. That covers only the commit they looked at, so another push brings the warning back, and a push while they're deciding means looking again. It isn't offered when a newer plan exists, or when the page can't tell what changed.
  - Testers can paste the version or commit of the build they're running, and the page says whether it matches the plan. Once they've said the plan still applies, the pull request's newest build is accepted too.
  - Copied results carry a warning if the plan is out of date, the build is different, or either couldn't be confirmed. Before that, a "Before you copy" list at the bottom of the page points out unmarked tests, a missing device and browser, a missing or different build, and an out-of-date plan. While that list has anything on it, the button at the top of the page says **Review and copy** and goes to the list instead of copying. Nothing is blocked.
  - The GitHub check needs no login, so it only works for public repositories, and GitHub allows 60 checks an hour per internet connection. When it can't check, the page says so and asks the tester to compare commits themselves.
- Testers say what device and browser they're using. Copied results carry a warning if it was left out.
- There is one viewer page (`index.html`, `app.js`, `styles.css`) for every plan. A change to the viewer reaches every plan, old and new.
- Every push to `main` runs the tests and redeploys the site with GitHub Pages ([`.github/workflows/pages.yml`](.github/workflows/pages.yml)). A new plan is live about a minute after it's committed. The deploy also builds `plans/index.json` (the home page list, one entry per pull request) and a `revisions.json` in each pull request's folder (its plans, newest first). Neither is committed.
- A plan file that isn't valid, or isn't stored at `plans/<repo>/<pr>/<commit>.json`, is left out of those lists (the deploy run shows a warning), and opening its link explains what's wrong. A plan whose location doesn't match its own `pr` details still publishes, with a warning. One bad plan never blocks other plans from publishing.

## Adding a plan

1. Write the plan JSON (format below).
2. Check it: `node tools/plan.mjs validate plans/<repo>/<pr>/<commit>.json`
3. Commit it to `main`.

Don't edit a published plan to update it for new commits. Add a new file for the new commit instead. Editing an existing file is only for fixing a broken one. Testers' saved results are tied to the exact plan, so a new revision starts everyone with a clean checklist.

Plans that aren't about a single pull request (a release check, say) use the same three-part layout with names of your choosing, e.g. `plans/seed-bible/v1.9.0/rc1.json`. Leave out `pr` for those.

## Plan format

Format version **2**. The rules live in [`lib/plan-format.js`](lib/plan-format.js), which both the page and the command-line tool use. [`plans/examples/note-shortcut/example-3.json`](plans/examples/note-shortcut/example-3.json) is a complete example.

Plans under `plans/examples/` are examples for trying out the page. The home page hides them unless the address ends in `?dev=true` (for example https://helloaolab.github.io/pr-test-plans/?dev=true). A direct link to an example always works.

| Field | Required | What it is |
|---|---|---|
| `version` | yes | Format version. Use `2` for new plans. |
| `project` | yes | Project name shown at the top, e.g. `"Seed Bible"`. |
| `title` | yes | What's being tested, usually the pull request title. |
| `summary` | yes | Two or three plain sentences: what changed for the user and why. |
| `generatedAt` | yes | When the plan was written: ISO date and time with a time zone, e.g. `"2026-10-07T18:04:00Z"`. Decides which revision is newest. |
| `pr` | no | Include `commit` whenever you can: without it, the page can't warn testers that the plan is out of date. `{ "repo": "HelloAOLab/seed-bible", "number": 1234, "url": "https://…", "branch"?: "…", "commit"?: "<full sha>" }`. Should match where the plan is stored. |
| `links` | no | Extra links shown under the title, e.g. linked issues: `[{ "label": "Issue 1200: …", "url": "https://…" }]` |
| `preview` | no | Where to test, shown as a button: `{ "url": "https://…", "label"?: "Open the preview build" }` |
| `setup` | no | Steps before the tests: `[{ "title": "…", "body"?: "…", "code"?: "command to copy" }]` |
| `sections` | yes | `[{ "title": "…", "intro"?: "…", "setup"?: [ … ], "tests": [ … ] }]`, at least one section with at least one test. A section's `setup` takes the same steps as the plan-level `setup` and is shown as "Before these tests" at the top of that section. Use it for preparation only some tests need, like signing in with a second account or switching to a phone-sized window. |
| `notCovered` | no | Plain-language list of things this plan doesn't check, e.g. internal changes covered by automated tests. |

Each test:

| Field | Required | What it is |
|---|---|---|
| `title` | yes | What the test checks, as a short sentence. |
| `groups` | yes | The steps, split up so each expected result sits right under the steps it belongs to: `[{ "steps": [ … ], "expected": [ … ] }]`, at least one. See below. |
| `why` | no | Why the test matters. |
| `before` | no | Anything that must be true first, e.g. "You need the note from the first test." |

Each group:

| Field | Required | What it is |
|---|---|---|
| `steps` | yes | Exact actions, in order. At least one. |
| `expected` | yes | What the tester should see on screen after those steps. At least one. |

```json
"groups": [
  {
    "steps": ["Tap verse 16 and choose **Note**.", "Type `Testing`."],
    "expected": ["The **Save** button turns on."]
  },
  {
    "steps": ["Click **Save**."],
    "expected": ["The note box closes.", "A note icon appears next to verse 16."]
  }
]
```

Start a new group whenever there's something to check. A step with nothing to check goes in the same group as the next step that has something. A simple test is just one group.

A last step that only puts things back, like "Turn Wi-Fi back on", gets its own group, with a result that shows things are back to normal. In the group before it, testers would undo what they're meant to look at before reaching "You should see".

Don't number tests or steps yourself. The page numbers tests T1, T2, … in reading order, and steps 1, 2, … through the whole test (the steps above show as 1, 2 and 3).

Text fields are plain text with three extras: `` `code` ``, `**bold**`, and bare `https://` links. HTML is shown as literal text, and every link must be `https://`.

**Version 1 plans** have no `groups`. Each test has one `steps` list and one `expected` list instead, and the page shows all the steps followed by all the results. They still work and never need converting.

**Changing the format.** Adding an optional field is fine within a version. Anything an older viewer couldn't read (a renamed or newly required field) needs a version bump, and the viewer must keep reading every older version, because published plans are never rewritten.

## Command-line tool

Node 18 or newer, no install needed.

```bash
node tools/plan.mjs validate <plan.json>...       # check plans; exits 1 if any are invalid
node tools/plan.mjs checklist <plan.json>         # print the plan as a GitHub task list
node tools/plan.mjs index <plans-dir> <out.json>  # build the home page's plan list
npm test                                          # run the tests
```

## Previewing locally

The page loads plans with `fetch`, so it needs a local web server; opening `index.html` directly won't work. Run:

```bash
npm run preview
```

To use a different port: `PORT=3000 npm run preview` (macOS, Linux, Git Bash) or `$env:PORT=3000; npm run preview` (PowerShell).

Then open http://localhost:8080/?dev=true to see the list with the example plans included, or open one directly at http://localhost:8080/?plan=examples/note-shortcut/example-3. Stop it with Ctrl+C.

The preview server ([`tools/serve.mjs`](tools/serve.mjs)) needs no install. It turns caching off, so edits show on a normal reload, and it rebuilds the plan list and each pull request's `revisions.json` whenever the page asks for them, so adding or editing a plan file only needs a reload. Plans that would be left out on deploy are reported in the terminal.

## One-time repository setup

- **Settings → Pages → Source:** GitHub Actions.
- Anything that writes plans (for example the Claude GitHub app used by Claude Code routines) needs write access to this repository's contents.

## License

All the source code in this repository is publicly available under the [AGPL License](./LICENSE).
