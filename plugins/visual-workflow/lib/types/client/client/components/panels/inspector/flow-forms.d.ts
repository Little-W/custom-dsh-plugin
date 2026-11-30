import type { Dict } from '../../../i18n.js';
export declare function LinePanel({ data, copy, onPatch }: {
    data: Record<string, unknown>;
    copy: Dict;
    onPatch(patch: Record<string, unknown>): void;
}): import("react").JSX.Element;
export declare function WorkflowForm({ data, copy, isService, flowMeta, onPatch, remote }: {
    data: Record<string, unknown>;
    copy: Dict;
    remote?: { call(endpoint: string, args?: Record<string, unknown>, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<unknown> };
    isService: boolean;
    flowMeta: {
        nodeCount: number;
        revision: number;
    };
    onPatch(patch: Record<string, unknown>): void;
}): import("react").JSX.Element;
