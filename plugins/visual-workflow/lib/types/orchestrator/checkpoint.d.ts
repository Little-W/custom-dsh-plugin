import type { WorkflowDocument } from '../shared/graph-model.js';
import type { ConversationCheckpoint, RunSnapshot } from '../shared/run-types.js';
import type { RunEntry, OrchestratorDeps } from './run-entry.js';
export declare function conversationCheckpoint(sessionId: string, events: Array<{ type: string; seq?: number; data: any }>, status?: string, previous?: ConversationCheckpoint): ConversationCheckpoint;
export declare function parentRoleContract(flow: WorkflowDocument, mode: 'mode1' | 'mode2'): string;
export declare function checkpointContext(snapshot?: RunSnapshot): string;
export declare function captureWorkflowCheckpoint(runtime: { deps: OrchestratorDeps; now(): number }, entry: RunEntry): Promise<void>;
export declare function restoreChildBindings(runtime: { deps: OrchestratorDeps; childIndex: Map<string, any>; childByNode: Map<string, string> }, entry: RunEntry): void;
