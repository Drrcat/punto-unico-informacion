'use strict';

// Estadísticas de salas: cuántas veces se eligió cada sala en el tótem, con un clic en el mapa o con el buscador.
// Datos: GET /api/estadisticas/salas (ranking y totales) y GET /api/estadisticas/salas/:id (serie por día de una sala).
// Se carga después de renderer.js y usa sus funciones (apiRequest, escapeHTML, kpiCard, $, …).
// Los gráficos son SVG dibujados a mano: la política de seguridad de la ventana no permite librerías externas.

const STATS_SERIES = [
  { key: 'mapa', label: 'Mapa', css: 'serie-mapa' },
  { key: 'buscador', label: 'Buscador', css: 'serie-buscador' }
];
const STATS_RANGES = [
  { value: '7', label: 'Últimos 7 días' },
  { value: '30', label: 'Últimos 30 días' },
  { value: '90', label: 'Últimos 90 días' },
  { value: '365', label: 'Último año' }
];
const STATS_TOP = 10;
const SVG_NS_ATTR = 'xmlns="http://www.w3.org/2000/svg"';

let statsRange = '30';
let stats = null;
let statsLoading = false;
let statsLoaded = false;
let statsError = '';
let statsRequest = 0;
let statsQuery = '';
let statsSelectedId = null;
let statsDetail = null;
let statsDetailLoading = false;
let statsDetailError = '';
let statsDetailRequest = 0;

/** Inicio del período elegido: medianoche local de hace N-1 días (hoy cuenta como un día). */
function statsDesde() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (Number(statsRange) - 1));
  return d;
}

function statsErrorMessage(error, fallback) {
  if (error instanceof TypeError) return 'No fue posible conectar con el servidor. Verifica que el backend esté en ejecución.';
  return (error instanceof Error && error.message) || fallback;
}

async function loadStats() {
  if (!getAdminToken()) return false;
  const request = ++statsRequest;
  statsLoading = true;
  statsError = '';
  if (activeSection === 'stats') renderStatsSection();
  try {
    const params = new URLSearchParams({ desde: statsDesde().toISOString() });
    const response = await apiRequest(`/api/estadisticas/salas?${params}`);
    if (request !== statsRequest) return false;
    if (!response || !Array.isArray(response.salas) || !Array.isArray(response.porDia)) {
      throw new Error('La API devolvió las estadísticas con un formato inesperado.');
    }
    stats = response;
    statsLoaded = true;
    if (!stats.salas.some(sala => sala.espacioId === statsSelectedId)) statsSelectedId = stats.salas[0]?.espacioId ?? null;
    void loadStatsDetail();
    return true;
  } catch (error) {
    if (request !== statsRequest) return false;
    stats = null;
    statsLoaded = false;
    statsError = statsErrorMessage(error, 'No fue posible cargar las estadísticas.');
    console.error('No fue posible cargar las estadísticas de salas desde la API.', error);
    return false;
  } finally {
    if (request === statsRequest) {
      statsLoading = false;
      if (activeSection === 'stats') renderStatsSection();
    }
  }
}

async function loadStatsDetail() {
  const id = statsSelectedId;
  const request = ++statsDetailRequest;
  statsDetail = null;
  statsDetailError = '';
  statsDetailLoading = Boolean(id);
  if (activeSection === 'stats') renderStatsSection();
  if (!id) return;
  try {
    const params = new URLSearchParams({ desde: statsDesde().toISOString() });
    const response = await apiRequest(`/api/estadisticas/salas/${id}?${params}`);
    if (request !== statsDetailRequest) return;
    if (!response || !Array.isArray(response.porDia)) throw new Error('La API devolvió el detalle con un formato inesperado.');
    statsDetail = response;
  } catch (error) {
    if (request !== statsDetailRequest) return;
    statsDetailError = statsErrorMessage(error, 'No fue posible cargar el detalle de la sala.');
  } finally {
    if (request === statsDetailRequest) {
      statsDetailLoading = false;
      if (activeSection === 'stats') renderStatsSection();
    }
  }
}

/** Al entrar a la sección se consulta siempre: las cifras cambian mientras el tótem se usa. */
function statsOnNavigate() {
  if (!statsLoading) void loadStats();
}

function resetStats() {
  stats = null;
  statsLoaded = false;
  statsError = '';
  statsQuery = '';
  statsSelectedId = null;
  statsDetail = null;
  statsDetailError = '';
  statsRequest++;
  statsDetailRequest++;
  hideChartTooltip();
}

// ------------------------------------------------------------------ formato

const numberFormat = new Intl.NumberFormat('es-CL');
const fmt = value => numberFormat.format(Number(value) || 0);

function dayFromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
const shortDay = key => new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short' }).format(dayFromKey(key)).replace(/\./g, '');
const longDay = key => new Intl.DateTimeFormat('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(dayFromKey(key));

function salaLabel(sala) {
  if (!sala) return '';
  return sala.nombre && sala.nombre !== sala.codigo ? `${sala.nombre} (${sala.codigo})` : sala.codigo;
}

function percent(part, total) {
  return total ? `${Math.round((part / total) * 100)} % del total` : 'Sin consultas';
}

/** Escala "redonda" para el eje: 4 divisiones de 1, 2, 5, 10, 20, 50… */
function niceScale(max, divisions = 4) {
  if (max <= divisions) return { max: divisions, step: 1 };
  const raw = max / divisions;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(n => n * power).find(n => n >= raw && Number.isInteger(n)) || 10 * power;
  return { max: step * divisions, step };
}

// ------------------------------------------------------------------ vista

function statsLegend() {
  return `<div class="chart-legend" aria-hidden="true">${STATS_SERIES.map(s => `<span><span class="swatch ${s.css}"></span>${s.label}</span>`).join('')}</div>`;
}

function renderStatsSection() {
  hideChartTooltip();
  const rangeLabel = (STATS_RANGES.find(r => r.value === statsRange) || STATS_RANGES[1]).label.toLowerCase();
  const heading = `
    <div class="page-heading">
      <div><p class="eyebrow">USO DEL TÓTEM</p><h1>Salas más consultadas</h1><p>Cada vez que alguien elige una sala en el tótem, tocándola en el mapa o encontrándola con el buscador, su contador suma 1.</p></div>
      <div class="heading-actions stats-toolbar">
        <label><span class="visually-hidden">Período</span><select id="statsRange" class="field-control">${STATS_RANGES.map(r => `<option value="${r.value}" ${r.value === statsRange ? 'selected' : ''}>${r.label}</option>`).join('')}</select></label>
        <button class="button primary" data-action="refresh-stats" ${statsLoading ? 'disabled' : ''}>${statsLoading ? 'Actualizando…' : 'Actualizar'}</button>
      </div>
    </div>`;

  if (!stats) {
    const body = statsError
      ? `<div class="chart-message"><div><strong>No se pudieron cargar las estadísticas</strong>${escapeHTML(statsError)}<br><br><button class="button primary" data-action="refresh-stats">Reintentar</button></div></div>`
      : '<div class="chart-message"><div><strong>Cargando estadísticas…</strong>Consultando la base de datos.</div></div>';
    $('#appContent').innerHTML = `${heading}<section class="panel">${body}</section>`;
    return;
  }

  const kpis = `
    <div class="kpi-grid">
      ${kpiCard('Salas elegidas', fmt(stats.total), '◎', `En los ${rangeLabel}`)}
      ${kpiCard('Desde el mapa', fmt(stats.mapa), '⌖', percent(stats.mapa, stats.total))}
      ${kpiCard('Desde el buscador', fmt(stats.buscador), '⌕', percent(stats.buscador, stats.total))}
      ${kpiCard('Salas distintas', fmt(stats.salasDistintas), '⌂', 'Con al menos una consulta')}
    </div>`;

  if (stats.total === 0) {
    $('#appContent').innerHTML = `${heading}${kpis}
      <section class="panel"><div class="chart-message"><div><strong>Todavía no hay consultas en este período</strong>Cuando alguien toque una sala en el mapa del tótem o la busque por su nombre, aparecerá aquí.</div></div></section>
      ${statsCallout()}`;
    return;
  }

  const selected = stats.salas.find(sala => sala.espacioId === statsSelectedId);
  const top = stats.salas.slice(0, STATS_TOP);
  $('#appContent').innerHTML = `${heading}${kpis}
    <div class="stats-grid">
      <section class="panel">
        <div class="panel-header"><div><h2>Las ${top.length} salas más consultadas</h2><p>Selecciones por origen. Haz clic en una barra para ver su detalle.</p></div>${statsLegend()}</div>
        <div class="chart-box"><div id="statsTopChart" class="chart-canvas" role="img" aria-label="Gráfico de barras: las salas más consultadas. Los mismos datos están en la tabla de abajo."></div></div>
      </section>
      <section class="panel">
        <div class="panel-header"><div><h2>Consultas por día${selected ? ` · ${escapeHTML(salaLabel(selected))}` : ''}</h2><p>Cuántas veces se eligió esta sala cada día del período.</p></div>${statsLegend()}</div>
        <div class="chart-box">${renderStatsDetailBody(selected)}</div>
      </section>
    </div>
    <div class="toolbar"><label class="search-box"><span aria-hidden="true">⌕</span><input id="statsSearch" type="search" value="${escapeHTML(statsQuery)}" placeholder="Buscar sala…" aria-label="Buscar sala en la tabla"></label><span class="result-count" id="statsCount"></span></div>
    <div class="table-wrap"><table class="data-table stats-table"><thead><tr><th>Sala</th><th>Piso</th><th class="num">Mapa</th><th class="num">Buscador</th><th class="num">Total</th><th>Última consulta</th></tr></thead><tbody id="statsTableBody"></tbody></table></div>
    ${statsCallout()}`;
  renderStatsTableBody();
  drawStatsCharts();
}

function renderStatsDetailBody(selected) {
  if (!selected) return '<div class="chart-message"><div>Elige una sala en el gráfico o en la tabla.</div></div>';
  if (statsDetailError) return `<div class="chart-message"><div><strong>No se pudo cargar el detalle</strong>${escapeHTML(statsDetailError)}</div></div>`;
  if (!statsDetail || statsDetailLoading) return '<div class="chart-message"><div>Cargando el detalle de la sala…</div></div>';
  const d = statsDetail;
  const terms = d.terminos?.length
    ? `<div class="stats-terms"><p class="stats-terms-title">Lo que escribieron para encontrarla</p>${d.terminos.map(t => `<span class="term-chip">${escapeHTML(t.termino)} <b>×${fmt(t.veces)}</b></span>`).join('')}</div>`
    : '';
  return `
    <p class="stats-detail-meta">Piso ${escapeHTML(d.sala.piso)} · ${escapeHTML(d.sala.tipo)} · <strong>${fmt(d.total)}</strong> selecciones: ${fmt(d.mapa)} desde el mapa y ${fmt(d.buscador)} desde el buscador${d.sala.activo ? '' : ' · sala inactiva'}</p>
    <div id="statsDayChart" class="chart-canvas" role="img" aria-label="Gráfico de columnas: consultas por día de ${escapeHTML(salaLabel(d.sala))}."></div>
    ${terms}`;
}

function statsCallout() {
  return `<div class="callout"><span class="callout-icon">ⓘ</span><div><strong>¿Qué se cuenta?</strong>Un toque sobre una sala en el mapa del tótem cuenta de inmediato. Con el buscador se cuenta la sala que queda elegida cuando la persona deja de escribir; las letras intermedias no suman. Abrir una sala en el mapa desde la lista de salas también cuenta como búsqueda.</div></div>`;
}

function renderStatsTableBody() {
  const body = $('#statsTableBody');
  if (!body || !stats) return;
  const query = statsQuery.trim().toLowerCase();
  const rows = stats.salas.filter(sala => !query || [sala.codigo, sala.nombre, sala.tipo, `piso ${sala.piso}`]
    .some(value => String(value ?? '').toLowerCase().includes(query)));
  body.innerHTML = rows.length
    ? rows.map(sala => {
      const isSelected = sala.espacioId === statsSelectedId;
      return `<tr class="${isSelected ? 'selected' : ''}" tabindex="0" role="button" aria-pressed="${isSelected}" data-stats-id="${sala.espacioId}">
        <td><span class="primary-cell">${escapeHTML(sala.nombre || sala.codigo)}</span><span class="cell-sub">Código: ${escapeHTML(sala.codigo)} · ${escapeHTML(sala.tipo)}${sala.activo ? '' : ' · inactiva'}</span></td>
        <td><span class="tag">Piso ${escapeHTML(sala.piso)}</span></td>
        <td class="num">${fmt(sala.mapa)}</td>
        <td class="num">${fmt(sala.buscador)}</td>
        <td class="num"><strong>${fmt(sala.total)}</strong></td>
        <td>${sala.ultima ? formatEnrollmentDate(new Date(sala.ultima)) : '—'}</td>
      </tr>`;
    }).join('')
    : '<tr><td class="empty-state" colspan="6"><strong>No se encontraron salas</strong><span>Prueba con otro término de búsqueda.</span></td></tr>';
  $('#statsCount').textContent = `${rows.length} de ${stats.salas.length} salas`;
}

// ------------------------------------------------------------------ gráficos

/** Rectángulo con solo las esquinas del extremo de datos redondeadas ('right' en barras, 'top' en columnas). */
function barPath(x, y, w, h, end) {
  const r = Math.max(0, Math.min(4, w / 2, h / 2));
  if (end === 'right') {
    return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  }
  if (end === 'top') {
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }
  return `M${x},${y}H${x + w}V${y + h}H${x}Z`;
}

function tipAttrs(title, mapa, buscador) {
  return `data-tip-title="${escapeHTML(title)}" data-tip-mapa="${mapa}" data-tip-buscador="${buscador}"`;
}

function drawStatsCharts() {
  if (activeSection !== 'stats' || !stats) return;
  const top = $('#statsTopChart');
  if (top) top.innerHTML = topChartSVG(stats.salas.slice(0, STATS_TOP), top.clientWidth || 520);
  const day = $('#statsDayChart');
  if (day && statsDetail) day.innerHTML = dayChartSVG(statsDetail.porDia, day.clientWidth || 520);
}

/** Barras horizontales apiladas (Mapa + Buscador) con el total escrito al final de cada barra. */
function topChartSVG(salas, width) {
  const labelW = Math.min(170, Math.max(110, width * 0.3));
  const valueW = 42;
  const rowH = 30;
  const barH = 16;
  const plotW = Math.max(40, width - labelW - valueW);
  const max = Math.max(1, ...salas.map(s => s.total));
  const scale = plotW / max;
  const height = salas.length * rowH;
  const rows = salas.map((sala, i) => {
    const y = i * rowH;
    const barY = y + (rowH - barH) / 2;
    const name = sala.nombre || sala.codigo;
    const shortName = name.length > 24 ? `${name.slice(0, 23)}…` : name;
    const segments = [];
    let x = labelW;
    const parts = STATS_SERIES.filter(s => sala[s.key] > 0);
    parts.forEach((serie, j) => {
      const isLast = j === parts.length - 1;
      const w = Math.max(2, sala[serie.key] * scale - (isLast ? 0 : 2));
      segments.push(`<path class="${serie.css}" d="${barPath(x, barY, w, barH, isLast ? 'right' : null)}"/>`);
      x += w + 2; // 2 px de separación entre segmentos
    });
    const endX = labelW + sala.total * scale;
    const selected = sala.espacioId === statsSelectedId;
    return `<g>
      ${selected ? `<rect class="chart-row-selected" x="0" y="${y + 1}" width="${width}" height="${rowH - 2}" rx="6"/>` : ''}
      <text class="chart-label" x="${labelW - 10}" y="${y + rowH / 2}" text-anchor="end" dominant-baseline="central">${escapeHTML(shortName)}<tspan class="chart-label-sub"> · P${escapeHTML(sala.piso)}</tspan></text>
      ${segments.join('')}
      <text class="chart-value" x="${endX + 6}" y="${y + rowH / 2}" dominant-baseline="central">${fmt(sala.total)}</text>
      <rect class="chart-hit" x="0" y="${y}" width="${width}" height="${rowH}" rx="6" data-stats-id="${sala.espacioId}" ${tipAttrs(`${salaLabel(sala)} · piso ${sala.piso}`, sala.mapa, sala.buscador)}/>
    </g>`;
  }).join('');
  return `<svg ${SVG_NS_ATTR} width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <line class="chart-baseline" x1="${labelW}" x2="${labelW}" y1="0" y2="${height}"/>
    ${rows}
  </svg>`;
}

/** Columnas apiladas por día (Mapa abajo, Buscador arriba) con eje Y en números enteros. */
function dayChartSVG(days, width) {
  const height = 210;
  const pad = { top: 10, right: 6, bottom: 24, left: 30 };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = height - pad.top - pad.bottom;
  const n = Math.max(1, days.length);
  const band = plotW / n;
  const colW = Math.max(2, Math.min(24, band * 0.72));
  const { max, step } = niceScale(Math.max(0, ...days.map(d => d.total)));
  const y = value => pad.top + plotH - (value / max) * plotH;

  const grid = [];
  for (let v = 0; v <= max; v += step) {
    grid.push(`<line class="${v === 0 ? 'chart-baseline' : 'chart-grid'}" x1="${pad.left}" x2="${width - pad.right}" y1="${y(v)}" y2="${y(v)}"/>`);
    grid.push(`<text class="chart-axis" x="${pad.left - 6}" y="${y(v)}" text-anchor="end" dominant-baseline="central">${fmt(v)}</text>`);
  }

  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 64))));
  const columns = days.map((d, i) => {
    const cx = pad.left + band * i + band / 2;
    const x = cx - colW / 2;
    const parts = STATS_SERIES.filter(s => d[s.key] > 0);
    let top = y(0);
    const marks = parts.map((serie, j) => {
      const isLast = j === parts.length - 1;
      const h = Math.max(2, (d[serie.key] / max) * plotH - (isLast ? 0 : 2));
      top -= h;
      const path = `<path class="${serie.css}" d="${barPath(x, top, colW, h, isLast ? 'top' : null)}"/>`;
      top -= 2; // separación entre segmentos
      return path;
    }).join('');
    const tick = (i % every === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= every / 2)
      ? `<text class="chart-axis" x="${cx}" y="${height - 6}" text-anchor="middle">${escapeHTML(shortDay(d.fecha))}</text>`
      : '';
    return `${marks}${tick}<rect class="chart-hit" x="${pad.left + band * i}" y="${pad.top}" width="${band}" height="${plotH}" ${tipAttrs(longDay(d.fecha), d.mapa, d.buscador)}/>`;
  }).join('');

  return `<svg ${SVG_NS_ATTR} width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${grid.join('')}${columns}</svg>`;
}

// ------------------------------------------------------------------ tooltip

function showChartTooltip(target, event) {
  const tip = $('#chartTooltip');
  if (!tip) return;
  const mapa = Number(target.dataset.tipMapa) || 0;
  const buscador = Number(target.dataset.tipBuscador) || 0;
  tip.innerHTML = `<strong>${escapeHTML(target.dataset.tipTitle)}</strong>
    <div class="tip-row"><span><span class="swatch serie-mapa"></span>Mapa</span><b>${fmt(mapa)}</b></div>
    <div class="tip-row"><span><span class="swatch serie-buscador"></span>Buscador</span><b>${fmt(buscador)}</b></div>
    <div class="tip-row tip-total"><span>Total</span><b>${fmt(mapa + buscador)}</b></div>`;
  tip.hidden = false;
  const margin = 14;
  const { innerWidth, innerHeight } = window;
  const box = tip.getBoundingClientRect();
  let left = event.clientX + margin;
  let top = event.clientY + margin;
  if (left + box.width > innerWidth - 8) left = event.clientX - box.width - margin;
  if (top + box.height > innerHeight - 8) top = event.clientY - box.height - margin;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}

function hideChartTooltip() {
  const tip = $('#chartTooltip');
  if (tip) tip.hidden = true;
  $$('.chart-hit.is-hover').forEach(el => el.classList.remove('is-hover'));
}

// ------------------------------------------------------------------ eventos (los conecta renderer.js)

function selectStatsRoom(id) {
  const value = Number(id);
  if (!value || value === statsSelectedId) return;
  statsSelectedId = value;
  void loadStatsDetail();
}

/** Clics de la sección. Devuelve true si el clic era suyo. */
function handleStatsClick(event) {
  if (activeSection !== 'stats') return false;
  const target = event.target.closest('[data-stats-id]');
  if (target) {
    selectStatsRoom(target.dataset.statsId);
    return true;
  }
  const button = event.target.closest('[data-action="refresh-stats"]');
  if (button) {
    void loadStats().then(loaded => { if (loaded) showToast('Estadísticas actualizadas desde la base de datos.'); });
    return true;
  }
  return false;
}

function handleStatsChange(event) {
  if (!event.target.matches('#statsRange')) return false;
  statsRange = event.target.value;
  void loadStats();
  return true;
}

function handleStatsSearch(event) {
  statsQuery = event.target.value;
  renderStatsTableBody();
}

document.addEventListener('keydown', event => {
  const row = event.target.closest?.('tr[data-stats-id]');
  if (!row || (event.key !== 'Enter' && event.key !== ' ')) return;
  event.preventDefault();
  selectStatsRoom(row.dataset.statsId);
});

document.addEventListener('mousemove', event => {
  const target = event.target.closest?.('.chart-hit[data-tip-title]');
  if (!target) {
    if (!$('#chartTooltip')?.hidden) hideChartTooltip();
    return;
  }
  if (!target.classList.contains('is-hover')) {
    $$('.chart-hit.is-hover').forEach(el => el.classList.remove('is-hover'));
    target.classList.add('is-hover');
  }
  showChartTooltip(target, event);
});

let statsResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(statsResizeTimer);
  statsResizeTimer = setTimeout(drawStatsCharts, 120);
});
