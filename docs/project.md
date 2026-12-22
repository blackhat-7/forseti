# Long-project benchmark

The Projects view and project reports measure sustained product delivery across requirements, a realistic change, and release handoff. The first project is an offline multi-venue festival programme planner. Each of two matched variants requires scheduling tradeoffs and robust state migration. Both candidates receive the same user brief, local files, browser test tools and time allowance.

A build has 60 minutes of active work, with the initial delivery deadline at 30 minutes, the changed-product deadline at 50, and release at 60. Early completion carries time forward. Models preserve their conversation and workspace, and can request fresh context after saving notes. Each phase saves the actual artifact, including unfinished work. Provider or infrastructure failures are recorded as not-run.

## Commands

Run from the workspace root.

```sh
npm start -- project controls
npm start -- project run --models local-muse-glimmer15 --variant a
npm start -- project list
npm start -- project report PROJECT_RUN_ID
npm start -- project packet PROJECT_RUN_ID --reviewers .tmp/reviewer-roster.json
npm start -- project import-review PROJECT_RUN_ID .tmp/reviewer-verdict.json
npm start -- project regrade PROJECT_RUN_ID
npm start -- project report PROJECT_RUN_ID --grade original
npm start -- project maturity-packet PROJECT_RUN_ID --grade original
npm start -- project import-maturity PROJECT_RUN_ID .tmp/maturity-verdict.json --grade original
npm start -- project maturity-report PROJECT_RUN_ID --grade original
```

The project command runs the already-served local model. A trusted experiment driver can switch models under a single GPU lock for a counterbalanced comparison. The reviewer roster records two independent reviewer identities and their model families. Reviewer packets contain blinded screenshots, observed workflows, source and decision evidence. Review imports retain unsupported or unscored items and disagreements. Automated grades and candidate timing are kept separate from blind preference.

Project artifacts, manifests, immutable phase snapshots and reports live in the ignored `project-runs/` directory. The Projects tab shows saved and active results. Task and interview results keep their own scoring and history.

Regrading creates a new grading overlay from the same frozen artifacts. The original report and review evidence remain accessible with `--grade original`. A revised workflow check should be identified in the analysis, especially when it was discovered after candidate execution.

Product maturity is an additional anchored review, without a new candidate call. Level 2 represents a competent professional product, level 3 demonstrates substantial thoughtful quality, and level 4 requires exceptional, corroborated outcomes. The dimensions cover visual craft, usability and user flows, product insight, product completeness, planning, decision quality, engineering resilience, and human code quality. Reviewers assess actual user journeys and source readability, including balanced extensibility demonstrated by the changed product. The original release gate, checklist findings, and blind preferences remain distinct from maturity scores.

The candidate receives bounded UTF-8 file tools and an isolated local browser. The browser runs with its normal sandbox inside rootless bubblewrap namespaces, a disposable bounded profile and a dedicated resource-limited systemd scope. It cannot see host files or reach the network. The host must pass the browser isolation and control checks before candidates run. The private oracle compares real UI actions and exported state. A high score on this product supports a project-specific observation.
