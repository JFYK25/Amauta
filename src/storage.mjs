// Almacenamiento local (IndexedDB) y fusión con la copia de Google Drive.
// Cada registro lleva updatedAt. Los borrados dejan una "lápida" (tombstone) con la fecha
// del borrado, para que al sincronizar no vuelvan registros que ya borraste.

import { DEFAULTS } from './logic.mjs';

const DB_NAME = 'app-idiomas';
const DB_VERSION = 2;
const TABLES = ['languages', 'decks', 'cards', 'reviews', 'settings'];
const STORES = [...TABLES, 'tombstones'];

// Datos en memoria. Cada valor es un registro con updatedAt.
export const state = {
  languages: new Map(), // code -> { code, name, voice, updatedAt }
  decks: new Map(),     // id -> { id, name, front, langs[], studyOrder, createdAt, updatedAt }
  cards: new Map(),     // id -> { id, deckId, fields, createdAt, updatedAt }
  reviews: new Map(),   // cardId -> { cardId, color, dueAt, reps, lapses, updatedAt }
  settings: new Map(),  // key -> { key, value, updatedAt }
  tombstones: new Map(), // 'tabla:clave' -> momento del borrado
};

export const setting = (key) => state.settings.get(key)?.value ?? DEFAULTS[key];

const SEED = [
  { code: 'es-ES', name: 'Español', voice: '' },
  { code: 'en-US', name: 'Inglés', voice: '' },
  { code: 'zh-CN', name: 'Chino mandarín', voice: '' },
];

let db = null;
let queue = Promise.resolve();

// Cuántas escrituras siguen en curso. Sirve para avisar si cierran la página justo al guardar.
let pending = 0;
export const hasPendingWrites = () => pending > 0;

const now = () => Date.now();

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) {
        if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Varias operaciones en una sola transacción: o se guardan todas, o ninguna.
// op: 'put' (key, val) | 'delete' (key) | 'clear' (sin key)
function batch(ops) {
  pending++;
  queue = queue.then(() => new Promise((resolve, reject) => {
    const names = [...new Set(ops.map((o) => o[0]))];
    if (!names.length) return resolve();
    const t = db.transaction(names, 'readwrite');
    for (const [store, op, key, val] of ops) {
      const os = t.objectStore(store);
      if (op === 'put') os.put({ key, value: val });
      else if (op === 'delete') os.delete(key);
      else if (op === 'clear') os.clear();
    }
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  })).catch((err) => console.error('IndexedDB:', err))
    .finally(() => { pending--; });
  return queue;
}

function readAll(store) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Registros antiguos no tienen updatedAt: se considera 0.
const stamped = (r) => ({ ...r, updatedAt: r.updatedAt ?? 0 });

export async function openDb() {
  db = await openIdb();
  // Pide al navegador que no borre los datos si se queda sin espacio.
  navigator.storage?.persist?.().catch(() => {});

  for (const r of await readAll('languages')) state.languages.set(r.value.code, stamped(r.value));
  for (const r of await readAll('decks')) state.decks.set(r.value.id, stamped(r.value));
  for (const r of await readAll('cards')) state.cards.set(r.value.id, stamped(r.value));
  for (const r of await readAll('reviews')) state.reviews.set(r.key, stamped(r.value));
  for (const r of await readAll('settings')) state.settings.set(r.key, stamped(r.value));
  for (const r of await readAll('tombstones')) state.tombstones.set(r.key, r.value);

  if (state.languages.size === 0 && state.tombstones.size === 0) SEED.forEach((l) => saveLanguage(l));
  await queue;
  return state;
}

// ---------- escritura local: cada cambio lleva su fecha ----------

function tomb(table, key, ops, t = now()) {
  state.tombstones.set(`${table}:${key}`, t);
  ops.push(['tombstones', 'put', `${table}:${key}`, t]);
}

export function saveLanguage(l) {
  const rec = { ...l, voice: l.voice ?? '', updatedAt: now() };
  state.languages.set(rec.code, rec);
  batch([['languages', 'put', rec.code, rec]]);
}

export function deleteLanguage(code) {
  state.languages.delete(code);
  const ops = [['languages', 'delete', code]];
  tomb('languages', code, ops);
  batch(ops);
}

export function saveDeck(d) {
  const rec = { ...d, studyOrder: d.studyOrder ?? 'inherit', updatedAt: now() };
  state.decks.set(rec.id, rec);
  batch([['decks', 'put', rec.id, rec]]);
}

export function deleteDeck(id) {
  const ids = [...state.cards.values()].filter((c) => c.deckId === id).map((c) => c.id);
  deleteCards(ids);
  state.decks.delete(id);
  const ops = [['decks', 'delete', id]];
  tomb('decks', id, ops);
  batch(ops);
}

export function saveCard(c) {
  const rec = { ...c, updatedAt: now() };
  state.cards.set(rec.id, rec);
  batch([['cards', 'put', rec.id, rec]]);
}

export function deleteCards(ids) {
  if (!ids.length) return;
  const ops = [];
  const t = now();
  for (const id of ids) {
    state.cards.delete(id);
    state.reviews.delete(id);
    ops.push(['cards', 'delete', id], ['reviews', 'delete', id]);
    tomb('cards', id, ops, t);
    tomb('reviews', id, ops, t);
  }
  batch(ops);
}

// r null borra la reseña (la tarjeta vuelve a ser nueva).
export function saveReview(cardId, r) {
  if (!r) {
    state.reviews.delete(cardId);
    const ops = [['reviews', 'delete', cardId]];
    tomb('reviews', cardId, ops);
    batch(ops);
    return;
  }
  const rec = { cardId, color: r.color, dueAt: r.dueAt, reps: r.reps, lapses: r.lapses, updatedAt: now() };
  state.reviews.set(cardId, rec);
  batch([['reviews', 'put', cardId, rec]]);
}

export function saveSetting(key, value) {
  const rec = { key, value, updatedAt: now() };
  state.settings.set(key, rec);
  batch([['settings', 'put', key, rec]]);
}

// ---------- copias (archivo JSON) ----------

export function snapshot() {
  return {
    app: 'app-idiomas',
    version: 2,
    exportedAt: new Date().toISOString(),
    data: {
      languages: [...state.languages.values()],
      decks: [...state.decks.values()],
      cards: [...state.cards.values()],
      reviews: [...state.reviews.values()],
      settings: Object.fromEntries([...state.settings].map(([k, r]) => [k, { value: r.value, updatedAt: r.updatedAt }])),
      tombstones: Object.fromEntries(state.tombstones),
    },
  };
}

// Lee una copia de cualquier versión (la 1 no tenía fechas ni lápidas).
function parseSnapshot(snap) {
  const d = snap?.data;
  if (snap?.app !== 'app-idiomas' || !d || !Array.isArray(d.decks) || !Array.isArray(d.cards)) {
    throw new Error('El archivo no es una copia de esta app.');
  }
  const out = emptyDataset();
  for (const l of d.languages ?? []) out.languages.set(l.code, stamped(l));
  for (const x of d.decks) out.decks.set(x.id, stamped(x));
  for (const x of d.cards) out.cards.set(x.id, stamped(x));
  for (const r of d.reviews ?? []) out.reviews.set(r.cardId, stamped(r));
  for (const [k, v] of Object.entries(d.settings ?? {})) {
    const isRec = v !== null && typeof v === 'object' && 'updatedAt' in v && 'value' in v;
    out.settings.set(k, { key: k, value: isRec ? v.value : v, updatedAt: isRec ? v.updatedAt ?? 0 : 0 });
  }
  for (const [k, t] of Object.entries(d.tombstones ?? {})) out.tombstones.set(k, t);
  return out;
}

function emptyDataset() {
  return { languages: new Map(), decks: new Map(), cards: new Map(), reviews: new Map(), settings: new Map(), tombstones: new Map() };
}

function replaceState(ds) {
  state.languages = ds.languages;
  state.decks = ds.decks;
  state.cards = ds.cards;
  state.reviews = ds.reviews;
  state.settings = ds.settings;
  state.tombstones = ds.tombstones;
}

async function persistAll() {
  const ops = STORES.map((s) => [s, 'clear']);
  for (const [k, r] of state.languages) ops.push(['languages', 'put', k, r]);
  for (const [k, r] of state.decks) ops.push(['decks', 'put', k, r]);
  for (const [k, r] of state.cards) ops.push(['cards', 'put', k, r]);
  for (const [k, r] of state.reviews) ops.push(['reviews', 'put', k, r]);
  for (const [k, r] of state.settings) ops.push(['settings', 'put', k, r]);
  for (const [k, t] of state.tombstones) ops.push(['tombstones', 'put', k, t]);
  await batch(ops);
}

// Importar: reemplaza lo de este equipo. Lo que venga del archivo cuenta como lo más reciente.
export async function restore(snap) {
  const ds = parseSnapshot(snap);
  const t = now();
  for (const table of TABLES) for (const rec of ds[table].values()) rec.updatedAt = t;
  replaceState(ds);
  await persistAll();
}

// Sincronizar: combina la copia de Drive con la de este equipo.
// Gana el cambio más reciente de cada registro. Un borrado gana si es más nuevo que la última edición.
export async function mergeRemote(snap) {
  const remote = parseSnapshot(snap);
  const local = currentDataset();
  const out = emptyDataset();

  for (const [k, t] of [...local.tombstones, ...remote.tombstones]) {
    out.tombstones.set(k, Math.max(t, out.tombstones.get(k) ?? 0));
  }

  for (const table of TABLES) {
    const keys = new Set([...local[table].keys(), ...remote[table].keys()]);
    for (const key of keys) {
      const a = local[table].get(key);
      const b = remote[table].get(key);
      const best = !a ? b : !b ? a : (b.updatedAt > a.updatedAt ? b : a);
      const deletedAt = out.tombstones.get(`${table}:${key}`) ?? 0;
      if (best && deletedAt <= best.updatedAt) out[table].set(key, best);
    }
  }

  replaceState(out);
  await persistAll();
}

function currentDataset() {
  return {
    languages: state.languages,
    decks: state.decks,
    cards: state.cards,
    reviews: state.reviews,
    settings: state.settings,
    tombstones: state.tombstones,
  };
}
