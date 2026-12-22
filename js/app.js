import {
  escapeHTML,
  formatARS,
  formatDateAR,
  formatMonthLabel,
  getTodayISO,
  isValidRealDate,
  parseMoney,
  parseMoneyStrict,
} from './formatters.js';
import {
  buildTripsCSV,
  computePeriodSummary,
  computeTripFinancials,
  normalizeTrip,
  parseBackupJSON,
  TripStore,
} from './store.js';

const now = new Date();

const state = {
  trips: [],
  activeView: 'resumen',
  selectedYear: now.getFullYear(),
  selectedMonth: now.getMonth(), // 0-indexed
  showAllMonths: false,
  searchQuery: '',
  activeFilter: 'todos',
  editingTripId: null,
  detailTripId: null,
};

let toastTimer = null;
let successBannerTimer = null;

function $(id) {
  return document.getElementById(id);
}

function showToast(message) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
  }, 3200);
}

function showSuccessBanner(message) {
  const banner = $('save-success-banner');
  const text = $('save-success-text');
  if (!banner || !text) return;
  text.textContent = message;
  banner.hidden = false;
  clearTimeout(successBannerTimer);
  successBannerTimer = setTimeout(() => {
    banner.hidden = true;
  }, 7000);
}

function clearFormErrors() {
  const errEl = $('form-error-banner');
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = '';
  }
  ['field-fecha', 'field-destino', 'field-ingreso', 'field-combustible', 'field-peajes', 'field-choferes-gasto', 'field-otros-gastos']
    .forEach((id) => $(id)?.classList.remove('is-invalid'));
}

function showFormError(message, invalidIds = []) {
  clearFormErrors();
  invalidIds.forEach((id) => $(id)?.classList.add('is-invalid'));
  const errEl = $('form-error-banner');
  if (errEl) {
    errEl.textContent = message;
    errEl.hidden = false;
    errEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  showToast(message);
}

function getPeriodTrips() {
  if (state.showAllMonths) return state.trips;
  const prefix = `${state.selectedYear}-${String(state.selectedMonth + 1).padStart(2, '0')}`;
  return state.trips.filter((t) => t.fecha.startsWith(prefix));
}

function switchView(viewName, { resetForm = false } = {}) {
  state.activeView = viewName;

  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('is-active', sec.id === `view-${viewName}`);
  });

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    const target = btn.getAttribute('data-nav');
    btn.classList.toggle('is-active', target === viewName);
  });

  if (viewName === 'nuevo' && resetForm) {
    openFormForNew();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
  render();
}

function openFormForNew() {
  state.editingTripId = null;
  clearFormErrors();
  $('heading-form').textContent = 'Registrar servicio';
  $('form-subtitle').textContent = 'Completá los datos del viaje o excursión';
  $('btn-submit-trip').textContent = 'Guardar servicio';

  $('field-id').value = '';
  $('field-fecha').value = getTodayISO();
  $('field-destino').value = '';
  $('field-cliente').value = '';
  $('field-chofer').value = '';
  $('field-patente').value = '';
  $('field-interno').value = '';
  $('field-ingreso').value = '';
  $('field-combustible').value = '';
  $('field-peajes').value = '';
  $('field-choferes-gasto').value = '';
  $('field-otros-gastos').value = '';
  $('field-notas').value = '';

  setFormTipo('viaje');
  setFormEstado('cobrado');
  updateLiveCalculation();
}

function openFormForEdit(trip) {
  state.editingTripId = trip.id;
  clearFormErrors();
  $('heading-form').textContent = 'Editar servicio';
  $('form-subtitle').textContent = `Editando: ${trip.destino}`;
  $('btn-submit-trip').textContent = 'Guardar cambios';

  $('field-id').value = trip.id;
  $('field-fecha').value = trip.fecha;
  $('field-destino').value = trip.destino;
  $('field-cliente').value = trip.cliente;
  $('field-chofer').value = trip.chofer;
  $('field-patente').value = trip.patente;
  $('field-interno').value = trip.interno;
  $('field-ingreso').value = trip.ingreso || '';
  $('field-combustible').value = trip.gastos.combustible || '';
  $('field-peajes').value = trip.gastos.peajes || '';
  $('field-choferes-gasto').value = trip.gastos.choferes || '';
  $('field-otros-gastos').value = trip.gastos.otros || '';
  $('field-notas').value = trip.notas;

  setFormTipo(trip.tipo);
  setFormEstado(trip.estadoCobro);
  updateLiveCalculation();
  switchView('nuevo');
}

function setFormTipo(tipo) {
  $('field-tipo').value = tipo;
  $('btn-tipo-viaje').classList.toggle('is-selected', tipo === 'viaje');
  $('btn-tipo-excursion').classList.toggle('is-selected', tipo === 'excursion');
}

function setFormEstado(estado) {
  $('field-estado').value = estado;
  $('btn-estado-cobrado').classList.toggle('is-selected-green', estado === 'cobrado');
  $('btn-estado-pendiente').classList.toggle('is-selected-amber', estado === 'pendiente');
}

function updateLiveCalculation() {
  const ingreso = parseMoney($('field-ingreso').value);
  const combustible = parseMoney($('field-combustible').value);
  const peajes = parseMoney($('field-peajes').value);
  const choferes = parseMoney($('field-choferes-gasto').value);
  const otros = parseMoney($('field-otros-gastos').value);
  const totalGastos = combustible + peajes + choferes + otros;
  const ganancia = ingreso - totalGastos;

  $('calc-ingreso').textContent = formatARS(ingreso);
  $('calc-gastos').textContent = formatARS(totalGastos);

  const ganEl = $('calc-ganancia');
  ganEl.textContent = formatARS(ganancia);
  ganEl.classList.toggle('is-profit', ganancia >= 0);
  ganEl.classList.toggle('is-loss', ganancia < 0);
}

function renderTripCardHTML(trip, { showQuickCollect = false, showCardActions = false } = {}) {
  const fin = computeTripFinancials(trip);
  const tipoBadge = trip.tipo === 'excursion'
    ? '<span class="badge badge-excursion">Excursión</span>'
    : '<span class="badge badge-viaje">Viaje</span>';
  const estadoBadge = trip.estadoCobro === 'cobrado'
    ? '<span class="badge badge-cobrado">Cobrado</span>'
    : '<span class="badge badge-pendiente">Pendiente</span>';

  const metaParts = [];
  if (trip.cliente) metaParts.push(`<span class="trip-meta-item">Cliente: <strong>${escapeHTML(trip.cliente)}</strong></span>`);
  if (trip.chofer) metaParts.push(`<span class="trip-meta-item">Chofer: ${escapeHTML(trip.chofer)}</span>`);
  if (trip.interno || trip.patente) {
    const unit = [trip.interno, trip.patente].filter(Boolean).join(' · ');
    metaParts.push(`<span class="trip-meta-item">Micro: ${escapeHTML(unit)}</span>`);
  }

  const actionBtns = [];
  if (showQuickCollect && trip.estadoCobro === 'pendiente') {
    actionBtns.push(
      `<button type="button" class="btn btn-success btn-sm" data-quick-collect="${escapeHTML(trip.id)}">Marcar cobrado</button>`,
    );
  }
  if (showCardActions) {
    actionBtns.push(
      `<button type="button" class="btn btn-secondary btn-sm" data-quick-edit="${escapeHTML(trip.id)}">Editar</button>`,
      `<button type="button" class="btn btn-danger-outline btn-sm" data-quick-delete="${escapeHTML(trip.id)}">Eliminar</button>`,
    );
  }

  const quickAction = actionBtns.length > 0
    ? `<div class="trip-quick-action-row">${actionBtns.join('')}</div>`
    : '';

  return `
    <article class="trip-card" data-trip-id="${escapeHTML(trip.id)}" tabindex="0" role="button" aria-label="Ver detalle de ${escapeHTML(trip.destino)}">
      <div class="trip-card-top">
        <div class="trip-badges">${tipoBadge}${estadoBadge}</div>
        <span class="trip-date tabular">${formatDateAR(trip.fecha)}</span>
      </div>
      <h3 class="trip-title">${escapeHTML(trip.destino)}</h3>
      ${metaParts.length ? `<div class="trip-meta">${metaParts.join('')}</div>` : ''}
      <div class="trip-finance-strip">
        <div class="trip-fin-col">
          <div class="trip-fin-label">Ingreso</div>
          <div class="trip-fin-val tabular">${formatARS(fin.ingreso)}</div>
        </div>
        <div class="trip-fin-col">
          <div class="trip-fin-label">Gastos</div>
          <div class="trip-fin-val tabular">${formatARS(fin.totalGastos)}</div>
        </div>
        <div class="trip-fin-col">
          <div class="trip-fin-label">Ganancia</div>
          <div class="trip-fin-val tabular ${fin.gananciaNeta >= 0 ? 'is-profit' : 'is-loss'}">${formatARS(fin.gananciaNeta)}</div>
        </div>
      </div>
      ${quickAction}
    </article>
  `;
}

function renderSummary() {
  const periodTrips = getPeriodTrips();
  const summary = computePeriodSummary(periodTrips);

  $('current-month-label').textContent = state.showAllMonths
    ? 'Todos los períodos'
    : formatMonthLabel(state.selectedYear, state.selectedMonth);

  const toggleAllBtn = $('btn-toggle-all-months');
  toggleAllBtn.classList.toggle('is-active', state.showAllMonths);
  toggleAllBtn.textContent = state.showAllMonths ? 'Por mes' : 'Ver todo';

  $('btn-prev-month').disabled = state.showAllMonths;
  $('btn-next-month').disabled = state.showAllMonths;
  $('btn-prev-month').style.opacity = state.showAllMonths ? '0.4' : '1';
  $('btn-next-month').style.opacity = state.showAllMonths ? '0.4' : '1';

  const netEl = $('kpi-net-profit');
  netEl.textContent = formatARS(summary.gananciaNeta);
  netEl.classList.toggle('is-negative', summary.gananciaNeta < 0);

  $('kpi-trip-count').textContent = summary.cantidadServicios === 1
    ? '1 servicio registrado'
    : `${summary.cantidadServicios} servicios registrados`;

  const marginEl = $('kpi-margin-pill');
  marginEl.textContent = `${summary.margen}% margen`;
  marginEl.classList.toggle('is-negative', summary.gananciaNeta < 0);

  const cashEl = $('kpi-cash-balance');
  cashEl.textContent = formatARS(summary.saldoCajaReal);
  cashEl.classList.toggle('is-negative', summary.saldoCajaReal < 0);

  $('kpi-total-billed').textContent = formatARS(summary.totalFacturado);

  $('kpi-collected').textContent = formatARS(summary.ingresosCobrados);
  $('kpi-collected-count').textContent = summary.countCobrados === 1
    ? '1 servicio cobrado'
    : `${summary.countCobrados} servicios cobrados`;

  $('kpi-pending').textContent = formatARS(summary.ingresosPendientes);
  $('kpi-pending-count').textContent = summary.countPendientes === 1
    ? '1 servicio por cobrar'
    : `${summary.countPendientes} servicios por cobrar`;

  $('kpi-expenses').textContent = formatARS(summary.totalGastos);
  $('breakdown-total-label').textContent = formatARS(summary.totalGastos);

  // Expense breakdown bar and rows
  const categories = [
    { key: 'combustible', name: 'Combustible', amount: summary.combustible, segClass: 'seg-fuel', color: 'var(--cat-fuel)' },
    { key: 'peajes', name: 'Peajes', amount: summary.peajes, segClass: 'seg-tolls', color: 'var(--cat-tolls)' },
    { key: 'choferes', name: 'Choferes', amount: summary.choferes, segClass: 'seg-drivers', color: 'var(--cat-drivers)' },
    { key: 'otros', name: 'Otros gastos', amount: summary.otros, segClass: 'seg-other', color: 'var(--cat-other)' },
  ];

  const barEl = $('expense-bar');
  if (summary.totalGastos > 0) {
    barEl.innerHTML = categories
      .filter((c) => c.amount > 0)
      .map((c) => `<div class="expense-bar-seg ${c.segClass}" style="width:${(c.amount / summary.totalGastos) * 100}%"></div>`)
      .join('');
  } else {
    barEl.innerHTML = '';
  }

  $('expense-breakdown-list').innerHTML = categories
    .map((c) => {
      const pct = summary.totalGastos > 0 ? Math.round((c.amount / summary.totalGastos) * 100) : 0;
      return `
        <div class="expense-row">
          <div class="expense-row-left">
            <span class="cat-swatch" style="background:${c.color}"></span>
            <span class="expense-row-name">${c.name}</span>
          </div>
          <div class="expense-row-right tabular">
            <span class="expense-row-amount">${formatARS(c.amount)}</span>
            <span class="expense-row-pct">${pct}%</span>
          </div>
        </div>
      `;
    })
    .join('');

  // Pending section
  const pendingTrips = periodTrips.filter((t) => t.estadoCobro === 'pendiente');
  const pendingCard = $('summary-pending-card');
  if (pendingTrips.length > 0) {
    pendingCard.hidden = false;
    $('summary-pending-list').innerHTML = pendingTrips
      .map((t) => renderTripCardHTML(t, { showQuickCollect: true }))
      .join('');
  } else {
    pendingCard.hidden = true;
    $('summary-pending-list').innerHTML = '';
  }

  // Recent trips in period
  const listEl = $('summary-trips-list');
  if (periodTrips.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        </div>
        <h3>Sin servicios en este período</h3>
        <p>Registrá tu primer viaje o excursión para ver el resumen mensual y la ganancia automática.</p>
        <button type="button" class="btn btn-primary btn-sm" data-empty-new="true">+ Registrar servicio</button>
      </div>
    `;
  } else {
    listEl.innerHTML = periodTrips.slice(0, 6).map((t) => renderTripCardHTML(t)).join('');
  }
}

function renderAllTrips() {
  const query = state.searchQuery.trim().toLowerCase();
  const filtered = state.trips.filter((t) => {
    if (state.activeFilter === 'pendiente' && t.estadoCobro !== 'pendiente') return false;
    if (state.activeFilter === 'cobrado' && t.estadoCobro !== 'cobrado') return false;
    if (state.activeFilter === 'viaje' && t.tipo !== 'viaje') return false;
    if (state.activeFilter === 'excursion' && t.tipo !== 'excursion') return false;

    if (!query) return true;
    const haystack = [t.destino, t.cliente, t.chofer, t.patente, t.interno, t.notas, formatDateAR(t.fecha)]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });

  $('viajes-count-subtitle').textContent = filtered.length === 1
    ? '1 servicio encontrado'
    : `${filtered.length} servicios encontrados`;

  document.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-filter') === state.activeFilter);
  });

  const listEl = $('all-trips-list');
  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <h3>No se encontraron servicios</h3>
        <p>Probá cambiando el filtro o cargá un nuevo viaje o excursión.</p>
        <button type="button" class="btn btn-primary btn-sm" data-empty-new="true">+ Registrar servicio</button>
      </div>
    `;
  } else {
    listEl.innerHTML = filtered
      .map((t) => renderTripCardHTML(t, { showQuickCollect: t.estadoCobro === 'pendiente', showCardActions: true }))
      .join('');
  }
}

function openTripDetail(tripId) {
  const trip = state.trips.find((t) => t.id === tripId);
  if (!trip) return;
  state.detailTripId = tripId;

  const fin = computeTripFinancials(trip);
  const tipoBadge = trip.tipo === 'excursion'
    ? '<span class="badge badge-excursion">Excursión</span>'
    : '<span class="badge badge-viaje">Viaje</span>';
  const estadoBadge = trip.estadoCobro === 'cobrado'
    ? '<span class="badge badge-cobrado">Cobrado</span>'
    : '<span class="badge badge-pendiente">Pendiente de cobro</span>';

  $('detail-badges').innerHTML = `${tipoBadge}${estadoBadge}`;
  $('detail-modal-title').textContent = trip.destino;
  $('detail-modal-date').textContent = `Fecha: ${formatDateAR(trip.fecha)}`;

  const metaItems = [
    { label: 'Cliente / Grupo', value: trip.cliente || 'No especificado' },
    { label: 'Chofer', value: trip.chofer || 'No especificado' },
    { label: 'Patente', value: trip.patente || 'Sin patente' },
    { label: 'Interno', value: trip.interno || 'Sin interno' },
  ];
  $('detail-meta-grid').innerHTML = metaItems
    .map((m) => `
      <div class="detail-box">
        <div class="detail-box-label">${m.label}</div>
        <div class="detail-box-val">${escapeHTML(m.value)}</div>
      </div>
    `)
    .join('');

  $('detail-ingreso').textContent = formatARS(fin.ingreso);
  $('detail-combustible').textContent = formatARS(fin.combustible);
  $('detail-peajes').textContent = formatARS(fin.peajes);
  $('detail-choferes').textContent = formatARS(fin.choferes);
  $('detail-otros').textContent = formatARS(fin.otros);
  $('detail-total-gastos').textContent = formatARS(fin.totalGastos);

  const ganEl = $('detail-ganancia');
  ganEl.textContent = `${formatARS(fin.gananciaNeta)} (${fin.margen}%)`;
  ganEl.style.color = fin.gananciaNeta >= 0 ? 'var(--status-green)' : 'var(--status-red)';

  const notasBox = $('detail-notas-box');
  if (trip.notas) {
    notasBox.hidden = false;
    notasBox.innerHTML = `<strong>Notas:</strong> ${escapeHTML(trip.notas)}`;
  } else {
    notasBox.hidden = true;
  }

  const toggleBtn = $('btn-detail-toggle-estado');
  if (trip.estadoCobro === 'pendiente') {
    toggleBtn.textContent = 'Marcar como cobrado';
    toggleBtn.className = 'btn btn-success btn-block';
  } else {
    toggleBtn.textContent = 'Marcar como pendiente de cobro';
    toggleBtn.className = 'btn btn-secondary btn-block';
  }

  $('trip-detail-modal').classList.add('is-open');
}

function closeTripDetail() {
  state.detailTripId = null;
  $('trip-detail-modal').classList.remove('is-open');
}

function renderStorageStatus() {
  const el = $('storage-engines-status');
  const badge = $('sync-status-badge');
  const st = TripStore.getStorageStatus();
  const active = [
    st.localStorage ? 'localStorage ✓' : null,
    st.indexedDB ? 'IndexedDB ✓' : null,
    st.serverFile ? 'Archivo local ✓' : null,
  ].filter(Boolean);
  if (el) {
    if (active.length > 0) {
      el.innerHTML = `<strong>Almacenamiento persistente activo:</strong> ${active.join(' · ')}. Tus servicios se recuperan automáticamente al cerrar y volver a abrir (${state.trips.length} guardados).`;
    } else {
      el.innerHTML = '<strong>Almacenamiento restringido en este navegador.</strong> Usá la copia de seguridad <strong>.json</strong> para conservar tus datos.';
    }
  }
  if (badge) {
    badge.innerHTML = active.length > 0
      ? '<span class="topbar-badge-dot"></span><span>Guardado local ✓</span>'
      : '<span class="topbar-badge-dot" style="background:#f59e0b;"></span><span>Sin persistencia</span>';
  }
}

function render() {
  $('demo-banner').hidden = !TripStore.isDemoActive() || state.trips.length === 0;
  renderSummary();
  renderAllTrips();
  renderStorageStatus();
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function bindEvents() {
  // Navigation
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-nav');
      switchView(target, { resetForm: target === 'nuevo' });
    });
  });

  $('btn-viajes-new').addEventListener('click', () => switchView('nuevo', { resetForm: true }));
  $('btn-cancel-form').addEventListener('click', () => switchView('resumen'));

  $('btn-see-all-trips').addEventListener('click', () => {
    state.activeFilter = 'todos';
    switchView('viajes');
  });

  // KPI clickable shortcuts
  $('kpi-card-cobrado').addEventListener('click', () => {
    state.activeFilter = 'cobrado';
    switchView('viajes');
  });
  $('kpi-card-pendiente').addEventListener('click', () => {
    state.activeFilter = 'pendiente';
    switchView('viajes');
  });

  // Month switcher
  $('btn-prev-month').addEventListener('click', () => {
    if (state.showAllMonths) return;
    if (state.selectedMonth === 0) {
      state.selectedMonth = 11;
      state.selectedYear -= 1;
    } else {
      state.selectedMonth -= 1;
    }
    render();
  });

  $('btn-next-month').addEventListener('click', () => {
    if (state.showAllMonths) return;
    if (state.selectedMonth === 11) {
      state.selectedMonth = 0;
      state.selectedYear += 1;
    } else {
      state.selectedMonth += 1;
    }
    render();
  });

  $('btn-toggle-all-months').addEventListener('click', () => {
    state.showAllMonths = !state.showAllMonths;
    render();
  });

  // Search & filters
  $('search-trips-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderAllTrips();
  });

  document.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeFilter = btn.getAttribute('data-filter');
      renderAllTrips();
    });
  });

  // Form segmented buttons
  $('btn-tipo-viaje').addEventListener('click', () => setFormTipo('viaje'));
  $('btn-tipo-excursion').addEventListener('click', () => setFormTipo('excursion'));
  $('btn-estado-cobrado').addEventListener('click', () => setFormEstado('cobrado'));
  $('btn-estado-pendiente').addEventListener('click', () => setFormEstado('pendiente'));

  // Live calculation inputs & clear validation error on edit
  ['field-fecha', 'field-destino', 'field-ingreso', 'field-combustible', 'field-peajes', 'field-choferes-gasto', 'field-otros-gastos']
    .forEach((id) => {
      $(id).addEventListener('input', () => {
        $(id).classList.remove('is-invalid');
        updateLiveCalculation();
      });
    });

  $('btn-close-success')?.addEventListener('click', () => {
    $('save-success-banner').hidden = true;
  });

  async function handleSaveTrip() {
    clearFormErrors();

    const fecha = $('field-fecha').value.trim();
    const destino = $('field-destino').value.trim();
    const rawIngreso = $('field-ingreso').value.trim();
    const ingreso = parseMoneyStrict(rawIngreso);
    const combustible = parseMoneyStrict($('field-combustible').value);
    const peajes = parseMoneyStrict($('field-peajes').value);
    const choferes = parseMoneyStrict($('field-choferes-gasto').value);
    const otros = parseMoneyStrict($('field-otros-gastos').value);

    const missing = [];
    const invalidIds = [];

    if (!isValidRealDate(fecha)) {
      missing.push('Fecha válida del servicio (YYYY-MM-DD)');
      invalidIds.push('field-fecha');
    }
    if (!destino) {
      missing.push('Destino o recorrido');
      invalidIds.push('field-destino');
    }
    if (!rawIngreso || !Number.isFinite(ingreso) || ingreso <= 0) {
      missing.push('Ingreso del servicio (mayor a $ 0)');
      invalidIds.push('field-ingreso');
    }

    if (missing.length > 0) {
      showFormError(`Completá los campos obligatorios: ${missing.join(', ')}.`, invalidIds);
      $(invalidIds[0])?.focus();
      return;
    }

    const badExpenses = [];
    if (!Number.isFinite(combustible)) badExpenses.push(['Combustible', 'field-combustible']);
    if (!Number.isFinite(peajes)) badExpenses.push(['Peajes', 'field-peajes']);
    if (!Number.isFinite(choferes)) badExpenses.push(['Choferes', 'field-choferes-gasto']);
    if (!Number.isFinite(otros)) badExpenses.push(['Otros gastos', 'field-otros-gastos']);

    if (badExpenses.length > 0) {
      showFormError(
        `Revisá los montos ingresados (solo números positivos): ${badExpenses.map(([n]) => n).join(', ')}.`,
        badExpenses.map(([, id]) => id),
      );
      $(badExpenses[0][1])?.focus();
      return;
    }

    const tripPayload = {
      id: $('field-id').value || undefined,
      fecha,
      tipo: $('field-tipo').value,
      estadoCobro: $('field-estado').value,
      destino,
      cliente: $('field-cliente').value,
      chofer: $('field-chofer').value,
      patente: $('field-patente').value,
      interno: $('field-interno').value,
      ingreso,
      gastos: { combustible, peajes, choferes, otros },
      notas: $('field-notas').value,
    };

    const isEdit = Boolean(state.editingTripId);
    const fin = computeTripFinancials(tripPayload);

    try {
      state.trips = await TripStore.upsert(tripPayload);
    } catch {
      const normalized = normalizeTrip(tripPayload);
      const idx = state.trips.findIndex((t) => t.id === normalized.id);
      if (idx >= 0) state.trips[idx] = normalized;
      else state.trips.unshift(normalized);
    }

    const [yStr, mStr] = fecha.split('-');
    state.selectedYear = Number(yStr);
    state.selectedMonth = Number(mStr) - 1;
    state.showAllMonths = false;

    const confirmMsg = isEdit
      ? `Servicio actualizado: "${destino}" (Ganancia neta: ${formatARS(fin.gananciaNeta)}).`
      : `Servicio guardado correctamente: "${destino}" (Ganancia neta: ${formatARS(fin.gananciaNeta)}).`;

    showSuccessBanner(confirmMsg);
    showToast(isEdit ? 'Servicio actualizado correctamente' : 'Servicio guardado correctamente');
    switchView('resumen');
  }

  $('btn-submit-trip').addEventListener('click', () => { void handleSaveTrip(); });
  $('trip-form').addEventListener('submit', (e) => {
    e.preventDefault();
    void handleSaveTrip();
  });

  let pendingConfirmAction = null;

  function askConfirm(title, message, okLabel, onConfirm) {
    $('confirm-modal-title').textContent = title;
    $('confirm-modal-message').textContent = message;
    $('btn-confirm-ok').textContent = okLabel || 'Confirmar';
    pendingConfirmAction = onConfirm;
    $('confirm-modal').classList.add('is-open');
  }

  function closeConfirm() {
    pendingConfirmAction = null;
    $('confirm-modal').classList.remove('is-open');
  }

  $('btn-confirm-close').addEventListener('click', closeConfirm);
  $('btn-confirm-cancel').addEventListener('click', closeConfirm);
  $('confirm-modal').addEventListener('click', (e) => {
    if (e.target === $('confirm-modal')) closeConfirm();
  });
  $('btn-confirm-ok').addEventListener('click', () => {
    const fn = pendingConfirmAction;
    closeConfirm();
    if (fn) void fn();
  });

  // Delegated click for trip cards, quick collect/edit/delete buttons, and empty state CTA
  document.addEventListener('click', async (e) => {
    const emptyNew = e.target.closest('[data-empty-new]');
    if (emptyNew) {
      switchView('nuevo', { resetForm: true });
      return;
    }

    const quickCollect = e.target.closest('[data-quick-collect]');
    if (quickCollect) {
      e.stopPropagation();
      const id = quickCollect.getAttribute('data-quick-collect');
      const { trips } = await TripStore.togglePaymentStatus(id);
      state.trips = trips;
      render();
      showToast('Servicio marcado como cobrado');
      return;
    }

    const quickEdit = e.target.closest('[data-quick-edit]');
    if (quickEdit) {
      e.stopPropagation();
      const id = quickEdit.getAttribute('data-quick-edit');
      const trip = state.trips.find((t) => t.id === id);
      if (trip) openFormForEdit(trip);
      return;
    }

    const quickDelete = e.target.closest('[data-quick-delete]');
    if (quickDelete) {
      e.stopPropagation();
      const id = quickDelete.getAttribute('data-quick-delete');
      const trip = state.trips.find((t) => t.id === id);
      if (!trip) return;
      askConfirm(
        'Eliminar servicio',
        `¿Seguro que querés eliminar "${trip.destino}"? Esta acción no se puede deshacer.`,
        'Eliminar',
        async () => {
          state.trips = await TripStore.remove(trip.id);
          render();
          showToast('Servicio eliminado');
        },
      );
      return;
    }

    const card = e.target.closest('[data-trip-id]');
    if (card) {
      openTripDetail(card.getAttribute('data-trip-id'));
    }
  });

  // Detail modal actions
  $('btn-close-detail').addEventListener('click', closeTripDetail);
  $('trip-detail-modal').addEventListener('click', (e) => {
    if (e.target === $('trip-detail-modal')) closeTripDetail();
  });

  $('btn-detail-toggle-estado').addEventListener('click', async () => {
    if (!state.detailTripId) return;
    const { trips, updated } = await TripStore.togglePaymentStatus(state.detailTripId);
    state.trips = trips;
    render();
    if (updated) {
      openTripDetail(updated.id);
      showToast(updated.estadoCobro === 'cobrado' ? 'Marcado como cobrado' : 'Marcado como pendiente');
    }
  });

  $('btn-detail-edit').addEventListener('click', () => {
    const trip = state.trips.find((t) => t.id === state.detailTripId);
    if (!trip) return;
    closeTripDetail();
    openFormForEdit(trip);
  });

  $('btn-detail-delete').addEventListener('click', () => {
    const trip = state.trips.find((t) => t.id === state.detailTripId);
    if (!trip) return;
    askConfirm(
      'Eliminar servicio',
      `¿Seguro que querés eliminar "${trip.destino}"? Esta acción no se puede deshacer.`,
      'Eliminar',
      async () => {
        state.trips = await TripStore.remove(trip.id);
        closeTripDetail();
        render();
        showToast('Servicio eliminado');
      },
    );
  });

  // Backup & Demo controls
  $('btn-export-csv').addEventListener('click', () => {
    const csv = buildTripsCSV(state.trips);
    downloadFile(`micros-bm-viajes-${getTodayISO()}.csv`, csv, 'text/csv;charset=utf-8;');
    showToast('Planilla CSV descargada');
  });

  $('btn-export-json').addEventListener('click', () => {
    const payload = JSON.stringify({
      app: 'Micros B&M Viajes',
      exportedAt: new Date().toISOString(),
      currency: 'ARS',
      trips: state.trips,
    }, null, 2);
    downloadFile(`respaldo-bm-viajes-${getTodayISO()}.json`, payload, 'application/json');
    showToast('Copia de seguridad descargada');
  });

  $('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const restored = parseBackupJSON(text);
      state.trips = await TripStore.saveAll(restored, { keepDemoFlag: false });
      render();
      showSuccessBanner(`Respaldo restaurado correctamente: ${state.trips.length} servicios recuperados.`);
      showToast(`Se restauraron ${state.trips.length} servicios`);
      switchView('resumen');
    } catch (err) {
      showToast(err?.message || 'No se pudo leer el archivo JSON');
    } finally {
      e.target.value = '';
    }
  });

  $('btn-copy-json-text')?.addEventListener('click', async () => {
    const payload = JSON.stringify({
      app: 'Micros B&M Viajes',
      exportedAt: new Date().toISOString(),
      currency: 'ARS',
      trips: state.trips,
    }, null, 2);
    $('input-import-json-text').value = payload;
    try {
      await navigator.clipboard.writeText(payload);
      showToast('Respaldo JSON copiado al portapapeles');
    } catch {
      $('input-import-json-text').select();
      showToast('Respaldo JSON generado en el cuadro de texto para copiar');
    }
  });

  $('btn-import-json-text')?.addEventListener('click', async () => {
    const text = $('input-import-json-text').value.trim();
    if (!text) {
      showToast('Pegá el contenido JSON del respaldo antes de restaurar');
      return;
    }
    try {
      const restored = parseBackupJSON(text);
      state.trips = await TripStore.saveAll(restored, { keepDemoFlag: false });
      $('input-import-json-text').value = '';
      render();
      showSuccessBanner(`Respaldo restaurado correctamente: ${state.trips.length} servicios recuperados.`);
      showToast(`Se restauraron ${state.trips.length} servicios`);
      switchView('resumen');
    } catch (err) {
      showToast(err?.message || 'El texto JSON no es válido');
    }
  });

  $('btn-load-demo').addEventListener('click', () => {
    askConfirm(
      'Cargar viajes de ejemplo',
      'Esto reemplazará los servicios actuales por los 4 viajes de ejemplo. ¿Querés continuar?',
      'Cargar ejemplos',
      async () => {
        state.trips = await TripStore.loadDemo();
        const today = new Date();
        state.selectedYear = today.getFullYear();
        state.selectedMonth = today.getMonth();
        state.showAllMonths = false;
        render();
        showToast('Viajes de ejemplo cargados');
      },
    );
  });

  const handleClearAll = () => {
    askConfirm(
      'Empezar en cero',
      '¿Querés borrar todos los viajes guardados localmente para empezar en limpio?',
      'Borrar todo',
      async () => {
        state.trips = await TripStore.clearAll();
        render();
        showToast('Datos locales limpiados');
      },
    );
  };

  $('btn-clear-all-data').addEventListener('click', handleClearAll);
  $('btn-clear-demo-inline').addEventListener('click', handleClearAll);
  // PWA: registro de Service Worker y botón de instalación en Android
  let deferredInstallPrompt = null;
  const installBtn = $('btn-install-pwa');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn) installBtn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (installBtn) installBtn.hidden = true;
    showToast('Aplicación instalada en tu pantalla de inicio');
  });

  installBtn?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) {
      showToast('Usá el menú de Chrome (⋮) → "Instalar aplicación"');
      return;
    }
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    if (outcome === 'accepted') {
      installBtn.hidden = true;
      showToast('Instalando Micros B&M Viajes...');
    }
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Ignora si el visor embebido no soporta Service Workers
    });
  }
}

async function init() {
  openFormForNew();
  bindEvents();
  registerServiceWorker();
  state.trips = await TripStore.init();
  render();
}

void init();
