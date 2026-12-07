/**
 * Firebase Web Configuration
 * 
 * Replace the placeholder values below with your Firebase Project credentials
 * from Firebase Console (Project Settings -> General -> Your apps -> Web app).
 * 
 * You can also set window.__FIREBASE_CONFIG__ before this script loads, or configure
 * it via the in-app Settings modal under "Firebase Configuration".
 */

const defaultFirebaseConfig = {
  apiKey: "AIzaSyYOUR_API_KEY_HERE",
  authDomain: "billspay-prod.firebaseapp.com",
  projectId: "billspay-prod",
  storageBucket: "billspay-prod.appspot.com",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abcdef1234567890abcdef"
};

// Check for runtime config override from window or localStorage
export function getFirebaseConfig() {
  if (typeof window !== 'undefined' && window.__FIREBASE_CONFIG__) {
    return window.__FIREBASE_CONFIG__;
  }
  try {
    const saved = localStorage.getItem('billspay_firebase_config_v1');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && parsed.apiKey && parsed.projectId) {
        return parsed;
      }
    }
  } catch (e) {}
  return defaultFirebaseConfig;
}

export function saveFirebaseConfig(cfg) {
  try {
    if (cfg && cfg.apiKey && cfg.projectId) {
      localStorage.setItem('billspay_firebase_config_v1', JSON.stringify(cfg));
      return true;
    }
  } catch (e) {}
  return false;
}

export const firebaseConfig = getFirebaseConfig();

export function isFirebaseConfigured() {
  const cfg = getFirebaseConfig();
  return Boolean(
    cfg &&
    cfg.apiKey &&
    !String(cfg.apiKey).includes('YOUR_API_KEY') &&
    cfg.projectId &&
    (!cfg.appId || !String(cfg.appId).includes('abcdef1234567890abcdef'))
  );
}

export default firebaseConfig;
