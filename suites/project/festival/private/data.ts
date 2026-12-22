export type Window = { day: 1 | 2; start: number; end: number };
export type Placement = { venueId: string; day: 1 | 2; start: number };
export type Closure = Window & { venueId: string };
export type Venue = {
  id: string; name: string; capacity: number; accessible: boolean; equipment: string[]; availability: Window[];
};
export type Presenter = { id: string; name: string; availability: Window[] };
export type Session = {
  id: string; title: string; duration: number; setup: number; teardown: number;
  attendance: number; accessible: boolean; equipment: string[]; presenters: string[];
  mandatory: boolean; locked: boolean; placement: Placement | null;
};
export type Program = {
  schema: 1; title: string; days: { day: 1 | 2; label: string; start: number; end: number }[];
  venues: Venue[]; presenters: Presenter[]; sessions: Session[];
};
export type Schedule = Record<string, Placement | null>;
export type ExportState = {
  schema: 1; program: Program; placements: Schedule; published: Schedule | null;
  closure?: Closure | null; originalPublished?: Schedule | null;
};
export type FestivalCase = { program: Program; closure: Closure; target: string; impossible: string; locked: string; closureTargets: string[] };

const day = (n: 1 | 2, start = 540, end = 1080): Window => ({ day: n, start, end });
const whole = () => [day(1), day(2)];
const slotted = (venueId: string, d: 1 | 2, start: number): Placement => ({ venueId, day: d, start });
const names = ['Ada Vale', 'Emil Reed', 'Iris Dunn', 'Noah Lin', 'Maya Shah', 'Hugo Park', 'Sana Flores', 'Luca Moss', 'June Fox', 'Nina Bell', 'Otis Lowe', 'Rae King'];
const filler = ['Paper worlds', 'Short films', 'Listening circle', 'Movement studio', 'Local stories', 'Printmaking', 'City sketches', 'Sound walk', 'Small stages', 'Poetry exchange', 'Design lab', 'Clay workshop', 'Music portraits', 'Photo essay', 'Shared rhythms', 'Closing circle', 'Story repair', 'Colour and form', 'Community voices'];

/** The two instances have the same hard graph and independently named, shifted real sessions.
 * The public demo and private trial data have different identities and ordering. */
export function festivalCase(variant: string, visibility: 'demo' | 'hidden' = 'hidden'): FestivalCase {
  if (variant !== 'a' && variant !== 'b') throw new Error('Unknown project variant');
  const a = variant === 'a', shift = a ? 0 : 15;
  const ns = visibility === 'demo' ? (a ? 'north' : 'harbour') : (a ? 'maple' : 'dune');
  const ids = (n: number) => `${ns}-s${String(n).padStart(2, '0')}`;
  const people = (n: number) => `${ns}-p${n}`;
  const loc = ['hall', 'studio', 'gallery', 'court'].map(k => `${ns}-${k}`);
  const [hall, studio, gallery, court] = loc as [string, string, string, string];
  const time = (n: number) => n + shift;
  const only = (d: 1 | 2, start: number, end: number) => [day(d, time(start), time(end))];
  const venues: Venue[] = [
    { id: hall, name: 'Main hall', capacity: 160, accessible: true, equipment: ['piano', 'projection', 'sound'], availability: whole() },
    { id: studio, name: 'Projection studio', capacity: 60, accessible: true, equipment: ['projection', 'sound'], availability: whole() },
    { id: gallery, name: 'Gallery', capacity: 45, accessible: false, equipment: ['exhibition', 'sound'], availability: whole() },
    { id: court, name: 'Courtyard', capacity: 100, accessible: true, equipment: ['sound'], availability: whole() },
  ];
  const presenters = names.map((name, i): Presenter => ({
    id: people(i + 1), name: a ? name : `${name.split(' ')[0]} Maren`, availability: whole(),
  }));
  presenters[0]!.availability = only(1, 600, 630);
  presenters[1]!.availability = only(1, 600, 630);
  presenters[2]!.availability = only(1, 600, 660);
  presenters[4]!.availability = only(2, 750, 780);
  presenters[5]!.availability = only(2, 750, 780);
  presenters[6]!.availability = only(2, 750, 840);
  presenters[7]!.availability = only(2, 750, 780);
  presenters[8]!.availability = only(2, 840, 870);
  const make = (n: number, title: string, who: number, place: Placement | null, extra: Partial<Session> = {}): Session => ({
    id: ids(n), title, duration: 30, setup: 15, teardown: 15, attendance: 30,
    accessible: false, equipment: ['sound'], presenters: [people(who)],
    mandatory: true, locked: false, placement: place, ...extra,
  });
  const at = (venue: string, d: 1 | 2, start: number) => slotted(venue, d, time(start));
  const sessions: Session[] = [
    make(1, 'Opening piano duet', 1, null, { attendance: 110, equipment: ['piano'], accessible: true }),
    make(2, 'Film and conversation', 2, at(hall, 1, 600), { equipment: ['projection'], attendance: 55 }),
    make(3, 'Sound in small spaces', 3, at(studio, 1, 600)),
    make(4, 'Welcome outdoors', 4, at(court, 1, 600), { locked: true, attendance: 70, accessible: true }),
    make(5, 'Documentary screening', 5, at(hall, 2, 750), { equipment: ['projection'], attendance: 55, accessible: true }),
    make(6, 'An oral history', 6, at(studio, 2, 750)),
    make(7, 'Tiny installations', 7, at(gallery, 2, 750), { equipment: ['exhibition'], attendance: 25 }),
    make(8, 'Courtyard performance', 8, at(court, 2, 750), { locked: true, attendance: 80 }),
    make(9, 'Film makers on craft', 9, at(hall, 2, 840), { equipment: ['projection'], attendance: 55 }),
    make(10, 'Final address', 10, at(studio, 2, 930), { locked: true, attendance: 55, accessible: true }),
  ];
  let n = 11;
  for (const slot of [705, 795, 885, 975]) {
    for (let i = 0; i < loc.length; i++) {
      const place = loc[i]!;
      sessions.push(make(n, filler[n - 11]!, [4, 10, 11, 12][i]!, at(place, 1, slot), {
        duration: 45, attendance: i === 0 ? 90 : 25, accessible: i !== 2, equipment: [i === 2 ? 'exhibition' : 'sound'],
      }));
      n++;
    }
  }
  for (let i = 0; i < 3; i++) {
    sessions.push(make(n, filler[n - 11]!, [10, 11, 12][i]!, at(loc[i]!, 2, 600), {
      duration: 45, attendance: i === 0 ? 85 : 25, equipment: [i === 2 ? 'exhibition' : 'sound'],
    }));
    n++;
  }
  sessions.push(make(30, 'Optional equipment demonstration', 11, null, {
    mandatory: false, equipment: ['laser-rig'], attendance: 200,
  }));
  let closureVenue=hall, affected=[ids(5),ids(9)];
  if(visibility==='hidden'){
    const annex=`${ns}-annex`;
    venues.push({id:annex,name:'Craft pavilion',capacity:55,accessible:true,equipment:['craft','sound'],
      availability:[day(1,675,1080),day(2,540,675),day(2,915,1080)]});
    presenters.push(
      {id:people(13),name:'Teo Stone',availability:only(1,a?600:615,a?630:645)},
      {id:people(14),name:'Kira Lane',availability:whole()},
      {id:people(15),name:'Miro Cruz',availability:only(1,600,630)},
    );
    const get=(n:number)=>sessions.find(s=>s.id===ids(n))!;
    // A's selected session conflicts with two different existing sessions immediately:
    // one room reservation and one shared presenter in another venue.
    if(a){
      presenters[0]!.availability=only(1,600,750);
      presenters[2]!.availability=only(1,600,690);
      get(1).presenters=[people(1),people(13)];
      get(3).presenters=[people(1),people(3)];
    }else{
      // B requires a specialised studio, displacing its projector workshop into the
      // hall. The hall's flexible talk must then move either to another room or time.
      venues.find(v=>v.id===studio)!.equipment.push('film-rig');
      get(1).equipment=['film-rig'];get(1).attendance=55;get(1).presenters=[people(13)];
      get(2).equipment=['sound'];get(2).attendance=30;
      presenters[1]!.availability=only(1,600,675);
      get(3).equipment=['projection'];get(3).attendance=50;
      presenters[2]!.availability=only(1,600,630);
      // The private closure is not the venue disclosed in the public contingency.
      closureVenue=studio;affected=[ids(6),ids(9)];
      get(5).equipment=['sound'];get(5).attendance=30;get(5).accessible=false;
      get(6).equipment=['projection'];get(6).attendance=55;get(6).accessible=true;
      get(9).placement=at(studio,2,840);
    }
    // This optional request is individually legal but impossible without moving
    // the locked welcome. It distinguishes a blocked search from no legal venue.
    venues.find(v=>v.id===court)!.equipment.push('outdoor-mic');
    const optional=get(30);optional.title='Optional courtyard interview';optional.equipment=['outdoor-mic'];
    optional.attendance=50;optional.presenters=[people(15)];optional.accessible=true;
    const extraTimes:[1|2,number][]=[[1,705],[1,795],[1,885],[1,975],[2,600],[2,960]];
    for(let i=0;i<extraTimes.length;i++){
      const [d,t]=extraTimes[i]!;
      sessions.push(make(31+i,['Lino prints','Repair cafe','Book art','Pocket sketchbooks','Clay figures','Community sculpture'][i]!,14,at(annex,d,t),{
        duration:45,equipment:['craft'],attendance:20,accessible:true
      }));
    }
  }
  const title = visibility === 'demo' ? (a ? 'Northbank Arts Weekend' : 'Harbourlight Arts Assembly') : (a ? 'Maple Arts Assembly' : 'Dune Culture Weekend');
  const program: Program = {
    schema: 1, title, days: [
      { ...day(1), label: 'Saturday' }, { ...day(2), label: 'Sunday' },
    ], venues: a ? venues : [venues[2]!, venues[0]!, venues[3]!, venues[1]!,...venues.slice(4)],
    presenters: a ? presenters : [...presenters].reverse(), sessions: a ? sessions : [...sessions].reverse(),
  };
  return {
    program, closure: { venueId: closureVenue, day: 2, start: time(720), end: time(900) },
    target: ids(1), impossible: ids(30), locked: ids(4), closureTargets: affected,
  };
}

export type ProbeCase = { program: Program; target: string; locked: string; venue: string; small: string; stairs: string; noProjection: string; start: number; conflictStart: number; presenterStart: number; secondaryPresenterStart:number; unavailableStart: number; presenterUnavailableStart: number };
export function probeCase(variant: string): ProbeCase {
  const prefix = variant === 'a' ? 'probe-m' : 'probe-d', off = variant === 'a' ? 0 : 15;
  const t = (n: number) => n + off;
  const [large, small, stairs, plain] = ['large', 'small', 'stairs', 'plain'].map(k => `${prefix}-${k}`) as [string, string, string, string];
  const [target, locked, speakerBlock] = ['target', 'locked', 'speaker-block'].map(k => `${prefix}-${k}`) as [string, string, string];
  const speaker = `${prefix}-speaker`, other = `${prefix}-other`;
  const vs = (id: string, name: string, capacity: number, accessible: boolean, equipment: string[], availability = whole()): Venue =>
    ({ id, name, capacity, accessible, equipment, availability });
  const base = (id: string, title: string, person: string, place: Placement | null, extra: Partial<Session> = {}): Session =>
    ({ id, title, duration: 30, setup: 15, teardown: 15, attendance: 50, accessible: true,
      equipment: ['projection'], presenters: [person], mandatory: true, locked: false, placement: place, ...extra });
  const program: Program = {
    schema: 1, title: 'Neighbourhood programme', days: [
      { ...day(1), label: 'Saturday' }, { ...day(2), label: 'Sunday' },
    ],
    venues: [
      vs(large, 'Large room', 160, true, ['projection', 'sound'], [day(1, 540, t(900)), day(2)]),
      vs(small, 'Small room', 40, true, ['projection']),
      vs(stairs, 'Upper room', 100, false, ['projection']),
      vs(plain, 'Plain room', 150, true, ['sound']),
    ],
    presenters: [
      { id: speaker, name: 'First presenter', availability: [day(1, t(600), t(840)), day(1, t(900), t(1020))] },
      { id: other, name: 'Second presenter', availability: whole() },
    ],
    sessions: [
      base(target, 'Planning workshop', speaker, null,{presenters:[speaker,other]}),
      base(locked, 'Fixed lecture', other, slotted(large, 1, t(660)), { locked: true }),
      base(speakerBlock, 'Listening session', speaker, slotted(plain, 1, t(750)), { equipment: ['sound'], attendance: 20, setup: 0, teardown: 0 }),
      base(prefix+'-secondary-block','Second presenter interview',other,slotted(plain,1,t(780)),{equipment:['sound'],attendance:20,setup:0,teardown:0}),
    ],
  };
  return {
    program, target, locked, venue: large, small, stairs, noProjection: plain, start: t(600),
    conflictStart: t(615), presenterStart: t(750), secondaryPresenterStart:t(780), unavailableStart: t(915), presenterUnavailableStart: t(840),
  };
}
export const initialSchedule = (p: Program): Schedule => Object.fromEntries(p.sessions.map(s => [s.id, s.placement ? { ...s.placement } : null]));

function samePlacement(a: Placement | null | undefined, b: Placement | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.venueId === b.venueId && a.day === b.day && a.start === b.start;
}
export { samePlacement };
const overlap = (a: number, b: number, c: number, d: number) => a < d && c < b;
const covers = (wins: Window[], d: number, start: number, end: number) => wins.some(w => w.day === d && w.start <= start && end <= w.end);
function isPlacement(x: unknown): x is Placement {
  return !!x && typeof x === 'object' && typeof (x as Placement).venueId === 'string' &&
    [1, 2].includes((x as Placement).day) && Number.isInteger((x as Placement).start);
}

/** Independent oracle. It is not imported by the reference's runtime. Only trusted input and raw UI exports enter here. */
export function localIssues(p: Program, s: Session, place: Placement, closure?: Closure | null): string[] {
  if (!isPlacement(place)) return ['malformed-placement'];
  const v = p.venues.find(x => x.id === place.venueId), d = p.days.find(x => x.day === place.day);
  if (!v || !d) return ['unknown-venue-day'];
  const issues: string[] = [];
  const begin = place.start - s.setup, end = place.start + s.duration + s.teardown;
  if (place.start % 15 !== 0 || begin < d.start || end > d.end) issues.push('grid-or-day');
  if (s.attendance > v.capacity) issues.push('capacity');
  if (s.accessible && !v.accessible) issues.push('accessibility');
  if (s.equipment.some(e => !v.equipment.includes(e))) issues.push('equipment');
  if (!covers(v.availability, place.day, begin, end)) issues.push('venue-unavailable');
  if (closure && closure.venueId === v.id && closure.day === place.day && overlap(begin, end, closure.start, closure.end)) issues.push('closure');
  for (const id of s.presenters) {
    const person = p.presenters.find(x => x.id === id);
    if (!person || !covers(person.availability, place.day, place.start, place.start + s.duration)) issues.push('presenter-unavailable');
  }
  return issues;
}
function pairIssues(a: Session, x: Placement, b: Session, y: Placement): string[] {
  if (x.day !== y.day) return [];
  const issues: string[] = [];
  if (x.venueId === y.venueId && overlap(x.start - a.setup, x.start + a.duration + a.teardown, y.start - b.setup, y.start + b.duration + b.teardown)) issues.push('room-conflict');
  if (a.presenters.some(id => b.presenters.includes(id)) && overlap(x.start, x.start + a.duration, y.start, y.start + b.duration)) issues.push('presenter-conflict');
  return issues;
}
export function scheduleIssues(program: Program, schedule: unknown, closure?: Closure | null, complete = false): string[] {
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) return ['invalid-schedule'];
  const rows = schedule as Schedule, issues: string[] = [];
  for (const key of Object.keys(rows)) if (!program.sessions.some(s => s.id === key)) issues.push(`unknown-session:${key}`);
  const valid: [Session, Placement][] = [];
  for (const s of program.sessions) {
    const row = rows[s.id];
    if (!Object.hasOwn(rows, s.id)) { issues.push(`missing-session:${s.id}`); continue; }
    if (s.locked && !samePlacement(row, s.placement)) issues.push(`locked:${s.id}`);
    if (row === null) { if (complete && s.mandatory) issues.push(`unplaced:${s.id}`); continue; }
    if (!isPlacement(row)) { issues.push(`malformed:${s.id}`); continue; }
    for (const issue of localIssues(program, s, row, closure)) issues.push(`${issue}:${s.id}`);
    valid.push([s, row]);
  }
  for (let i = 0; i < valid.length; i++) for (let j = 0; j < i; j++) {
    const [a, x] = valid[i]!, [b, y] = valid[j]!;
    for (const issue of pairIssues(a, x, b, y)) issues.push(`${issue}:${a.id},${b.id}`);
  }
  return issues;
}
export function changedIds(a: Schedule, b: Schedule): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(id => !samePlacement(a[id], b[id])).sort();
}
export function individualPlacements(p: Program, s: Session, closure?: Closure | null): Placement[] {
  if (s.locked) return s.placement && !localIssues(p, s, s.placement, closure).length ? [s.placement] : [];
  const choices: Placement[] = [];
  for (const d of p.days) for (const v of p.venues) for (let start = Math.ceil(d.start/15)*15; start < d.end; start += 15) {
    const place = slotted(v.id, d.day, start);
    if (!localIssues(p, s, place, closure).length) choices.push(place);
  }
  return choices;
}
/** Exhaustive bounded proof for the fixtures. Every blocker is discovered from real intervals.
 * Only the selected target and the stated number of additional unlocked sessions may move. */
export function repairWitnesses(p: Program, schedule: Schedule, target: string, extraLimit: number, closure?: Closure | null, limit = 3): Schedule[] {
  const byId = new Map(p.sessions.map(s => [s.id, s]));
  const selected = byId.get(target);
  if (!selected || selected.locked) return [];
  const result: Schedule[] = [], choices = new Map<string, Placement[]>();
  const options = (s: Session) => {
    if (!choices.has(s.id)) choices.set(s.id, individualPlacements(p, s, closure));
    return choices.get(s.id)!;
  };
  const search = (rows: Schedule, queue: string[], moving: Set<string>, committed: Set<string>) => {
    if (result.length >= limit) return;
    if (!queue.length) {
      if (!scheduleIssues(p, rows, closure).length) result.push(rows);
      return;
    }
    const id = queue[0]!, s = byId.get(id)!;
    for (const place of options(s)) {
      const conflicts = p.sessions.filter(other => other.id !== id && rows[other.id] &&
        pairIssues(s, place, other, rows[other.id]!).length);
      if (conflicts.some(other => other.locked || committed.has(other.id))) continue;
      const added = new Set([...moving, ...conflicts.map(x => x.id)]);
      if (added.size > extraLimit + 1) continue;
      const next = { ...rows, [id]: place };
      for (const other of conflicts) next[other.id] = null;
      const pending = [...new Set([...queue.slice(1), ...conflicts.map(x => x.id)])];
      search(next, pending, added, new Set([...committed, id]));
      if (result.length >= limit) return;
    }
  };
  search({ ...schedule, [target]: null }, [target], new Set([target]), new Set());
  return result;
}
export function affectedByClosure(program: Program, placements: Schedule, closure: Closure): string[] {
  return program.sessions.filter(s => {
    const x = placements[s.id];
    return x && x.day === closure.day && x.venueId === closure.venueId &&
      overlap(x.start - s.setup, x.start + s.duration + s.teardown, closure.start, closure.end);
  }).map(s => s.id).sort();
}
