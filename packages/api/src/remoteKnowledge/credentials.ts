import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { RemoteKnowledgeError } from './config';

export function ontologyCredentialKey(): Buffer {
  const key = process.env.LOREPIER_ONTOLOGY_CREDENTIAL_KEY ?? '';
  if (!/^[a-f\d]{64}$/i.test(key)) {
    throw new RemoteKnowledgeError(503, 'ONTOLOGY_CREDENTIAL_KEY_REQUIRED');
  }
  return Buffer.from(key, 'hex');
}

type CredentialKind = 'api' | 'assets' | 'owner';

function context(tenantId: string, id: string, kind: CredentialKind) {
  return Buffer.from(JSON.stringify([tenantId, id, kind]), 'utf8');
}

export function sealOntologyCredential(
  key: Buffer,
  value: string,
  tenantId: string,
  id: string,
  kind: CredentialKind,
): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(context(tenantId, id, kind));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function openOntologyCredential(
  value: string,
  tenantId: string,
  id: string,
  kind: CredentialKind,
): string {
  const data = Buffer.from(value, 'base64url');
  if (data.length <= 28) throw new RemoteKnowledgeError(503, 'ONTOLOGY_INVALID_CREDENTIAL');
  const decipher = createDecipheriv('aes-256-gcm', ontologyCredentialKey(), data.subarray(0, 12));
  decipher.setAAD(context(tenantId, id, kind));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}
