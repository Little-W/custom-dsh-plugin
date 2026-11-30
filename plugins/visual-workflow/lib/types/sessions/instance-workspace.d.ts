import type { ApiHost } from '../api/boundary.js';
export declare function instanceDirectory(ctx: any, host: ApiHost, sessionId: string): Promise<string | null>;
export declare function switchInstanceDirectory(ctx: any, host: ApiHost, sessionId: string, directory: unknown): Promise<void>;
