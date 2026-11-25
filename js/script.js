import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase,
  limitToLast,
  onValue,
  orderByChild,
  query,
  ref,
  startAt,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAyURtLyJXAxZB7HvryTvo67W75d8g9v6g',
  authDomain: 'monitoramentopt-3e2a8.firebaseapp.com',
  databaseURL: 'https://monitoramentopt-3e2a8-default-rtdb.firebaseio.com',
  projectId: 'monitoramentopt-3e2a8',
  storageBucket: 'monitoramentopt-3e2a8.firebasestorage.app',
  messagingSenderId: '532402517487',
  appId: '1:532402517487:web:854dc166f6f960999c721a',
};

const historyWindowMs = 24 * 60 * 60 * 1000;
const numberFormatter = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 2 });
let pts = [];
let readings = [];
let alertas = [];
let netLogs = [];
let networkStatus = null;
let databaseConnected = null;
let mapCentral;
let mapFull;
let markerLayers = [];
let charts = {};
let filtroLinha = 'all';
let dark = true;
const listenerErrors = new Map();
let auth;
let database;
let databaseUnsubscribers = [];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function asNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatNumber(value, digits = 2) {
  const number = asNumber(value);
  return number === null
    ? '—'
    : new Intl.NumberFormat('pt-PT', { maximumFractionDigits: digits }).format(number);
}

function timestampValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && value.trim() !== '') return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function formatDate(value) {
  const timestamp = timestampValue(value);
  return timestamp === null ? '—' : new Date(timestamp).toLocaleString('pt-PT');
}

function formatDateOrStoredTime(value) {
  const timestamp = timestampValue(value);
  return timestamp === null
    ? (value === null || value === undefined || value === '' ? '—' : String(value))
    : new Date(timestamp).toLocaleString('pt-PT');
}

function formatTime(value) {
  const timestamp = timestampValue(value);
  return timestamp === null ? '—' : new Date(timestamp).toLocaleTimeString('pt-PT');
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function entriesFromSnapshot(value) {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value)
    .filter(([, item]) => item && typeof item === 'object')
    .map(([key, item]) => ({ ...item, id: item.id || key }));
}

function latestFirst(a, b) {
  return (timestampValue(b.timestamp) || 0) - (timestampValue(a.timestamp) || 0);
}

function setConnectionError(path, error) {
  listenerErrors.set(path, error);
  console.error(`Firebase: falha ao ler "${path}".`, error);
  renderStatus();
}

function listenToPath(database, path, callback, options = {}) {
  const databaseRef = ref(database, path);
  const target = options.query ? options.query(databaseRef) : databaseRef;
  const unsubscribe = onValue(target, snapshot => {
    listenerErrors.delete(path);
    callback(snapshot.val());
    renderStatus();
  }, error => setConnectionError(path, error));
  databaseUnsubscribers.push(unsubscribe);
}

function initializeFirebase() {
  try {
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    database = getDatabase(app);

    onAuthStateChanged(auth, user => {
      if (user) {
        showAuthenticatedPanel(user);
        startDatabaseListeners();
      } else {
        stopDatabaseListeners();
        showLogin();
      }
    }, error => {
      console.error('Firebase Authentication: falha ao verificar a sessão.', error);
      showLogin('Não foi possível verificar a sessão. Atualize a página e tente novamente.');
    });
  } catch (error) {
    setConnectionError('inicialização', error);
    showLogin('Não foi possível iniciar o Firebase. Verifique a ligação e tente novamente.');
  }
}

function startDatabaseListeners() {
  if (!database || databaseUnsubscribers.length) return;
  const unsubscribeConnection = onValue(ref(database, '.info/connected'), snapshot => {
    databaseConnected = snapshot.val() === true;
    renderStatus();
  }, error => setConnectionError('.info/connected', error));
  databaseUnsubscribers.push(unsubscribeConnection);

  listenToPath(database, 'pts', value => {
    pts = entriesFromSnapshot(value).map(pt => ({ ...pt, id: pt.id }));
    renderAll();
  });

  listenToPath(database, 'leituras', value => {
    readings = entriesFromSnapshot(value)
      .filter(reading => {
        const timestamp = timestampValue(reading.timestamp);
        return timestamp !== null && timestamp >= Date.now() - historyWindowMs;
      })
      .sort((a, b) => (timestampValue(a.timestamp) || 0) - (timestampValue(b.timestamp) || 0));
    renderHistory();
  }, {
    query: databaseRef => query(
      databaseRef,
      orderByChild('timestamp'),
      startAt(Date.now() - historyWindowMs),
      limitToLast(1000),
    ),
  });

  listenToPath(database, 'alertas', value => {
    alertas = entriesFromSnapshot(value).sort(latestFirst);
    renderAlertas();
    atualizarKPIs();
    renderStatus();
  });

  listenToPath(database, 'network_status', value => {
    networkStatus = value && typeof value === 'object' ? value : null;
    renderNetworkStatus();
    renderStatus();
    renderHealth();
  });

  listenToPath(database, 'logs', value => {
    netLogs = entriesFromSnapshot(value).sort(latestFirst);
    renderNetLog();
  });
}

function stopDatabaseListeners() {
  databaseUnsubscribers.forEach(unsubscribe => unsubscribe());
  databaseUnsubscribers = [];
  pts = [];
  readings = [];
  alertas = [];
  netLogs = [];
  networkStatus = null;
  databaseConnected = null;
  listenerErrors.clear();
}

function showLogin(message = '') {
  const loginGate = document.getElementById('loginGate');
  const appShell = document.getElementById('appShell');
  const submitButton = document.getElementById('loginSubmit');
  if (loginGate) loginGate.hidden = false;
  if (appShell) appShell.hidden = true;
  setText('loginError', message);
  if (submitButton) {
    submitButton.disabled = false;
    submitButton.innerHTML = '<i class="ph ph-lock-key"></i><span>Entrar</span>';
  }
}

function showAuthenticatedPanel(user) {
  const loginGate = document.getElementById('loginGate');
  const appShell = document.getElementById('appShell');
  if (loginGate) loginGate.hidden = true;
  if (appShell) appShell.hidden = false;
  setText('signedInEmail', user.email || 'Sessão autenticada');
  renderAll();
  renderAlertas();
  renderNetLog();
  renderNetworkStatus();
  renderHistory();
  renderStatus();
}

function authenticationErrorMessage(error) {
  switch (error.code) {
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'E-mail ou palavra-passe incorretos.';
    case 'auth/invalid-email':
      return 'Introduza um endereço de e-mail válido.';
    case 'auth/too-many-requests':
      return 'Demasiadas tentativas. Aguarde um pouco e tente novamente.';
    case 'auth/network-request-failed':
      return 'Falha de ligação. Verifique a Internet e tente novamente.';
    case 'auth/operation-not-allowed':
      return 'O acesso por e-mail e palavra-passe ainda não está ativado no Firebase.';
    default:
      console.error('Firebase Authentication: não foi possível autenticar.', error);
      return 'Não foi possível iniciar sessão. Verifique as credenciais ou contacte o administrador.';
  }
}

async function handleLogin(event) {
  event.preventDefault();
  if (!auth) {
    setText('loginError', 'Firebase Authentication não está disponível. Atualize a página ou contacte o administrador.');
    return;
  }
  const form = event.currentTarget;
  const submitButton = document.getElementById('loginSubmit');
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  submitButton.disabled = true;
  submitButton.innerHTML = '<i class="ph ph-spinner"></i><span>A autenticar…</span>';
  setText('loginError', '');
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    setText('loginError', authenticationErrorMessage(error));
    submitButton.disabled = false;
    submitButton.innerHTML = '<i class="ph ph-lock-key"></i><span>Entrar</span>';
    return;
  }
  form.elements.password.value = '';
  submitButton.disabled = false;
  submitButton.innerHTML = '<i class="ph ph-lock-key"></i><span>Entrar</span>';
}

async function handleLogout() {
  try {
    await signOut(auth);
  } catch (error) {
    console.error('Firebase Authentication: não foi possível terminar sessão.', error);
    setText('connectionMessage', 'Não foi possível terminar sessão. Tente novamente.');
  }
}

function renderStatus() {
  const error = listenerErrors.values().next().value;
  const networkLabel = error
    ? 'Erro Firebase'
    : databaseConnected === true
      ? (networkStatus ? 'Rede monitorada' : 'Sem telemetria')
      : databaseConnected === false
        ? 'Firebase offline'
        : 'A ligar…';
  const connectionLabel = databaseConnected === true
    ? 'Ligado'
    : databaseConnected === false
      ? 'Offline'
      : 'A ligar…';
  const alertCount = alertas.length;
  const criticalAlerts = alertas.some(alert => alert.critico === true);

  setText('statusNetwork', networkLabel);
  setText('statusSync', connectionLabel);
  setText('statusDatabase', connectionLabel);
  setText('statusAlertas', `${alertas.length} alertas`);
  setText('dbConnectionBadge', error ? 'FALHA NA LIGAÇÃO' : 'FIREBASE · DADOS REAIS');
  setText('connectionMessage', error
    ? `Erro ao carregar ${listenerErrors.keys().next().value}: ${error.message}`
    : databaseConnected === false
      ? 'Sem ligação ao Firebase. A aguardar reconexão.'
      : databaseConnected === true && pts.length === 0
        ? 'Ligado ao Firebase. Ainda não há postos registados em /pts.'
        : databaseConnected === true
          ? 'Ligação Firebase ativa; a apresentar dados recebidos.'
          : 'A estabelecer ligação ao Firebase…');

  const badge = document.getElementById('dbConnectionBadge');
  if (badge) badge.classList.toggle('connection-error', Boolean(error));
  setStatusDot('networkDot', error || databaseConnected === false
    ? 'rust'
    : databaseConnected === true && networkStatus
      ? ''
      : 'unknown');
  setStatusDot('syncDot', error || databaseConnected === false
    ? 'rust'
    : databaseConnected === true
      ? ''
      : 'unknown');
  setStatusDot('alertDot', criticalAlerts ? 'rust' : alertCount ? 'brass' : '');
}

function setStatusDot(id, state) {
  const dot = document.getElementById(id);
  if (dot) dot.className = `dot${state ? ` ${state}` : ''}`;
}

function renderSummary() {
  const lines = new Set(pts.map(pt => pt.linha).filter(Boolean));
  const latestReading = pts
    .map(pt => timestampValue(pt.lastSeen) ?? timestampValue(pt.timestamp))
    .filter(value => value !== null)
    .sort((a, b) => b - a)[0];

  setText('summaryPts', String(pts.length));
  setText('summaryLines', String(lines.size));
  setText('summaryAlerts', String(alertas.length));
  setText('summaryLastUpdate', latestReading === undefined ? '—' : formatTime(latestReading));
  setText('lastReading', latestReading === undefined
    ? 'Última leitura: —'
    : `Última leitura: ${formatTime(latestReading)}`);
  setText('lastReading', latestReading === undefined
    ? 'Última leitura: —'
    : `Última leitura: ${formatTime(latestReading)}`);
}

function lineValues() {
  return [...new Set(pts.map(pt => pt.linha).filter(Boolean))].sort();
}

function renderLineFilters() {
  ['lineFilter', 'lineFilterFull'].forEach(id => {
    const container = document.getElementById(id);
    if (!container) return;
    const lines = lineValues();
    if (filtroLinha !== 'all' && !lines.includes(filtroLinha)) filtroLinha = 'all';
    const choices = [{ value: 'all', label: 'Todas' }, ...lines.map(line => ({ value: line, label: line }))];
    container.innerHTML = choices.map(choice => `
      <button class="line-chip${filtroLinha === choice.value ? ' active' : ''}"
        data-line="${escapeHtml(choice.value)}">${escapeHtml(choice.label)}</button>
    `).join('');
    container.querySelectorAll('.line-chip').forEach(button => {
      button.addEventListener('click', () => {
        filtroLinha = button.dataset.line || 'all';
        renderLineFilters();
        renderPTs();
      });
    });
  });
}

function metricValue(value, unit = '') {
  return value === null || value === undefined || value === ''
    ? '—'
    : `${escapeHtml(formatNumber(value))}${unit}`;
}

function renderPTs() {
  ['ptList', 'ptListFull'].forEach(id => {
    const box = document.getElementById(id);
    if (!box) return;
    box.replaceChildren();
    const visiblePts = pts.filter(pt => filtroLinha === 'all' || pt.linha === filtroLinha);
    if (visiblePts.length === 0) {
      box.innerHTML = `<div class="empty-state">${pts.length ? 'Não há PTs nesta linha.' : 'Sem dados de PT em /pts.'}</div>`;
      return;
    }

    visiblePts.forEach(pt => {
      const offline = pt.offline === true;
      const alert = pt.alerta === true;
      const rssi = asNumber(pt.rssi);
      const strength = rssi === null ? 0 : (rssi > -70 ? 4 : rssi > -80 ? 3 : rssi > -90 ? 2 : 1);
      const signalClass = strength >= 3 ? 'on' : strength === 2 ? 'warn' : 'bad';
      const signalBars = Array.from({ length: 4 }, (_, index) =>
        `<i class="${index < strength ? signalClass : ''}"></i>`).join('');
      const card = document.createElement('div');
      card.className = `pt-card${alert ? ' alert' : ''}${offline ? ' offline' : ''}`;
      card.dataset.linha = pt.linha || '';
      card.dataset.id = pt.id;
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `Detalhes de ${pt.nome || pt.id}`);
      card.addEventListener('click', () => abrirModal(pt.id));
      card.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') abrirModal(pt.id);
      });

      const statusBadge = offline
        ? '<span class="pt-badge offline-badge"><i class="ph ph-wifi-slash"></i>SEM SINAL</span>'
        : alert
          ? '<span class="pt-badge"><i class="ph ph-warning"></i>ALERTA</span>'
          : '';
      const temperature = asNumber(pt.temperatura);
      const temperatureClass = temperature > 45 ? 'hot' : temperature > 42 ? 'warn' : '';
      const load = asNumber(pt.carga);
      const fillWidth = load === null || offline ? 0 : Math.max(0, Math.min(100, load));

      card.innerHTML = `
        <div class="pt-head">
          <div class="pt-name-wrap">
            <span class="pt-name">${escapeHtml(pt.nome || pt.id)}</span>
            <span class="pt-id">${escapeHtml(pt.id)}</span>
            <span class="pt-line">${escapeHtml(pt.linha || '—')}</span>
          </div>
          ${statusBadge}
        </div>
        <div class="pt-metrics">
          <div class="pt-metric"><span class="v">${offline ? '—' : metricValue(pt.tensao)}</span><span class="l">Volts</span></div>
          <div class="pt-metric"><span class="v">${offline ? '—' : metricValue(pt.corrente)}</span><span class="l">Amperes</span></div>
          <div class="pt-metric"><span class="v">${offline ? '—' : metricValue(pt.potencia)}</span><span class="l">kW</span></div>
          <div class="pt-metric"><span class="v ${offline ? '' : temperatureClass}">${offline ? '—' : metricValue(pt.temperatura)}</span><span class="l">°C</span></div>
        </div>
        <div class="pt-bar-row">
          <div class="pt-bar"><div class="pt-bar-fill" style="width:${fillWidth}%"></div></div>
          <span class="pt-pct">${offline ? '—' : metricValue(pt.carga, '%')}</span>
          <div class="signal" aria-label="${rssi === null ? 'Sinal sem dados' : `RSSI ${rssi} dBm`}">${signalBars}</div>
        </div>
        <div class="pt-last-seen">Última leitura: ${escapeHtml(formatDateOrStoredTime(pt.lastSeen ?? pt.timestamp ?? pt.ultima_leitura))}</div>
      `;
      box.appendChild(card);
    });
  });
  const latest = pts.map(pt => timestampValue(pt.lastSeen) ?? timestampValue(pt.timestamp))
    .filter(value => value !== null).sort((a, b) => b - a)[0];
  setText('lastUpdateTag', latest === undefined ? 'SEM LEITURAS' : formatTime(latest));
  updateMapMarkers();
}

function renderAlertas() {
  const box = document.getElementById('alertFeed');
  if (!box) return;
  box.replaceChildren();
  if (alertas.length === 0) {
    box.innerHTML = '<div class="empty-state">Sem alertas registados em /alertas.</div>';
    return;
  }
  alertas.slice(0, 8).forEach(alert => {
    const item = document.createElement('div');
    item.className = `feed-item${alert.critico ? ' crit' : ''}`;
    item.innerHTML = `
      <span class="time">${escapeHtml(formatTime(alert.timestamp))}</span>
      <span class="ficon"><i class="ph ${alert.critico ? 'ph-warning' : 'ph-info'}"></i></span>
      <span class="fmsg">${escapeHtml(alert.mensagem || 'Alerta sem mensagem')} · ${escapeHtml(alert.pt_id || 'PT não indicado')}</span>
    `;
    box.appendChild(item);
  });
}

function logMessage(log) {
  return log.mensagem || log.message || log.evento || log.descricao || log.event || JSON.stringify(log);
}

function renderNetLog() {
  const box = document.getElementById('netLog');
  if (!box) return;
  box.replaceChildren();
  if (netLogs.length === 0) {
    box.innerHTML = '<div class="empty-state">Sem eventos registados em /logs.</div>';
    return;
  }
  netLogs.slice(0, 20).forEach(log => {
    const item = document.createElement('div');
    item.className = 'feed-item';
    item.innerHTML = `
      <span class="time">${escapeHtml(formatTime(log.timestamp))}</span>
      <span class="ficon"><i class="ph ph-network"></i></span>
      <span class="fmsg">${escapeHtml(logMessage(log))}</span>
    `;
    box.appendChild(item);
  });
}

function renderNetworkStatus() {
  const status = networkStatus || {};
  setText('networkRepeaterSeen', formatDate(status.repetidor_last_seen));
  setText('networkSnr', metricValue(status.snr_medio, ' dB'));
  setText('networkRssi', metricValue(status.rssi_medio, ' dBm'));
  setText('networkLatency', metricValue(status.latencia_ms, ' ms'));
  setText('networkState', networkStatus ? 'Dados recebidos' : 'Sem dados em /network_status');
}

function renderHealth() {
  const container = document.getElementById('healthGroups');
  if (!container) return;
  container.replaceChildren();

  let online = 0;
  let warn = 0;
  let offline = 0;
  let unknown = 0;
  pts.forEach(pt => {
    if (pt.offline === true) offline++;
    else if (pt.alerta === true) warn++;
    else if (pt.offline === false) online++;
    else unknown++;
  });

  setText('healthScoreNum', String(online));
  setText('healthScoreTotal', String(pts.length));
  setText('hbOk', String(online));
  setText('hbWarn', String(warn + unknown));
  setText('hbCrit', String(alertas.filter(alert => alert.critico === true).length));
  setText('hbOff', String(offline));
  setText('healthPct', pts.length && unknown === 0 ? `${Math.round(online / pts.length * 100)}%` : '—');
  setText('healthTimestamp', networkStatus ? formatTime(networkStatus.repetidor_last_seen) : 'SEM TELEMETRIA');

  if (pts.length === 0) {
    container.innerHTML = '<div class="empty-state">Estado indisponível: ainda não há PTs em /pts.</div>';
    return;
  }
  const group = document.createElement('div');
  group.className = 'health-group';
  group.innerHTML = `
    <div class="health-group-header"><i class="ph ph-broadcast"></i><span>Postos de Transformação</span><span class="count">${online} / ${pts.length}</span></div>
    <div class="health-grid"></div>
  `;
  const grid = group.querySelector('.health-grid');
  pts.forEach(pt => {
    const status = pt.offline === true ? 'offline' : pt.alerta === true ? 'warn' : pt.offline === false ? 'ok' : 'unknown';
    const card = document.createElement('div');
    card.className = `health-comp ${status}`;
    card.innerHTML = `
      <div class="health-comp-head">
        <div class="health-comp-left">
          <div class="health-comp-icon steel"><i class="ph ph-broadcast"></i></div>
          <div class="health-comp-name-wrap">
            <div class="health-comp-name">${escapeHtml(pt.nome || pt.id)}</div>
            <div class="health-comp-sub">${escapeHtml(pt.id)} · ${escapeHtml(pt.linha || 'linha não indicada')}</div>
          </div>
        </div>
        <span class="health-led ${status}"></span>
      </div>
      <div class="health-comp-metrics">
        <div class="health-comp-metric"><span class="hcm-label">Estado</span><span class="hcm-val">${status === 'ok' ? 'Online' : status === 'offline' ? 'Offline' : status === 'warn' ? 'Alerta' : 'Desconhecido'}</span></div>
        <div class="health-comp-metric"><span class="hcm-label">Última leitura</span><span class="hcm-val">${escapeHtml(formatDateOrStoredTime(pt.lastSeen ?? pt.timestamp ?? pt.ultima_leitura))}</span></div>
      </div>
    `;
    grid.appendChild(card);
  });
  container.appendChild(group);
}

function renderAll() {
  renderSummary();
  renderLineFilters();
  renderPTs();
  atualizarKPIs();
  renderHealth();
}

function atualizarKPIs() {
  const online = pts.filter(pt => pt.offline === false).length;
  const knownLoad = pts.filter(pt => pt.offline !== true && asNumber(pt.carga) !== null);
  const knownTemp = pts.filter(pt => pt.offline !== true && asNumber(pt.temperatura) !== null);
  const avgLoad = knownLoad.length
    ? knownLoad.reduce((sum, pt) => sum + asNumber(pt.carga), 0) / knownLoad.length
    : null;
  const avgTemp = knownTemp.length
    ? knownTemp.reduce((sum, pt) => sum + asNumber(pt.temperatura), 0) / knownTemp.length
    : null;

  setText('kpiOnline', pts.length && pts.every(pt => pt.offline !== undefined) ? String(online) : '—');
  setText('kpiOnlineTotal', String(pts.length));
  setText('kpiCarga', formatNumber(avgLoad, 1));
  setText('kpiAlertas', String(alertas.length));
  setText('kpiTemp', formatNumber(avgTemp, 1));
  setText('kpiOnlineTrend', pts.length ? `${pts.filter(pt => pt.offline === true).length} offline` : 'Sem PTs');
  setText('kpiCargaNote', knownLoad.length ? `Calculada de ${knownLoad.length} PTs` : 'Sem leituras');
  setText('kpiAlertsNote', `${alertas.filter(alert => alert.critico === true).length} críticos`);
  setText('kpiTempNote', knownTemp.length ? `Calculada de ${knownTemp.length} PTs` : 'Sem leituras');
  const navBadge = document.getElementById('navBadge');
  if (navBadge) {
    navBadge.textContent = String(alertas.length);
    navBadge.style.display = alertas.length ? 'inline-block' : 'none';
  }
}

function initMap(id) {
  const map = L.map(id, { zoomControl: true, attributionControl: true }).setView([0, 0], 2);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CartoDB',
    subdomains: 'abcd',
    maxZoom: 19,
  }).addTo(map);
  return map;
}

function updateMapMarkers() {
  if (!mapCentral || !mapFull) return;
  markerLayers.forEach(layer => {
    mapCentral.removeLayer(layer.central);
    mapFull.removeLayer(layer.full);
  });
  markerLayers = [];

  const positionedPts = pts.filter(pt =>
    asNumber(pt.lat) !== null && asNumber(pt.lng) !== null);
  positionedPts.forEach(pt => {
    const marker = L.marker([Number(pt.lat), Number(pt.lng)]);
    const label = document.createElement('span');
    label.textContent = `${pt.nome || pt.id} · ${pt.id}`;
    marker.bindPopup(label);
    const centralMarker = marker.addTo(mapCentral);
    const fullMarker = L.marker([Number(pt.lat), Number(pt.lng)]).bindPopup(label.cloneNode(true)).addTo(mapFull);
    markerLayers.push({ central: centralMarker, full: fullMarker });
  });
  if (positionedPts.length) {
    const bounds = L.latLngBounds(positionedPts.map(pt => [Number(pt.lat), Number(pt.lng)]));
    mapCentral.fitBounds(bounds, { padding: [24, 24], maxZoom: 14 });
    mapFull.fitBounds(bounds, { padding: [24, 24], maxZoom: 14 });
  }
}

function initCharts() {
  if (!window.Chart) {
    console.error('Chart.js não está disponível; os gráficos não podem ser apresentados.');
    return;
  }
  const colors = ['#d0824a', '#d05a48', '#5aa88a', '#6a90b8', '#c9a860'];
  const chartIds = {
    carga: 'chartCarga',
    temperatura: 'chartTemp',
    fp: 'chartFP',
    snr: 'chartSNR',
    mini: 'miniChart',
  };
  Object.entries(chartIds).forEach(([key, id]) => {
    const canvas = document.getElementById(id);
    if (!canvas) return;
    charts[key] = new Chart(canvas, {
      type: 'line',
      data: { labels: [], datasets: [] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: { labels: { color: '#b4c0cc', usePointStyle: true, boxWidth: 8 } },
          tooltip: { mode: 'index', intersect: false },
        },
        scales: {
          x: { ticks: { color: '#6e7a89', maxTicksLimit: 8 }, grid: { color: 'rgba(255,255,255,0.06)' } },
          y: { ticks: { color: '#6e7a89' }, grid: { color: 'rgba(255,255,255,0.06)' } },
        },
      },
    });
  });
  charts.colors = colors;
}

function renderHistory() {
  const history = readings.filter(reading => {
    const timestamp = timestampValue(reading.timestamp);
    return timestamp !== null && timestamp >= Date.now() - historyWindowMs;
  });
  const chartHistory = history.filter(reading => timestampValue(reading.timestamp) >= Date.now() - 12 * 60 * 60 * 1000);
  const labels = chartHistory.map(reading => formatTime(reading.timestamp));
  const ptIds = [...new Set(chartHistory.map(reading => reading.pt_id).filter(Boolean))].sort();
  const series = [
    ['carga', 'potencia'],
    ['temperatura', 'temperatura'],
    ['fp', 'fp'],
    ['snr', 'snr'],
    ['mini', 'potencia'],
  ];

  series.forEach(([chartKey, field]) => {
    const chart = charts[chartKey];
    if (!chart) return;
    const records = chartKey === 'mini'
      ? chartHistory.filter(reading => timestampValue(reading.timestamp) >= Date.now() - 6 * 60 * 60 * 1000)
      : chartHistory;
    const ids = chartKey === 'mini' ? ['Potência (kW)'] : ptIds;
    const timestamps = records.map(reading => formatTime(reading.timestamp));
    chart.data.labels = timestamps;
    chart.data.datasets = ids.map((ptId, index) => {
      const readingsForPt = chartKey === 'mini'
        ? records
        : records.filter(reading => reading.pt_id === ptId);
      return {
        label: chartKey === 'mini'
          ? ptId
          : (pts.find(pt => pt.id === ptId)?.nome || ptId),
        data: chartKey === 'mini'
          ? readingsForPt.map(reading => asNumber(reading[field]))
          : records.map(reading => reading.pt_id === ptId ? asNumber(reading[field]) : null),
        borderColor: charts.colors[index % charts.colors.length],
        backgroundColor: `${charts.colors[index % charts.colors.length]}22`,
        fill: chartKey === 'mini',
        tension: 0.3,
        spanGaps: false,
        pointRadius: 1,
      };
    }).filter(dataset => dataset.data.some(value => value !== null));
    chart.update('none');
  });

  setText('historyStatus', history.length
    ? `${history.length} amostras recebidas nas últimas 24h`
    : 'Sem amostras em /leituras nas últimas 24h');
  setText('miniHistoryStatus', history.length
    ? 'Dados reais · /leituras'
    : 'Sem amostras em /leituras');
  renderTable(history);
}

function renderTable(history) {
  const head = document.getElementById('histHead');
  const body = document.getElementById('histBody');
  if (!head || !body) return;
  head.innerHTML = '<tr><th>Data/hora</th><th>PT</th><th class="num-col">Tensão · V</th><th class="num-col">Corrente · A</th><th class="num-col">Potência · kW</th><th class="num-col">Temperatura · °C</th></tr>';
  body.replaceChildren();
  if (history.length === 0) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">Sem leituras históricas.</td></tr>';
    return;
  }
  history.slice(-8).reverse().forEach(reading => {
    const row = document.createElement('tr');
    const cells = [
      formatDate(reading.timestamp),
      reading.pt_id || '—',
      formatNumber(reading.tensao),
      formatNumber(reading.corrente),
      formatNumber(reading.potencia),
      formatNumber(reading.temperatura),
    ];
    row.innerHTML = cells.map((value, index) =>
      `<td${index > 1 ? ' class="num-col"' : ''}>${escapeHtml(value)}</td>`).join('');
    body.appendChild(row);
  });
}

function abrirModal(id) {
  const pt = pts.find(item => item.id === id);
  if (!pt) return;
  setText('mTitle', pt.nome || pt.id);
  setText('mId', `${pt.id} · ${pt.linha || 'linha não indicada'} · POSTO DE TRANSFORMAÇÃO`);
  const measurements = [
    ['Tensão', pt.tensao, 'V'],
    ['Corrente', pt.corrente, 'A'],
    ['Potência', pt.potencia, 'kW'],
    ['Temperatura', pt.temperatura, '°C'],
    ['Carga', pt.carga, '%'],
    ['Fator Potência', pt.fp, ''],
    ['RSSI', pt.rssi, ' dBm'],
    ['SNR', pt.snr, ' dB'],
    ['Bateria', pt.bateria, '%'],
  ];
  const status = pt.offline === true ? 'Offline' : pt.offline === false ? 'Online' : 'Desconhecido';
  const cells = measurements.map(([label, value, unit]) => `
    <div class="modal-cell"><div class="lbl">${escapeHtml(label)}</div>
      <div class="val">${pt.offline === true ? '—' : metricValue(value, unit)}</div></div>
  `).join('');
  document.getElementById('mGrid').innerHTML = `${cells}
    <div class="modal-cell"><div class="lbl">Estado</div><div class="val">${status}</div></div>
    <div class="modal-cell"><div class="lbl">Última leitura</div><div class="val">${escapeHtml(formatDateOrStoredTime(pt.lastSeen ?? pt.timestamp ?? pt.ultima_leitura))}</div></div>`;
  document.getElementById('ptModal').classList.add('open');
}

function fecharModal() {
  document.getElementById('ptModal').classList.remove('open');
}

function initNav() {
  document.querySelectorAll('.nav-item[data-tab]').forEach(button => {
    button.addEventListener('click', event => {
      event.preventDefault();
      const targetId = button.dataset.tab;
      const targetPanel = document.getElementById(targetId);
      if (!targetPanel) return;
      document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(panel => panel.classList.remove('active'));
      button.classList.add('active');
      targetPanel.classList.add('active');
      window.setTimeout(() => {
        if (targetId === 'p1' && mapCentral) mapCentral.invalidateSize();
        if (targetId === 'p2' && mapFull) mapFull.invalidateSize();
      }, 120);
      if (window.innerWidth <= 768) fecharSidebar();
    });
  });
}

function toggleSidebar() {
  document.getElementById('sidebar').classList.toggle('open');
  document.getElementById('sidebarOverlay').classList.toggle('open');
}

function fecharSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
}

function toggleTheme() {
  dark = !dark;
  document.documentElement.setAttribute('data-theme', dark ? '' : 'light');
  const icon = document.getElementById('themeIcon');
  if (icon) icon.className = dark ? 'ph ph-moon' : 'ph ph-sun';
  renderHealth();
}

function exportarCSV() {
  const columns = ['id', 'nome', 'linha', 'offline', 'alerta', 'ultima_leitura', 'lastSeen', 'tensao', 'corrente', 'potencia', 'temperatura', 'carga', 'fp', 'rssi', 'snr', 'bateria', 'lat', 'lng'];
  const csvEscape = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = [columns.join(',')];
  pts.forEach(pt => rows.push(columns.map(column => csvEscape(pt[column])).join(',')));
  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `monitoramento-pts-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') fecharModal();
});

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('loginForm').addEventListener('submit', handleLogin);
  document.getElementById('logoutButton').addEventListener('click', handleLogout);
  initNav();
  try {
    initCharts();
  } catch (error) {
    console.error('Não foi possível iniciar os gráficos.', error);
  }
  try {
    if (!window.L) throw new Error('Leaflet não está disponível.');
    mapCentral = initMap('mapCentral');
    mapFull = initMap('mapFull');
  } catch (error) {
    console.error('Não foi possível iniciar os mapas.', error);
  }
  renderAll();
  renderAlertas();
  renderNetLog();
  renderNetworkStatus();
  renderHistory();
  renderStatus();
  showLogin();
  initializeFirebase();
});

window.toggleTheme = toggleTheme;
window.exportarCSV = exportarCSV;
window.abrirModal = abrirModal;
window.fecharModal = fecharModal;
window.toggleSidebar = toggleSidebar;
window.fecharSidebar = fecharSidebar;
