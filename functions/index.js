/**
 * Firebase Cloud Functions — Scheduled Data Cleanup
 * 
 * Runs automatically on a daily schedule (every 24 hours).
 * Queries Firestore across all user collections for records whose expiresAt <= current timestamp,
 * and permanently deletes them in safe batches.
 */

const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");

admin.initializeApp();
const db = admin.firestore();

const BATCH_SIZE = 400; // Under Firestore's 500 max writes per batch

/**
 * Helper to delete documents in chunks
 */
async function deleteExpiredCollectionGroup(collectionName, nowIso) {
  let totalDeleted = 0;

  try {
    const snapshot = await db.collectionGroup(collectionName)
      .where("expiresAt", "<=", nowIso)
      .limit(BATCH_SIZE)
      .get();

    if (snapshot.empty) {
      return 0;
    }

    const batch = db.batch();
    snapshot.docs.forEach(docSnap => {
      batch.delete(docSnap.ref);
    });

    await batch.commit();
    totalDeleted = snapshot.size;

    console.log(`[Scheduled Cleanup] Safely deleted ${totalDeleted} expired record(s) from collection group '${collectionName}'.`);
  } catch (error) {
    console.error(`[Scheduled Cleanup Error] Failed deleting from '${collectionName}':`, error);
  }

  return totalDeleted;
}

/**
 * Daily cron schedule: fires every 24 hours at midnight UTC
 */
exports.scheduledDataCleanup = onSchedule("0 0 * * *", async (event) => {
  const nowIso = new Date().toISOString();
  console.log(`[Scheduled Cleanup] Starting automated data expiration run at ${nowIso}...`);

  let totalCleaned = 0;

  // Clean expired bills
  totalCleaned += await deleteExpiredCollectionGroup("bills", nowIso);

  // Clean expired drafts
  totalCleaned += await deleteExpiredCollectionGroup("drafts", nowIso);

  console.log(`[Scheduled Cleanup] Automated run complete. Total purged records: ${totalCleaned}`);
});
