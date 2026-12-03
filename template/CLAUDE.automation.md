## Notes in every PR
Use these headings: Task, What changed, Why, Files changed, How I tested, Risks, How to undo.
Under Task, copy the brief word for word. The reviewer compares the change with it.

## Automation on every PR
- The gate reads .github/automation.json from main. It labels the PR auto-merge-ok or needs-owner and explains why.
- The reviewer posts one comment with a pass or fail verdict and a list of claims only the owner can check.
- Protected files in .github/automation.json always wait for the owner. Do not change a protected file unless the brief names it.
- Do not try to get around the gate or the reviewer. If a rule blocks the task, stop and say so in the PR notes.
- Keep each PR small: one idea, 20 files at most.
- Never merge a PR. Never push to main.
