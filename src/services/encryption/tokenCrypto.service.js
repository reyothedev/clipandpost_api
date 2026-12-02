import crypto from 'crypto';
import { config } from '../../config/env.js';

const PREFIX = 'enc:v1:';

const getEncryptionKey = () => {
  const rawSecret =
    config.tokenEncryptionKey ||
    config.instagram.appSecret ||
    config.supabase.serviceRoleKey ||
    'clipandpost_dev_fallback_secret';

  return crypto.createHash('sha256').update(String(rawSecret)).digest();
};

export const encryptToken = (plaintext) => {
  if (!plaintext || typeof plaintext !== 'string') return '';
  if (plaintext.startsWith(PREFIX)) return plaintext;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
};

export const decryptToken = (stored) => {
  if (!stored || typeof stored !== 'string') return '';
  if (!stored.startsWith(PREFIX)) return stored;

  const payload = stored.slice(PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted token format.');
  }

  const [ivHex, authTagHex, ciphertextHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, 'hex')),
    decipher.final()
  ]);

  return decrypted.toString('utf8');
};
