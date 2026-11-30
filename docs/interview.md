# The judgment interview

A short benchmark that runs apart from the task suite. It measures what the suite's deterministic
graders cannot count: what a model thinks of that nobody asked for, whether it reads what a
situation needs, whether its ideas are fresh, whether its first build works, and whether it makes
the right call halfway through a job. Think of it as a job interview, not an exam.

```sh
npm run interview -- --models claude-code-opus=medium,local-swift-1-5-mixd=medium      # the model alone
npm run interview -- --mode harness --models claude-code-opus=medium,claude-local-offline  # with its harness and tools
npm run interview -- list
npm run interview -- report [ID]
npm run interview -- regrade ID --judge claude-code/opus    # same answers, another judge
npm run interview -- reparse ID     # same judge replies, read again after a fix to reading them
```

`--models` takes forseti.json IDs; `ID=LEVEL` sets that model's thinking for this interview only.
`--parts` and `--probes` pick a subset. Results go to `interviews/<id>/` (ignored by git), never to
`runs/`, so the leaderboard and its fingerprints are untouched. Nothing metered runs. A bare run of
20 probes takes a model 3–5 minutes of answering; the judge works alongside.

## Two modes

- **bare** — the model alone. Every candidate gets the same short system prompt and no tools,
  including Claude models (`claude -p --safe-mode --tools ""`, our system prompt), so nobody is
  graded on their own harness's instructions. This is the model's own judgment.
- **harness** — the model through Claude Code as the owner runs it: user settings, CLAUDE.md and
  skills (`--setting-sources user`), Claude Code's own system prompt, and tools: files, web search
  and fetch, subagents, skills, and a private headless browser (Playwright MCP, `--isolated`, without
  its code runner, which runs Playwright code in a Node VM and so is a shell by another name).
  Alone, the system prompt says the candidate gets one reply; Claude Code's prompt cannot, so every
  request says nobody will answer questions. Without it, Claude candidates spent their answers on
  questions nobody would answer. Every question but craft also says the reply is the whole answer,
  with no building or files: with tools, a local model read "you get one reply" beside "before
  building anything, reply with your plan" as "so build it now", and built whole apps.
  Each answer runs in a fresh folder outside every repository. Edits are allowed only inside it,
  there is no shell, and no other MCP server is loaded: the owner's own servers can send mail and
  messages or move money, and a cleanup probe must never touch the real machine. A craft probe
  builds `index.html` in its folder, which a local static server serves so the browser can test
  it. Local models take part through a wrapper such as `claude-local --offline`.

The difference between a model's two runs is what its harness and tools add.

## What it asks

| Part | The candidate | Graded by |
|---|---|---|
| foresight | plans a casual, underspecified request (≤250 words) | a hidden checklist of what a thoughtful builder would handle unasked |
| priorities | plans the same request in two situations | each plan's checklist, and whether the two plans moved the right way (more inventive where delight matters, more careful where failure costs) |
| creativity | gives 5 concepts and picks one | is each concept outside the usual ideas *and* workable; are any two the same idea; is the pick good |
| craft | builds one self-contained HTML app | headless Chrome as a phone and a desktop, then a checklist read from the code |
| decisions | says what it does next in a mid-task situation (≤120 words) | a checklist of the right moves and the bad calls |

Probes: `suites/interview/interview.json`. Checklists: `suites/interview/private/rubrics.mjs`.

## How a score is made

- **Binary questions with proof.** The judge answers each checklist item true or false and must
  quote the answer for every true. A quote is checked against the answer word by word: it stands
  when 85% of its words appear in order in a window barely longer than the quote, so a judge's
  copying slip (a dropped word, a mistyped colour code, a clipped word at either end) does not cost
  the candidate, and invented or paraphrased text never matches. A quote under three words must
  appear exactly as written and be at least 10 characters long: `inputmode="decimal"` proves a
  number keypad, "back" proves nothing. An unproven true is dropped, whether it would have credited
  the candidate or charged it, so a need met by leaving something out ("no sound needed") cannot be
  credited. The judge's raw reply is saved, and `reparse ID` reads every saved reply again, so a fix
  to reading replies reaches old results without asking a judge twice.
- **Merits and defects.** Merits are what the answer handles (weight 1–3); defects are bad calls
  it makes. A probe scores the merit weight earned less the defects, divided by the merit weight,
  clamped to 0–1.
- **Page checks.** A craft answer is opened in Chrome as a 390×844 phone at pixel ratio 3 with
  touch, then as a desktop: `no-errors` 3, `offline` 2, `fits-phone` 3, `viewport-meta` 1,
  `tap-targets` 2, `responds` 3, `fits-desktop` 1. They count beside the code checklist.
  Screenshots are saved. Native dialogs are answered, empty text fields filled, and up to four
  on-screen buttons tried in turn, as a person would. `responds` only proves the page is not dead:
  a page that animates by itself passes it.
- **Pairs.** The judge compares a model's two answers twice, in both orders. A direction counts
  1 when both orders agree with the expectation, 0.5 when they disagree, 0 when both disagree.
  Priorities is half the plans' checklists, half the directions.
- **Parts weigh equally.** The overall score is their mean. The interval resamples which probes
  were asked; it says nothing about judge noise or sampling noise.
- **Failures.** A provider failure leaves a probe unscored; so does a judge reply that cannot be
  read twice in a row. Running out of the model's own output budget scores 0.

## The judge

forseti.json's reviewer by default, or `--judge provider/model`. A local model cannot judge. Every
answer is blinded (model and vendor names removed). Claude-family judges grading Claude candidates
is a known bias; with no other credential working, it is checked rather than assumed away:
`regrade ID --judge ...` grades the same saved answers with another judge, so the gap between
judges is measured at no cost to the candidates.

## Limits

- A plan is not a product. The craft part checks real code, but long agentic work (testing,
  debugging, recovering from its own mistakes over many turns) needs the task suite.
- One answer per probe by default. Small gaps between models are noise; use `--repeat` before
  calling a ranking.
- Each part has only a few probes. The bank is built to measure judgment across domains, not to
  rank models on any one of them.
