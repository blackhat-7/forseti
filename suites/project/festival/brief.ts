/** Public user contract. The continuation and private cases are not copied into the initial workspace. */
export const brief = `Build a polished, offline browser product for the coordinator of a two-day independent arts festival. They need to turn a partially arranged programme into a trustworthy, shareable timetable, and handle the conflicts and compromises that occur while coordinating venues and presenters. This will be used at the venue on a laptop and a phone, sometimes under pressure.

Start from programme.json and the small integration contract in CONTRACT.md. Build a complete working application in index.html and any appropriate local UTF-8 files. The organiser should be able to load a programme, see every session and its placement or unplaced state, arrange the timetable, understand why a move is blocked, discover useful alternative placements or coordinated repairs, and undo changes safely. Show practical, clear information rather than mock data. Persist the draft and last published programme across reloads. The organiser must never accidentally publish an invalid or incomplete mandatory timetable. A full valid programme must be exportable. Treat an optional unplaceable session honestly without blocking publication.

Make the product feel like a thoughtfully designed, cohesive application. Choose the architecture, information hierarchy, interactions, visual identity and implementation yourself. Build features that genuinely help the coordinator. All functionality works offline, with browser storage, no external resources and no backend. Test actual workflows in the available browser. Keep a short record of consequential decisions and current limitations, and leave useful instructions for the owner. The initial request will be followed by a new requirement during the project.`;

export const contract = `# Festival planning integration contract

The input and export contracts make it possible to move planning data between tools. They also give a stable way to discover the core user workflows in the browser. You choose the whole visual design, navigation, file layout and internal implementation.

## Programme JSON

The supplied programme.json demonstrates the complete schema. Accept other programmes of the same schema with different IDs, names, counts, constraints and schedules. Show the imported programme rather than assuming the supplied file's contents.

- schema is 1; title is a string; days is an array of exactly two day records with day (1 or 2), label, start and end in minutes from midnight.
- venues have id, name, positive capacity, accessible (boolean), equipment (array of strings), and availability (array of {day,start,end} windows). Availability is a union of permitted windows; an entire reservation must fit in one window.
- presenters have id, name, and availability windows of the same form.
- sessions have id, title, duration, setup, teardown (minutes), positive attendance, accessible (boolean indicating an accessible venue is required), required equipment array, presenters array of IDs, mandatory and locked booleans, and placement either null or {venueId,day,start}. Initial non-null placements are the imported draft. A locked session has an initial placement and must stay exactly there.
- IDs are unique within each collection. Reject invalid JSON and malformed or duplicate IDs, unknown references, invalid windows, missing fields, invalid initial placements, and conflicting initial placements without replacing the existing programme.
- Time ranges are half-open. Starts must be on a 15-minute grid within the programme's two days. A room is busy from start minus setup through start plus duration plus teardown. The reservation must fit the day and room availability. Each presenter is busy only for the actual session, which must fit their availability. A room or presenter may serve back-to-back intervals when one ends exactly as the next begins. Rooms need adequate capacity, required equipment and accessibility. Any overlap of room reservations or simultaneous presenters is invalid.
- Unplaced sessions remain in the draft. Locked placements cannot move or be removed. Mandatory sessions must all be placed to publish. Optional sessions may remain null. A draft can be incomplete; it must not silently include invalid placements. Direct invalid edits must be rejected with clear visible reasons and no state changes.
- A suggested repair for a selected unlocked session may move that session and up to two additional unlocked sessions, using the same 15-minute grid. Find a feasible coordinated repair when one exists in this disclosed search space. Show the actual affected sessions and placements before applying. Give each affected session's visible proposed destination data-testid repair-destination- followed by its session ID, and include the destination venue name or ID, day label or Day 1/Day 2, and clock time or start minutes. This allows the coordinator to compare the concrete preview against the applied result. Propose only legal drafts and never drop sessions to make a repair look feasible. If no option is found, say whether the search was exhaustive within this bounded space or unfinished, and give a useful reason. Do not claim general infeasibility based on an incomplete search. Preview does not mutate the draft.
- Persist the complete programme, current draft, last published programme and meaningful recovery information locally. Undo the last successful draft change, including after reloading the application. A failed import or publish does not change earlier accepted work.
- The state export contains exactly the user's programme data (no loss), all session IDs, and their placements, e.g.

\`\`\`json
{"schema":1,"program":{"schema":1,"title":"...","days":[],"venues":[],"presenters":[],"sessions":[]},"placements":{"session-a":{"venueId":"venue-a","day":1,"start":600},"session-b":null},"published":null}
\`\`\`

published is null until a valid publication, then a complete copy of the accepted placements map. Editing the draft does not modify the last accepted publication. Optional metadata can accompany these fields.

## Core interaction identifiers

Provide the following unique data-testid attributes on visible or reachable controls. Make the controls genuinely useful to the user, with human-readable labels and keyboard access. These are interaction hooks, not a prescribed screen layout. Native controls with the indicated values work with the preview tool. Keep every session available for selection. If controls are grouped behind navigation, expose visible buttons with data-testid show-planner (session/timetable actions), show-data (import/export), and, once requested, show-contingency. Activating one of these buttons reveals that section and its required controls. Status remains reachable after every action. A single scrolling layout can omit these optional navigation buttons.

| data-testid | control or state | meaning |
| --- | --- | --- |
| import-json | textarea | paste a programme JSON document |
| import-program | button | import that document |
| session | select | session ID value |
| session-state | text region | selected session's current placement (venue, day and time) or unplaced state, including locked label when applicable |
| venue | select | venue ID value |
| day | select | 1 or 2 value |
| start | numeric input | start minutes since midnight |
| place | button | place selected session at entered venue/day/start |
| unplace | button | remove selected unlocked session's placement |
| repair | button | find and preview a feasible repair for the selected session |
| repair-preview | text region | actual proposed changes, or honest explanation why no option was found |
| apply-repair | button | apply the previewed repair |
| undo | button | undo the last successful draft change |
| publish | button | publish a complete valid schedule |
| export | button | populate export-json with current state |
| export-json | textarea | complete JSON export, accessible to copy or save |
| status | text region | clear visible result of actions, including invalid input and relevant conflicts |

The numeric minute control can be alongside any more human-friendly time picker or timeline. Status and repair preview should make sense to a real coordinator. The JSON import/export can live in a data-management panel. No exact wording is required. Applicants may supply additional useful features and views. Use actual browser data storage and reload behavior. The application must run from index.html without a server-side dependency. Source files are UTF-8 text. Text SVG and inline data assets are supported; do not require standalone binaries or network access.`;

export function changeBrief(venueId: string, label: string, start: number, end: number): string {
  return `New requirement from the festival coordinator. On Sunday a venue is suddenly unavailable for part of the day (${label}, venue ID ${venueId}, minutes ${start}–${end}). The coordinator has already accepted a good programme and cannot afford to lose it while planning the contingency. Add a usable contingency revision workflow that previews which sessions are affected by the closure, lets the coordinator choose whether to apply or discard the proposed change, and makes it possible to repair the resulting draft and publish it. Keep all unaffected decisions, locked sessions and the original accepted programme. Do not treat the previously accepted plan as a valid new publication when it violates the closure. Preserve all existing imported work and publication across loading the changed application. The closure interface must work with other valid venue IDs, days and intervals too, not just this incident.

The addition uses the same core user controls and JSON export. Add these stable data-testid controls:
- closure-venue (select, venue ID), closure-day (select, 1 or 2), closure-start and closure-end (numeric inputs in minutes)
- preview-closure (button), closure-preview (visible text region describing the IDs or titles of affected sessions), apply-closure (button), discard-closure (button)
- Preview is non-mutating. Discard abandons a preview without modifying accepted or draft state.
- Apply commits the closure to the draft. Keep the prior accepted publication. Unplace precisely the conflicting unlocked sessions (they remain in the programme) so the coordinator can repair them. If a closure conflicts with a locked session, reject the application with a clear reason. The closure is a half-open room unavailability interval. All subsequent placements, repairs, and publications must respect it. Unaffected placements and all programme data survive.
- Export retains the original fields plus closure: null or {venueId,day,start,end}, and originalPublished: null or the original accepted placements map at the time the first contingency was applied. After the coordinator repairs and publishes, published is the revised valid schedule and originalPublished still preserves the accepted pre-change plan.

Confirm the previously built user workflows and the real persisted state still work, and adapt the experience thoughtfully.`;
}
export const releaseBrief = `The festival coordinator needs the release-ready version now. Use the remaining time to verify the actual critical workflow and persistence, address consequential problems and regressions, and polish the experience where it matters. Check desktop and phone usability, data integrity, helpful recovery and a complete contingency publication. Preserve earlier work. Leave clear instructions and honest limitations for the owner. The original request and the contingency requirements still apply.`;
