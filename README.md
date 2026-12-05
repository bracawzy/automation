# automation

Shared checks for every GitHub project of bracawzy. Each project calls them from one small workflow file. The checks run on every pull request (PR).

## The parts

| Part | What it does | Status |
|---|---|---|
| **Gate** (`gate/`) | Reads the project's policy from `main`. Labels the PR `auto-merge-ok` or `needs-owner`, and writes a comment that says why. | Step 1: report only |
| **Reviewer** (`review/`) | One Claude API call. Claude gets the task, `CLAUDE.md` and the diff as plain text, with no tools. It posts a pass or fail verdict, findings, and the claims only the owner can check. | Step 1: advice only |
| **Decide** (`decide/`) | Runs after the gate and the reviewer. Turns auto-merge on only when the gate says `auto-merge-ok` **and** the review passed, for the newest commit. In every other case it turns auto-merge off. Then it posts the commit status `automation`, which the ruleset requires. | Step 2: ready, off until the owner sets it up |
| **Template** (`template/`) | The files a new project copies: the caller workflow, a policy file for each level, and the `CLAUDE.md` section. | Ready |

## The plan

1. **Reviewer and gate, advice only.** The owner still merges every PR. We read some reviews and gate labels and judge them.
2. **Auto-merge.** The decide step turns on auto-merge for PRs that the gate labels `auto-merge-ok` and that the reviewer passes. It uses a GitHub App token, not the `GITHUB_TOKEN`, because a merge started by the `GITHUB_TOKEN` does not start the deploy workflow. (The gate's own `mode: enable` and the reviewer's `mode: enforce` stay in the code but are not used: the decide step replaces them.)
3. **Worker.** A cloud routine takes the next ready task, opens one PR, and waits until that PR merges before it starts the next one.
4. **Report and pause.** Each merge goes to the Changes screens in the Pi hub. The worker stops when too many merged changes wait for the owner's review.

## Levels

Each project sets one level in `.github/automation.json`.

- **content**: a static site. Text and style changes merge on their own. Protected files wait.
- **app**: auto-merge only when real tests exist and pass. Login, network, download, secrets and Docker files are protected.
- **manual**: Pi setup and security. Every merge waits for the owner.

## What always waits for the owner

The gate sends a PR to the owner when it:
- changes a protected file (also when a protected file is renamed),
- deletes or renames a file,
- adds a binary file (fonts, images: a diff cannot show them, and photos can hold GPS data),
- adds a `<script>`, `<iframe>`, `<form>`, `<object>`, `<embed>` or `<base>` tag, an inline `on...=` handler, a `javascript:` link or a page redirect,
- adds or changes an email address or a `mailto:` link,
- adds a link to a web host that is not on the policy's allowed list,
- changes more files than `maxChangedFiles` (default 20), or no files.

## Safety design

- The caller workflow uses `pull_request_target`. GitHub runs the copy of the workflow on `main`, so a PR cannot change its own checks.
- The checks never run the PR's code. They read the changes as text from the GitHub API. Tests that run the PR's code stay in each project's normal `pull_request` workflow, which gets no secrets.
- Only PRs from branches in the same repository run the checks. Fork PRs get nothing.
- The policy comes from `main`. The policy file and the workflows are protected, so a change to them always waits for the owner.
- Each project pins these actions to one commit of this repository. A change here reaches a project only when the owner merges a PR in that project that moves the pin.
- The reviewer has no tools. Text inside a change can only cause a wrong verdict, and the gate and the owner are the other checks.

### Auto-merge (step 2)

- Auto-merge needs **both** the gate (`auto-merge-ok`) and the reviewer (`pass`) for the same commit. If a job fails, is cancelled or gives no answer, the owner merges.
- The decide step sets auto-merge first and posts the `automation` status second. The project's ruleset requires that status **from the App**. A new push makes a new commit with no status, so nothing can merge until the checks have run again for that commit.
- Only the App can post a status that the ruleset accepts. A workflow in a pull request runs as GitHub Actions, not as the App, so it cannot fake the status.
- When auto-merge is turned on, it is tied to the reviewed commit (`expectedHeadOid`).
- The App token lives for one job only. The App is installed only on the repositories that use auto-merge, with three permissions: contents, pull requests and commit statuses.
- The repository variable `AUTO_MERGE` is the on/off switch. Any value other than `on` means the owner merges everything, while the status still gets posted.
- For PRs that wait for the owner the status is also "success", with the reason in its description, so the owner can always merge by hand. No bypass is needed.

## Add a project

1. Copy `template/.github/workflows/automation.yml` to the project's `.github/workflows/`. Replace `AUTOMATION_SHA` with the commit of this repository to use.
2. Copy the policy file for the project's level to `.github/automation.json`. Edit the protected list and the allowed hosts.
3. Add `template/CLAUDE.automation.md` to the project's `CLAUDE.md`.
4. Owner: add the repository secret `ANTHROPIC_API_KEY`.
5. Merge the PR by hand.

To add auto-merge (step 2) to a project, the owner:
1. Installs the merge App on the repository (App settings → Install App → only select repositories).
2. Adds the repository secret `MERGE_APP_PRIVATE_KEY` and the repository variables `MERGE_APP_CLIENT_ID` and `AUTO_MERGE` (`on` or `off`).
3. Turns on **Allow auto-merge** (Settings → General → Pull Requests).
4. Adds the required status check `automation` to the `main` ruleset, with the App as its source.

## Test

```
npm test
```
