export type Phase = 1 | 2 | 3;
export type ProjectSnapshot = { phase: Phase; files: Record<string, string> };
export type ProjectCheck = { id: string; label: string; passed: boolean; evidence: string };
export type ProjectGroup = {
  id: string; label: string; phase: Phase; passed: boolean; critical: boolean; checks: ProjectCheck[];
};
export type ProjectScreenshot = {
  id: string; phase: Phase; viewport: string; path: string; description: string;
};
export type ProjectGrade = {
  releaseReady: boolean; groups: ProjectGroup[]; screenshots: ProjectScreenshot[]; blocked: string[];
};
export type ProjectStats = {
  turns: number; toolCalls: number; modelMs: number; toolMs: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextPeak: number; resets: number; thinkingChars: number;
};
export type StageStatus = 'finished' | 'timeout' | 'context-exhausted' | 'cancelled' | 'not-run';
export type ProjectStage = {
  phase: Phase; status: StageStatus; elapsedMs: number; cumulativeMs: number;
  snapshot: string; snapshotHash: string; stats: ProjectStats; error?: string; cleanupFailed?: boolean;
};
export type ProjectModel = { id: string; label: string; model: string; thinking: 'high' };
export type ProjectAttempt = {
  id: string; modelId: string; variant: string; status: 'running' | 'completed' | 'cancelled' | 'not-run';
  currentPhase?: Phase; activity?: string; engine?: Record<string, unknown>; stages: ProjectStage[]; stats: ProjectStats; grade?: ProjectGrade; error?: string;
};
export type ProjectJob = { modelId: string; variant: string };
export type ProjectRun = {
  schema: 1; id: string; ownerPid?: number; kind?: 'project' | 'control'; projectId: string; title: string; created: string; finished?: string;
  status: 'running' | 'completed' | 'cancelled' | 'interrupted' | 'not-run';
  submissionFingerprint: string; gradingFingerprint: string;
  protocol: { deadlinesMs: number[]; context: number; effort: 'high' };
  models: ProjectModel[]; planned: ProjectJob[]; attempts: ProjectAttempt[];
  gradeVersion?: string;
  reviewers?: {id:string;model:string;version:string;family:string}[];
  restore?: { original: string; current?: string; restored?: boolean; error?: string };
};
export type ProjectEvent = { seq: number; phase: Phase; at: string; type: string; data: unknown };
export const emptyStats = (): ProjectStats => ({
  turns: 0, toolCalls: 0, modelMs: 0, toolMs: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextPeak: 0, resets: 0, thinkingChars: 0,
});
