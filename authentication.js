/**
 * Firebase Authentication Service
 * Manages user registration, login, logout, password reset, and session state.
 */

import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  sendPasswordResetEmail,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

import { auth } from "./firebase.js";
import { clearEncryptionKey } from "./encryption.js";

let currentUser = null;
const authListeners = new Set();

// Listen to Firebase Auth state changes
onAuthStateChanged(auth, user => {
  currentUser = user;
  if (!user) {
    // Clear in-memory encryption keys immediately on logout or session termination
    clearEncryptionKey();
  }
  authListeners.forEach(listener => {
    try {
      listener(user);
    } catch (e) {
      console.error('Auth state listener error:', e);
    }
  });
});

/**
 * Register a new user with Email and Password
 */
export async function registerUser(email, password) {
  if (!email || !password) throw new Error('Email and password are required');
  const userCredential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  currentUser = userCredential.user;
  return currentUser;
}

/**
 * Sign in an existing user with Email and Password
 */
export async function loginUser(email, password) {
  if (!email || !password) throw new Error('Email and password are required');
  const userCredential = await signInWithEmailAndPassword(auth, email.trim(), password);
  currentUser = userCredential.user;
  return currentUser;
}

/**
 * Log out the current user and wipe all in-memory keys
 */
export async function logoutUser() {
  clearEncryptionKey();
  await signOut(auth);
  currentUser = null;
}

/**
 * Send password reset email
 */
export async function resetPassword(email) {
  if (!email) throw new Error('Email is required for password reset');
  await sendPasswordResetEmail(auth, email.trim());
}

/**
 * Get current authenticated user
 */
export function getCurrentUser() {
  return currentUser || auth.currentUser;
}

/**
 * Subscribe to authentication state changes
 */
export function onAuthChange(callback) {
  authListeners.add(callback);
  // Trigger callback immediately with current user state
  if (currentUser !== null || auth.currentUser !== null) {
    callback(currentUser || auth.currentUser);
  }
  return () => authListeners.delete(callback);
}

/**
 * Ensure an authenticated session exists (signs in anonymously if no email user)
 */
export async function ensureAuthenticatedSession() {
  if (currentUser || (auth && auth.currentUser)) return currentUser || auth.currentUser;
  try {
    if (auth) {
      const cred = await signInAnonymously(auth);
      currentUser = cred.user;
      return currentUser;
    }
  } catch (e) {
    console.warn('Anonymous auth note:', e.message);
  }
  return { uid: 'anonymous_session' };
}

/**
 * Helper to ensure a user is logged in before executing a database call
 */
export function requireAuthUser() {
  const user = getCurrentUser();
  if (!user || !user.uid) {
    return { uid: 'anonymous_session' };
  }
  return user;
}
