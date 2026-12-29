import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { AUTHORIZED_OWNER_EMAIL, FIREBASE_CONFIG } from './firebase-config.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

const app = initializeApp(FIREBASE_CONFIG);
export const auth = getAuth(app);
export const db = getFirestore(app, FIREBASE_CONFIG.firestoreDatabaseId);

// Ensure session stays logged in across browser restarts when browser storage allows it
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback to default SDK persistence if storage is restricted
});

export function isAuthorizedOwnerUser(user) {
  if (!user || !user.uid) return false;
  const email = String(user.email || '').trim().toLowerCase();
  return email === AUTHORIZED_OWNER_EMAIL.toLowerCase() && user.emailVerified === true;
}

export function getStandaloneBrowserUrl() {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function isEmbeddedWebview() {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    code: error?.code || null,
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));

  const err = new Error(formatFirestoreUserMessage(error, errInfo));
  err.code = error?.code || 'firestore/error';
  err.firestoreErrorInfo = errInfo;
  throw err;
}

function formatFirestoreUserMessage(error, errInfo) {
  const code = String(error?.code || '').toLowerCase();
  const rawMsg = String(error?.message || '').toLowerCase();

  if (code.includes('permission-denied') || rawMsg.includes('missing or insufficient permissions')) {
    if (!auth.currentUser) {
      return 'Debés iniciar sesión con tu cuenta autorizada de Google para guardar o leer viajes en la nube.';
    }
    if (!isAuthorizedOwnerUser(auth.currentUser)) {
      return `La cuenta ${auth.currentUser.email || ''} no está autorizada. Iniciá sesión con ${AUTHORIZED_OWNER_EMAIL}.`;
    }
    return `Permiso denegado en Firestore (${errInfo.operationType} ${errInfo.path || ''}). Revisá los datos e intentá nuevamente.`;
  }

  if (
    code.includes('unavailable') ||
    code.includes('failed-precondition') ||
    rawMsg.includes('offline') ||
    rawMsg.includes('network')
  ) {
    return 'No se pudo confirmar el guardado en la nube (sin conexión o servidor no disponible). Verificá tu internet y volvé a intentar.';
  }

  if (code.includes('resource-exhausted')) {
    return 'Se alcanzó temporalmente el límite gratuito diario de Firestore. Descargá un respaldo JSON e intentá más tarde.';
  }

  return `Error de sincronización con Firestore: ${error?.message || 'Error desconocido'}`;
}

export async function signInWithOwnerGoogle() {
  if (typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
    const standaloneUrl = getStandaloneBrowserUrl();
    window.location.replace(standaloneUrl);
    return null;
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutOwner() {
  await signOut(auth);
}

export function subscribeAuthState(callback) {
  return onAuthStateChanged(auth, callback);
}

export function subscribeOwnerTrips(uid, onData, onError) {
  const q = query(collection(db, 'trips'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const docs = [];
      snapshot.forEach((docSnap) => {
        docs.push({ id: docSnap.id, ...docSnap.data() });
      });
      onData(docs, {
        fromCache: Boolean(snapshot.metadata?.fromCache),
        hasPendingWrites: Boolean(snapshot.metadata?.hasPendingWrites),
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'trips');
      } catch (wrapped) {
        onError(wrapped);
      }
    },
  );
}

export async function fetchAllOwnerTripsFromServer(uid) {
  const q = query(collection(db, 'trips'), where('ownerId', '==', uid));
  try {
    const snapshot = await getDocsFromServer(q);
    const docs = [];
    snapshot.forEach((docSnap) => {
      docs.push({ id: docSnap.id, ...docSnap.data() });
    });
    return docs;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'trips');
  }
}

function tripsMatchServer(expected, actual) {
  if (!actual) return false;
  return (
    actual.id === expected.id &&
    actual.ownerId === expected.ownerId &&
    actual.fecha === expected.fecha &&
    actual.tipo === expected.tipo &&
    actual.destino === expected.destino &&
    actual.estadoCobro === expected.estadoCobro &&
    Number(actual.ingreso) === Number(expected.ingreso) &&
    Number(actual.updatedAt) === Number(expected.updatedAt) &&
    Number(actual.gastos?.combustible) === Number(expected.gastos?.combustible) &&
    Number(actual.gastos?.peajes) === Number(expected.gastos?.peajes) &&
    Number(actual.gastos?.choferes) === Number(expected.gastos?.choferes) &&
    Number(actual.gastos?.otros) === Number(expected.gastos?.otros)
  );
}

/**
 * Writes a trip document to Firestore and performs mandatory server read-back
 * verification (getDocFromServer) before returning. Never confirms unverified writes.
 */
export async function writeAndVerifyTrip(tripPayload) {
  const path = `trips/${tripPayload.id}`;
  const ref = doc(db, 'trips', tripPayload.id);
  try {
    await setDoc(ref, tripPayload);
    const serverSnap = await getDocFromServer(ref);
    if (!serverSnap.exists()) {
      throw new Error('La verificación en servidor falló: el viaje no aparece guardado en Firestore.');
    }
    const serverData = { id: serverSnap.id, ...serverSnap.data() };
    if (!tripsMatchServer(tripPayload, serverData)) {
      throw new Error('La verificación en servidor detectó diferencias en el viaje guardado.');
    }
    return serverData;
  } catch (err) {
    if (err?.firestoreErrorInfo) throw err;
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Deletes a trip document from Firestore and verifies via getDocFromServer
 * that it no longer exists on the server.
 */
export async function deleteAndVerifyTrip(tripId) {
  const path = `trips/${tripId}`;
  const ref = doc(db, 'trips', tripId);
  try {
    await deleteDoc(ref);
    const serverSnap = await getDocFromServer(ref);
    if (serverSnap.exists()) {
      throw new Error('La verificación en servidor falló: el viaje todavía existe en Firestore.');
    }
    return true;
  } catch (err) {
    if (err?.firestoreErrorInfo) throw err;
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/**
 * Writes multiple trips in Firestore batches (max 400 ops per batch) and verifies
 * via getDocsFromServer that every written trip exists with matching updatedAt.
 */
export async function batchWriteAndVerifyTrips(uid, tripPayloads, deleteIds = []) {
  const CHUNK_SIZE = 400;
  try {
    const ops = [];
    for (const delId of deleteIds) {
      ops.push({ type: 'delete', id: delId });
    }
    for (const payload of tripPayloads) {
      ops.push({ type: 'set', id: payload.id, payload });
    }

    for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
      const chunk = ops.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const op of chunk) {
        const ref = doc(db, 'trips', op.id);
        if (op.type === 'delete') {
          batch.delete(ref);
        } else {
          batch.set(ref, op.payload);
        }
      }
      await batch.commit();
    }

    // Mandatory server read-back verification of the entire owner collection
    const serverDocs = await fetchAllOwnerTripsFromServer(uid);
    const byId = new Map(serverDocs.map((d) => [d.id, d]));

    for (const expected of tripPayloads) {
      const actual = byId.get(expected.id);
      if (!tripsMatchServer(expected, actual)) {
        throw new Error(`No se pudo verificar el viaje "${expected.destino}" en el servidor Firestore.`);
      }
    }

    for (const delId of deleteIds) {
      if (byId.has(delId)) {
        throw new Error(`No se pudo confirmar la eliminación del viaje ${delId} en Firestore.`);
      }
    }

    return serverDocs;
  } catch (err) {
    if (err?.firestoreErrorInfo) throw err;
    handleFirestoreError(err, OperationType.WRITE, 'trips');
  }
}
