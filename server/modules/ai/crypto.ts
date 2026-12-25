import crypto from 'node:crypto';

const CIPHER_PREFIX = 'aes256gcm:v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

function deriveKeyBytes(secret: string): Buffer {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new Error('AI_SECRET_KEY is not configured.');
  }
  // If the caller supplied a 64-char hex key, use its exact 32 bytes; otherwise hash with SHA-256.
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function isEncryptionConfigured(secret: string | null | undefined): boolean {
  return typeof secret === 'string' && secret.trim().length > 0;
}

export function encryptApiKey(plaintext: string, secret: string): string {
  const value = plaintext.trim();
  if (!value) {
    throw new Error('API key cannot be empty.');
  }
  const key = deriveKeyBytes(secret);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}:${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptApiKey(payload: string, secret: string): string {
  const parts = payload.split(':');
  if (parts.length !== 5 || `${parts[0]}:${parts[1]}` !== CIPHER_PREFIX) {
    throw new Error('Encrypted API key format is invalid.');
  }
  const iv = Buffer.from(parts[2], 'base64');
  const authTag = Buffer.from(parts[3], 'base64');
  const ciphertext = Buffer.from(parts[4], 'base64');
  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error('Encrypted API key metadata is invalid.');
  }
  const key = deriveKeyBytes(secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  if (!plaintext) {
    throw new Error('Decrypted API key is empty.');
  }
  return plaintext;
}

export function maskApiKeyLast4(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 4) {
    return trimmed;
  }
  return trimmed.slice(-4);
}
