// Generated from src/core/vault-search.ts; edit that source and run npm run build:core.
export interface VaultSearchItem {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly uris: readonly string[];
    readonly fields: readonly string[];
}
export interface VaultSearchReply {
    readonly results: readonly VaultSearchItem[];
    readonly truncated: boolean;
}
export type VaultSearchResult = {
    readonly ok: true;
    readonly value: VaultSearchReply;
} | {
    readonly ok: false;
    readonly status: 429 | 502;
    readonly error: string;
};
export interface VaultSearchOptions {
    readonly scriptPath?: string;
    readonly timeoutMs?: number;
    readonly maxBuffer?: number;
    readonly env?: () => NodeJS.ProcessEnv;
}
export declare function decodeVaultSearchReply(stdout: string): VaultSearchReply | null;
export declare function createVaultSearch(rootDirectory: string, options?: VaultSearchOptions): (text: string) => Promise<VaultSearchResult>;
