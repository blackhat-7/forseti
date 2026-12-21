# UI integration contract

Implement `src/tui.ts` exporting `Dashboard` (testable component) and `launchTui(app: App): Promise<void>`. Parent owns `src/app.ts` and backend.

`App` (import type from ./app.ts):
- `root: string`, `config: Config`, `suite: Suite`, `runs: Run[]`, `catalog: CatalogEntry[]` (public fields).
- `refresh(): Promise<void>` reload all state/catalog metadata without sending prompts.
- `persist(): void` validate/save `config` (changes in config mutable fields allowed).
- `run(options: RunOptions, onProgress: (p: Progress)=>void, signal: AbortSignal): Promise<Run>` executes enabled models/tests by default (explicit `models`/`tests` optional), updates app.runs afterwards.
- `compare(runIds: string[]): string` returns Markdown report for selected IDs (one run can include multiple models).
- `exportReport(runIds: string[]): string` saves same report under workspace `reports/` and returns workspace-relative path.
- `addModel(provider: string, model: string, auth: 'pi'|'env'|'none'): void` verifies model/catalog and adds config entry with safe unique id.
- `addTest(id: string, prompt: string, expectedJson: string): void` creates simple independent exact-JSON task/hidden grader in current suite and refreshes suite in memory.
- `localModels?: CatalogEntry[]` what the local server listed; undefined until `probeLocal()` has run. `setLocalUrl(url): void` validates, saves `config.local.url` and forgets the listing. `probeLocal(): Promise<CatalogEntry[]>` asks `GET /v1/models` and puts the result at the front of `catalog`. The UI calls it when an address is saved and when the model picker opens with an unlisted address; never on startup.

`CatalogEntry` from ./app.ts is `{provider:string,id:string,name:string,auth:AuthInfo}`. Full config and result types are in src/types.ts. Runs sorted newest first.

Default RunOptions: `{repeat:2,seed:42,lane:'tools',timeout:0,maxTurns:0,maxTokens:4096,allowMetered:false,cache:true}`. Zero selects the task deadline and unlimited turns. The clock runs during model work. User must explicitly confirm metered/unknown billing before setting allowMetered true. Show auth and billing in preflight. Controls clearly synthetic. No provider request on startup. Cancellation uses AbortController, partial results retained. No raw secrets/provider output ANSI on terminal (strip control characters).

UI expectations: calm dark terminal design — one accent colour for interaction, semantic colour elsewhere; Home opens on the leaderboard, whose card starts with the answer in two lines (who leads and by how much; the evidence and the last or live run); an Interview tab shows the judgment interview as profiles with a drill-down to each question's evidence; each section is a rounded card with its title in the top border (plain headings under 60 columns); a three-row header (brand, pill tabs and run status, then a rule) and a footer that mirrors it (hairline, a toast-styled status line, then keys); aligned columns; leaderboard bars use eighth-block glyphs for sub-cell precision; a selected list or settings row carries a background band plus an accent bar, clickable and double-clickable like Enter; a dialog that asks or takes input renders as a centered card capped to ~76 columns with y/n prompts as clickable chips, while the report and evidence pages stay full width; header/navigation, responsive panels; Home/Models/Tests/Runs navigation with tab/1-4, arrow and j/k, clear footer shortcuts and help; selection/toggle/add/remove for models/tests; filtered catalog picker for model addition via existing Pi Input/SelectList; test add wizard prompt+expected JSON; confirmation before run/delete; repetitions/lane easy to change; clear live current task/progress; selected run comparisons with per-case evidence drilldown and report export. Ctrl+C/Esc cancels active run without losing results. Avoid huge custom UI frameworks. Native Pi TUI primitives. Test renders widths 40/80/120 and keyboard flows with mock App.
