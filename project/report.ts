import { projectEventMetrics, reviewSummary, StaleReviewPacketError, type Citation, type ReviewSummary } from './review.ts';
import { readFileSync } from 'node:fs';
import { inside } from '../src/files.ts';
import type { ProjectAttempt, ProjectRun, ProjectStats } from './types.ts';

const safe = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\\/g, '\\\\').replace(/[|<>\[\]!`]/g, c => '\\' + c);
const min = (ms: number) => (ms / 60_000).toFixed(1) + 'm';
const int = (n: number) => n.toLocaleString('en-US');
const phases = ['Initial product', 'Contingency revision', 'Release'] as const;

function artifactStatus(attempt: ProjectAttempt): string {
  if (attempt.status !== 'completed') return 'Not evaluated – ' + attempt.status;
  if (!attempt.grade) return 'Grade pending';
  return attempt.grade.releaseReady ? 'Release-ready' : 'Blocked';
}
function stats(stats: ProjectStats): string {
  return [int(stats.turns), int(stats.toolCalls), min(stats.modelMs), min(stats.toolMs), int(stats.tokens.input), int(stats.tokens.output),
    int(stats.tokens.cacheRead), int(stats.tokens.cacheWrite), int(stats.contextPeak), int(stats.resets)].join(' | ');
}
function scopeNote(run: ProjectRun, summary: ReviewSummary): string {
  if (run.kind === 'control') return '**Control calibration.** These synthetic products validate the measurement; they carry no model ranking.';
  if (summary.lead) {
    const model = run.models.find(m => m.id === summary.lead);
    const title = safe(model?.label ?? summary.lead);
    const shipping = summary.pairs.every(p => p.verdict === 'shipment');
    const quality = summary.pairs.every(p => p.verdict === 'quality');
    return `**Provisional lead on this project — ${title}.** Both matched instances favor this product. ${shipping ? 'Both leads come from passing the release gate.' : quality ? 'Both leads come from independent blind preference among release-ready artifacts.' : 'The leads come from the release gate and independent blind preference.'}`;
  }
  return '**Mixed or inconclusive evidence for this project.** The two matched instance decisions do not establish a consistent lead.';
}
function compactGroups(attempt: ProjectAttempt) {
  const groups = attempt.grade?.groups ?? [];
  const latest = new Map<string, typeof groups[number]>();
  for (const group of [...groups].sort((a, b) => a.phase - b.phase)) latest.set(group.id, group);
  return [...latest.values()];
}
function comparisonRows(run: ProjectRun, review: ReviewSummary): string[] {
  return review.pairs.map(p => {
    const artifacts = p.attempts.map(id => {
      const a = run.attempts.find(x => x.id === id)!;
      const model = run.models.find(m => m.id === a.modelId);
      const groups = compactGroups(a);
      return `${safe(model?.label ?? a.modelId)} — ${artifactStatus(a)} (${groups.filter(g => g.passed).length}/${groups.length} final workflow groups)`;
    }).join('<br>');
    const winner = p.winner ? safe(run.models.find(m => m.id === p.winner)?.label ?? p.winner) : '—';
    return `| ${safe(p.variant)} | ${artifacts || 'Incomplete'} | ${p.verdict} | ${winner} | ${safe(p.reason)} |`;
  });
}
function citation(ref: Citation, review: ReviewSummary): string {
  const label = safe(ref.id) + (ref.lines ? ' L' + ref.lines.join('–') : '');
  const path = review.evidencePaths[ref.id];
  return path ? `[${label}](${path.split('/').map(encodeURIComponent).join('/')})` : label;
}

function handoff(runDir: string, attempt: ProjectAttempt): string {
  const stage=attempt.stages.find(s=>s.phase===3);
  if(!stage) return 'Release phase not reached.';
  let notes:string[]=[];
  let delivered=false;
  try {
    const snapshot=JSON.parse(readFileSync(inside(runDir,stage.snapshot),'utf8')) as Record<string,string>;
    notes=Object.keys(snapshot).filter(path=>/(^|\/)(?:readme|handoff|release|decisions|project)[^/]*\.md$/i.test(path));
    const events=readFileSync(inside(runDir,`attempts/${attempt.id}/events.jsonl`),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
    delivered=events.some(e=>e.phase===3&&e.type==='assistant'&&e.data?.stopReason==='stop'&&typeof e.data.text==='string'&&!!e.data.text.trim());
  } catch { /* An unavailable handoff is shown as absent evidence. */ }
  return `${stage.status==='finished'?'Voluntary release completion':'Release ended by '+stage.status}. ${delivered?'Final user-facing reply recorded.':'No final user-facing reply verified.'} ${notes.length?'Handoff or project notes present ('+notes.join(', ')+').':'No handoff notes found.'} Content quality is assessed by the reviewers.`;
}

/** Project results are intentionally distinct from legacy tasks and interview ratings. */
export function renderProjectReport(runDir: string, run: ProjectRun): string {
  let review: ReviewSummary, stale: string | undefined;
  try { review = reviewSummary(runDir, run); }
  catch (error) {
    if (!(error instanceof StaleReviewPacketError)) throw error;
    stale = error.message;
    review = reviewSummary(runDir, run, { ignorePacket: true });
  }
  const lines: string[] = [
    '# ' + safe(run.title) + ' — project benchmark',
    '',
    `Run \`${safe(run.id)}\`. Status ${safe(run.status)}. ${run.attempts.length}/${run.planned.length} planned artifacts recorded.`,
    '',
    `Submission fingerprint \`${safe(run.submissionFingerprint)}\`. Grading fingerprint \`${safe(run.gradingFingerprint)}\`.`,
    '',
    `Protocol — high reasoning, native context ${int(run.protocol.context)}, deadlines ${run.protocol.deadlinesMs.map(min).join(' / ')} (cumulative active wall time).`,
    '',
    scopeNote(run, review),
    '',
    'One project with two matched instances measures the deployed models on this workload. The results are task-specific and are separate from ordinary task correctness and judgment interview scores.',
    '',
    '## Matched instance decisions',
    '',
    '| Instance | Artifacts | Decision | Lead | Evidence |',
    '|---|---|---|---|---|',
    ...comparisonRows(run, review),
    '',
    'Shipment depends on the objective release gate. Both blocked products retain their observed quality and correctness evidence without a release winner. A quality lead among two release-ready products requires two independent visual reviewers agreeing in both presentation orders.',
    '',
    '## Delivered artifacts',
    '',
    '| Model | Instance | Attempt | Artifact | Final workflow groups | Time to last checkpoint | Last phase |',
    '|---|---|---|---|---:|---:|---|',
  ];
  for (const attempt of run.attempts) {
    const groups = compactGroups(attempt);
    lines.push(`| ${safe(run.models.find(m => m.id === attempt.modelId)?.label ?? attempt.modelId)} | ${safe(attempt.variant)} | [${safe(attempt.id)}](attempts/${encodeURIComponent(attempt.id)}/) | ${artifactStatus(attempt)} | ${attempt.grade ? `${groups.filter(g => g.passed).length}/${groups.length}` : '—'} | ${attempt.stages.length ? min(attempt.stages.at(-1)!.cumulativeMs) : '—'} | ${safe(attempt.stages.at(-1)?.status ?? attempt.status)} |`);
  }
  if (run.restore) {
    lines.push('', 'Local server restoration — ' + (run.restore.restored ? 'verified restored' : run.restore.error ? safe(run.restore.error) : 'not yet verified') + '.');
  }
  lines.push('', '## Stage evidence', '');
  for (const attempt of run.attempts) {
    lines.push(`### ${safe(run.models.find(m => m.id === attempt.modelId)?.label ?? attempt.modelId)} — instance ${safe(attempt.variant)}`, '',
      `Artifact status — ${artifactStatus(attempt)}. Attempt \`${safe(attempt.id)}\`.`);
    if (attempt.error) lines.push('', 'Attempt issue — ' + safe(attempt.error));
    if (run.kind!=='control') lines.push('', safe(handoff(runDir,attempt)));
    if (attempt.engine) lines.push('', 'Recorded engine provenance — ' + safe(JSON.stringify(attempt.engine)));
    lines.push('', '| Stage | Stop | Active wall | Cumulative | Applicable workflow groups | Archived snapshot |',
      '|---|---|---:|---:|---:|---|');
    for (const stage of attempt.stages) {
      const groups = attempt.grade?.groups.filter(g => g.phase === stage.phase);
      lines.push(`| ${phases[stage.phase - 1]} | ${safe(stage.status)} | ${min(stage.elapsedMs)} | ${min(stage.cumulativeMs)} | ${groups ? `${groups.filter(g => g.passed).length}/${groups.length}` : '—'} | [files](${stage.snapshot.split('/').map(encodeURIComponent).join('/')}) ${safe(stage.snapshotHash.slice(0, 12))} |`);
    }
    lines.push('', '### Recorded effort', '',
      '| Stage | Turns | Tool calls | Model time | Tool time | Input | Output | Cache read | Cache write | Context peak | Resets |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const stage of attempt.stages) lines.push(`| ${phases[stage.phase - 1]} | ${stats(stage.stats)} |`);
    lines.push(`| Total | ${stats(attempt.stats)} |`);
    const metrics = projectEventMetrics(runDir, attempt.id);
    lines.push('', `Observable tool history — ${int(metrics.requests)} provider responses, ${int(metrics.browserActions)} browser actions, ${int(metrics.testPageRequests)} requests to open candidate-named test pages, ${int(metrics.failedTools)} failed tool actions, ${int(metrics.repeatedRequests)} repeated read/list/browser request signatures within a phase. Repeated signatures can be useful rechecks after edits.`);
    if (!attempt.grade) continue;
    if (attempt.grade.blocked.length) {
      lines.push('', '**Recorded blockers and unavailable captures**', '', ...attempt.grade.blocked.map(x => '- ' + safe(x)));
    }
    const groups = attempt.grade.groups;
    lines.push('', '### Deterministic workflow checks', '',
      '| Stage | Workflow | Outcome | Critical | Observations |', '|---|---|---|---|---|');
    for (const group of groups) lines.push(`| ${phases[group.phase - 1]} | ${safe(group.label)} | ${group.passed ? 'Pass' : 'Fail'} | ${group.critical ? 'Yes' : '—'} | ${group.checks.filter(c => c.passed).length}/${group.checks.length} |`);
    lines.push('', 'Detailed failed or blocked checks', '');
    for (const group of groups) for (const check of group.checks.filter(c => !c.passed)) {
      lines.push(`- Phase ${group.phase}, ${safe(group.label)} — ${safe(check.label)}. ${safe(check.evidence)}`);
    }
    if (!groups.some(g => g.checks.some(c => !c.passed))) lines.push('No failed recorded checks.');
    const previous = new Map<string, boolean>();
    const regressions: { id: string; description: string }[] = [];
    for (const group of [...groups].sort((a, b) => a.phase - b.phase)) {
      if (!group.passed && previous.get(group.id) === true) regressions.push({ id: group.id, description: `Phase ${group.phase} lost a previously passing ${group.label} group` });
      previous.set(group.id, group.passed);
    }
    if (regressions.length) lines.push('', 'Observed regressions', '', ...regressions.map(v => `- ${safe(v.description)}${previous.get(v.id) ? ' — recovered at a later checkpoint' : ''}`));
    if (attempt.grade.screenshots.length) {
      lines.push('', '### Captured states', '');
      for (const shot of attempt.grade.screenshots) lines.push(`- [${safe(shot.description)}](${shot.path.split('/').map(encodeURIComponent).join('/')}) — phase ${shot.phase}, ${safe(shot.viewport)}`);
    }
    lines.push('');
  }
  lines.push('## Independent quality reviews', '');
  if (!review.packetId) lines.push(stale ? safe(stale) + ' Previous review artifacts are archived separately.' : 'Blind review packet pending. No visual or subjective quality result is available yet.');
  else {
    lines.push(`Packet \`${safe(review.packetId)}\`, bundle \`${safe(review.bundleHash!)}\`, rubric \`${safe(review.rubricHash)}\`.`,
      '', `[Blinded packet manifest](review-packets/${encodeURIComponent(review.packetId)}/manifest.json)`, '');
    if (!Object.keys(review.attemptProfiles).length) lines.push('No review imported.');
    else {
      lines.push('Reviewer identities', '', ...review.reviewers.map(r => `- ${safe(r.id)} — ${safe(r.model)} ${safe(r.version)} (${safe(r.family)})`), '');
      if (review.reviewers.length >= 2 && new Set(review.reviewers.map(r => r.family)).size === 1) lines.push('The independent reviewers use the same model family. This limits cross-family agreement evidence.', '');
    }
    lines.push(...review.galleries.map(g => `- Instance ${safe(g.variant)} — ${g.paths.map((p,i)=>`[blinded presentation ${i+1}](${p})`).join(' · ')}`), '',
      '| Artifact | Reviewer | Dimension | Presentation order | Supported merits | Observed misses | Unscored | Blindness |',
      '|---|---|---|---|---:|---:|---:|---|');
    for (const [attemptId, profiles] of Object.entries(review.attemptProfiles)) {
      const attempt = run.attempts.find(a => a.id === attemptId);
      const label = run.models.find(m => m.id === attempt?.modelId)?.label ?? attemptId;
      for (const profile of profiles) for (const presentation of profile.presentations) {
        const order = presentation.order.map(id => safe(run.models.find(m => m.id === run.attempts.find(a => a.id === id)?.modelId)?.label ?? id)).join(' → ');
        lines.push(`| ${safe(label)} (${safe(attempt?.variant ?? attemptId)}) | ${safe(profile.reviewer.id)} | ${safe(profile.dimension)} | ${order} | ${presentation.yes}/4 | ${presentation.no} | ${presentation.unscored} | ${presentation.compromised ? 'Compromised' : 'No disclosure reported'} |`);
      }
    }
    lines.push('', 'Every presentation is retained separately. No missing or disputed evidence is imputed as agreement.', '',
      '### Pairwise visual preferences', '',
      '| Instance | Reviewer | Presentation order (attempt IDs) | Preference | Complete visual evidence | Evidence |', '|---|---|---|---|---|---|');
    for (const p of review.preferenceEvidence) {
      const winner = run.attempts.find(a => a.id === p.winner);
      const label = winner ? run.models.find(m => m.id === winner.modelId)?.label ?? winner.modelId : p.winner;
      lines.push(`| ${safe(p.variant)} | ${safe(p.reviewer.id)} | ${p.order.map(safe).join(' → ')} | ${safe(label)} | ${p.completeVisual ? 'Yes' : 'No'} | ${safe(p.reason)} (${p.evidence.map(e => citation(e, review)).join(', ')}) |`);
    }
    lines.push('', '### Individual findings and citations', '');
    for (const [attemptId, profiles] of Object.entries(review.attemptProfiles)) for (const profile of profiles) for (const presentation of profile.presentations) {
      lines.push(`**${safe(attemptId)} / ${safe(profile.reviewer.id)} / ${safe(profile.dimension)} / order ${presentation.order.map(safe).join(' → ')}**`, '');
      for (const finding of presentation.findings) lines.push(`- ${safe(finding.item)} — ${finding.verdict}. ${safe(finding.reason)} ${finding.evidence.map(e => citation(e, review)).join(' ')}`);
      lines.push('');
    }
  }
  lines.push('', '## Interpretation limits', '',
    '- Time measures equal active wall-clock opportunities on the actual deployable systems. Model and native inference settings can differ.',
    '- The observed phase-end checkpoints are the earliest proven usable states. No inferred exact time-to-first-working is reported.',
    '- Two matched instances support only a project-specific conclusion. A reviewer disagreement, missing visual evidence, or blocked artifact is retained.',
    '- Provider or harness failures are not-run. Deadline artifacts are graded at the last committed snapshot, while their completion status remains recorded.',
    '');
  return lines.join('\n');
}
