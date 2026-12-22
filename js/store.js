import { getTodayISO, isValidRealDate, parseMoney } from './formatters.js';

const STATE_KEY = 'bm_viajes_state_v2';
const LEGACY_TRIPS_KEY = 'bm_viajes_trips_v1';
const LEGACY_DEMO_KEY = 'bm_viajes_demo_active_v1';
const IDB_NAME = 'bm_viajes_db';
const IDB_STORE = 'app_state';
const IDB_KEY = 'trips_state';

/**
 * Generates sample Argentine transport records ONLY on a truly uninitialized first launch
 * or when the user explicitly clicks "Cargar viajes de ejemplo".
 */
export function buildSampleTrips() {
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, '0');
  const clampDay = (day) => String(Math.min(day, 28)).padStart(2, '0');

  return [
    {
      id: 'demo-1',
      fecha: `${y}-${m}-${clampDay(4)}`,
      tipo: 'excursion',
      destino: 'Excursión Tigre y Delta (día completo)',
      cliente: 'Colegio San Martín - 6° Año',
      chofer: 'Carlos Gómez',
      patente: 'AF 482 KL',
      interno: 'Int. 14',
      estadoCobro: 'cobrado',
      ingreso: 680000,
      gastos: { combustible: 145000, peajes: 28500, choferes: 120000, otros: 18000 },
      notas: 'Estacionamiento en Puerto de Frutos incluido en otros gastos.',
      createdAt: Date.now() - 86400000 * 12,
    },
    {
      id: 'demo-2',
      fecha: `${y}-${m}-${clampDay(9)}`,
      tipo: 'viaje',
      destino: 'Traslado Aeropuerto Ezeiza ida y vuelta',
      cliente: 'Grupo Corporativo Sur S.A.',
      chofer: 'Martín Pereyra',
      patente: 'AE 910 RT',
      interno: 'Int. 08',
      estadoCobro: 'cobrado',
      ingreso: 420000,
      gastos: { combustible: 82000, peajes: 24000, choferes: 85000, otros: 12000 },
      notas: 'Espera de 1 hora en terminal A.',
      createdAt: Date.now() - 86400000 * 8,
    },
    {
      id: 'demo-3',
      fecha: `${y}-${m}-${clampDay(14)}`,
      tipo: 'excursion',
      destino: 'Excursión Mar del Plata (fin de semana)',
      cliente: 'Centro de Jubilados La Unión',
      chofer: 'Diego Fernández',
      patente: 'AG 115 MN',
      interno: 'Int. 21',
      estadoCobro: 'pendiente',
      ingreso: 1350000,
      gastos: { combustible: 390000, peajes: 64000, choferes: 260000, otros: 55000 },
      notas: 'Viáticos y cochera del micro en destino. Saldo a cobrar el viernes.',
      createdAt: Date.now() - 86400000 * 4,
    },
    {
      id: 'demo-4',
      fecha: `${y}-${m}-${clampDay(18)}`,
      tipo: 'viaje',
      destino: 'Traslado Club Atlético — Torneo Regional',
      cliente: 'Club Atlético Belgrano Juveniles',
      chofer: 'Carlos Gómez',
      patente: 'AF 482 KL',
      interno: 'Int. 14',
      estadoCobro: 'pendiente',
      ingreso: 510000,
      gastos: { combustible: 118000, peajes: 19500, choferes: 95000, otros: 10000 },
      notas: 'Transferencia pendiente de tesorería del club.',
      createdAt: Date.now() - 86400000 * 2,
    },
  ];
}

function sortByDateDesc(a, b) {
  if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
  return (b.createdAt || 0) - (a.createdAt || 0);
}

/**
 * Normalizes a trip from either the full schema or compact preview JSON backup schema.
 */
export function normalizeTrip(raw) {
  const gastos = raw?.gastos || {};
  const compact = raw?.g || {};
  const rawEstado = raw?.estadoCobro ?? raw?.estado;

  return {
    id: String(raw?.id || `trip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    fecha: isValidRealDate(raw?.fecha) ? raw.fecha : getTodayISO(),
    tipo: raw?.tipo === 'excursion' ? 'excursion' : 'viaje',
    destino: String(raw?.destino || '').trim(),
    cliente: String(raw?.cliente || '').trim(),
    chofer: String(raw?.chofer || '').trim(),
    patente: String(raw?.patente || '').trim().toUpperCase(),
    interno: String(raw?.interno || '').trim(),
    estadoCobro: rawEstado === 'pendiente' ? 'pendiente' : 'cobrado',
    ingreso: parseMoney(raw?.ingreso),
    gastos: {
      combustible: parseMoney(gastos.combustible ?? compact.c),
      peajes: parseMoney(gastos.peajes ?? compact.p),
      choferes: parseMoney(gastos.choferes ?? compact.ch),
      otros: parseMoney(gastos.otros ?? compact.o),
    },
    notas: String(raw?.notas || '').trim(),
    createdAt: Number(raw?.createdAt) || Date.now(),
  };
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
   Storage Drivers: localStorage + IndexedDB + Local Server API (/api/trips)
   ========================================================================== */

function readLocalStorageState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.initialized && Array.isArray(parsed.trips)) {
        return {
          initialized: true,
          demoActive: Boolean(parsed.demoActive),
          updatedAt: Number(parsed.updatedAt) || 1,
          trips: parsed.trips.map(normalizeTrip).sort(sortByDateDesc),
        };
      }
    }
    // Migrate legacy v1 localStorage if present
    const legacyRaw = localStorage.getItem(LEGACY_TRIPS_KEY);
    if (legacyRaw !== null) {
      const parsed = JSON.parse(legacyRaw);
      if (Array.isArray(parsed)) {
        return {
          initialized: true,
          demoActive: localStorage.getItem(LEGACY_DEMO_KEY) === 'true',
          updatedAt: 1,
          trips: parsed.map(normalizeTrip).sort(sortByDateDesc),
        };
      }
    }
  } catch {
    // localStorage unavailable
  }
  return null;
}

function writeLocalStorageState(record) {
  try {
    const serialized = JSON.stringify(record);
    localStorage.setItem(STATE_KEY, serialized);
    localStorage.setItem(LEGACY_TRIPS_KEY, JSON.stringify(record.trips));
    localStorage.setItem(LEGACY_DEMO_KEY, record.demoActive ? 'true' : 'false');
    // Read-back verification to guarantee the browser actually persisted the data
    const check = localStorage.getItem(STATE_KEY);
    return check === serialized;
  } catch {
    return false;
  }
}

function openIDB() {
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

async function readIDBState() {
  try {
    const db = await openIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result;
        db.close();
        if (val && val.initialized && Array.isArray(val.trips)) {
          resolve({
            initialized: true,
            demoActive: Boolean(val.demoActive),
            updatedAt: Number(val.updatedAt) || 1,
            trips: val.trips.map(normalizeTrip).sort(sortByDateDesc),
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

async function writeIDBState(record) {
  try {
    const db = await openIDB();
    const ok = await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record, IDB_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
    if (!ok) {
      db.close();
      return false;
    }
    // Read-back verification inside IndexedDB
    const verified = await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(Boolean(req.result && req.result.updatedAt === record.updatedAt));
      req.onerror = () => resolve(false);
    });
    db.close();
    return verified;
  } catch {
    return false;
  }
}

const IS_STATIC_HOST =
  typeof location !== 'undefined' &&
  (location.hostname.endsWith('.github.io') || location.protocol === 'file:');

let serverApiAvailable = !IS_STATIC_HOST;

async function readServerState() {
  if (!serverApiAvailable) return null;
  try {
    const res = await fetch('./api/trips', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      serverApiAvailable = false;
      return null;
    }
    const data = await res.json();
    if (data && data.initialized && Array.isArray(data.trips)) {
      return {
        initialized: true,
        demoActive: Boolean(data.demoActive),
        updatedAt: Number(data.updatedAt) || 1,
        trips: data.trips.map(normalizeTrip).sort(sortByDateDesc),
      };
    }
  } catch {
    serverApiAvailable = false;
  }
  return null;
}

async function writeServerState(record, { keepalive = false } = {}) {
  if (!serverApiAvailable) return false;
  try {
    const res = await fetch('./api/trips', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
      keepalive,
    });
    if (!res.ok) {
      if (res.status === 404 || res.status === 405) serverApiAvailable = false;
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

let cachedRecord = {
  initialized: false,
  demoActive: false,
  updatedAt: 0,
  trips: [],
};

let storageStatus = {
  localStorage: false,
  indexedDB: false,
  serverFile: false,
};

let initPromise = null;

function flushOnPageExit() {
  if (!cachedRecord.initialized) return;
  const currentLS = readLocalStorageState();
  if (!currentLS || (currentLS.updatedAt || 0) <= (cachedRecord.updatedAt || 0)) {
    writeLocalStorageState(cachedRecord);
  }
  if (!serverApiAvailable) return;
  try {
    const body = JSON.stringify(cachedRecord);
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon('./api/trips', new Blob([body], { type: 'application/json' }));
    } else {
      void writeServerState(cachedRecord, { keepalive: true });
    }
  } catch {
    // Ignore beacon errors when offline
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushOnPageExit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnPageExit();
  });
}

async function persistRecord(trips, { demoActive = false } = {}) {
  const cleanTrips = trips.map(normalizeTrip).sort(sortByDateDesc);
  const nextUpdatedAt = Math.max(Date.now(), (cachedRecord.updatedAt || 0) + 1);
  const record = {
    initialized: true,
    demoActive: Boolean(demoActive),
    updatedAt: nextUpdatedAt,
    trips: cleanTrips,
  };
  cachedRecord = record;

  const lsOk = writeLocalStorageState(record);
  const [idbOk, srvOk] = await Promise.all([
    writeIDBState(record),
    writeServerState(record, { keepalive: true }),
  ]);
  storageStatus = { localStorage: lsOk, indexedDB: idbOk, serverFile: srvOk };
  return cleanTrips;
}

async function ensureInitialized() {
  if (cachedRecord.initialized) return;
  if (!initPromise) {
    initPromise = TripStore.init();
  }
  await initPromise;
}

export const TripStore = {
  init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const lsState = readLocalStorageState();
      const [idbState, srvState] = await Promise.all([
        readIDBState(),
        readServerState(),
      ]);

      const candidates = [lsState, idbState, srvState].filter(
        (c) => c && c.initialized && Array.isArray(c.trips),
      );

      if (candidates.length > 0) {
        candidates.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const best = candidates[0];
        cachedRecord = best;
        const lsOk = writeLocalStorageState(best);
        const [idbOk, srvOk] = await Promise.all([
          writeIDBState(best),
          writeServerState(best),
        ]);
        storageStatus = { localStorage: lsOk, indexedDB: idbOk, serverFile: srvOk };
        return best.trips;
      }

      const samples = buildSampleTrips();
      return persistRecord(samples, { demoActive: true });
    })();
    return initPromise;
  },

  getTrips() {
    return cachedRecord.trips;
  },

  isDemoActive() {
    return Boolean(cachedRecord.demoActive);
  },

  getStorageStatus() {
    return { ...storageStatus };
  },

  hasPersistentStorage() {
    return Boolean(storageStatus.localStorage || storageStatus.indexedDB || storageStatus.serverFile);
  },

  async saveAll(trips, { keepDemoFlag = false } = {}) {
    await ensureInitialized();
    return persistRecord(trips, { demoActive: keepDemoFlag });
  },

  async upsert(tripData) {
    await ensureInitialized();
    const trips = [...cachedRecord.trips];
    const normalized = normalizeTrip(tripData);
    const idx = trips.findIndex((t) => t.id === normalized.id);
    if (idx >= 0) {
      const prevCreated = trips[idx].createdAt;
      const nowMs = Math.max(Date.now(), prevCreated);
      trips[idx] = { ...normalized, createdAt: prevCreated, updatedAt: nowMs };
    } else {
      trips.unshift(normalized);
    }
    return persistRecord(trips, { demoActive: false });
  },

  async remove(id) {
    await ensureInitialized();
    const trips = cachedRecord.trips.filter((t) => t.id !== id);
    return persistRecord(trips, { demoActive: false });
  },

  async togglePaymentStatus(id) {
    await ensureInitialized();
    const trips = cachedRecord.trips.map((t) => ({ ...t }));
    const target = trips.find((t) => t.id === id);
    if (!target) return { trips: cachedRecord.trips, updated: null };
    target.estadoCobro = target.estadoCobro === 'cobrado' ? 'pendiente' : 'cobrado';
    target.updatedAt = Math.max(Date.now(), target.createdAt || 0);
    const saved = await persistRecord(trips, { demoActive: false });
    return { trips: saved, updated: target };
  },

  async loadDemo() {
    await ensureInitialized();
    const samples = buildSampleTrips();
    return persistRecord(samples, { demoActive: true });
  },

  async clearAll() {
    await ensureInitialized();
    return persistRecord([], { demoActive: false });
  },
};

export function parseBackupJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  const rawList = Array.isArray(parsed) ? parsed : parsed?.trips;
  if (!Array.isArray(rawList)) {
    throw new Error('El archivo no contiene una lista válida de viajes ("trips").');
  }
  const byId = new Map();
  for (const item of rawList) {
    const normalized = normalizeTrip(item);
    byId.set(normalized.id, normalized);
  }
  return Array.from(byId.values()).sort(sortByDateDesc);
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
