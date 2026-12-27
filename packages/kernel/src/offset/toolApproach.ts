// packages/kernel/src/offset/toolApproach.ts
//
// The one term the milling-tool compensation (toolRelief.ts) and its
// independent measurement (toolAccess.ts) share. It has its own file so that
// neither imports the other.

/** How the machine presents the tool — ADR-028 section 1. */
export type ToolApproach = 'tilting' | 'axisParallel';
