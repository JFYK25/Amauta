import {
  state, setting, openDb, saveLanguage, deleteLanguage, saveDeck, deleteDeck,
  saveCard, deleteCards, saveReview, saveSetting, snapshot, restore, hasPendingWrites,
} from './storage.mjs';
import { syncNow } from './sync.mjs';
import { COLORS, COLOR_INFO, UNIT_LABELS, DEFAULT_PERIODS, colorOf, isDue, applyRating, countStatuses } from './logic.mjs';

const app = document.querySelector('#app');
const modal = document.querySelector('#modal');

// Estado de pantalla (no se guarda).
const ui = { view: 'decks', deckId: null, study: null, selected: new Set(), search: '', limit: 100, undo: null, sync: '' };

// ---------- utilidades ----------

// randomUUID solo existe en direcciones seguras (localhost o https); esto funciona en cualquier caso.
const uid = () => (crypto.randomUUID
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const langName = (code) => state.languages.get(code)?.name ?? code;
const frontFirst = (d) => [d.front, ...d.langs.filter((c) => c !== d.front)];
const cardsOf = (deckId) => [...state.cards.values()].filter((c) => c.deckId === deckId).sort((a, b) => a.createdAt - b.createdAt);
const STATUS_KEYS = ['nueva', ...COLORS];
const statusLabel = (k) => (k === 'nueva' ? 'Nueva' : COLOR_INFO[k].label);
const notify = (text) => alert(text);

// Iconos SVG dibujados aquí mismo: no dependen de internet.
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
};
const ico = (name) => `<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- tema ----------

const darkMedia = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = setting('theme');
  document.documentElement.dataset.theme = t === 'auto' ? (darkMedia.matches ? 'dark' : 'light') : t;
}
darkMedia.addEventListener('change', () => { if (setting('theme') === 'auto') applyTheme(); });

// ---------- pintado ----------

function render() {
  applyTheme();
  const views = { decks: viewDecks, deck: viewDeck, study: viewStudy, settings: viewSettings };
  app.innerHTML = (views[ui.view] ?? viewDecks)();
}

function topbar(title, actions = '', back = null) {
  return `<header class="topbar">
    <div class="brand">${back ? `<button class="icon-btn" data-go="${back}" title="Volver" aria-label="Volver">${ico('back')}</button>` : ''}<span>${esc(title)}</span></div>
    <div class="top-actions">${actions}<button class="btn ghost" data-go="settings">Ajustes</button></div>
  </header>`;
}

function go(view) {
  if (view !== 'study') ui.study = null;
  ui.view = view;
  ui.search = '';
  ui.limit = 100;
  ui.selected.clear();
  render();
}

// ----- mazos -----

function viewDecks() {
  const mode = setting('viewMode');
  return `${topbar('Mis mazos', `<button class="btn primary" data-action="new-deck">${ico('plus')} Nuevo mazo</button>`)}
  <main class="page">
    <div class="toolbar">
      <label class="search-box" title="Buscar mazo">${ico('search')}<input data-input="deck-search" placeholder="Buscar mazo" aria-label="Buscar mazo" value="${esc(ui.search)}"></label>
      <div class="seg">
        <button class="${mode === 'grid' ? 'on' : ''}" data-action="view" data-mode="grid" title="Cuadrícula" aria-label="Cuadrícula">${ico('grid')}</button>
        <button class="${mode === 'list' ? 'on' : ''}" data-action="view" data-mode="list" title="Lista" aria-label="Lista">${ico('list')}</button>
      </div>
    </div>
    <div id="list">${deckList()}</div>
  </main>`;
}

function deckList() {
  const now = Date.now();
  const q = ui.search.trim().toLowerCase();
  const decks = [...state.decks.values()]
    .filter((d) => !q || d.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (!decks.length) {
    if (state.decks.size) return `<p class="empty">Ningún mazo coincide con la búsqueda.</p>`;
    return `<div class="empty-state">
      <h2>Aún no tienes mazos</h2>
      <p>Un mazo agrupa tarjetas de los mismos idiomas. Eliges los idiomas, marcas cuál va de frente y después añades tarjetas.</p>
      <button class="btn primary" data-action="new-deck">Crear mi primer mazo</button></div>`;
  }
  const tile = setting('viewMode') !== 'list';
  return `<div class="${tile ? 'tiles' : 'rows'}">${decks.map((d) => deckItem(d, now, tile)).join('')}</div>`;
}

function deckItem(d, now, tile) {
  const cards = cardsOf(d.id);
  const st = countStatuses(cards.map((c) => state.reviews.get(c.id)), now);
  const due = cards.filter((c) => isDue(state.reviews.get(c.id), now)).length;
  return `<article class="${tile ? 'tile' : 'row-item'}">
    <div class="deck-info" data-action="open-deck" data-id="${d.id}">
      <h3>${esc(d.name)}</h3>
      <p>${cards.length} tarjetas · ${due} para estudiar</p>
      <p>${d.langs.map((c) => esc(langName(c))).join(' · ')}</p>
    </div>
    ${colorBar(st)}
    <div class="deck-actions">
      <button class="btn primary sm" data-action="study" data-id="${d.id}" title="Repasar">${ico('play')} Repasar</button>
      <button class="btn ghost sm" data-action="delete-deck" data-id="${d.id}" title="Borrar mazo" aria-label="Borrar mazo">${ico('trash')}</button>
    </div>
  </article>`;
}

function colorBar(st) {
  const total = STATUS_KEYS.reduce((n, k) => n + st[k], 0);
  if (!total) return `<div class="bar"></div>`;
  return `<div class="bar">${STATUS_KEYS.filter((k) => st[k])
    .map((k) => `<span class="k-${k}" style="flex:${st[k]}" title="${statusLabel(k)}: ${st[k]}"></span>`).join('')}</div>`;
}

// ----- mazo (tabla de tarjetas) -----

function viewDeck() {
  const d = state.decks.get(ui.deckId);
  if (!d) { ui.view = 'decks'; return viewDecks(); }
  const orderOpts = [['inherit', 'Orden general'], ['orden', 'En orden'], ['aleatorio', 'Aleatorio']]
    .map(([v, t]) => `<option value="${v}" ${(d.studyOrder ?? 'inherit') === v ? 'selected' : ''}>${t}</option>`).join('');
  return `${topbar(d.name, `
      <select data-input="deck-order" title="Orden de estudio">${orderOpts}</select>
      <button class="btn ghost" data-action="study" data-id="${d.id}" title="Repasar">${ico('play')} Repasar</button>
      <button class="btn ghost" data-action="study-all" data-id="${d.id}" title="Repasar todas las tarjetas">Repasar todo</button>
      <button class="btn primary" data-action="new-card">${ico('plus')} Tarjeta</button>
      <button class="btn ghost" data-action="delete-selected" title="Borrar las tarjetas marcadas">${ico('check')}${ico('trash')}</button>`, 'decks')}
  <main class="page">
    <div class="toolbar">
      <label class="search-box" title="Buscar tarjeta">${ico('search')}<input data-input="card-search" placeholder="Buscar tarjeta" aria-label="Buscar tarjeta" value="${esc(ui.search)}"></label>
    </div>
    <div id="table">${cardTable(d)}</div>
  </main>`;
}

function cardTable(d) {
  const all = cardsOf(d.id);
  if (!all.length) {
    return `<div class="empty-state">
      <h2>Este mazo está vacío</h2>
      <p>Pulsa “+ Tarjeta” y escribe la palabra en cada idioma del mazo. Pronunciación y consejo son opcionales.</p></div>`;
  }
  const q = ui.search.trim().toLowerCase();
  const cards = all.filter((c) => !q || Object.values(c.fields)
    .map((f) => `${f.text} ${f.pronunciation} ${f.tip}`).join(' ').toLowerCase().includes(q));
  if (!cards.length) return `<p class="empty">Sin resultados.</p>`;

  const now = Date.now();
  const order = frontFirst(d);
  const shown = cards.slice(0, ui.limit);
  const rows = shown.map((c) => {
    const st = colorOf(state.reviews.get(c.id), now);
    return `<tr style="--tint:var(--c-${st})">
      <td class="check"><input type="checkbox" data-check="${c.id}" ${ui.selected.has(c.id) ? 'checked' : ''}></td>
      ${order.map((code) => `<td>${esc(c.fields[code]?.text)}</td>`).join('')}
      <td><span class="pill k-${st}">${statusLabel(st)}</span></td>
      <td><button class="btn ghost sm" data-action="edit-card" data-id="${c.id}">Editar</button></td>
    </tr>`;
  }).join('');
  const more = cards.length > shown.length
    ? `<div class="more"><button class="btn ghost" data-action="more">Mostrar más (${cards.length - shown.length} restantes)</button></div>` : '';

  return `<div class="table-wrap"><table>
    <thead><tr><th></th>${order.map((c) => `<th>${esc(langName(c))}${c === d.front ? ' <small>(frente)</small>' : ''}</th>`).join('')}<th>Estado</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>${more}`;
}

// ----- estudio -----

// todas = true repasa todas las tarjetas del mazo, sin importar su color ni su periodo.
function startStudy(deckId, todas = false) {
  const d = state.decks.get(deckId);
  if (!d) return;
  const now = Date.now();
  const due = cardsOf(deckId).filter((c) => todas || isDue(state.reviews.get(c.id), now));
  const order = d.studyOrder && d.studyOrder !== 'inherit' ? d.studyOrder : setting('studyOrder');
  ui.deckId = deckId;
  ui.study = { deckId, queue: order === 'aleatorio' ? shuffle(due) : due, index: 0, revealed: 1, done: 0, again: new Set() };
  ui.undo = null;
  ui.view = 'study';
  render();
}

function viewStudy() {
  const s = ui.study;
  const d = s && state.decks.get(s.deckId);
  if (!s || !d) { ui.view = 'decks'; return viewDecks(); }
  const card = s.queue[s.index];
  if (!card) {
    return `${topbar(d.name, '', 'deck')}
    <main class="page center"><div class="empty-state">
      <h2>${s.done ? 'Sesión terminada' : 'No hay tarjetas para estudiar ahora'}</h2>
      <p>${s.done ? `Repasaste ${s.done} tarjeta(s).` : 'Vuelve más tarde o añade tarjetas nuevas.'}</p>
      <button class="btn primary" data-go="deck">Volver al mazo</button></div></main>`;
  }
  const order = frontFirst(d);
  const bands = order.map((code, i) => bandHtml(code, i, card, s.revealed)).join('');
  const choices = COLORS.map((c, i) => `<button class="choice choice-${c}" data-action="rate" data-color="${c}">
      <kbd>${i + 1}</kbd>${COLOR_INFO[c].label}</button>`).join('');
  return `${topbar(d.name, `<span class="progress">${s.index + 1} / ${s.queue.length}</span>`, 'deck')}
  <main class="page study">
    <article class="card-face">${bands}</article>
    ${s.revealed >= order.length
      ? `<div class="choices">${choices}</div>`
      : `<p class="hint">Pulsa Espacio o “Mostrar” para ver el siguiente idioma.</p>`}
  </main>`;
}

function bandHtml(code, i, card, revealed) {
  const name = langName(code);
  if (i > revealed) return '';
  if (i === revealed) return `<button class="band reveal" data-action="reveal">Mostrar ${esc(name)}</button>`;
  const f = card.fields[code] ?? {};
  const voice = state.languages.get(code)?.voice;
  return `<section class="band ${i === 0 ? 'front' : ''}">
    <div class="band-head"><span>${esc(name)}</span>${voice
      ? `<button class="btn ghost sm" data-action="speak" data-code="${esc(code)}" data-text="${esc(f.text)}">Escuchar</button>` : ''}</div>
    <p class="text">${esc(f.text) || '—'}</p>
    ${f.pronunciation ? `<p class="sub">${esc(f.pronunciation)}</p>` : ''}
    ${f.tip ? `<p class="tip">${esc(f.tip)}</p>` : ''}
  </section>`;
}

function rate(color) {
  const s = ui.study;
  const card = s?.queue[s.index];
  if (!card) return;
  const prev = state.reviews.get(card.id) ?? null;
  const next = applyRating(prev, color, Date.now(), setting('colorPeriods'));
  ui.undo = { cardId: card.id, prev, index: s.index, requeued: false, deckId: s.deckId };
  saveReview(card.id, next);
  s.done++;
  // Difícil vuelve a salir en esta misma sesión, una vez.
  if (color === 'rojo' && !s.again.has(card.id)) {
    s.again.add(card.id);
    s.queue.push(card);
    ui.undo.requeued = true;
  }
  s.index++;
  s.revealed = 1;
  render();
}

function undo() {
  const u = ui.undo;
  if (!u) return;
  ui.undo = null;
  saveReview(u.cardId, u.prev);
  const s = ui.study;
  if (s && ui.view === 'study' && s.deckId === u.deckId) {
    if (u.requeued) { s.queue.pop(); s.again.delete(u.cardId); }
    s.index = u.index;
    s.done = Math.max(0, s.done - 1);
    s.revealed = state.decks.get(u.deckId)?.langs.length ?? 1;
  }
  render();
}

function speak(text, code) {
  if (!text || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = code;
  const voiceName = state.languages.get(code)?.voice;
  const voice = speechSynthesis.getVoices().find((v) => v.name === voiceName);
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// ----- ajustes -----

function viewSettings() {
  const periods = setting('colorPeriods');
  const voices = 'speechSynthesis' in window ? speechSynthesis.getVoices() : [];
  const order = setting('studyOrder');
  const theme = setting('theme');
  return `${topbar('Ajustes', '', 'decks')}
  <main class="page settings">
    <section class="panel"><h2>Estudio</h2>
      <label class="field">Orden general
        <select data-setting="studyOrder">
          <option value="orden" ${order === 'orden' ? 'selected' : ''}>En orden</option>
          <option value="aleatorio" ${order === 'aleatorio' ? 'selected' : ''}>Aleatorio</option>
        </select>
      </label>
    </section>

    <section class="panel"><h2>Periodos de cada color</h2>
      <p class="hint">Cuando termina el periodo de una tarjeta verde, pasa sola a morado para repetir el ciclo.</p>
      ${COLORS.map((c) => periodRow(c, periods[c] ?? DEFAULT_PERIODS[c])).join('')}
    </section>

    <section class="panel"><h2>Idiomas</h2>
      <p class="hint">${voices.length ? 'Elige una voz para escuchar cada idioma.' : 'Este navegador o equipo no tiene voces para escuchar.'}</p>
      ${[...state.languages.values()].map((l) => langRow(l, voices)).join('')}
      <form class="inline-form" data-form="new-language">
        <input name="code" placeholder="Código (ej. fr-FR)" required>
        <input name="name" placeholder="Nombre (ej. Francés)" required>
        <button class="btn primary">Añadir idioma</button>
      </form>
    </section>

    <section class="panel"><h2>Apariencia</h2>
      <label class="field">Tema
        <select data-setting="theme">
          ${[['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']]
            .map(([v, t]) => `<option value="${v}" ${theme === v ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </label>
    </section>

    <section class="panel"><h2>Google Drive</h2>
      <p class="hint">Sincroniza mazos, tarjetas y avance entre tus equipos. La copia queda en una carpeta privada de tu Drive que solo usa esta app. Necesitas conexión a internet.</p>
      <div class="row-btns"><button class="btn primary" data-action="sync">Sincronizar ahora</button></div>
      <p class="hint">${esc(ui.sync)}</p>
    </section>

    <section class="panel"><h2>Copia de seguridad</h2>
      <p class="hint">Guarda todo (mazos, tarjetas, colores, periodos y ajustes) en un archivo, o restaura una copia anterior.</p>
      <div class="row-btns">
        <button class="btn ghost" data-action="export">Exportar copia</button>
        <button class="btn ghost" data-action="import">Importar copia</button>
      </div>
    </section>
  </main>`;
}

function periodRow(c, p) {
  return `<div class="period-row">
    <span class="pill k-${c}">${COLOR_INFO[c].label}</span>
    <input type="number" min="1" step="1" value="${p.value}" data-period="${c}" data-field="value">
    <select data-period="${c}" data-field="unit">
      ${Object.entries(UNIT_LABELS).map(([u, t]) => `<option value="${u}" ${p.unit === u ? 'selected' : ''}>${t}</option>`).join('')}
    </select>
  </div>`;
}

function langRow(l, voices) {
  const opts = voices.map((v) => `<option value="${esc(v.name)}" ${v.name === l.voice ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  return `<div class="lang-row">
    <div><strong>${esc(l.name)}</strong> <small>${esc(l.code)}</small></div>
    <select data-voice="${esc(l.code)}" ${voices.length ? '' : 'disabled'}><option value="">Sin voz</option>${opts}</select>
    <button class="btn ghost sm" data-action="delete-language" data-code="${esc(l.code)}">Borrar</button>
  </div>`;
}

function removeLanguage(code) {
  if ([...state.decks.values()].some((d) => d.langs.includes(code))) {
    return notify('Este idioma está en uno o más mazos. Borra esos mazos primero.');
  }
  deleteLanguage(code);
  render();
}

// ----- modales (crear mazo y tarjeta) -----

function openModal(form, title, body, submitLabel = 'Guardar', extra = '') {
  modal.innerHTML = `<form class="modal-form" data-form="${form}">
    <h2>${esc(title)}</h2>${body}
    <footer>
      <button type="button" class="btn ghost" data-action="close-modal">Cancelar</button>
      ${extra}
      <button class="btn primary">${submitLabel}</button>
    </footer>
  </form>`;
  modal.showModal();
  modal.querySelector('input')?.focus();
}

function openNewDeck() {
  const list = [...state.languages.values()];
  if (!list.length) return notify('Primero añade idiomas en Ajustes.');
  const body = `<label>Nombre<input name="name" required placeholder="Ej. Palabras de viaje"></label>
    <p class="hint">Marca los idiomas del mazo y elige cuál va de frente. Los demás aparecen detrás.</p>
    <div class="lang-pick">${list.map((l) => `<div class="pick">
      <label><input type="checkbox" name="langs" value="${esc(l.code)}"> ${esc(l.name)}</label>
      <label><input type="radio" name="front" value="${esc(l.code)}"> De frente</label>
    </div>`).join('')}</div>`;
  openModal('new-deck', 'Nuevo mazo', body, 'Crear mazo');
}

function openNewCard() {
  const d = state.decks.get(ui.deckId);
  if (!d) return;
  const body = frontFirst(d).map((code) => `<fieldset>
      <legend>${esc(langName(code))}${code === d.front ? ' · frente' : ''}</legend>
      <input name="text:${esc(code)}" placeholder="Texto" ${code === d.front ? 'required' : ''} autocomplete="off">
      <input name="pron:${esc(code)}" placeholder="Pronunciación (opcional)" autocomplete="off">
      <input name="tip:${esc(code)}" placeholder="Consejo (opcional)" autocomplete="off">
    </fieldset>`).join('');
  openModal('new-card', 'Nueva tarjeta', body, 'Guardar', `<button class="btn ghost" name="more" value="more">Guardar y añadir otra</button>`);
}

// ----- editar tarjeta -----

function cardFieldsHtml(d, c = null) {
  return frontFirst(d).map((code) => {
    const f = c?.fields?.[code] ?? {};
    const req = code === d.front ? 'required' : '';
    return `<fieldset>
      <legend>${esc(langName(code))}${code === d.front ? ' · frente' : ''}</legend>
      <input name="text:${esc(code)}" placeholder="Texto" ${req} value="${esc(f.text)}" autocomplete="off">
      <input name="pron:${esc(code)}" placeholder="Pronunciación (opcional)" value="${esc(f.pronunciation)}" autocomplete="off">
      <input name="tip:${esc(code)}" placeholder="Consejo (opcional)" value="${esc(f.tip)}" autocomplete="off">
    </fieldset>`;
  }).join('');
}

function openEditCard(cardId) {
  const c = state.cards.get(cardId);
  const d = c && state.decks.get(c.deckId);
  if (!c || !d) return;
  const body = `<input type="hidden" name="cardId" value="${esc(c.id)}">${cardFieldsHtml(d, c)}`;
  openModal('edit-card', 'Editar tarjeta', body, 'Guardar cambios');
}

function readFields(fd, d) {
  const fields = {};
  for (const code of d.langs) {
    fields[code] = {
      text: String(fd.get(`text:${code}`) ?? '').trim(),
      pronunciation: String(fd.get(`pron:${code}`) ?? '').trim(),
      tip: String(fd.get(`tip:${code}`) ?? '').trim(),
    };
  }
  if (!fields[d.front].text) {
    notify('Escribe el texto del idioma de frente.');
    return null;
  }
  return fields;
}

function updateCard(form) {
  const fd = new FormData(form);
  const old = state.cards.get(String(fd.get('cardId') ?? ''));
  const d = old && state.decks.get(old.deckId);
  if (!old || !d) return;
  const fields = readFields(fd, d);
  if (!fields) return;
  // Conserva la fecha de creación y el avance de la tarjeta; solo cambian los textos.
  saveCard({ ...old, fields });
  modal.close();
  render();
}

// ----- acciones de formularios -----

function createDeck(fd) {
  const name = String(fd.get('name') ?? '').trim();
  const picked = fd.getAll('langs');
  const front = String(fd.get('front') ?? '');
  if (!name) return notify('Escribe un nombre para el mazo.');
  if (!picked.length) return notify('Elige al menos un idioma.');
  if (!picked.includes(front)) return notify('Marca de frente uno de los idiomas elegidos.');
  const d = {
    id: uid(), name, front,
    langs: [front, ...picked.filter((c) => c !== front)],
    studyOrder: 'inherit',
    createdAt: Date.now(),
  };
  saveDeck(d);
  modal.close();
  ui.deckId = d.id;
  go('deck');
}

function createCard(form, more) {
  const d = state.decks.get(ui.deckId);
  if (!d) return;
  const fd = new FormData(form);
  const fields = {};
  for (const code of d.langs) {
    fields[code] = {
      text: String(fd.get(`text:${code}`) ?? '').trim(),
      pronunciation: String(fd.get(`pron:${code}`) ?? '').trim(),
      tip: String(fd.get(`tip:${code}`) ?? '').trim(),
    };
  }
  if (!fields[d.front].text) return notify('Escribe el texto del idioma de frente.');
  saveCard({ id: uid(), deckId: d.id, fields, createdAt: Date.now() });
  if (more) {
    form.reset();
    form.querySelector('input')?.focus();
    return;
  }
  modal.close();
  render();
}

function addLanguage(fd) {
  const code = String(fd.get('code') ?? '').trim();
  const name = String(fd.get('name') ?? '').trim();
  if (!code || !name) return notify('Escribe el código y el nombre.');
  if (state.languages.has(code)) return notify('Ese código ya existe.');
  saveLanguage({ code, name, voice: '' });
  render();
}

// ----- copia: exportar e importar -----

function exportCopy() {
  const blob = new Blob([JSON.stringify(snapshot(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: `app-idiomas-${new Date().toISOString().slice(0, 10)}.json`,
  });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importCopy() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const snap = JSON.parse(await file.text());
      if (!confirm('Esto reemplaza todos los datos actuales por los de la copia. ¿Continuar?')) return;
      await restore(snap);
      ui.study = null;
      go('decks');
      notify('Copia importada.');
    } catch (err) {
      notify(`No se pudo importar: ${err.message}`);
    }
  };
  input.click();
}

async function handleSync() {
  ui.sync = 'Sincronizando…';
  render();
  try {
    await syncNow();
    const hora = new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
    ui.sync = `Sincronizado a las ${hora}.`;
  } catch (err) {
    ui.sync = `No se pudo sincronizar: ${err.message}`;
  }
  render();
}

// ---------- eventos ----------

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action],[data-go]');
  if (!el) return;
  if (el.dataset.go) return go(el.dataset.go);
  const id = el.dataset.id;
  switch (el.dataset.action) {
    case 'new-deck': return openNewDeck();
    case 'new-card': return openNewCard();
    case 'edit-card': return openEditCard(id);
    case 'open-deck': ui.deckId = id; return go('deck');
    case 'study': return startStudy(id);
    case 'study-all': return startStudy(id, true);
    case 'reveal': if (ui.study) ui.study.revealed++; return render();
    case 'rate': return rate(el.dataset.color);
    case 'speak': return speak(el.dataset.text, el.dataset.code);
    case 'more': ui.limit += 100; return render();
    case 'view': saveSetting('viewMode', el.dataset.mode); return render();
    case 'undo': return undo();
    case 'close-modal': return modal.close();
    case 'delete-deck': {
      const name = state.decks.get(id)?.name ?? '';
      if (confirm(`¿Borrar el mazo "${name}" y todas sus tarjetas?`)) deleteDeck(id);
      return render();
    }
    case 'delete-selected': {
      const n = ui.selected.size;
      if (n && confirm(`¿Borrar ${n} tarjeta(s)?`)) {
        deleteCards([...ui.selected]);
        ui.selected.clear();
      }
      return render();
    }
    case 'delete-language': return removeLanguage(el.dataset.code);
    case 'export': return exportCopy();
    case 'import': return importCopy();
    case 'sync': return handleSync();
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.check) {
    if (t.checked) ui.selected.add(t.dataset.check);
    else ui.selected.delete(t.dataset.check);
    return;
  }
  if (t.dataset.input === 'deck-order') {
    const d = state.decks.get(ui.deckId);
    if (d) { d.studyOrder = t.value; saveDeck(d); }
    return;
  }
  if (t.dataset.setting) {
    saveSetting(t.dataset.setting, t.value);
    applyTheme();
    return;
  }
  if (t.dataset.period) {
    const periods = { ...setting('colorPeriods') };
    const cur = { ...(periods[t.dataset.period] ?? DEFAULT_PERIODS[t.dataset.period]) };
    if (t.dataset.field === 'value') cur.value = Math.max(1, Math.round(Number(t.value)) || 1);
    else cur.unit = t.value;
    periods[t.dataset.period] = cur;
    saveSetting('colorPeriods', periods);
    return;
  }
  if (t.dataset.voice) {
    const l = state.languages.get(t.dataset.voice);
    if (l) saveLanguage({ ...l, voice: t.value });
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.input === 'deck-search') {
    ui.search = t.value;
    document.querySelector('#list').innerHTML = deckList();
  }
  if (t.dataset.input === 'card-search') {
    ui.search = t.value;
    ui.limit = 100;
    document.querySelector('#table').innerHTML = cardTable(state.decks.get(ui.deckId));
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  switch (form.dataset.form) {
    case 'new-deck': return createDeck(new FormData(form));
    case 'new-card': return createCard(form, e.submitter?.value === 'more');
    case 'edit-card': return updateCard(form);
    case 'new-language': return addLanguage(new FormData(form));
  }
});

const isTyping = (e) => /INPUT|SELECT|TEXTAREA/.test(e.target.tagName);

document.addEventListener('keydown', (e) => {
  if (modal.open) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !isTyping(e)) {
    e.preventDefault();
    return undo();
  }
  if (ui.view !== 'study' || !ui.study || isTyping(e)) return;
  const s = ui.study;
  const d = state.decks.get(s.deckId);
  const total = d ? d.langs.length : 1;
  if (e.code === 'Space') {
    e.preventDefault();
    if (s.revealed < total) { s.revealed++; render(); }
    return;
  }
  const n = Number(e.key);
  if (n >= 1 && n <= COLORS.length && s.revealed >= total && s.queue[s.index]) rate(COLORS[n - 1]);
});

// ---------- arranque ----------

// Solo avisa si todavía se están guardando datos al cerrar la página.
window.addEventListener('beforeunload', (e) => {
  if (hasPendingWrites()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

async function init() {
  await openDb();
  if ('speechSynthesis' in window) {
    speechSynthesis.onvoiceschanged = () => { if (ui.view === 'settings') render(); };
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.error('Service worker:', err));
  }
  render();
}

init().catch((err) => {
  app.innerHTML = `<p class="empty">No se pudo abrir el almacenamiento del navegador: ${esc(err.message ?? err)}</p>`;
});
