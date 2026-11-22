/**
 * Firebase App & Service Initializer (Modular SDK v10)
 * Memory-only caching enforced to eliminate permanent local storage of data.
 */

import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { 
  initializeFirestore, 
  getFirestore, 
  memoryLocalCache 
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { getFirebaseConfig } from "./firebase-config.js";

let app = null;
let auth = null;
let db = null;

export function initFirebase(customConfig = null) {
  const config = customConfig || getFirebaseConfig();
  
  if (!getApps().length) {
    app = initializeApp(config);
  } else {
    app = getApp();
  }

  auth = getAuth(app);

  // Initialize Firestore with MEMORY-ONLY local cache (disables persistent disk/IndexedDB caching)
  try {
    db = initializeFirestore(app, {
      localCache: memoryLocalCache()
    });
  } catch (e) {
    // If already initialized, retrieve existing instance
    db = getFirestore(app);
  }

  return { app, auth, db };
}

// Auto-initialize with current config
const services = initFirebase();
export { app, auth, db };
export default services;
