import { initializeApp } from 'firebase/app';
import { browserSessionPersistence, connectAuthEmulator,
  initializeAuth, onIdTokenChanged, signOut } from 'firebase/auth';
import { connectFirestoreEmulator, initializeFirestore, memoryLocalCache, setLogLevel } from 'firebase/firestore';

const emulator = import.meta.env.DEV && import.meta.env.VITE_FIREBASE_EMULATORS === 'true'
  && ['localhost', '127.0.0.1'].includes(location.hostname);
const config = emulator ? {
  apiKey: 'demo-key', projectId: 'demo-briefready', appId: 'demo-app', authDomain: 'demo-briefready.firebaseapp.com',
} : {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY, appId: import.meta.env.VITE_FIREBASE_APP_ID,
  projectId: 'briefready-19', authDomain: 'briefready-19.firebaseapp.com',
};
if (!config.apiKey || !config.appId) throw new Error('Accounts unavailable');
const app = initializeApp(config);
export const auth = initializeAuth(app, {
  persistence: browserSessionPersistence,
});
setLogLevel('silent');
export const db = initializeFirestore(app, { localCache: memoryLocalCache() });
if (emulator) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}
export const googleEnabled = emulator || (import.meta.env.VITE_GOOGLE_SIGN_IN === 'true'
  && location.origin === 'https://briefready-39ui.onrender.com');
export { onIdTokenChanged, signOut };
export { Account } from './Account.tsx';
export { Library } from './Library.tsx';
export { deleteLibrary } from './savedBriefs.ts';
