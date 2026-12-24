// Generated from src/core/vault-attachments.ts; edit that source and run npm run build:core.
import { type VaultField } from './helper-refs';
export declare const VAULT_ATTACHMENTS_FILE = "attachments.json";
export declare const VAULT_ATTACHMENTS_CAPABILITY = "vaultAttachmentsV1";
export declare const MAX_VAULT_ATTACHMENTS = 100;
export declare const ATTACHABLE_HARNESSES: ReadonlySet<string>;
export interface VaultAttachment {
    readonly id: string;
    readonly hostId: string;
    readonly sessionId: string;
    readonly nativeId: string;
    readonly sessionName: string | null;
    readonly device: {
        readonly name: string;
        readonly fingerprint: string;
    };
    readonly itemId: string;
    readonly item: string;
    readonly fields: readonly VaultField[];
    readonly createdAt: number;
    readonly expiresAt: number | null;
    uses: number;
    lastUsedAt: number | null;
}
export type VaultAttachmentInput = Omit<VaultAttachment, 'id' | 'uses' | 'lastUsedAt'>;
export interface DecodedAttachRequest {
    readonly hostId: string;
    readonly sessionId: string;
    readonly nativeId: string;
    readonly sessionName: string | null;
    readonly fingerprint: string;
    readonly itemId: string;
    readonly item: string;
    readonly fields: readonly VaultField[];
    readonly ttlSec: 3600 | 86400 | null;
}
export interface VaultAttachmentMatchQuery {
    readonly fingerprint: string;
    readonly nativeId: string;
    readonly itemId: string;
    readonly fields: readonly VaultField[];
}
export type AttachmentResult<T> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly status: 400 | 404 | 409 | 500;
    readonly error: string;
};
export interface VaultAttachmentsStore {
    list(): readonly VaultAttachment[];
    canFit(nativeId: string, fingerprint: string, itemId: string): boolean;
    attach(input: VaultAttachmentInput, options?: {
        readonly merge?: boolean;
    }): AttachmentResult<VaultAttachment>;
    remove(id: string): AttachmentResult<VaultAttachment>;
    match(query: VaultAttachmentMatchQuery): VaultAttachment | null;
    recordUse(id: string, at: number): void;
}
export declare function decodeAttachRequest(body: unknown): AttachmentResult<DecodedAttachRequest>;
export declare function createVaultAttachments(ports: {
    file(): string;
    now(): number;
}): VaultAttachmentsStore;
