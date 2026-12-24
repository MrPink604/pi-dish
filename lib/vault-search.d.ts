// Generated from src/core/vault-search.ts; edit that source and run npm run build:core.
export interface VaultPreviewField {
    readonly field: string;
    readonly kind: 'text' | 'boolean';
    readonly value: string;
}
export interface VaultSearchItem {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly uris: readonly string[];
    readonly fields: readonly string[];
    readonly username?: string;
    readonly folder?: string;
    readonly previewFields?: readonly VaultPreviewField[];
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
export declare function decodeVaultSearchPayload(parsed: unknown, allowRich?: boolean): VaultSearchReply | null;
export declare function decodeVaultSearchReply(stdout: string): VaultSearchReply | null;
export declare function createVaultSearch(rootDirectory: string, options?: VaultSearchOptions): (text: string) => Promise<VaultSearchResult>;
