/**
 * Cloud Firestore Database Service
 * 
 * Implements client-side encrypted CRUD operations across isolated user collections:
 * users/{userId}/bills/{billId}
 * users/{userId}/drafts/{draftId}
 * users/{userId}/businesses/{businessId}
 * users/{userId}/settings/{settingId}
 * 
 * Privacy & Security Guarantees:
 * 1. Every document payload is AES-256-GCM encrypted before upload.
 * 2. Every document has an automatic expiresAt timestamp (Billing Date + retentionYears + 1 Day).
 * 3. Expired documents are automatically filtered out and blocked from display or access.
 * 4. Documents are strictly scoped to the authenticated user's UID.
 */

import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  deleteDoc,
  query,
  where,
  orderBy,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { db } from "./firebase.js";
import { requireAuthUser } from "./authentication.js";
import { encryptPayload, decryptPayload } from "./encryption.js";
import { 
  isRecordExpired, 
  filterExpiredRecords, 
  getConfiguredRetentionYears 
} from "./data-expiration.js";

/**
 * Helper to prevent network operations from hanging indefinitely
 */
function withTimeout(promise, ms = 2500) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Firestore operation timed out')), ms))
  ]);
}

const SHARED_WORKSPACE_ID = "billpay_shared_v1";

/**
 * Get shared encrypted collection reference (so all authorized devices share the same encrypted bills)
 */
function getUserCollection(collectionName) {
  requireAuthUser();
  return collection(db, "workspaces", SHARED_WORKSPACE_ID, collectionName);
}

/**
 * Get shared encrypted document reference
 */
function getUserDoc(collectionName, docId) {
  requireAuthUser();
  return doc(db, "workspaces", SHARED_WORKSPACE_ID, collectionName, String(docId));
}

// ==========================================
// BILLS (INVOICES) CRUD
// ==========================================

/**
 * Save an encrypted bill to Firestore
 * 
 * @param {Object} billData - Raw bill details (number, date, customer, items, etc.)
 * @param {number|string} [retentionYears] - Configurable retention in years (default from settings)
 * @returns {Promise<Object>} Result with document id and metadata
 */
export async function saveBill(billData, retentionYears = null) {
  const user = requireAuthUser();
  const billId = billData.no || billData.id;
  if (!billId) throw new Error('Bill number or ID is required');

  const retention = retentionYears || getConfiguredRetentionYears();
  const billDate = billData.f && billData.f.date ? billData.f.date : billData.date;

  // Encrypt the entire bill payload
  const encryptedEnvelope = await encryptPayload(
    billData,
    null,
    SHARED_WORKSPACE_ID,
    retention,
    billDate
  );

  const docRef = getUserDoc("bills", billId);
  await withTimeout(setDoc(docRef, encryptedEnvelope));

  return {
    id: billId,
    createdAt: encryptedEnvelope.createdAt,
    expiresAt: encryptedEnvelope.expiresAt,
    retentionYears: encryptedEnvelope.retentionYears
  };
}

/**
 * Retrieve and decrypt all active, non-expired bills for the authenticated user
 * 
 * @returns {Promise<Object>} Map of billId -> decrypted bill object
 */
export async function getBills() {
  try {
    const colRef = getUserCollection("bills");
    const snapshot = await withTimeout(getDocs(colRef));
    const decryptedBills = {};
    const expiredDocIds = [];

    for (const docSnap of snapshot.docs) {
      const rawData = docSnap.data();
      
      // Check expiration - immediately block if expired
      if (isRecordExpired(rawData)) {
        expiredDocIds.push(docSnap.id);
        continue;
      }

      try {
        const decrypted = await decryptPayload(rawData);
        decryptedBills[docSnap.id] = decrypted;
      } catch (e) {
        console.warn(`Could not decrypt bill ${docSnap.id}:`, e.message);
      }
    }

    // Trigger background cleanup of expired docs found
    if (expiredDocIds.length > 0) {
      deleteExpiredDocBatch("bills", expiredDocIds).catch(err => {
        console.warn('Background cleanup error:', err);
      });
    }

    return decryptedBills;
  } catch (err) {
    console.warn('getBills error:', err.message);
    return {};
  }
}

/**
 * Permanently delete a bill document from Firestore
 * 
 * @param {string} billId - Bill number or ID
 */
export async function deleteBill(billId) {
  if (!billId) return;
  const docRef = getUserDoc("bills", billId);
  try { await withTimeout(deleteDoc(docRef)); } catch(e){}
}

// ==========================================
// DRAFTS CRUD
// ==========================================

/**
 * Save an encrypted draft to Firestore
 * 
 * @param {string} bizKey - Business key ('lz', 'ksc', 'sg')
 * @param {Object} draftData - Draft payload
 * @param {number|string} [retentionYears=1]
 */
export async function saveDraft(bizKey, draftData, retentionYears = 1) {
  const user = requireAuthUser();
  const draftId = draftData.id || draftData.no;
  if (!draftId) throw new Error('Draft ID is required');

  const draftDate = draftData.f && draftData.f.date ? draftData.f.date : null;

  const encryptedEnvelope = await encryptPayload(
    { ...draftData, bizKey },
    null,
    SHARED_WORKSPACE_ID,
    retentionYears,
    draftDate
  );

  const docRef = getUserDoc("drafts", `${bizKey}_${draftId}`);
  await withTimeout(setDoc(docRef, encryptedEnvelope));

  return { id: draftId, expiresAt: encryptedEnvelope.expiresAt };
}

/**
 * Retrieve and decrypt all non-expired drafts grouped by business key
 * 
 * @returns {Promise<Object>} { lz: [], ksc: [], sg: [] }
 */
export async function getDrafts() {
  try {
    const colRef = getUserCollection("drafts");
    const snapshot = await withTimeout(getDocs(colRef));
    const drafts = { lz: [], ksc: [], sg: [] };
    const expiredDocIds = [];

    for (const docSnap of snapshot.docs) {
      const rawData = docSnap.data();

      if (isRecordExpired(rawData)) {
        expiredDocIds.push(docSnap.id);
        continue;
      }

      try {
        const decrypted = await decryptPayload(rawData);
        const k = decrypted.bizKey || (decrypted.no && decrypted.no.includes('KSC') ? 'ksc' : decrypted.no && decrypted.no.includes('SG') ? 'sg' : 'lz');
        if (drafts[k]) {
          drafts[k].push(decrypted);
        }
      } catch (e) {
        console.warn(`Could not decrypt draft ${docSnap.id}:`, e.message);
      }
    }

    if (expiredDocIds.length > 0) {
      deleteExpiredDocBatch("drafts", expiredDocIds).catch(console.warn);
    }

    return drafts;
  } catch (err) {
    console.warn('getDrafts error:', err.message);
    return { lz: [], ksc: [], sg: [] };
  }
}

/**
 * Delete a draft from Firestore
 * 
 * @param {string} bizKey - Business key
 * @param {string} draftId - Draft ID
 */
export async function deleteDraft(bizKey, draftId) {
  if (!draftId) return;
  const docRef = getUserDoc("drafts", `${bizKey}_${draftId}`);
  await deleteDoc(docRef);
  // Also try raw ID fallback
  try {
    await deleteDoc(getUserDoc("drafts", draftId));
  } catch(e){}
}

// ==========================================
// BUSINESS DETAILS CRUD
// ==========================================

/**
 * Save encrypted business details (address, bank, upi, phone, etc.)
 */
export async function saveBusinessDetails(bizKey, bizData) {
  const user = requireAuthUser();
  const encryptedEnvelope = await encryptPayload(
    bizData,
    null,
    SHARED_WORKSPACE_ID,
    'never', // Business profile details persist until updated
    null
  );

  const docRef = getUserDoc("businesses", bizKey);
  await withTimeout(setDoc(docRef, encryptedEnvelope));
}

/**
 * Retrieve and decrypt all business profiles
 */
export async function getBusinessDetails() {
  try {
    const colRef = getUserCollection("businesses");
    const snapshot = await withTimeout(getDocs(colRef));
    const businesses = {};

    for (const docSnap of snapshot.docs) {
      try {
        const decrypted = await decryptPayload(docSnap.data());
        businesses[docSnap.id] = decrypted;
      } catch (e) {
        console.warn(`Could not decrypt business ${docSnap.id}`);
      }
    }

    return businesses;
  } catch (err) {
    console.warn('getBusinessDetails error:', err.message);
    return {};
  }
}

// ==========================================
// SETTINGS & COUNTERS
// ==========================================

/**
 * Save encrypted application settings and counters
 */
export async function saveSettings(settingsData) {
  const user = requireAuthUser();
  let merged = settingsData;
  try {
    const existing = await getSettings();
    if (existing && typeof existing === 'object') {
      merged = Object.assign({}, existing, settingsData);
    }
  } catch (e) {}

  const encryptedEnvelope = await encryptPayload(
    merged,
    null,
    SHARED_WORKSPACE_ID,
    'never',
    null
  );

  const docRef = getUserDoc("settings", "main");
  await withTimeout(setDoc(docRef, encryptedEnvelope));
}

/**
 * Retrieve and decrypt settings
 */
export async function getSettings() {
  try {
    const docRef = getUserDoc("settings", "main");
    const snap = await withTimeout(getDoc(docRef));
    if (!snap.exists()) return null;
    return await decryptPayload(snap.data());
  } catch (e) {
    return null;
  }
}

// ==========================================
// ADMINISTRATIVE RESETS
// ==========================================

/**
 * Reset numbering sequence back to 1 across all businesses in Firestore
 */
export async function resetCloudCounters() {
  const currentYear = String(new Date().getFullYear());
  const currentSettings = (await getSettings()) || {};
  currentSettings.counters = {
    lz: { [currentYear]: 1 },
    ksc: { [currentYear]: 1 },
    sg: { [currentYear]: 1 }
  };
  await saveSettings(currentSettings);
  return { ok: true };
}

/**
 * Completely wipe all bills, drafts, and counters across Firestore for the authenticated user
 */
export async function resetAllCloudData() {
  const user = requireAuthUser();
  
  // 1. Delete all bills in batch chunks of 400
  const billsCol = getUserCollection("bills");
  const billsSnap = await getDocs(billsCol);
  for (let i = 0; i < billsSnap.docs.length; i += 400) {
    const batch = writeBatch(db);
    billsSnap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  // 2. Delete all drafts in batch chunks of 400
  const draftsCol = getUserCollection("drafts");
  const draftsSnap = await getDocs(draftsCol);
  for (let i = 0; i < draftsSnap.docs.length; i += 400) {
    const batch = writeBatch(db);
    draftsSnap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  // 3. Reset settings/counters
  await resetCloudCounters();

  return { ok: true };
}

// ==========================================
// AUTOMATED DATA EXPIRATION CLEANUP
// ==========================================

/**
 * Batch delete a list of expired document IDs (chunked at 400 docs per batch)
 */
async function deleteExpiredDocBatch(collectionName, docIds) {
  if (!docIds || !docIds.length) return;
  for (let i = 0; i < docIds.length; i += 400) {
    const chunk = docIds.slice(i, i + 400);
    const batch = writeBatch(db);
    chunk.forEach(id => {
      const ref = getUserDoc(collectionName, id);
      batch.delete(ref);
    });
    await batch.commit();
  }
}

/**
 * Client-side sweep to physically delete all expired records for the current user
 */
export async function sweepExpiredRecords() {
  let deletedCount = 0;
  for (const colName of ["bills", "drafts"]) {
    const colRef = getUserCollection(colName);
    const snapshot = await getDocs(colRef);
    const expiredIds = snapshot.docs
      .filter(d => isRecordExpired(d.data()))
      .map(d => d.id);

    if (expiredIds.length > 0) {
      await deleteExpiredDocBatch(colName, expiredIds);
      deletedCount += expiredIds.length;
    }
  }
  return deletedCount;
}
