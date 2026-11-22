# BillsPay — Production Firebase Cloud Billing System

An enterprise-grade, privacy-first invoice and billing web application featuring **Cloud Firestore**, **client-side AES-256-GCM end-to-end encryption**, **zero permanent local storage**, and an **automatic data expiration engine** (1 year + 1 day retention).

---

## 1. System Architecture & Privacy Model

### Zero Plaintext in the Cloud
* Every customer name, phone number, address, item list, description, rate, GST, discount, bank account, and invoice payload is **encrypted in the browser using AES-256-GCM** before transmission.
* The encryption key is derived locally via **PBKDF2 with SHA-256 and 600,000 iterations** using your Master Password / PIN.
* **Neither your master password nor your encryption key is ever uploaded to Firebase or stored permanently on disk.**
* The derived encryption key exists strictly in application memory (RAM) and is purged immediately upon locking the screen or signing out.

### Zero Permanent Local Storage
* Data is stored exclusively in **Firebase Cloud Firestore**.
* LocalStorage, SessionStorage, and IndexedDB permanent databases are disabled.
* Firestore offline persistent disk caching is explicitly disabled (`memoryLocalCache()`), preventing plaintext or encrypted cache leaks on shared computers.

---

## 2. Automatic Data Expiration & Retention

Every record automatically calculates an expiration timestamp upon creation:
$$\text{expiresAt} = \text{Billing Date} + \text{Retention Years} + 1\text{ Day}$$

### Verified Expiration Examples:
* **1-Year Retention (Default):**
  * Billed on: `12/12/2026` $\rightarrow$ Automatically expires: `13/12/2027`
  * Billed on: `05/01/2027` $\rightarrow$ Automatically expires: `06/01/2028`
* **5-Year Retention:**
  * Billed on: `12/12/2026` $\rightarrow$ Automatically expires: `13/12/2031`
* **Leap Years:** Properly calculated via standard UTC date arithmetic.

### Immediate Application-Level Shield
Even if background cloud deletion is pending, the frontend **immediately blocks access** to any record where `Date.now() >= expiresAt`:
* Expired bills **cannot** be viewed, opened, edited, printed, downloaded, or counted.
* Expired bills are automatically filtered out from history, search, and calendar views.

---

## 3. Firestore Database Structure

All records are strictly isolated under the authenticated user's Firebase UID:

```text
users/{userId}/
  ├── bills/{billId}           # Encrypted invoices
  ├── drafts/{draftId}         # Encrypted draft invoices
  ├── businesses/{businessId}  # Encrypted business profile details
  └── settings/main            # Encrypted application preferences & numbering counters
```

### Encrypted Document Schema:
```json
{
  "encryptedData": "c4b8e... (Base64 AES-256-GCM ciphertext)",
  "iv": "vMhOm... (Base64 96-bit random IV)",
  "version": 1,
  "createdAt": "2026-12-12T10:30:00.000Z",
  "retentionYears": 1,
  "expiresAt": "2027-12-13T23:59:59.999Z",
  "ownerUid": "firebase-auth-uid-here"
}
```

---

## 4. Setup & Deployment Instructions

### Prerequisites
1. Install [Node.js](https://nodejs.org/) (v20+ recommended).
2. Install the Firebase CLI:
   ```bash
   npm install -g firebase-tools
   ```
3. Log in to Firebase:
   ```bash
   firebase login
   ```

### Step 1: Create a Firebase Project
1. Go to the [Firebase Console](https://console.firebase.google.com/).
2. Click **Add project** and name it (e.g. `billspay-prod`).
3. Under **Build**:
   * Enable **Firebase Authentication** $\rightarrow$ Sign-in method $\rightarrow$ Enable **Email/Password**.
   * Enable **Cloud Firestore** $\rightarrow$ Create database $\rightarrow$ Choose your preferred region.

### Step 2: Configure Your Credentials
1. In Firebase Console, go to **Project settings** (gear icon) $\rightarrow$ **General** $\rightarrow$ **Your apps** $\rightarrow$ Click **Web app (`</>`)**.
2. Copy the `firebaseConfig` object and paste it into [firebase-config.js](file:///d:/billspay/firebase-config.js):
   ```javascript
   export const defaultFirebaseConfig = {
     apiKey: "AIzaSy...",
     authDomain: "your-project.firebaseapp.com",
     projectId: "your-project",
     storageBucket: "your-project.appspot.com",
     messagingSenderId: "...",
     appId: "..."
   };
   ```
   *(Alternatively, you can configure it directly inside the web app via Clock $\rightarrow$ Settings $\rightarrow$ Firebase Configuration).*

### Step 3: Deploy Firestore Security Rules & Indexes
Deploy the production security rules (which prevent unauthorized access and reject plaintext leaks):
```bash
firebase deploy --only firestore
```

### Step 4: Enable Firestore TTL (Automatic Cloud Expiration)
To activate Firestore's native automatic deletion on the `expiresAt` field:
```bash
gcloud firestore fields ttls update expiresAt --collection-group=bills
gcloud firestore fields ttls update expiresAt --collection-group=drafts
```
*Or via Firebase Console:* Go to **Firestore Database** $\rightarrow$ **TTL** tab $\rightarrow$ Click **Enable TTL** $\rightarrow$ Enter Collection Group: `bills`, Timestamp field: `expiresAt`. Repeat for `drafts`.

### Step 5: Deploy Scheduled Cleanup Cloud Function (Optional)
To deploy the automated daily purge job:
```bash
cd functions
npm install
cd ..
firebase deploy --only functions
```

### Step 6: Deploy Web Application to Firebase Hosting
```bash
firebase deploy --only hosting
```
Your app will be live on `https://your-project.web.app` with full SSL encryption.

---

## 5. Local Development

Run locally using Node.js:
```bash
node server.js
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 6. Security & Cryptographic Verification
* **Cipher:** AES-256 in Galois/Counter Mode (`AES-GCM`) via W3C Web Cryptography API.
* **KDF:** PBKDF2 with `HMAC-SHA-256`, 600,000 iterations.
* **IV:** 96-bit cryptographically secure pseudorandom numbers generated uniquely per operation (`crypto.getRandomValues`). Zero IV reuse.
* **Key Lifecycle:** Keys exist only in volatile JavaScript execution context memory (RAM). Calling `clearEncryptionKey()` immediately zeroizes access upon lock or logout.
