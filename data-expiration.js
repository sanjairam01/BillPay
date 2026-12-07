/**
 * Automatic Data Expiration & Retention Engine
 * 
 * Retention Rule:
 * Expiration is calculated as: Creation/Billing Date + retentionYears + 1 Day.
 * Examples:
 * - 12/12/2026 with 1-year retention -> Expires on 13/12/2027
 * - 05/01/2027 with 1-year retention -> Expires on 06/01/2028
 * - 12/12/2026 with 5-year retention -> Expires on 13/12/2031
 * 
 * Application-Level Shield:
 * Records whose expiresAt <= now are immediately treated as expired:
 * they are blocked from being displayed, opened, edited, printed, or downloaded,
 * even if physical background deletion in Firestore has not run yet.
 */

export const SUPPORTED_RETENTION_OPTIONS = [
  { years: 1, label: '1 Year (Recommended)', default: true },
  { years: 2, label: '2 Years' },
  { years: 3, label: '3 Years' },
  { years: 5, label: '5 Years' },
  { years: 10, label: '10 Years' },
  { years: 'never', label: 'Never Expire (Keep Permanently)' }
];

let currentRetentionYears = 1;

/**
 * Calculate the exact expiresAt ISO string from a starting date and retention period in years.
 * Adds retentionYears to the year, plus +1 DAY, covering until the end of that day (23:59:59.999Z).
 * 
 * @param {string|Date} startDate - Billing date or document creation date
 * @param {number|string} retentionYears - Number of years (or 'never')
 * @returns {string|null} ISO string representing the expiration timestamp, or null for 'never'
 */
export function calculateExpirationDate(startDate, retentionYears = 1) {
  if (retentionYears === 'never' || retentionYears === 0) {
    return null; // Explicitly no expiration
  }

  const numYears = Number(retentionYears) || 1;
  let y, m, d;

  if (typeof startDate === 'string') {
    const parts = startDate.split('T')[0].split('-').map(Number);
    if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
      [y, m, d] = parts;
    } else {
      const parsed = new Date(startDate);
      if (!isNaN(parsed.getTime())) {
        y = parsed.getUTCFullYear();
        m = parsed.getUTCMonth() + 1;
        d = parsed.getUTCDate();
      } else {
        const now = new Date();
        y = now.getUTCFullYear();
        m = now.getUTCMonth() + 1;
        d = now.getUTCDate();
      }
    }
  } else if (startDate instanceof Date) {
    y = startDate.getUTCFullYear();
    m = startDate.getUTCMonth() + 1;
    d = startDate.getUTCDate();
  } else {
    const now = new Date();
    y = now.getUTCFullYear();
    m = now.getUTCMonth() + 1;
    d = now.getUTCDate();
  }

  // 1. Add retentionYears to year (handles leap years cleanly via UTC date math)
  const targetYear = y + numYears;

  // 2. Add 1 day
  const expDate = new Date(Date.UTC(targetYear, m - 1, d));
  expDate.setUTCDate(expDate.getUTCDate() + 1);

  // 3. Set to end of that day (23:59:59.999Z) so the entire expiration day is covered
  expDate.setUTCHours(23, 59, 59, 999);

  return expDate.toISOString();
}

/**
 * Check whether a document has expired
 * 
 * @param {Object} doc - Document with expiresAt field
 * @returns {boolean} true if the record is expired
 */
export function isRecordExpired(doc) {
  if (!doc || !doc.expiresAt) return false;
  const expTime = new Date(doc.expiresAt).getTime();
  if (isNaN(expTime)) return false;
  return Date.now() >= expTime;
}

/**
 * Filter an array of records to exclude expired documents
 * 
 * @param {Array<Object>} records - List of documents
 * @returns {Array<Object>} Filtered list of non-expired documents
 */
export function filterExpiredRecords(records) {
  if (!Array.isArray(records)) return [];
  return records.filter(r => !isRecordExpired(r));
}

/**
 * Set the default retention period in years
 * 
 * @param {number|string} years
 */
export function setConfiguredRetentionYears(years) {
  currentRetentionYears = years === 'never' ? 'never' : Math.max(1, Number(years) || 1);
}

/**
 * Get the currently configured default retention period
 * 
 * @returns {number|string}
 */
export function getConfiguredRetentionYears() {
  return currentRetentionYears;
}
