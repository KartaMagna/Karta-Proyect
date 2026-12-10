import {colorsById, renderChoice, renderOptions, renderUrls} from './color-render.js?v=11';
import {baseSpecies, species} from './species.js?v=8';
import {readSpeciesIcon} from './species-reader.js?v=7';

const statNames = ['Vida', 'Resistencia', 'Torpor', 'Comida', 'Peso', 'Oxígeno', 'Daño', 'Impronta'];
const columns = ['Stat', 'Cantidad máxima', 'PB', 'PM', 'PS'];
const ui = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), el => [el.id, el]));
const form = ui['dino-form'];
const inputs = form.elements;
let records = [];
let hologram = '';
let renderTimer;
let renderUrl = '';
let desiredRender = '';
let loadVersion = 0;
const browserOnly = location.hostname.endsWith('github.io') || new URLSearchParams(location.search).get('local') === '1';
let account = {signedIn: browserOnly, canEdit: false, username:'', authType:browserOnly ? 'browser' : 'guest'};
let accountKnown = false;
let editing = null;
let media = {};
let pendingMedia = 0;
let busy = false;
let editorVersion = 0;
let captureFile = null;
let scanVersion = 0;
let cropStart = null;
let cropSelection = null;
let activeView = 'mine';
let authMode = 'login';
let exportSelection = new Set();
let transferBusy = false;

const archiveFormat = 'ark-dino-collection';
const archiveVersion = 1;
const maxArchiveBytes = 50 * 1024 * 1024;
const maxArchiveDinos = 500;
const maxDinoImageBytes = 2 * 1024 * 1024;
const localDbName = 'valkysaurios-browser-data';
let localDbPromise;
const archiveCrcTable = Uint32Array.from({length:256}, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function localDb() {
  if (!localDbPromise) localDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(localDbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('dinos', {keyPath:'id'});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('No se pudo abrir el almacenamiento privado de este navegador.'));
  });
  return localDbPromise;
}

async function localDinoStore(action, dino) {
  const db = await localDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dinos', 'readwrite');
    const store = tx.objectStore('dinos');
    const request = action === 'all' ? store.getAll() : action === 'put' ? store.put(dino) : store.delete(dino);
    let result;
    request.onsuccess = () => { result = request.result; };
    request.onerror = () => reject(new Error('No se pudo guardar la ficha en este navegador.'));
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(new Error('El almacenamiento local está lleno o no disponible.'));
  });
}

function blobDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('No se pudo conservar una de las imágenes.'));
    reader.readAsDataURL(blob);
  });
}

function newDinoId() {
  return crypto.randomUUID ? crypto.randomUUID() : 'dino-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = archiveCrcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function put16(view, offset, value) { view.setUint16(offset, value, true); }
function put32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }

function makeZipStore(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const bytes = file.bytes;
    if (!name.length || name.length > 65535 || bytes.byteLength > 0xffffffff) throw new Error('Una ficha o imagen supera el tamaño permitido para el ZIP.');
    const checksum = crc32(bytes);
    const local = new Uint8Array(30 + name.length + bytes.length);
    const localView = new DataView(local.buffer);
    put32(localView, 0, 0x04034b50);
    put16(localView, 4, 20);
    put16(localView, 6, 0x0800);
    put16(localView, 8, 0);
    put32(localView, 14, checksum);
    put32(localView, 18, bytes.length);
    put32(localView, 22, bytes.length);
    put16(localView, 26, name.length);
    put16(localView, 28, 0);
    local.set(name, 30);
    local.set(bytes, 30 + name.length);
    localParts.push(local);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    put32(centralView, 0, 0x02014b50);
    put16(centralView, 4, 20);
    put16(centralView, 6, 20);
    put16(centralView, 8, 0x0800);
    put16(centralView, 10, 0);
    put32(centralView, 16, checksum);
    put32(centralView, 20, bytes.length);
    put32(centralView, 24, bytes.length);
    put16(centralView, 28, name.length);
    put16(centralView, 30, 0);
    put16(centralView, 32, 0);
    put16(centralView, 34, 0);
    put16(centralView, 36, 0);
    put32(centralView, 38, 0);
    put32(centralView, 42, offset);
    central.set(name, 46);
    centralParts.push(central);
    offset += local.length;
  }
  const centralOffset = offset;
  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  if (files.length > 65535 || centralOffset + centralSize > 0xffffffff) throw new Error('El archivo ZIP es demasiado grande.');
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  put32(endView, 0, 0x06054b50);
  put16(endView, 8, files.length);
  put16(endView, 10, files.length);
  put32(endView, 12, centralSize);
  put32(endView, 16, centralOffset);
  return new Blob([...localParts, ...centralParts, end], {type:'application/zip'});
}

async function readZipStore(file) {
  if (!(file instanceof Blob) || file.size < 22 || file.size > maxArchiveBytes) throw new Error('El archivo no es un ZIP válido o supera los 50 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endOffset = bytes.length - 22;
  if (view.getUint32(endOffset, true) !== 0x06054b50 || view.getUint16(endOffset + 20, true) !== 0) {
    throw new Error('El ZIP está dañado o no tiene el formato esperado.');
  }
  const decoder = new TextDecoder('utf-8', {fatal:true});
  const entries = new Map();
  let cursor = 0;
  let totalBytes = 0;
  while (cursor + 4 <= bytes.length) {
    const signature = view.getUint32(cursor, true);
    if (signature === 0x02014b50 || signature === 0x06054b50) break;
    if (signature !== 0x04034b50 || cursor + 30 > bytes.length) throw new Error('El ZIP contiene una estructura no válida.');
    const flags = view.getUint16(cursor + 6, true);
    const method = view.getUint16(cursor + 8, true);
    const checksum = view.getUint32(cursor + 14, true);
    const compressedSize = view.getUint32(cursor + 18, true);
    const uncompressedSize = view.getUint32(cursor + 22, true);
    const nameLength = view.getUint16(cursor + 26, true);
    const extraLength = view.getUint16(cursor + 28, true);
    const dataStart = cursor + 30 + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if ((flags & 1) || (flags & 8) || method !== 0 || compressedSize !== uncompressedSize || dataEnd > bytes.length) {
      throw new Error('Este ZIP usa una compresión no compatible. Exporta las fichas desde la página e inténtalo de nuevo.');
    }
    let name;
    try { name = decoder.decode(bytes.subarray(cursor + 30, cursor + 30 + nameLength)); }
    catch { throw new Error('El ZIP contiene nombres de archivo no válidos.'); }
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || entries.has(name)) {
      throw new Error('El ZIP contiene una ruta de archivo no válida.');
    }
    const data = bytes.slice(dataStart, dataEnd);
    totalBytes += data.length;
    if (totalBytes > maxArchiveBytes || crc32(data) !== checksum) throw new Error('El ZIP está dañado o supera el tamaño permitido.');
    entries.set(name, data);
    cursor = dataEnd;
  }
  return entries;
}

function archiveImageType(path) {
  const extension = path.toLowerCase().split('.').pop();
  return extension === 'png' ? 'image/png' : extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : extension === 'webp' ? 'image/webp' : '';
}

function validateArchiveManifest(manifest, files) {
  if (!manifest || manifest.format !== archiveFormat || manifest.version !== archiveVersion || !Array.isArray(manifest.dinos) || !manifest.dinos.length) {
    throw new Error('El ZIP no contiene fichas exportadas desde esta página.');
  }
  if (manifest.dinos.length > maxArchiveDinos) throw new Error('El ZIP contiene demasiadas fichas para importarlas de una vez.');
  for (const entry of manifest.dinos) {
    const dino = entry?.dino;
    if (!dino || typeof dino.name !== 'string' || !dino.name.trim() || dino.name.length > 70 || !Array.isArray(dino.stats) || dino.stats.length !== 8 || !Array.isArray(dino.colors) || dino.colors.length !== 6) {
      throw new Error('Una ficha del ZIP está incompleta o no es compatible.');
    }
    for (const key of ['capture','portrait']) {
      const path = entry.media?.[key];
      if (path == null) continue;
      const type = archiveImageType(path);
      const image = files.get(path);
      if (!type || !image || !image.length || image.length > maxDinoImageBytes) throw new Error('El ZIP tiene una imagen ausente, dañada o incompatible.');
    }
  }
  if (!files.has('manifest.json')) throw new Error('No se encontró la lista de fichas dentro del ZIP.');
}

function node(tag, className, content) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (content !== undefined) el.textContent = content;
  return el;
}

function appendButton(parent, label, classes, callback) {
  const button = node('button', classes, label);
  button.type = 'button';
  button.addEventListener('click', callback);
  parent.append(button);
  return button;
}

function field(name, label, options = {}) {
  const input = Object.assign(node('input'), { name }, options);
  input.setAttribute('aria-label', label);
  return input;
}

function statsTable(dino, savedCard = false) {
  const table = node('table');
  const headings = table.createTHead().insertRow();
  columns.forEach((label, index) => {
    const th = node('th', '', label);
    th.scope = 'col';
    if (index > 1) th.title = ['Primer número', 'Segundo número', 'Tercer número'][index - 2];
    headings.append(th);
  });

  const body = table.createTBody();
  statNames.forEach((name, index) => {
    if (savedCard && (index === 2 || index === 7)) return;
    const row = body.insertRow();
    const th = node('th');
    th.scope = 'row';
    const label = node('span', 'stat-icon');
    const icon = node('img');
    icon.src = new URL('stat-' + index + '.png', import.meta.url).href;
    icon.alt = '';
    label.append(icon, document.createTextNode(name));
    th.append(label);
    row.append(th);
    columns.slice(1).forEach((column, offset) => {
      const cell = row.insertCell();
      if (offset === 0) cell.className = 'amount';
      if (dino) {
        cell.textContent = offset === 0
          ? (maxQuantity(dino.stats[index][offset]) || '—')
          : (dino.stats[index][offset] || '—');
      } else {
        const config = offset === 0
          ? {maxLength: 48, placeholder: 'Cantidad máxima', inputMode: 'decimal'}
          : {type: 'number', min: 0, max: 9999999, placeholder: '—'};
        cell.append(field('s' + index + '-' + offset, name + ' ' + column, config));
      }
    });
  });
  return table;
}

function showImage(src) {
  ui['dialog-image'].src = src;
  ui['image-dialog'].showModal();
}

function savedDinoRender(dino) {
  const choice = renderChoice(dino);
  if (!choice) return null;
  const [creature, colorRegions] = choice;
  const urls = renderUrls(creature, colorRegions, dino.colors);
  const figure = node('figure', 'saved-render');
  const image = node('img');
  image.width = image.height = 600;
  image.alt = creature + ' con los colores guardados';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  const fallback = node('a', 'hint', 'Ver render en Arkbuddy');
  fallback.href = urls.full;
  fallback.target = '_blank';
  fallback.rel = 'noopener noreferrer';
  fallback.hidden = true;
  image.addEventListener('error', () => {
    image.hidden = true;
    fallback.hidden = false;
  }, {once:true});
  image.src = urls.image;
  const artwork = node('div', 'render-art');
  artwork.append(image);
  figure.append(artwork, fallback);
  return figure;
}

function dinoCard(dino, preview = false) {
  const card = node('article', preview ? 'card' : 'card saved-dino');
  const header = node('header', 'capture');
  if (preview) header.append(node('p', 'capture-label', 'Imagen de lista de estadisticas de binoculares tek'));
  const identity = node('div', 'identity');
  const avatar = node('div', 'avatar');
  if (dino.portrait) {
    const img = node('img');
    img.src = dino.portrait;
    img.alt = 'Retrato de la criatura';
    avatar.append(img);
  } else {
    avatar.textContent = 'Sin retrato';
  }

  const info = node('div');
  const meta = node('p', 'meta');
  if (dino.species) meta.append(node('span', '', dino.species));
  if (dino.level) meta.append(node('span', '', 'Nivel ' + dino.level));
  if (dino.sex) meta.append(node('span', 'sex', dino.sex === 'F' ? '♀ Hembra' : '♂ Macho'));
  if (dino.tribe) meta.append(node('span', '', dino.tribe));
  info.append(node('h3', 'dino-name', dino.name || 'Nombre del dino'), meta);
  if (dino.capture) appendButton(info, 'Ver captura completa', 'capture-button', () => showImage(dino.capture));
  identity.append(avatar, info);
  header.append(identity);
  if (!preview) {
    const render = savedDinoRender(dino);
    if (render) {
      header.classList.add('capture-with-render');
      header.append(render);
    }
  }

  const body = node('div', 'card-body');
  const tableWrap = node('div', 'table-scroll');
  tableWrap.append(statsTable(dino, !preview));
  const regions = node('div', 'regions');
  dino.colors.forEach(([id, hex], index) => {
    const region = node('div', 'region');
    const swatch = node('span', id ? 'swatch' : 'swatch empty', id || '—');
    if (id) {
      swatch.style.backgroundColor = hex;
      const [r, g, b] = hex.slice(1).match(/../g).map(part => Number.parseInt(part, 16) / 255);
      const linear = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      const light = .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
      swatch.style.color = light > .18 ? '#101614' : '#fff';
    }
    region.append(node('span', '', 'R' + index), swatch);
    regions.append(region);
  });
  body.append(tableWrap, node('strong', 'color-title', 'Regiones de color'), regions);
  if (dino.father || dino.mother) {
    body.append(node('p', 'mutations', 'Mutaciones · ♂ ' + (dino.father || '—') + '  ♀ ' + (dino.mother || '—')));
  }

  if (!preview && account.signedIn && (account.canEdit || dino.isPrivate)) {
    const actions = node('div', 'actions');
    appendButton(actions, 'Editar', 'button subtle', () => openEditor(dino));
    appendButton(actions, 'Eliminar', 'button subtle', event => removeDino(dino, event.currentTarget));
    body.append(actions);
  }
  card.append(header);
  if (preview) card.append(ui['color-render']);
  card.append(body);
  return card;
}

function readDraft() {
  const get = name => inputs.namedItem(name).value.trim();
  return {
    name: get('name'), species: get('species'), renderType: ui['render-type'].value, hologram, level: get('level'), sex: get('sex'),
    father: get('father'), mother: get('mother'),
    stats: statNames.map((_, index) => columns.slice(1).map((_, offset) => {
      const value = get('s' + index + '-' + offset);
      return offset === 0 ? maxQuantity(value) : value;
    })),
    colors: Array.from({length: 6}, (_, index) => {
      const id = get('r' + index);
      return [id, colorsById.get(id)?.hex ?? get('c' + index)];
    }),
    capture: media.capture?.url ?? editing?.capture,
    portrait: media.portrait?.url ?? media.autoPortrait?.url ?? editing?.portrait
  };
}

function drawPreview() {
  if (ui.editor.hidden) return;
  const draft = readDraft();
  ui['preview-card'].replaceChildren(dinoCard(draft, true));
  syncColorRender(draft);
}

function updateRenderTypes(name, preferred) {
  const select = ui['render-type'];
  const choices = renderOptions.get(name) ?? [];
  if (select.dataset.species !== name) {
    select.dataset.species = name;
    select.replaceChildren(...choices.map(([creature]) => new Option(creature === name ? name + ' normal' : creature,creature)));
  }
  if (preferred && choices.some(([creature]) => creature === preferred)) select.value = preferred;
  ui['render-type-label'].hidden = choices.length < 2;
  return choices.find(([creature]) => creature === select.value);
}

function syncColorRender(draft) {
  ui['render-species'].value = draft.species;
  draft.colors.forEach(([id,hex], index) => {
    const swatch = ui['color-fields'].querySelector('[data-region="' + index + '"]');
    swatch.style.backgroundColor = id ? hex : '';
  });
  clearTimeout(renderTimer);
  const status = ui['render-status'];
  const img = ui['render-image'];
  const link = ui['render-link'];
  const view = updateRenderTypes(draft.species);
  if (!view) {
    renderUrl = desiredRender = '';
    img.removeAttribute('src');
    img.hidden = true;
    link.hidden = true;
    status.textContent = draft.species
      ? 'Esta especie todavía no tiene un render de ASA disponible.'
      : 'Selecciona una especie para ver su render.';
    return;
  }

  const [creature,regions] = view;
  const urls = renderUrls(creature,regions,draft.colors);
  link.href = urls.full;
  link.hidden = false;
  desiredRender = urls.image;
  if (renderUrl === desiredRender) {
    if (img.complete && img.naturalWidth) {
      img.hidden = false;
      status.textContent = 'Regiones visibles: ' + regions.map(index => 'R' + index).join(', ');
    }
    return;
  }
  status.textContent = 'Cargando el render de ' + creature + '…';
  if (!renderUrl || new URL(renderUrl).pathname !== new URL(desiredRender).pathname) img.hidden = true;
  renderTimer = setTimeout(() => {
    renderUrl = urls.image;
    img.alt = creature + ' con los colores elegidos por región';
    img.src = urls.image;
  }, 260);
}

function setRegionId(index, id) {
  const select = inputs.namedItem('r' + index);
  for (const option of select.querySelectorAll('[data-unknown]')) option.remove();
  if (id && id !== '0' && !colorsById.has(id)) {
    const option = new Option(id + ' · ID de la captura',id);
    option.dataset.unknown = '';
    select.add(option);
  }
  select.value = id;
}

function searchKey(value) {
  return value.trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es-MX');
}

function dinoCount(total) {
  return total + (total === 1 ? ' dino' : ' dinos');
}

function setCollectionView(view, updateUrl = true) {
  activeView = 'mine';
  ui.add.hidden = false;
  if (updateUrl && location.hash !== '#mine') history.replaceState(null, '', '#mine');
  drawCollection();
}

function drawCollection() {
  const query = searchKey(ui['dino-search'].value);
  const filter = ui['species-filter'].value;
  const matches = dino => searchKey(dino.name).includes(query) &&
    (!filter || (filter === 'unidentified' ? !dino.species : baseSpecies(dino.species) === filter));
  const personal = records.filter(dino => (browserOnly || dino.isPrivate) && matches(dino));
  const personalVisible = browserOnly || (accountKnown && account.signedIn && !account.canEdit);
  ui['collection-search'].hidden = !personalVisible;
  ui['private-section'].hidden = !personalVisible;
  ui['private-collection'].replaceChildren(...(personalVisible ? personal.map(dino => dinoCard(dino)) : []));
  ui['mine-signin'].hidden = browserOnly || !accountKnown || account.signedIn;
  ui['mine-loading'].hidden = browserOnly || accountKnown;
  ui['private-count'].textContent = dinoCount(personal.length);
  ui['private-empty'].hidden = personal.length > 0;
  ui['private-empty'].textContent = query || filter
    ? 'Ningún dino privado coincide con la búsqueda.'
    : 'Todavía no tienes dinos privados.';
  ui['transfer-tools'].hidden = !browserOnly && (!accountKnown || !account.signedIn || account.canEdit);
  ui['storage-note'].textContent = browserOnly
    ? 'Tus fichas se guardan solo en este navegador y no se suben a una cuenta. Exporta un ZIP para respaldarlas o llevarlas a otro navegador.'
    : 'Tus fichas privadas se guardan en tu cuenta. Puedes exportarlas para llevarlas a otro dispositivo.';
}

function signedInForTransfer() {
  if (browserOnly) return true;
  if (accountKnown && account.signedIn && !account.canEdit) return true;
  if (accountKnown && !account.signedIn) openAuth('login');
  if (account.canEdit) ui['transfer-status'].textContent = 'La exportación e importación está disponible desde una cuenta personal.';
  return false;
}

function privateDinos() {
  return records.filter(dino => dino.isPrivate);
}

function updateExportControls() {
  const dinos = privateDinos();
  const selected = dinos.filter(dino => exportSelection.has(dino.id)).length;
  ui['download-export'].disabled = transferBusy || selected === 0;
  ui['open-export'].disabled = transferBusy;
  ui['open-import'].disabled = transferBusy;
  ui['export-select-all'].checked = dinos.length > 0 && selected === dinos.length;
  ui['export-select-all'].indeterminate = selected > 0 && selected < dinos.length;
  ui['export-count'].textContent = selected + ' de ' + dinos.length + ' seleccionadas';
}

function drawExportChoices() {
  const dinos = privateDinos();
  ui['export-list'].replaceChildren();
  if (!dinos.length) {
    ui['export-list'].append(node('p','export-empty','Todavía no tienes fichas privadas para exportar.'));
    ui['export-select-all'].checked = false;
    ui['export-select-all'].indeterminate = false;
    updateExportControls();
    return;
  }
  for (const dino of dinos) {
    const row = node('label','export-item');
    const checkbox = Object.assign(node('input'), {type:'checkbox', checked:exportSelection.has(dino.id), value:dino.id});
    checkbox.setAttribute('aria-label','Seleccionar ' + (dino.name || 'dino'));
    const copy = node('span','export-item-copy');
    copy.append(node('span','export-item-name',dino.name || 'Dino sin nombre'));
    copy.append(node('span','export-item-level','Nivel ' + (dino.level || '—')));
    let render = savedDinoRender(dino);
    if (render) render.classList.add('export-render');
    else {
      render = node('div','export-render');
      const art = node('div','render-art');
      if (dino.portrait) {
        const image = node('img');
        image.src = dino.portrait;
        image.alt = 'Retrato de ' + (dino.name || 'la criatura');
        art.append(image);
      }
      render.append(art);
    }
    checkbox.addEventListener('change', () => {
      checkbox.checked ? exportSelection.add(dino.id) : exportSelection.delete(dino.id);
      updateExportControls();
    });
    row.append(checkbox,copy,render);
    ui['export-list'].append(row);
  }
  updateExportControls();
}

async function openExportDialog() {
  if (!signedInForTransfer()) return;
  ui['transfer-status'].textContent = 'Cargando tus fichas…';
  await loadCollection();
  ui['transfer-status'].textContent = '';
  exportSelection = new Set();
  ui['export-status'].textContent = '';
  ui['export-status'].className = 'form-message';
  drawExportChoices();
  ui['export-dialog'].showModal();
}

function imageExtension(type) {
  return type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : '';
}

async function createDinoArchive(selectedDinos) {
  const files = [];
  const archiveDinos = [];
  for (let index = 0; index < selectedDinos.length; index++) {
    const dino = selectedDinos[index];
    const {id, isPrivate, capture, portrait, ...data} = dino;
    const mediaFiles = {capture:null, portrait:null};
    for (const key of ['capture','portrait']) {
      const path = key === 'capture' ? capture : portrait;
      if (!path) continue;
      let url;
      if (/^(data:image\/|blob:)/i.test(path)) url = path;
      else {
        const mediaUrl = new URL(path, location.href);
        if (mediaUrl.origin !== location.origin || !mediaUrl.pathname.startsWith('/media/')) throw new Error('No se pudo verificar una imagen de la ficha «' + dino.name + '».');
        url = mediaUrl;
      }
      const response = await fetch(url, {credentials:'same-origin'});
      if (!response.ok) throw new Error('No se pudo descargar una imagen de la ficha «' + dino.name + '».');
      const blob = await response.blob();
      const type = ['image/png','image/jpeg','image/webp'].includes(blob.type) ? blob.type : '';
      const extension = imageExtension(type);
      if (!extension || !blob.size || blob.size > maxDinoImageBytes) throw new Error('Una imagen de «' + dino.name + '» no es PNG, JPG o WebP de hasta 2 MB.');
      const name = 'images/dino-' + String(index + 1).padStart(4,'0') + '-' + key + '.' + extension;
      files.push({name,bytes:new Uint8Array(await blob.arrayBuffer())});
      mediaFiles[key] = name;
    }
    archiveDinos.push({dino:data,media:mediaFiles});
    ui['export-status'].textContent = 'Preparando ficha ' + (index + 1) + ' de ' + selectedDinos.length + '…';
  }
  const manifest = {format:archiveFormat,version:archiveVersion,createdAt:new Date().toISOString(),dinos:archiveDinos};
  files.unshift({name:'manifest.json',bytes:new TextEncoder().encode(JSON.stringify(manifest))});
  const archive = makeZipStore(files);
  if (archive.size > maxArchiveBytes) throw new Error('El ZIP supera los 50 MB permitidos. Exporta menos fichas a la vez.');
  return archive;
}

async function downloadSelectedDinos() {
  if (!signedInForTransfer()) return;
  const selected = privateDinos().filter(dino => exportSelection.has(dino.id));
  if (!selected.length) {
    ui['export-status'].textContent = 'Selecciona al menos una ficha.';
    return;
  }
  transferBusy = true;
  ui['close-export'].disabled = true;
  ui['cancel-export'].disabled = true;
  ui['export-status'].textContent = 'Preparando el archivo ZIP…';
  updateExportControls();
  try {
    const archive = await createDinoArchive(selected);
    const link = document.createElement('a');
    const url = URL.createObjectURL(archive);
    link.href = url;
    link.download = 'dinos-coleccion-' + new Date().toISOString().slice(0,10) + '.zip';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    ui['export-status'].textContent = 'Se descargó un ZIP con ' + selected.length + (selected.length === 1 ? ' ficha.' : ' fichas.');
    ui['export-status'].classList.add('transfer-success');
  } catch (error) {
    ui['export-status'].textContent = error.message || 'No se pudo crear el ZIP.';
  } finally {
    transferBusy = false;
    ui['close-export'].disabled = false;
    ui['cancel-export'].disabled = false;
    updateExportControls();
  }
}

async function importDinosArchive(file) {
  if (!signedInForTransfer() || !file) return;
  let imported = 0;
  try {
    if (!file.name.toLowerCase().endsWith('.zip')) throw new Error('Selecciona un archivo con extensión .zip.');
    const files = await readZipStore(file);
    const manifestBytes = files.get('manifest.json');
    if (!manifestBytes) throw new Error('El ZIP no contiene la lista de fichas.');
    let manifest;
    try { manifest = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes)); }
    catch { throw new Error('La lista de fichas del ZIP está dañada.'); }
    validateArchiveManifest(manifest,files);
    if (!confirm('Se importarán ' + manifest.dinos.length + (manifest.dinos.length === 1 ? ' ficha a Dinos míos. ¿Continuar?' : ' fichas a Dinos míos. ¿Continuar?'))) return;
    transferBusy = true;
    updateExportControls();
    for (let index = 0; index < manifest.dinos.length; index++) {
      const entry = manifest.dinos[index];
      const data = {...entry.dino};
      delete data.id;
      delete data.isPrivate;
      delete data.capture;
      delete data.portrait;
      const payload = new FormData();
      payload.set('data',JSON.stringify(data));
      for (const key of ['capture','portrait']) {
        const path = entry.media?.[key];
        if (!path) continue;
        const type = archiveImageType(path);
        const content = files.get(path);
        if (!type || !content || content.length > maxDinoImageBytes) throw new Error('Una imagen de la ficha no es válida.');
        payload.set(key,new File([content],path.split('/').pop(),{type}));
      }
      ui['transfer-status'].textContent = 'Importando ficha ' + (index + 1) + ' de ' + manifest.dinos.length + '…';
      if (browserOnly) {
        const dino = {...data, id:newDinoId(), isPrivate:true};
        for (const key of ['capture','portrait']) {
          const path = entry.media?.[key];
          if (path) dino[key] = await blobDataUrl(new Blob([files.get(path)],{type:archiveImageType(path)}));
        }
        await localDinoStore('put',dino);
      } else {
        await api('/api/dinos',{method:'POST',body:payload});
      }
      imported++;
    }
    await loadCollection();
    ui['transfer-status'].textContent = 'Se importaron ' + imported + (imported === 1 ? ' ficha correctamente.' : ' fichas correctamente.');
    ui['transfer-status'].className = 'hint transfer-success';
  } catch (error) {
    if (imported) await loadCollection();
    const progress = imported ? ' Se importaron ' + imported + ' de las fichas antes del error.' : '';
    ui['transfer-status'].textContent = (error.message || 'No se pudo importar el ZIP.') + progress;
    ui['transfer-status'].className = 'form-message';
  } finally {
    transferBusy = false;
    updateExportControls();
    ui['import-zip'].value = '';
  }
}

function updateSaveControls() {
  ui.save.disabled = (!browserOnly && !account.signedIn) || busy || pendingMedia > 0;
  ui.save.hidden = !browserOnly && accountKnown && !account.signedIn;
  ui['sign-in'].hidden = browserOnly || !accountKnown || account.signedIn;
  ui['create-account'].hidden = browserOnly || !accountKnown || account.signedIn;
  ui['login-link'].hidden = browserOnly || !accountKnown || account.signedIn;
  ui['account-name'].hidden = browserOnly || !accountKnown || !account.signedIn;
  ui['account-name'].textContent = account.username || (account.authType === 'chatgpt' ? 'ChatGPT' : '');
  ui['logout-link'].hidden = browserOnly || !accountKnown || !account.signedIn || account.authType === 'chatgpt';
  ui['legacy-logout'].hidden = browserOnly || !accountKnown || !account.signedIn || account.authType !== 'chatgpt';
  ui['save-note'].textContent = browserOnly
    ? 'Se guardará en el almacenamiento privado de este navegador.'
    : !accountKnown ? '' : account.canEdit
    ? 'La ficha guardada será visible para todos.'
    : 'Tus dinos se guardarán solo en tu cuenta.';
}

function openAuth(mode) {
  authMode = mode;
  const registering = mode === 'register';
  ui['auth-title'].textContent = registering ? 'Crear cuenta' : 'Iniciar sesión';
  ui['auth-submit'].textContent = registering ? 'Crear cuenta' : 'Iniciar sesión';
  ui['auth-switch'].textContent = registering ? '¿Ya tienes cuenta? Iniciar sesión' : '¿No tienes cuenta? Crear cuenta';
  ui['auth-help'].textContent = registering
    ? 'Usa tu nickname de Discord para que otras personas puedan reconocerte.'
    : 'Escribe el usuario y la contraseña de tu cuenta.';
  ui['auth-password'].autocomplete = registering ? 'new-password' : 'current-password';
  ui['auth-message'].textContent = '';
  ui['auth-dialog'].showModal();
  ui['auth-username'].focus();
}

async function submitAuth(event) {
  event.preventDefault();
  const registering = authMode === 'register';
  const button = ui['auth-submit'];
  button.disabled = true;
  ui['auth-message'].textContent = '';
  try {
    const result = await api(registering ? '/api/auth/register' : '/api/auth/login', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:ui['auth-username'].value.trim(),password:ui['auth-password'].value})
    });
    account = result;
    accountKnown = true;
    ui['auth-dialog'].close();
    ui['auth-form'].reset();
    updateSaveControls();
    drawCollection();
    void loadCollection();
  } catch (error) {
    ui['auth-message'].textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function logoutAccount() {
  ui['logout-link'].disabled = true;
  try {
    await api('/api/auth/logout',{method:'POST'});
    account = await api('/api/session');
    accountKnown = true;
    updateSaveControls();
    drawCollection();
    void loadCollection();
  } catch (error) {
    ui['load-message'].hidden = false;
    ui['load-message'].textContent = error.message;
  } finally {
    ui['logout-link'].disabled = false;
  }
}

function releaseMedia() {
  Object.values(media).forEach(item => URL.revokeObjectURL(item.url));
  media = {};
  captureFile = null;
  hologram = '';
  ui['species-status'].textContent = '';
  scanVersion++;
  ui['crop-capture'].hidden = true;
  ui['scan-status'].textContent = '';
}

function openEditor(dino) {
  editorVersion++;
  releaseMedia();
  form.reset();
  for (let index=0; index<6; index++) setRegionId(index, '');
  form.querySelectorAll('.ocr-review').forEach(clearReview);
  const template = dino?.id === 'ejemplo';
  editing = template ? null : (dino || null);
  hologram = editing?.hologram ?? '';
  ui['editor-title'].textContent = editing ? 'Editar dino' : 'Agregar dino';
  if (dino) {
    for (const key of ['name','level','sex','father','mother']) inputs.namedItem(key).value = dino[key] ?? '';
    inputs.namedItem('species').value = baseSpecies(dino.species);
    updateRenderTypes(inputs.namedItem('species').value,renderChoice(dino)?.[0]);
    dino.stats.forEach((row, index) => row.forEach((value, offset) => {
      inputs.namedItem('s' + index + '-' + offset).value = offset === 0 ? maxQuantity(value) : value;
    }));
    dino.colors.forEach(([id, hex], index) => {
      setRegionId(index, id);
      inputs.namedItem('c' + index).value = hex;
    });
  }
  ui['capture-name'].textContent = editing?.capture ? 'Captura guardada · elige un archivo para reemplazarla' : 'PNG, JPG o WebP';
  ui['editor-message'].textContent = '';
  ui.editor.hidden = false;
  ui.add.setAttribute('aria-expanded', 'true');
  updateSaveControls();
  drawPreview();
  ui.editor.scrollIntoView({block:'start', behavior:'instant'});
  inputs.namedItem('name').focus({preventScroll: true});
}

function closeEditor() {
  editorVersion++;
  clearTimeout(renderTimer);
  ui.editor.hidden = true;
  ui.add.setAttribute('aria-expanded', 'false');
  releaseMedia();
  ui.add.focus({preventScroll: true});
}

function canvasBlob(image, crop, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(crop.width, crop.height));
  const canvas = node('canvas');
  canvas.width = Math.max(1, Math.round(crop.width * scale));
  canvas.height = Math.max(1, Math.round(crop.height * scale));
  canvas.getContext('2d').drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('No se pudo preparar la imagen.')), 'image/webp', .9);
  });
}

function setMedia(key, blob) {
  if (media[key]) URL.revokeObjectURL(media[key].url);
  if (blob) media[key] = {blob, url: URL.createObjectURL(blob)};
  else delete media[key];
}

const reviewMessage = 'Las lecturas del número dieron resultados distintos.';
const captureTypes = ['image/png','image/jpeg','image/webp'];

function maxQuantity(value) {
  const text = String(value ?? '').trim();
  const pair = text.match(/^(.+?)\s*\/\s*([\d., ]+)$/);
  return pair ? pair[2].trim() : text;
}

function clearReview(field) {
  field.classList.remove('ocr-review');
  if (field.title === reviewMessage) field.removeAttribute('title');
}

function fillFromTek(result, initial) {
  let filled = 0;
  let uncertain = 0;
  const review = new Set(result.review ?? []);
  const fill = (name, value, previous) => {
    const field = inputs.namedItem(name);
    if (field.value.trim() !== previous) return;
    clearReview(field);
    if (review.has(name)) {
      field.classList.add('ocr-review');
      field.title = reviewMessage;
      uncertain++;
    }
    if (/^r[0-5]$/.test(name)) setRegionId(Number(name[1]), value);
    else field.value = value;
    if (value) filled++;
  };
  for (const key of ['name','level','sex','father','mother']) {
    fill(key, result[key], initial[key]);
  }
  result.stats.forEach((values,row) => values.forEach((value,col) => {
    fill('s' + row + '-' + col, col === 0 ? maxQuantity(value) : value, initial.stats[row][col]);
  }));
  result.colors.forEach(([id, hex], row) => {
    fill('r' + row, id, initial.colors[row][0]);
    if (id) fill('c' + row, hex, initial.colors[row][1]);
  });
  drawPreview();
  return {filled, uncertain};
}

async function readUploadedCapture(image, current, initial, crop) {
  const status = ui['scan-status'];
  status.textContent = 'Buscando el panel Tek…';
  ui['species-status'].textContent = '';

  const {locatePanel, readTek} = await import('./tek-reader.js?v=3');
  if (!current()) return;
  const bounds = crop ?? locatePanel(image);
  if (!bounds.detected && !crop) {
    status.textContent = 'Recorta la zona Tek para leer los datos.';
    return;
  }
  status.textContent = 'Leyendo captura Tek…';
  const references = records.filter(dino => dino.hologram).map(
    dino => ({species:baseSpecies(dino.species), hologram:dino.hologram})
  );
  const icon = readSpeciesIcon(image, bounds, references);
  const portrait = await canvasBlob(image, icon.crop, 300);
  if (!current()) return;
  hologram = icon.hologram;
  setMedia('autoPortrait', portrait);
  const field = inputs.namedItem('species');
  const statusSpecies = ui['species-status'];
  if (field.value === initial.species) {
    if (icon.match.value && (!editing || !initial.species || initial.species === icon.match.value)) {
      field.value = icon.match.value;
      statusSpecies.textContent = 'Detectada por el holograma: ' + icon.match.value;
    } else if (icon.match.value) {
      statusSpecies.textContent = 'El holograma coincide con ' + icon.match.value + '. Revisa la especie elegida.';
    } else if (!field.value) {
      statusSpecies.textContent = icon.match.ambiguous
        ? 'Varias especies se parecen. Elige la especie en la lista.'
        : hologram
          ? 'Elige la especie. Al guardar, el holograma servirá para reconocer futuras capturas.'
          : 'No se pudo leer el holograma. Elige la especie en la lista.';
    }
  }
  drawPreview();

  const result = await readTek(image, bounds, message => {
    if (current()) status.textContent = message;
  }, current, browserOnly);
  if (!current() || !result) return;
  const {filled, uncertain} = fillFromTek(result, initial);
  if (!filled) {
    status.textContent = 'No se pudieron leer los datos. Ajusta el recorte o llena los campos.';
    return;
  }
  status.textContent = uncertain
    ? 'Lectura lista. Revisa los campos resaltados y completa los vacíos.'
    : 'Lectura lista. Revisa los datos antes de guardar.';
}

const uploadRequests = {capture: 0, portrait: 0};
async function acceptImage(file, key, label = file?.name) {
  if (!file || busy) return;
  pendingMedia++;
  const version = editorVersion;
  const request = ++uploadRequests[key];
  const scan = key === 'capture' ? ++scanVersion : scanVersion;
  const current = () => version === editorVersion && request === uploadRequests[key];
  const initial = readDraft();
  updateSaveControls();
  ui['editor-message'].textContent = '';
  let image;
  try {
    if (!captureTypes.includes(file.type) || file.size > 20 * 1024 * 1024) {
      throw new Error('Elige una imagen PNG, JPG o WebP de hasta 20 MB.');
    }
    image = await createImageBitmap(file);
    const {width, height} = image;
    const isCapture = key === 'capture';
    const full = await canvasBlob(image, {x:0,y:0,width,height}, isCapture ? 1600 : 300);
    if (!current()) return;
    setMedia(key, full);
    if (isCapture) {
      captureFile = file;
      hologram = '';
      setMedia('autoPortrait', null);
      ui['capture-name'].textContent = label;
      ui['crop-capture'].hidden = false;
      drawPreview();
      const activeScan = () => current() && scan === scanVersion;
      try {
        await readUploadedCapture(image, activeScan, initial);
      } catch (error) {
        if (activeScan()) {
          console.error('Error al leer la captura Tek', error);
          ui['scan-status'].textContent = 'No se pudo completar la lectura. Puedes volver a recortar la zona Tek.';
        }
      }
    } else {
      drawPreview();
    }
  } catch (error) {
    if (current()) {
      ui['editor-message'].textContent = error.message || 'No se pudo abrir la imagen.';
    }
  } finally {
    image?.close();
    pendingMedia--;
    updateSaveControls();
  }
}

function chooseImage(input, key) {
  const file = input.files[0];
  input.value = '';
  if (file) void acceptImage(file, key);
}

function pasteCapture(image) {
  if (busy || ui['crop-dialog'].open || ui['image-dialog'].open) return;
  if (ui.editor.hidden) openEditor();
  ui.capture.value = '';
  void acceptImage(image, 'capture', 'Captura pegada desde el portapapeles');
}

async function readClipboard() {
  const version = editorVersion;
  const message = ui['editor-message'];
  try {
    const items = await navigator.clipboard.read();
    if (version !== editorVersion) return;
    for (const item of items) {
      const type = captureTypes.find(candidate => item.types.includes(candidate));
      if (!type) continue;
      const image = await item.getType(type);
      if (version === editorVersion) pasteCapture(image);
      return;
    }
    message.textContent = 'Copia una imagen y vuelve a pegarla aquí.';
  } catch {
    if (version === editorVersion) {
      message.textContent = 'Pulsa Ctrl+V o ⌘+V para pegar la captura copiada.';
    }
  }
}

function openCrop() {
  if (!captureFile) return;
  cropStart = null;
  cropSelection = null;
  ui['crop-image'].src = media.capture.url;
  ui['crop-selection'].hidden = true;
  ui['apply-crop'].disabled = true;
  ui['crop-dialog'].showModal();
}

function cropPoint(event) {
  const bounds = ui['crop-area'].getBoundingClientRect();
  return {
    x:Math.min(1, Math.max(0, (event.clientX-bounds.left)/bounds.width)),
    y:Math.min(1, Math.max(0, (event.clientY-bounds.top)/bounds.height))
  };
}

function updateCrop(event) {
  if (!cropStart) return;
  const point = cropPoint(event);
  cropSelection = {
    x: Math.min(point.x, cropStart.x),
    y: Math.min(point.y, cropStart.y),
    width: Math.abs(point.x-cropStart.x),
    height: Math.abs(point.y-cropStart.y)
  };
  const style = ui['crop-selection'].style;
  for (const [key,value] of Object.entries(cropSelection)) {
    style[key === 'x' ? 'left' : key === 'y' ? 'top' : key] = value * 100 + '%';
  }
  ui['crop-selection'].hidden = false;
  ui['apply-crop'].disabled = cropSelection.width < .04 || cropSelection.height < .07;
}

async function applyCrop() {
  if (!cropSelection || !captureFile) return;
  const version = ++scanVersion;
  const selected = cropSelection;
  const file = captureFile;
  const initial = readDraft();
  const current = () => version === scanVersion;
  ui['crop-dialog'].close();
  pendingMedia++;
  updateSaveControls();
  let image;
  try {
    image = await createImageBitmap(file);
    if (!current()) return;
    await readUploadedCapture(image, current, initial,{
      x: selected.x * image.width, y: selected.y * image.height,
      width: selected.width * image.width, height: selected.height * image.height
    });
  } catch (error) {
    if (current()) {
      console.error('Error al leer la zona Tek', error);
      ui['scan-status'].textContent = 'No se pudo leer el recorte. Revisa la zona seleccionada.';
    }
  } finally {
    image?.close();
    pendingMedia--;
    updateSaveControls();
  }
}

async function api(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || 'Ocurrió un error. Inténtalo de nuevo.');
  }
  return response.json();
}

async function loadCollection() {
  const version = ++loadVersion;
  try {
    const result = browserOnly ? {dinos:await localDinoStore('all')} : await api('/api/dinos');
    if (version !== loadVersion) return;
    records = result.dinos.filter(dino => browserOnly || dino.isPrivate).map(dino => ({...dino,isPrivate:true}));
    ui['load-message'].hidden = true;
    drawCollection();
  } catch (error) {
    if (version !== loadVersion) return;
    ui['load-message'].hidden = false;
    ui['load-message'].textContent = 'No se pudo cargar la colección guardada. ' + error.message;
  }
}

async function saveDino(event) {
  event.preventDefault();
  if ((!browserOnly && !account.signedIn) || pendingMedia || busy) return;
  const {capture, portrait, ...draft} = readDraft();
  if (!draft.name) {
    ui['editor-message'].textContent = 'Escribe el nombre de la criatura.';
    return;
  }
  busy = true;
  updateSaveControls();
  ui['editor-message'].textContent = '';
  if (editing?.species && baseSpecies(editing.species) === draft.species) draft.species = editing.species;
  const payload = new FormData();
  payload.set('data', JSON.stringify(draft));
  if (media.capture) payload.set('capture', media.capture.blob, 'captura.webp');
  const portraitUpload = media.portrait ?? media.autoPortrait;
  try {
    let dino;
    if (browserOnly) {
      dino = {
        ...draft,
        id:editing?.id ?? newDinoId(),
        isPrivate:true,
        capture:media.capture ? await blobDataUrl(media.capture.blob) : editing?.capture ?? '',
        portrait:portraitUpload ? await blobDataUrl(portraitUpload.blob) : editing?.portrait ?? ''
      };
      await localDinoStore('put',dino);
    } else {
      if (portraitUpload) payload.set('portrait', portraitUpload.blob, 'retrato.webp');
      const path = editing ? '/api/dinos/' + editing.id : '/api/dinos';
      ({dino} = await api(path, {method: editing ? 'PUT' : 'POST', body: payload}));
    }
    records = [dino, ...records.filter(item => item.id !== dino.id)];
    if (!account.canEdit) setCollectionView('mine');
    drawCollection();
    closeEditor();
    void loadCollection();
  } catch (error) {
    ui['editor-message'].textContent = error.message;
  } finally {
    busy = false;
    updateSaveControls();
  }
}

async function removeDino(dino, button) {
  if (!confirm('¿Eliminar la ficha de «' + dino.name + '»?')) return;
  button.disabled = true;
  try {
    if (browserOnly) await localDinoStore('delete',dino.id);
    else await api('/api/dinos/' + dino.id, {method:'DELETE'});
    records = records.filter(item => item.id !== dino.id);
    drawCollection();
    void loadCollection();
  } catch (error) {
    ui['load-message'].hidden = false;
    ui['load-message'].textContent = error.message;
    button.disabled = false;
  }
}

for (const select of [ui['dino-species'], ui['species-filter'], ui['render-species']]) {
  select.append(...species.map(name => new Option(name,name)));
}
ui['stat-fields'].append(statsTable());
for (let index = 0; index < 6; index++) {
  const label = node('label','color-region-label');
  const title = node('span','','Región ' + index);
  const swatch = node('span','color-chip');
  swatch.dataset.region = index;
  swatch.setAttribute('aria-hidden','true');
  title.prepend(swatch);
  const select = node('select');
  select.name = 'r' + index;
  select.setAttribute('aria-label','Color de región ' + index);
  select.append(new Option('Sin asignar',''),new Option('0 · Color por defecto','0'));
  const creatures = node('optgroup');
  const dyes = node('optgroup');
  creatures.label = 'Colores de criaturas';
  dyes.label = 'Tinturas de ASA';
  for (const [id,{name}] of colorsById) {
    const group = Number(id) <= 100 ? creatures : dyes;
    group.append(new Option(id + ' · ' + name,id));
  }
  select.append(creatures,dyes);
  label.append(title,select,field('c' + index, 'Tono región ' + index, {type:'hidden',defaultValue:'#79b9a7'}));
  ui['color-fields'].append(label);
}

ui['render-species'].addEventListener('change', () => {
  inputs.namedItem('species').value = ui['render-species'].value;
  ui['species-status'].textContent = '';
  drawPreview();
});
ui['render-type'].addEventListener('change', () => syncColorRender(readDraft()));
ui['render-image'].addEventListener('load', event => {
  if (event.currentTarget.src !== desiredRender || ui.editor.hidden) return;
  event.currentTarget.hidden = false;
  const regions = updateRenderTypes(readDraft().species)?.[1] ?? [];
  ui['render-status'].textContent = 'Regiones visibles: ' + regions.map(index => 'R' + index).join(', ');
});
ui['render-image'].addEventListener('error', event => {
  if (event.currentTarget.src !== desiredRender || ui.editor.hidden) return;
  event.currentTarget.hidden = true;
  renderUrl = '';
  ui['render-status'].textContent = 'El render no cargó. Puedes abrir el visor en Arkbuddy.';
});
ui.add.setAttribute('aria-controls', 'editor');
ui.add.setAttribute('aria-expanded', 'false');
ui.add.addEventListener('click', () => ui.editor.hidden ? openEditor() : inputs.namedItem('name').focus());
ui['create-account'].addEventListener('click', () => openAuth('register'));
ui['login-link'].addEventListener('click', () => openAuth('login'));
ui['sign-in'].addEventListener('click', () => openAuth('login'));
ui['mine-signin-link'].addEventListener('click', () => openAuth('login'));
ui['logout-link'].addEventListener('click', logoutAccount);
ui['auth-form'].addEventListener('submit', submitAuth);
ui['auth-close'].addEventListener('click', () => ui['auth-dialog'].close());
ui['auth-switch'].addEventListener('click', () => openAuth(authMode === 'register' ? 'login' : 'register'));
ui['close-editor'].addEventListener('click', () => { if (!busy) closeEditor(); });
ui.cancel.addEventListener('click', () => { if (!busy) closeEditor(); });
ui.capture.addEventListener('change', () => chooseImage(ui.capture, 'capture'));
ui.portrait.addEventListener('change', () => chooseImage(ui.portrait, 'portrait'));
ui['crop-capture'].addEventListener('click', openCrop);
ui['crop-area'].addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  cropStart = cropPoint(event);
  ui['crop-area'].setPointerCapture(event.pointerId);
  updateCrop(event);
});
ui['crop-area'].addEventListener('pointermove', updateCrop);
ui['crop-area'].addEventListener('pointerup', event => {
  updateCrop(event);
  cropStart = null;
});
ui['crop-area'].addEventListener('pointercancel', () => { cropStart = null; });
ui['apply-crop'].addEventListener('click', applyCrop);
ui['paste-capture']?.addEventListener('click', readClipboard);
document.addEventListener('paste', event => {
  if (busy || ui['crop-dialog'].open || ui['image-dialog'].open) return;
  const image = Array.from(event.clipboardData?.files ?? []).find(file => captureTypes.includes(file.type))
    ?? Array.from(event.clipboardData?.items ?? []).find(item => item.kind === 'file' && captureTypes.includes(item.type))?.getAsFile();
  if (!image) return;
  event.preventDefault();
  pasteCapture(image);
});
form.addEventListener('input', event => {
  if (event.target.type === 'file') return;
  clearReview(event.target);
  if (event.target === ui['dino-species']) ui['species-status'].textContent = '';
  drawPreview();
});
form.addEventListener('submit', saveDino);
ui['dino-search'].addEventListener('input', drawCollection);
ui['species-filter'].addEventListener('change', drawCollection);
ui['open-export'].addEventListener('click',openExportDialog);
ui['close-export'].addEventListener('click',() => ui['export-dialog'].close());
ui['cancel-export'].addEventListener('click',() => ui['export-dialog'].close());
ui['download-export'].addEventListener('click',downloadSelectedDinos);
ui['export-select-all'].addEventListener('change',() => {
  exportSelection = ui['export-select-all'].checked ? new Set(privateDinos().map(dino => dino.id)) : new Set();
  for (const input of ui['export-list'].querySelectorAll('input[type="checkbox"]')) input.checked = exportSelection.has(input.value);
  updateExportControls();
});
ui['open-import'].addEventListener('click',() => {
  if (!signedInForTransfer()) return;
  ui['transfer-status'].textContent = '';
  ui['transfer-status'].className = 'hint';
  ui['import-zip'].click();
});
ui['import-zip'].addEventListener('change',() => importDinosArchive(ui['import-zip'].files?.[0]));
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

drawCollection();
if (browserOnly) {
  account = {signedIn:true,canEdit:false,username:'Este navegador',authType:'browser'};
  accountKnown = true;
  updateSaveControls();
  void loadCollection();
} else {
  updateSaveControls();
  void loadCollection();
  api('/api/session').then(result => {
    account = result;
    accountKnown = true;
    updateSaveControls();
    drawCollection();
  }).catch(() => {});
}
const pageParams = new URLSearchParams(location.search);
const requestedView = pageParams.get('view') || location.hash.slice(1);
if (requestedView === 'mine') setCollectionView('mine', false);
else if (pageParams.get('agregar') === '1') {
  setCollectionView('mine', false);
  openEditor();
}
