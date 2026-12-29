import { getTodayISO, isValidRealDate, parseMoney } from './formatters.js';
import { AUTHORIZED_OWNER_EMAIL } from './firebase-config.js';
import {
  batchWriteAndVerifyTrips,
  deleteAndVerifyTrip,
  fetchAllOwnerTripsFromServer,
  isAuthorizedOwnerUser,
  signInWithOwnerGoogle,
  signOutOwner,
  subscribeAuthState,
  subscribeOwnerTrips,
  writeAndVerifyTrip,
} from './firebase.js';

const CACHE_KEY_PREFIX = 'bm_viajes_cloud_cache_v3_';
const LEGACY_STATE_KEY = 'bm_viajes_state_v2';
const LEGACY_TRIPS_KEY = 'bm_viajes_trips_v1';
const LEGACY_IDB_NAME = 'bm_viajes_db';
const LEGACY_IDB_STORE = 'app_state';
const LEGACY_IDB_KEY = 'trips_state';

const IDB_NAME = 'bm_viajes_cache_v3';
const IDB_STORE = 'owner_cache';

const MAX_MONEY = 1_000_000_000_000;
const MAX_EPOCH_MS = 4_102_444_800_000;

export const DEMO_BACKUP_URL = './backups/viajes-demo-originales.json';

function clampString(val, maxLen) {
  return String(val ?? '').trim().slice(0, maxLen);
}

function clampMoney(val) {
  const num = parseMoney(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(Math.round(num * 100) / 100, MAX_MONEY);
}

export function isDemoTrip(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (raw.isDemo === true) return true;
  const id = String(raw.id || '').trim();
  return /^demo-/i.test(id);
}

export function generateTripId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `trip_${crypto.randomUUID().replaceAll('-', '')}`;
  }
  return `trip_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeTripId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (!cleaned || /^demo-/i.test(cleaned)) {
    return generateTripId();
  }
  return cleaned;
}

export function sortByDateDesc(a, b) {
  if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
  if ((b.createdAt || 0) !== (a.createdAt || 0)) return (b.createdAt || 0) - (a.createdAt || 0);
  return String(a.id).localeCompare(String(b.id));
}

/**
 * Normalizes a trip into the canonical schema aligned with firestore.rules.
 * Preserves createdAt and updatedAt accurately (fixing the previous bug where updatedAt was dropped).
 */
export function normalizeTrip(raw, { ownerId = '', existing = null } = {}) {
  const gastos = raw?.gastos || {};
  const compact = raw?.g || {};
  const rawEstado = raw?.estadoCobro ?? raw?.estado;

  const nowMs = Date.now();
  const prevCreated = existing?.createdAt ? Number(existing.createdAt) : 0;
  const rawCreated = Number(raw?.createdAt) || 0;
  const createdAt = Math.min(
    Math.max(1, prevCreated || rawCreated || nowMs),
    MAX_EPOCH_MS,
  );

  const prevUpdated = existing?.updatedAt ? Number(existing.updatedAt) : 0;
  const rawUpdated = Number(raw?.updatedAt) || 0;
  const updatedAt = Math.min(
    Math.max(createdAt, prevUpdated, rawUpdated || createdAt),
    MAX_EPOCH_MS,
  );

  const resolvedId = existing?.id
    ? existing.id
    : raw?.id
      ? sanitizeTripId(raw.id)
      : generateTripId();

  return {
    id: resolvedId,
    ownerId: clampString(ownerId || existing?.ownerId || raw?.ownerId || '', 128),
    fecha: isValidRealDate(raw?.fecha) ? raw.fecha : getTodayISO(),
    tipo: raw?.tipo === 'excursion' ? 'excursion' : 'viaje',
    destino: clampString(raw?.destino, 200),
    cliente: clampString(raw?.cliente, 200),
    chofer: clampString(raw?.chofer, 120),
    patente: clampString(raw?.patente, 32).toUpperCase(),
    interno: clampString(raw?.interno, 32),
    estadoCobro: rawEstado === 'pendiente' ? 'pendiente' : 'cobrado',
    ingreso: clampMoney(raw?.ingreso),
    gastos: {
      combustible: clampMoney(gastos.combustible ?? compact.c),
      peajes: clampMoney(gastos.peajes ?? compact.p),
      choferes: clampMoney(gastos.choferes ?? compact.ch),
      otros: clampMoney(gastos.otros ?? compact.o),
    },
    notas: clampString(raw?.notas, 2000),
    createdAt,
    updatedAt,
  };
}

export function getTripContentSignature(trip) {
  return [
    trip.fecha,
    trip.tipo,
    String(trip.destino || '').trim().toLowerCase(),
    String(trip.cliente || '').trim().toLowerCase(),
    String(trip.chofer || '').trim().toLowerCase(),
    String(trip.patente || '').trim().toUpperCase(),
    String(trip.interno || '').trim().toLowerCase(),
    Number(trip.ingreso) || 0,
    Number(trip.gastos?.combustible) || 0,
    Number(trip.gastos?.peajes) || 0,
    Number(trip.gastos?.choferes) || 0,
    Number(trip.gastos?.otros) || 0,
  ].join('|');
}

/**
 * Deduplicates trips by ID (keeping the record with the newest updatedAt)
 * and filters out any demo-* items so demo records never mix with real trips.
 */
export function deduplicateTripsById(trips, ownerId = '') {
  const byId = new Map();
  for (const raw of trips || []) {
    if (isDemoTrip(raw)) continue;
    const normalized = normalizeTrip(raw, { ownerId: ownerId || raw?.ownerId || '' });
    if (!normalized.destino) continue;
    const prev = byId.get(normalized.id);
    if (!prev || (normalized.updatedAt || 0) >= (prev.updatedAt || 0)) {
      byId.set(normalized.id, normalized);
    }
  }
  return Array.from(byId.values()).sort(sortByDateDesc);
}

export function computeTripFinancials(trip) {
  const ingreso = parseMoney(trip?.ingreso);
  const combustible = parseMoney(trip?.gastos?.combustible);
  const peajes = parseMoney(trip?.gastos?.peajes);
  const choferes = parseMoney(trip?.gastos?.choferes);
  const otros = parseMoney(trip?.gastos?.otros);

  const totalGastos = combustible + peajes + choferes + otros;
  const gananciaNeta = ingreso - totalGastos;
  const margen = ingreso > 0 ? Math.round((gananciaNeta / ingreso) * 100) : 0;

  return { ingreso, combustible, peajes, choferes, otros, totalGastos, gananciaNeta, margen };
}

export function computePeriodSummary(trips) {
  let ingresosCobrados = 0;
  let ingresosPendientes = 0;
  let countCobrados = 0;
  let countPendientes = 0;
  let combustible = 0;
  let peajes = 0;
  let choferes = 0;
  let otros = 0;

  for (const trip of trips) {
    const fin = computeTripFinancials(trip);
    if (trip.estadoCobro === 'cobrado') {
      ingresosCobrados += fin.ingreso;
      countCobrados += 1;
    } else {
      ingresosPendientes += fin.ingreso;
      countPendientes += 1;
    }
    combustible += fin.combustible;
    peajes += fin.peajes;
    choferes += fin.choferes;
    otros += fin.otros;
  }

  const totalFacturado = ingresosCobrados + ingresosPendientes;
  const totalGastos = combustible + peajes + choferes + otros;
  const gananciaNeta = totalFacturado - totalGastos;
  const saldoCajaReal = ingresosCobrados - totalGastos;
  const margen = totalFacturado > 0 ? Math.round((gananciaNeta / totalFacturado) * 100) : 0;

  return {
    cantidadServicios: trips.length,
    countCobrados,
    countPendientes,
    ingresosCobrados,
    ingresosPendientes,
    totalFacturado,
    combustible,
    peajes,
    choferes,
    otros,
    totalGastos,
    gananciaNeta,
    saldoCajaReal,
    margen,
  };
}

/* ==========================================================================
   Auxiliary Local Cache Drivers: localStorage + IndexedDB (Scoped by Owner UID)
   Never treated as the sole source of truth; Firestore is authoritative.
   ========================================================================== */

function getCacheKey(uid) {
  return `${CACHE_KEY_PREFIX}${uid}`;
}

function readLocalStorageCache(uid) {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(getCacheKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.ownerId === uid && Array.isArray(parsed.trips)) {
      return {
        ownerId: uid,
        updatedAt: Number(parsed.updatedAt) || 0,
        trips: deduplicateTripsById(parsed.trips, uid),
      };
    }
  } catch {
    // localStorage unavailable or corrupted
  }
  return null;
}

function writeLocalStorageCache(uid, trips, updatedAt) {
  if (!uid) return false;
  try {
    const record = {
      version: 3,
      ownerId: uid,
      updatedAt,
      trips,
    };
    const serialized = JSON.stringify(record);
    const key = getCacheKey(uid);
    localStorage.setItem(key, serialized);
    // Strict read-back verification
    const readBack = localStorage.getItem(key);
    return readBack === serialized;
  } catch {
    return false;
  }
}

function openCacheIDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

async function readIDBCache(uid) {
  if (!uid) return null;
  try {
    const db = await openCacheIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(uid);
      req.onsuccess = () => {
        const val = req.result;
        db.close();
        if (val && val.ownerId === uid && Array.isArray(val.trips)) {
          resolve({
            ownerId: uid,
            updatedAt: Number(val.updatedAt) || 0,
            trips: deduplicateTripsById(val.trips, uid),
          });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

async function writeIDBCache(uid, trips, updatedAt) {
  if (!uid) return false;
  try {
    const db = await openCacheIDB();
    const record = { version: 3, ownerId: uid, updatedAt, trips };
    const written = await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record, uid);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
    if (!written) {
      db.close();
      return false;
    }
    const verified = await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(uid);
      req.onsuccess = () =>
        resolve(
          Boolean(
            req.result &&
              req.result.ownerId === uid &&
              req.result.updatedAt === updatedAt &&
              Array.isArray(req.result.trips) &&
              req.result.trips.length === trips.length,
          ),
        );
      req.onerror = () => resolve(false);
    });
    db.close();
    return verified;
  } catch {
    return false;
  }
}

/**
 * Inspects legacy pre-Firebase localStorage / IndexedDB strictly to detect
 * real (non-demo) trips created on this browser before migrating to Firestore.
 * Never reads or returns demo-* records.
 */
async function readLegacyRealLocalTrips() {
  const found = [];
  try {
    const rawV2 = localStorage.getItem(LEGACY_STATE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (parsed && Array.isArray(parsed.trips)) {
        for (const t of parsed.trips) {
          if (!isDemoTrip(t)) found.push(t);
        }
      }
    }
    const rawV1 = localStorage.getItem(LEGACY_TRIPS_KEY);
    if (rawV1) {
      const parsed = JSON.parse(rawV1);
      if (Array.isArray(parsed)) {
        for (const t of parsed) {
          if (!isDemoTrip(t)) found.push(t);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }

  try {
    if (typeof indexedDB !== 'undefined') {
      const legacyTrips = await new Promise((resolve) => {
        const req = indexedDB.open(LEGACY_IDB_NAME, 1);
        req.onupgradeneeded = () => {
          // Do not create stores if DB didn't exist; abort safely
          req.transaction?.abort();
        };
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(LEGACY_IDB_STORE)) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction(LEGACY_IDB_STORE, 'readonly');
          const getReq = tx.objectStore(LEGACY_IDB_STORE).get(LEGACY_IDB_KEY);
          getReq.onsuccess = () => {
            const val = getReq.result;
            db.close();
            resolve(Array.isArray(val?.trips) ? val.trips : []);
          };
          getReq.onerror = () => {
            db.close();
            resolve([]);
          };
        };
        req.onerror = () => resolve([]);
      });
      for (const t of legacyTrips) {
        if (!isDemoTrip(t)) found.push(t);
      }
    }
  } catch {
    // Ignore legacy IDB errors
  }

  return deduplicateTripsById(found);
}

/* ==========================================================================
   Authoritative Firestore Store + Sync State Machine
   ========================================================================== */

let currentUser = null;
let cachedTrips = [];
let legacyLocalTrips = [];
let unsubscribeAuth = null;
let unsubscribeTrips = null;
let initialized = false;
let initPromise = null;
let resolveFirstAuth = null;

let syncState = {
  status: 'initializing', // 'initializing' | 'signed_out' | 'unauthorized' | 'syncing' | 'saved' | 'error'
  message: 'Conectando con Firebase...',
  errorDetail: null,
  lastSyncedAt: null,
};

let storageStatus = {
  firestore: false,
  localStorage: false,
  indexedDB: false,
};

const listeners = new Set();

function emitChange() {
  const snapshot = getSnapshot();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch (err) {
      console.error('Store listener error:', err);
    }
  }
}

function setSyncState(status, message, { errorDetail = null, lastSyncedAt } = {}) {
  syncState = {
    status,
    message,
    errorDetail,
    lastSyncedAt: lastSyncedAt !== undefined ? lastSyncedAt : syncState.lastSyncedAt,
  };
  emitChange();
}

function getSnapshot() {
  return {
    user: currentUser
      ? {
          uid: currentUser.uid,
          email: currentUser.email || '',
          displayName: currentUser.displayName || '',
          emailVerified: Boolean(currentUser.emailVerified),
          authorized: isAuthorizedOwnerUser(currentUser),
        }
      : null,
    authorizedOwnerEmail: AUTHORIZED_OWNER_EMAIL,
    trips: cachedTrips,
    legacyLocalTrips,
    syncState: { ...syncState },
    storageStatus: { ...storageStatus },
  };
}

async function refreshAuxiliaryCaches(uid, trips) {
  const ts = Date.now();
  const lsOk = writeLocalStorageCache(uid, trips, ts);
  const idbOk = await writeIDBCache(uid, trips, ts);
  storageStatus = {
    ...storageStatus,
    localStorage: lsOk,
    indexedDB: idbOk,
  };
  return { localStorage: lsOk, indexedDB: idbOk };
}

function assertAuthorizedOwner() {
  if (!currentUser) {
    const err = new Error(
      `Debés iniciar sesión con tu cuenta de Google (${AUTHORIZED_OWNER_EMAIL}) para guardar cambios en la nube.`,
    );
    err.code = 'auth/unauthenticated';
    throw err;
  }
  if (!isAuthorizedOwnerUser(currentUser)) {
    const err = new Error(
      `La cuenta ${currentUser.email || 'actual'} no tiene permiso de propietario. Iniciá sesión con ${AUTHORIZED_OWNER_EMAIL}.`,
    );
    err.code = 'auth/unauthorized-owner';
    throw err;
  }
  return currentUser;
}

async function computeUnmigratedLegacyTrips(cloudTrips) {
  const legacy = await readLegacyRealLocalTrips();
  if (legacy.length === 0) return [];
  const cloudIds = new Set(cloudTrips.map((t) => t.id));
  const cloudSigs = new Set(cloudTrips.map(getTripContentSignature));
  return legacy.filter((t) => !cloudIds.has(t.id) && !cloudSigs.has(getTripContentSignature(t)));
}

async function attachAuthorizedOwnerSession(user) {
  const uid = user.uid;
  setSyncState('syncing', 'Sincronizando viajes desde Firestore...');

  // Hydrate immediately from auxiliary caches while waiting for authoritative server sync
  const lsCache = readLocalStorageCache(uid);
  const idbCache = await readIDBCache(uid);
  const bestCache = [lsCache, idbCache]
    .filter(Boolean)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];

  if (bestCache && bestCache.trips.length > 0) {
    cachedTrips = bestCache.trips;
    emitChange();
  }

  // Authoritative server fetch first to guarantee fresh, verified cloud state
  try {
    const serverDocs = await fetchAllOwnerTripsFromServer(uid);
    cachedTrips = deduplicateTripsById(serverDocs, uid);
    storageStatus.firestore = true;
    await refreshAuxiliaryCaches(uid, cachedTrips);
    legacyLocalTrips = await computeUnmigratedLegacyTrips(cachedTrips);
    setSyncState('saved', 'Sincronizado con la nube', {
      lastSyncedAt: Date.now(),
    });
  } catch (err) {
    storageStatus.firestore = false;
    setSyncState('error', 'Error al sincronizar con Firestore', {
      errorDetail: err?.message || 'No se pudo leer la base de datos en la nube.',
    });
  }

  // Real-time listener keeps multiple tabs/devices synchronized without duplicates
  unsubscribeTrips?.();
  unsubscribeTrips = subscribeOwnerTrips(
    uid,
    async (docs, meta) => {
      if (!currentUser || currentUser.uid !== uid) return;
      cachedTrips = deduplicateTripsById(docs, uid);
      if (!meta.fromCache) {
        storageStatus.firestore = true;
        await refreshAuxiliaryCaches(uid, cachedTrips);
        legacyLocalTrips = await computeUnmigratedLegacyTrips(cachedTrips);
        setSyncState('saved', 'Guardado en la nube', {
          lastSyncedAt: Date.now(),
        });
      } else {
        emitChange();
      }
    },
    (err) => {
      storageStatus.firestore = false;
      setSyncState('error', 'Error de sincronización en tiempo real', {
        errorDetail: err?.message || 'Se perdió la conexión con Firestore.',
      });
    },
  );
}

function detachSession() {
  unsubscribeTrips?.();
  unsubscribeTrips = null;
  cachedTrips = [];
  legacyLocalTrips = [];
  storageStatus = {
    firestore: false,
    localStorage: false,
    indexedDB: false,
  };
}

export const TripStore = {
  init() {
    if (initPromise) return initPromise;
    initPromise = new Promise((resolve) => {
      resolveFirstAuth = resolve;

      unsubscribeAuth = subscribeAuthState(async (user) => {
        currentUser = user;
        detachSession();

        if (!user) {
          setSyncState('signed_out', 'Iniciá sesión para sincronizar tus viajes');
        } else if (!isAuthorizedOwnerUser(user)) {
          setSyncState(
            'unauthorized',
            `Cuenta no autorizada (${user.email || 'sin correo'})`,
            {
              errorDetail: `Solo la cuenta propietaria ${AUTHORIZED_OWNER_EMAIL} puede acceder a los datos de Micros B&M Viajes.`,
            },
          );
        } else {
          await attachAuthorizedOwnerSession(user);
        }

        if (!initialized) {
          initialized = true;
          resolveFirstAuth?.(getSnapshot());
          resolveFirstAuth = null;
        }
      });
    });
    return initPromise;
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  getSnapshot,

  getTrips() {
    return cachedTrips;
  },

  getStorageStatus() {
    return { ...storageStatus };
  },

  getSyncState() {
    return { ...syncState };
  },

  getCurrentUser() {
    return getSnapshot().user;
  },

  async signIn() {
    setSyncState('syncing', 'Iniciando sesión con Google...');
    try {
      const user = await signInWithOwnerGoogle();
      return user;
    } catch (err) {
      const code = err?.code || '';
      const msg =
        code === 'auth/popup-closed-by-user'
          ? 'Cerraste la ventana de inicio de sesión antes de completar el acceso.'
          : code === 'auth/popup-blocked'
            ? 'El navegador bloqueó la ventana emergente de Google. Permití ventanas emergentes o abrí la app en tu navegador principal.'
            : code === 'auth/unauthorized-domain'
              ? 'Dominio no autorizado en Firebase Auth. Verificá los dominios autorizados.'
              : err?.message || 'No se pudo iniciar sesión con Google.';
      setSyncState(currentUser ? 'error' : 'signed_out', 'Inicio de sesión pendiente', {
        errorDetail: msg,
      });
      throw err;
    }
  },

  async signOut() {
    detachSession();
    await signOutOwner();
    setSyncState('signed_out', 'Sesión cerrada');
  },

  async forceSyncFromCloud() {
    const user = assertAuthorizedOwner();
    setSyncState('syncing', 'Verificando datos en Firestore...');
    try {
      const serverDocs = await fetchAllOwnerTripsFromServer(user.uid);
      cachedTrips = deduplicateTripsById(serverDocs, user.uid);
      storageStatus.firestore = true;
      await refreshAuxiliaryCaches(user.uid, cachedTrips);
      legacyLocalTrips = await computeUnmigratedLegacyTrips(cachedTrips);
      setSyncState('saved', 'Sincronizado con la nube', {
        lastSyncedAt: Date.now(),
      });
      return cachedTrips;
    } catch (err) {
      storageStatus.firestore = false;
      setSyncState('error', 'Error al sincronizar desde Firestore', {
        errorDetail: err?.message || 'No se pudo consultar el servidor.',
      });
      throw err;
    }
  },

  /**
   * Creates or updates a trip in Firestore and verifies persistence on the server
   * via getDocFromServer BEFORE updating local state or confirming success.
   */
  async upsert(tripData) {
    const user = assertAuthorizedOwner();
    if (isDemoTrip(tripData)) {
      throw new Error('Los viajes de demostración están separados y no se guardan como viajes reales.');
    }

    const existing = tripData?.id ? cachedTrips.find((t) => t.id === tripData.id) : null;
    const nowMs = Date.now();
    const base = normalizeTrip(tripData, { ownerId: user.uid, existing });
    if (!base.destino) {
      throw new Error('El destino o recorrido es obligatorio.');
    }

    const monotonicUpdatedAt = Math.min(
      Math.max(nowMs, base.createdAt, existing?.updatedAt || 0),
      MAX_EPOCH_MS,
    );

    const payload = {
      ...base,
      ownerId: user.uid,
      createdAt: existing ? existing.createdAt : base.createdAt,
      updatedAt: monotonicUpdatedAt,
    };

    setSyncState('syncing', 'Guardando y verificando en Firestore...');

    try {
      const verifiedDoc = await writeAndVerifyTrip(payload);
      const verifiedTrip = normalizeTrip(verifiedDoc, { ownerId: user.uid });

      const nextTrips = deduplicateTripsById(
        [...cachedTrips.filter((t) => t.id !== verifiedTrip.id), verifiedTrip],
        user.uid,
      );
      cachedTrips = nextTrips;
      storageStatus.firestore = true;
      const aux = await refreshAuxiliaryCaches(user.uid, cachedTrips);

      setSyncState('saved', 'Guardado y verificado en la nube', {
        lastSyncedAt: Date.now(),
      });

      return {
        trips: cachedTrips,
        savedTrip: verifiedTrip,
        verification: {
          firestore: true,
          localStorage: aux.localStorage,
          indexedDB: aux.indexedDB,
        },
      };
    } catch (err) {
      storageStatus.firestore = false;
      setSyncState('error', 'No se pudo confirmar el guardado', {
        errorDetail: err?.message || 'Error al escribir en Firestore.',
      });
      throw err;
    }
  },

  /**
   * Toggles cobrado/pendiente in Firestore and verifies the change on the server.
   */
  async togglePaymentStatus(id) {
    const user = assertAuthorizedOwner();
    const existing = cachedTrips.find((t) => t.id === id);
    if (!existing) {
      throw new Error('No se encontró el servicio seleccionado.');
    }

    const nextEstado = existing.estadoCobro === 'cobrado' ? 'pendiente' : 'cobrado';
    const nextUpdatedAt = Math.min(
      Math.max(Date.now(), existing.createdAt, (existing.updatedAt || 0) + 1),
      MAX_EPOCH_MS,
    );

    const payload = {
      ...existing,
      ownerId: user.uid,
      estadoCobro: nextEstado,
      updatedAt: nextUpdatedAt,
    };

    setSyncState('syncing', 'Actualizando estado de cobro en Firestore...');

    try {
      const verifiedDoc = await writeAndVerifyTrip(payload);
      const verifiedTrip = normalizeTrip(verifiedDoc, { ownerId: user.uid });

      cachedTrips = deduplicateTripsById(
        cachedTrips.map((t) => (t.id === verifiedTrip.id ? verifiedTrip : t)),
        user.uid,
      );
      storageStatus.firestore = true;
      const aux = await refreshAuxiliaryCaches(user.uid, cachedTrips);

      setSyncState('saved', 'Estado de cobro verificado en la nube', {
        lastSyncedAt: Date.now(),
      });

      return {
        trips: cachedTrips,
        updated: verifiedTrip,
        verification: {
          firestore: true,
          localStorage: aux.localStorage,
          indexedDB: aux.indexedDB,
        },
      };
    } catch (err) {
      storageStatus.firestore = false;
      setSyncState('error', 'No se pudo guardar el estado de cobro', {
        errorDetail: err?.message || 'Error al actualizar en Firestore.',
      });
      throw err;
    }
  },

  /**
   * Deletes a trip from Firestore and verifies removal on the server.
   */
  async remove(id) {
    const user = assertAuthorizedOwner();
    setSyncState('syncing', 'Eliminando y verificando en Firestore...');
    try {
      await deleteAndVerifyTrip(id);
      cachedTrips = cachedTrips.filter((t) => t.id !== id);
      storageStatus.firestore = true;
      const aux = await refreshAuxiliaryCaches(user.uid, cachedTrips);

      setSyncState('saved', 'Eliminación confirmada en la nube', {
        lastSyncedAt: Date.now(),
      });

      return {
        trips: cachedTrips,
        verification: {
          firestore: true,
          localStorage: aux.localStorage,
          indexedDB: aux.indexedDB,
        },
      };
    } catch (err) {
      storageStatus.firestore = false;
      setSyncState('error', 'No se pudo eliminar en Firestore', {
        errorDetail: err?.message || 'Error al eliminar en la nube.',
      });
      throw err;
    }
  },

  /**
   * Restores real trips from a JSON backup into Firestore with anti-duplication
   * (deduplicates by ID and content signature, ignores demo-* trips) and
   * full server read-back verification.
   */
  async importBackupTrips(parsedBackup) {
    const user = assertAuthorizedOwner();
    const incoming = Array.isArray(parsedBackup) ? parsedBackup : parsedBackup?.trips || [];
    const skippedDemoFromParse = Number(parsedBackup?.skippedDemoCount) || 0;

    const existingById = new Map(cachedTrips.map((t) => [t.id, t]));
    const existingSigs = new Set(cachedTrips.map(getTripContentSignature));

    const toWrite = [];
    const seenIncomingSigs = new Set();
    let skippedDemoCount = skippedDemoFromParse;
    let duplicateCount = Number(parsedBackup?.duplicateCount) || 0;
    let updatedCount = 0;
    let addedCount = 0;

    for (const raw of incoming) {
      if (isDemoTrip(raw)) {
        skippedDemoCount += 1;
        continue;
      }

      const existing = raw?.id ? existingById.get(String(raw.id)) : null;
      const normalized = normalizeTrip(raw, { ownerId: user.uid, existing });
      if (!normalized.destino) continue;

      const sig = getTripContentSignature(normalized);

      if (existing) {
        // Same ID exists: only update if content differs or incoming is newer
        const existingSig = getTripContentSignature(existing);
        const sameStatusAndNotes =
          existing.estadoCobro === normalized.estadoCobro && existing.notas === normalized.notas;
        if (existingSig === sig && sameStatusAndNotes) {
          duplicateCount += 1;
          continue;
        }
        const monotonicUpdatedAt = Math.min(
          Math.max(Date.now(), existing.createdAt, (existing.updatedAt || 0) + 1),
          MAX_EPOCH_MS,
        );
        toWrite.push({
          ...normalized,
          id: existing.id,
          ownerId: user.uid,
          createdAt: existing.createdAt,
          updatedAt: monotonicUpdatedAt,
        });
        updatedCount += 1;
        continue;
      }

      // Different ID: prevent content duplication against existing cloud trips or earlier rows in same file
      if (existingSigs.has(sig) || seenIncomingSigs.has(sig)) {
        duplicateCount += 1;
        continue;
      }

      seenIncomingSigs.add(sig);
      toWrite.push({
        ...normalized,
        ownerId: user.uid,
        updatedAt: Math.min(Math.max(normalized.updatedAt, normalized.createdAt), MAX_EPOCH_MS),
      });
      addedCount += 1;
    }

    if (toWrite.length === 0) {
      return {
        trips: cachedTrips,
        addedCount: 0,
        updatedCount: 0,
        duplicateCount,
        skippedDemoCount,
      };
    }

    setSyncState('syncing', `Restaurando y verificando ${toWrite.length} servicios en Firestore...`);

    try {
      const serverDocs = await batchWriteAndVerifyTrips(user.uid, toWrite, []);
      cachedTrips = deduplicateTripsById(serverDocs, user.uid);
      storageStatus.firestore = true;
      await refreshAuxiliaryCaches(user.uid, cachedTrips);
      legacyLocalTrips = await computeUnmigratedLegacyTrips(cachedTrips);

      setSyncState('saved', 'Respaldo verificado en la nube', {
        lastSyncedAt: Date.now(),
      });

      return {
        trips: cachedTrips,
        addedCount,
        updatedCount,
        duplicateCount,
        skippedDemoCount,
      };
    } catch (err) {
      storageStatus.firestore = false;
      setSyncState('error', 'No se pudo completar la restauración en Firestore', {
        errorDetail: err?.message || 'Error al restaurar respaldo.',
      });
      throw err;
    }
  },

  async migrateLegacyLocalTrips() {
    if (legacyLocalTrips.length === 0) {
      return { trips: cachedTrips, addedCount: 0, updatedCount: 0, duplicateCount: 0, skippedDemoCount: 0 };
    }
    return this.importBackupTrips({
      trips: legacyLocalTrips,
      skippedDemoCount: 0,
      duplicateCount: 0,
    });
  },

  async clearAll() {
    const user = assertAuthorizedOwner();
    const ids = cachedTrips.map((t) => t.id);
    if (ids.length === 0) {
      await refreshAuxiliaryCaches(user.uid, []);
      return { trips: [], deletedCount: 0 };
    }

    setSyncState('syncing', 'Eliminando viajes de Firestore...');
    try {
      const serverDocs = await batchWriteAndVerifyTrips(user.uid, [], ids);
      cachedTrips = deduplicateTripsById(serverDocs, user.uid);
      storageStatus.firestore = true;
      await refreshAuxiliaryCaches(user.uid, cachedTrips);

      setSyncState('saved', 'Datos limpiados y verificados en la nube', {
        lastSyncedAt: Date.now(),
      });

      return { trips: cachedTrips, deletedCount: ids.length };
    } catch (err) {
      storageStatus.firestore = false;
      setSyncState('error', 'No se pudieron borrar los viajes en Firestore', {
        errorDetail: err?.message || 'Error al limpiar datos.',
      });
      throw err;
    }
  },
};

/**
 * Parses a JSON backup file, strictly separating demo trips from real trips
 * and deduplicating by ID and content signature within the file.
 */
export function parseBackupJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  const rawList = Array.isArray(parsed) ? parsed : parsed?.trips;
  if (!Array.isArray(rawList)) {
    throw new Error('El archivo no contiene una lista válida de viajes ("trips").');
  }

  const byId = new Map();
  const seenSigs = new Set();
  let skippedDemoCount = 0;
  let duplicateCount = 0;

  for (const item of rawList) {
    if (isDemoTrip(item)) {
      skippedDemoCount += 1;
      continue;
    }
    const normalized = normalizeTrip(item);
    if (!normalized.destino) continue;

    if (byId.has(normalized.id)) {
      duplicateCount += 1;
      const prev = byId.get(normalized.id);
      if ((normalized.updatedAt || 0) > (prev.updatedAt || 0)) {
        byId.set(normalized.id, normalized);
      }
      continue;
    }

    const sig = getTripContentSignature(normalized);
    if (seenSigs.has(sig)) {
      duplicateCount += 1;
      continue;
    }
    seenSigs.add(sig);
    byId.set(normalized.id, normalized);
  }

  return {
    trips: Array.from(byId.values()).sort(sortByDateDesc),
    skippedDemoCount,
    duplicateCount,
  };
}

export function buildTripsCSV(trips) {
  const headers = [
    'Fecha', 'Tipo', 'Destino', 'Cliente', 'Chofer', 'Patente', 'Interno',
    'Estado Cobro', 'Ingreso (ARS)', 'Combustible (ARS)', 'Peajes (ARS)',
    'Choferes (ARS)', 'Otros Gastos (ARS)', 'Total Gastos (ARS)', 'Ganancia Neta (ARS)', 'Notas',
  ];
  const escapeCell = (val) => {
    const str = String(val ?? '');
    if (/[",;\n]/.test(str)) return `"${str.replaceAll('"', '""')}"`;
    return str;
  };
  const rows = trips.map((t) => {
    const fin = computeTripFinancials(t);
    return [
      t.fecha,
      t.tipo === 'excursion' ? 'Excursión' : 'Viaje',
      t.destino,
      t.cliente,
      t.chofer,
      t.patente,
      t.interno,
      t.estadoCobro === 'cobrado' ? 'Cobrado' : 'Pendiente',
      fin.ingreso,
      fin.combustible,
      fin.peajes,
      fin.choferes,
      fin.otros,
      fin.totalGastos,
      fin.gananciaNeta,
      t.notas,
    ].map(escapeCell).join(';');
  });
  return '\uFEFF' + [headers.join(';'), ...rows].join('\n');
}
