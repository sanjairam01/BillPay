/**
 * Client-Side Zero-Knowledge Encryption Engine
 * Algorithm: AES-256-GCM
 * Key Derivation: PBKDF2 with SHA-256 and 600,000 iterations
 * 
 * Every document is encrypted before uploading to Firebase Firestore.
 * No private business or customer data ever reaches Firestore in plaintext.
 * The derived key exists strictly in RAM and is wiped on lock or logout.
 */

import { calculateExpirationDate } from "./data-expiration.js";

const PBKDF2_ITERATIONS = 600000;
const AES_KEY_LENGTH = 256;
const IV_BYTE_LENGTH = 12; // Standard 96-bit IV for AES-GCM
const DEFAULT_SALT = "Billspay-Master-Salt-v2";

let activeCryptoKey = null;

// Convert ArrayBuffer / Uint8Array to Base64
const getCrypto = () => (typeof window !== 'undefined' && window.crypto ? window.crypto : globalThis.crypto);

export function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// Convert Base64 to Uint8Array
export function base64ToBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Derive an AES-256-GCM CryptoKey from master password via PBKDF2-SHA-256 (600,000 rounds)
 */
export async function deriveEncryptionKey(masterPassword, salt = DEFAULT_SALT) {
  const c = getCrypto();
  if (!c || !c.subtle) {
    throw new Error('Web Crypto API is not supported in this environment');
  }
  if (!masterPassword || masterPassword.length < 4) {
    throw new Error('Master password must be at least 4 characters');
  }

  const enc = new TextEncoder();
  const passwordBuffer = enc.encode(String(masterPassword));
  const saltBuffer = typeof salt === 'string' ? enc.encode(salt) : salt;

  const baseKey = await c.subtle.importKey(
    'raw',
    passwordBuffer,
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  const derivedKey = await c.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    {
      name: 'AES-GCM',
      length: AES_KEY_LENGTH
    },
    false, // Key cannot be exported
    ['encrypt', 'decrypt']
  );

  activeCryptoKey = derivedKey;
  return derivedKey;
}

export function setActiveEncryptionKey(key) {
  activeCryptoKey = key;
}

export function getActiveEncryptionKey() {
  return activeCryptoKey;
}

/**
 * Clear the encryption key from RAM on lock/logout
 */
export function clearEncryptionKey() {
  activeCryptoKey = null;
}

/**
 * Encrypt a JavaScript data object into the standard Firestore encrypted document envelope
 * 
 * @param {Object} dataObject - Raw payload containing business, customer, or invoice data
 * @param {CryptoKey} [key] - Derived AES-GCM key (uses active key if omitted)
 * @param {string} ownerUid - Authenticated user's Firebase UID
 * @param {number} [retentionYears=1] - Configured retention period
 * @param {string} [billingDate] - Creation or billing date (YYYY-MM-DD or ISO string)
 * @returns {Promise<Object>} Encrypted document envelope ready for Firestore
 */
export async function encryptPayload(dataObject, key = null, ownerUid = '', retentionYears = 1, billingDate = null) {
  const encKey = key || activeCryptoKey;
  if (!encKey) {
    throw new Error('No active encryption key. Please unlock with your master password first.');
  }

  const enc = new TextEncoder();
  const jsonString = JSON.stringify(dataObject);
  const dataBuffer = enc.encode(jsonString);

  const c = getCrypto();
  // Generate a cryptographically secure random 12-byte IV for EVERY document
  const iv = c.getRandomValues(new Uint8Array(IV_BYTE_LENGTH));

  const cipherBuffer = await c.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv
    },
    encKey,
    dataBuffer
  );

  const createdAt = new Date().toISOString();
  const startDate = billingDate || (dataObject.date ? dataObject.date : createdAt);
  const expiresAt = calculateExpirationDate(startDate, retentionYears);

  return {
    encryptedData: bufferToBase64(cipherBuffer),
    iv: bufferToBase64(iv),
    version: 1,
    createdAt: createdAt,
    retentionYears: Number(retentionYears) || 1,
    expiresAt: expiresAt,
    ownerUid: ownerUid
  };
}

/**
 * Decrypt a Firestore document envelope back into its raw JavaScript object
 * 
 * @param {Object} encryptedDoc - Document containing encryptedData, iv, and version
 * @param {CryptoKey} [key] - Derived AES-GCM key (uses active key if omitted)
 * @returns {Promise<Object>} Decrypted original payload
 */
export async function decryptPayload(encryptedDoc, key = null) {
  const encKey = key || activeCryptoKey;
  if (!encKey) {
    throw new Error('No active encryption key. Please unlock with your master password first.');
  }

  if (!encryptedDoc || !encryptedDoc.encryptedData || !encryptedDoc.iv) {
    // If not an encrypted envelope, return as-is
    return encryptedDoc;
  }

  const iv = base64ToBuffer(encryptedDoc.iv);
  const cipherBuffer = base64ToBuffer(encryptedDoc.encryptedData);

  try {
    const c = getCrypto();
    const decryptedBuffer = await c.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv
      },
      encKey,
      cipherBuffer
    );

    const dec = new TextDecoder();
    const jsonString = dec.decode(decryptedBuffer);
    return JSON.parse(jsonString);
  } catch (err) {
    throw new Error('Decryption failed. Incorrect master password or corrupted payload.');
  }
}
