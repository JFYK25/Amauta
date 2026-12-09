// Sincronización con Google Drive. La copia se guarda en la carpeta privada de la app
// (appDataFolder): otras apps y tu Drive normal no la ven.

import { GOOGLE_CLIENT_ID } from './config.mjs';
import { snapshot, mergeRemote } from './storage.mjs';

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const FILE_NAME = 'app-idiomas.json';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

let token = null;
let expiresAt = 0;
let tokenClient = null;
let pending = null; // promesa esperando la respuesta de Google

function loadGoogle() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('no se pudo cargar Google (¿hay conexión?)'));
    document.head.append(s);
  });
}

async function getToken() {
  if (token && Date.now() < expiresAt - 60_000) return token;
  if (GOOGLE_CLIENT_ID.startsWith('PEGA_AQUI')) throw new Error('falta el Client ID en src/config.mjs');
  await loadGoogle();

  return new Promise((resolve, reject) => {
    if (!tokenClient) {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: SCOPE,
        callback: (resp) => {
          const p = pending;
          pending = null;
          if (!p) return;
          if (resp.error) return p.reject(new Error(resp.error));
          token = resp.access_token;
          expiresAt = Date.now() + Number(resp.expires_in ?? 3600) * 1000;
          p.resolve(token);
        },
        error_callback: (err) => {
          const p = pending;
          pending = null;
          p?.reject(new Error(err?.type ?? 'cancelado'));
        },
      });
    }
    pending = { resolve, reject };
    tokenClient.requestAccessToken({ prompt: '' });
  });
}

async function call(url, options = {}) {
  const t = await getToken();
  const res = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${t}`, ...(options.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Drive respondió ${res.status}`);
  return res;
}

async function findFileId() {
  const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const res = await call(`${API}?spaces=appDataFolder&q=${q}&fields=files(id)`);
  const data = await res.json();
  return data.files?.[0]?.id ?? null;
}

async function download(id) {
  const res = await call(`${API}/${id}?alt=media`);
  return res.json();
}

async function upload(id, body) {
  const json = JSON.stringify(body);
  if (id) {
    await call(`${UPLOAD}/${id}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: json,
    });
    return;
  }
  // Primera vez: se crea el archivo dentro de appDataFolder.
  const boundary = `idiomas${crypto.randomUUID()}`;
  const meta = JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'] });
  const multipart = [
    `--${boundary}`, 'Content-Type: application/json; charset=UTF-8', '', meta,
    `--${boundary}`, 'Content-Type: application/json', '', json,
    `--${boundary}--`, '',
  ].join('\r\n');
  await call(`${UPLOAD}?uploadType=multipart`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
}

// 1) Lee la copia de Drive y la combina con la de este equipo.
// 2) Sube el resultado, para que el otro equipo lo reciba igual.
export async function syncNow() {
  if (!navigator.onLine) throw new Error('no hay conexión a internet');
  const id = await findFileId();
  if (id) await mergeRemote(await download(id));
  await upload(id, snapshot());
}
