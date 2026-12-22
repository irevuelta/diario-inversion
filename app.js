(() => {
  'use strict';

  const STORAGE_KEY = 'mi_diario_inversion_v1';
  const SYNC_KEY = 'mi_diario_inversion_sync_v1';
  const VIEW_MODE_KEY = 'mi_diario_inversion_view_v1';
  const GIST_FILENAME = 'diario-inversion-data.json';

  // --- Empty initial state (personal data lives only in localStorage / private GitHub Gist) ---
  const DEFAULT_DATA = {
    version: 2,
    updatedAt: null,
    settings: {
      indexedEur: 0,
      cashEur: 0,
      fxUsdToEur: 0.92,
      maxWeightPct: 15,
    },
    positions: [],
    watchlist: [],
    journal: []
  };

  // --- UI State ---
  let state = loadState();
  let syncCfg = loadSyncCfg();
  let viewMode = loadViewMode();
  let currentView = 'cartera';
  let portfolioFilter = 'all';
  let watchFilter = 'all';
  let journalFilter = 'all';
  let calendarFilter = 'cartera';
  let portfolioSearch = '';
  let watchSearch = '';
  let portfolioSort = { key: 'weight', dir: 'desc' };
  let watchSort = { key: 'default', dir: 'asc' };
  const expandedPosIds = new Set();
  const expandedWatchIds = new Set();
  let syncTimer = null;

  // --- Utilities ---
  function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function uid(prefix) { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; }
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function sym(curr) { return curr === 'EUR' ? '€' : curr === 'GBP' ? '£' : '$'; }
  function fmtNum(n, dec = 2) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
    return Number(n).toLocaleString('es-ES', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function fmtMoney(n, curr = 'EUR', dec = 2) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
    return `${fmtNum(n, dec)} ${sym(curr)}`;
  }
  function fmtPct(n, dec = 1, showPlus = true) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
    const sign = showPlus && n > 0 ? '+' : '';
    return `${sign}${fmtNum(n, dec)}%`;
  }
  function toEur(amount, curr) {
    if (curr === 'EUR') return amount;
    if (curr === 'GBP') return amount * 1.18;
    return amount * (state.settings.fxUsdToEur || 0.916);
  }
  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  function fmtDateES(iso) {
    if (!iso) return '';
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    const months = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
    return `${parseInt(parts[2], 10)} ${months[parseInt(parts[1], 10) - 1] || parts[1]} ${parts[0]}`;
  }
  function parseSpanishDateSort(str) {
    if (!str) return 0;
    const months = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, sept: 9, oct: 10, nov: 11, dic: 12 };
    const m = String(str).toLowerCase().match(/(\d{1,2})?[-\s/]*(ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic)[-\s/]*(\d{2,4})/);
    if (!m) return 0;
    const day = parseInt(m[1] || '15', 10);
    const mon = months[m[2]] || 1;
    let yr = parseInt(m[3], 10);
    if (yr < 100) yr += 2000;
    return yr * 10000 + mon * 100 + day;
  }

  // Parse Spanish or ISO review dates for the Calendar view & ICS export
  const MONTHS_ES_FULL = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const MONTHS_ES_SHORT = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];

  function parseReviewDate(str) {
    if (!str) return null;
    const raw = String(str).trim();
    // 1) ISO YYYY-MM-DD
    const isoM = raw.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (isoM) {
      const year = parseInt(isoM[1], 10);
      const month = parseInt(isoM[2], 10);
      const day = parseInt(isoM[3], 10);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return { year, month, day, approximate: false, date: new Date(year, month - 1, day) };
      }
    }
    // 2) Spanish: "27-ene-2027", "17 feb 2027", "feb-2027", "mar-27"
    const monthsMap = { ene: 1, enero: 1, feb: 2, febrero: 2, mar: 3, marzo: 3, abr: 4, abril: 4, may: 5, mayo: 5, jun: 6, junio: 6, jul: 7, julio: 7, ago: 8, agosto: 8, sep: 9, sept: 9, septiembre: 9, oct: 10, octubre: 10, nov: 11, noviembre: 11, dic: 12, diciembre: 12 };
    const re = /(?:(\d{1,2})[-\s/]+)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|sept|ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)(?:\.?)[-\s/]+(\d{2,4})/i;
    const m = raw.match(re);
    if (!m) return null;
    const hasDay = Boolean(m[1]);
    const mon = monthsMap[m[2].toLowerCase()];
    if (!mon) return null;
    let yr = parseInt(m[3], 10);
    if (yr < 100) yr += 2000;
    const day = hasDay ? parseInt(m[1], 10) : 15;
    if (day < 1 || day > 31) return null;
    return { year: yr, month: mon, day, approximate: !hasDay, date: new Date(yr, mon - 1, day) };
  }

  function classifyReviewTiming(parsed) {
    if (!parsed) return { urgency: 'none', diffDays: 99999, label: 'Sin fecha' };
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const MS_DAY = 86400000;

    if (parsed.approximate) {
      const endOfMonth = new Date(parsed.year, parsed.month, 0);
      const startOfMonth = new Date(parsed.year, parsed.month - 1, 1);
      if (endOfMonth < today) {
        const monthsLate = (today.getFullYear() - parsed.year) * 12 + (today.getMonth() + 1 - parsed.month);
        return { urgency: 'overdue', diffDays: Math.round((endOfMonth - today) / MS_DAY), label: monthsLate <= 1 ? 'Mes pasado' : `Hace ${monthsLate} meses` };
      }
      if (startOfMonth <= today && today <= endOfMonth) {
        return { urgency: 'soon', diffDays: 0, label: 'Este mes' };
      }
      const diffStart = Math.round((startOfMonth - today) / MS_DAY);
      return {
        urgency: diffStart <= 7 ? 'soon' : (diffStart <= 30 ? 'upcoming' : 'later'),
        diffDays: Math.round((parsed.date - today) / MS_DAY),
        label: diffStart <= 30 ? `En ~${diffStart} d` : `${MONTHS_ES_SHORT[parsed.month - 1].toLowerCase()} ${parsed.year}`
      };
    }

    const diffDays = Math.round((parsed.date - today) / MS_DAY);
    if (diffDays < 0) {
      const absD = Math.abs(diffDays);
      return { urgency: 'overdue', diffDays, label: absD === 1 ? 'Vencida ayer' : `Vencida hace ${absD} d` };
    }
    if (diffDays === 0) return { urgency: 'soon', diffDays: 0, label: '¡Hoy!' };
    if (diffDays === 1) return { urgency: 'soon', diffDays: 1, label: '¡Mañana!' };
    if (diffDays <= 7) return { urgency: 'soon', diffDays, label: `En ${diffDays} días` };
    if (diffDays <= 30) return { urgency: 'upcoming', diffDays, label: `En ${diffDays} días` };
    return { urgency: 'later', diffDays, label: `En ${diffDays} días` };
  }

  function buildCalendarEvents(scope = 'all') {
    const dated = [];
    const undated = [];

    if (scope === 'cartera' || scope === 'all') {
      state.positions.forEach(p => {
        const parsed = parseReviewDate(p.nextReview);
        const timing = classifyReviewTiming(parsed);
        const warnCount = (p.checks || []).filter(c => c.status === 'warn').length;
        const badCount = (p.checks || []).filter(c => c.status === 'bad').length;
        const ev = evaluatePosition(p);
        const item = {
          uid: `pos-${p.id}`,
          source: 'cartera',
          id: p.id,
          ticker: p.ticker,
          name: p.name,
          sector: p.sector,
          currency: p.currency,
          currentPrice: p.currentPrice,
          scenarios: p.scenarios || {},
          nextReview: p.nextReview || '',
          sellNote: p.sellNote || '',
          checks: p.checks || [],
          warnCount,
          badCount,
          evalObj: ev,
          parsed,
          timing,
          sortKey: parsed ? (parsed.year * 10000 + parsed.month * 100 + (parsed.approximate ? 28 : parsed.day)) : 99999999,
        };
        if (parsed) dated.push(item);
        else undated.push(item);
      });
    }

    if (scope === 'watchlist' || scope === 'all') {
      state.watchlist.forEach(w => {
        const parsed = parseReviewDate(w.nextReview);
        const timing = classifyReviewTiming(parsed);
        const ev = evaluateWatch(w);
        const item = {
          uid: `wl-${w.id}`,
          source: 'watchlist',
          id: w.id,
          ticker: w.ticker,
          name: w.name,
          sector: w.sector,
          currency: w.currency,
          currentPrice: w.currentPrice,
          scenarios: w.scenarios || {},
          nextReview: w.nextReview || '',
          sellNote: w.note || (w.sellThesis && w.sellThesis[0]) || '',
          checks: [],
          warnCount: 0,
          badCount: 0,
          evalObj: ev,
          parsed,
          timing,
          sortKey: parsed ? (parsed.year * 10000 + parsed.month * 100 + (parsed.approximate ? 28 : parsed.day)) : 99999999,
        };
        if (parsed) dated.push(item);
        else undated.push(item);
      });
    }

    dated.sort((a, b) => a.sortKey - b.sortKey || (a.source === 'cartera' ? -1 : 1) || a.ticker.localeCompare(b.ticker));
    return { dated, undated };
  }

  function escapeIcsText(s) {
    return String(s || '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function downloadIcs(events, filename) {
    const valid = events.filter(ev => ev.parsed);
    if (!valid.length) {
      showToast('No hay fechas concretas para exportar');
      return;
    }
    const now = new Date();
    const dtStamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Mi Diario de Inversion//Alertas Resultados//ES',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:Diario de Inversion - Revisiones'
    ];

    valid.forEach(ev => {
      const startDay = ev.parsed.approximate ? 1 : ev.parsed.day;
      const startDate = new Date(ev.parsed.year, ev.parsed.month - 1, startDay);
      const endDate = new Date(ev.parsed.year, ev.parsed.month - 1, startDay + 1);
      const dtStart = `${startDate.getFullYear()}${pad2(startDate.getMonth() + 1)}${pad2(startDate.getDate())}`;
      const dtEnd = `${endDate.getFullYear()}${pad2(endDate.getMonth() + 1)}${pad2(endDate.getDate())}`;

      const tag = ev.source === 'cartera' ? 'CARTERA' : 'WATCHLIST';
      const summary = `[${tag}] Revisar ${ev.ticker} — ${ev.name}`;
      const descParts = [
        `Cita: ${ev.nextReview}`,
        ev.parsed.approximate ? 'Nota: fecha aproximada de mes — confirmar día exacto de publicación.' : '',
        ev.scenarios && ev.scenarios.base ? `Escenarios: Malo ${fmtMoney(ev.scenarios.pes, ev.currency)} / Base ${fmtMoney(ev.scenarios.base, ev.currency)} / Bueno ${fmtMoney(ev.scenarios.opt, ev.currency)}` : '',
        ev.checks && ev.checks.length ? `Semáforo a vigilar: ${ev.checks.map(c => `${c.name} (${c.status.toUpperCase()})`).join(' | ')}` : '',
        ev.sellNote ? `Plan: ${ev.sellNote}` : ''
      ].filter(Boolean);

      lines.push(
        'BEGIN:VEVENT',
        `UID:${ev.uid}-${dtStart}@diario-inversion`,
        `DTSTAMP:${dtStamp}`,
        `DTSTART;VALUE=DATE:${dtStart}`,
        `DTEND;VALUE=DATE:${dtEnd}`,
        `SUMMARY:${escapeIcsText(summary)}`,
        `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'TRIGGER:-P1D',
        `DESCRIPTION:${escapeIcsText(`Mañana toca revisar ${ev.ticker} (${ev.nextReview})`)}`,
        'END:VALARM',
        'END:VEVENT'
      );
    });

    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(valid.length === 1 ? `Alerta .ics de ${valid[0].ticker} descargada` : `${valid.length} alertas descargadas (.ics)`);
  }

  function jumpToCalendarItem(source, id) {
    if (source === 'cartera') {
      portfolioFilter = 'all';
      portfolioSearch = '';
      const s = document.getElementById('portfolioSearch');
      const clr = document.getElementById('portfolioSearchClear');
      if (s) s.value = '';
      if (clr) clr.classList.add('hidden');
      document.querySelectorAll('#portfolioFilters .pill').forEach(b => b.classList.toggle('active', b.dataset.filter === 'all'));
      expandedPosIds.add(id);
      switchView('cartera');
      renderPositions();
      setTimeout(() => {
        const el = document.querySelector(`[data-pos-item="${CSS.escape(id)}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    } else {
      watchFilter = 'all';
      watchSearch = '';
      const s = document.getElementById('watchSearch');
      const clr = document.getElementById('watchSearchClear');
      if (s) s.value = '';
      if (clr) clr.classList.add('hidden');
      document.querySelectorAll('#watchFilters .pill').forEach(b => b.classList.toggle('active', b.dataset.wfilter === 'all'));
      expandedWatchIds.add(id);
      switchView('watchlist');
      renderWatchlist();
      setTimeout(() => {
        const el = document.querySelector(`[data-watch-item="${CSS.escape(id)}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }
  function shortTickerBadge(t) {
    const clean = String(t || '').replace(/[^A-Z0-9.-]/gi, '').toUpperCase();
    return clean.length <= 5 ? clean : clean.slice(0, 4);
  }

  // Exact DCF IRR from margin = V_10/P - 1 (10% discount rate, 2.5% perpetuity, 10y)
  function dcfMult(g, gt, r) {
    const pv10 = Math.abs(g - r) < 1e-10
      ? 10
      : ((1 + g) / (1 + r)) * (1 - Math.pow((1 + g) / (1 + r), 10)) / (1 - (1 + g) / (1 + r));
    const pvtv = Math.pow(1 + g, 10) * (1 + gt) / (r - gt) / Math.pow(1 + r, 10);
    return pv10 + pvtv;
  }
  function estimateDcfIrr(v10, price, gRef = 0.10) {
    if (!v10 || !price || price <= 0 || v10 <= 0) return null;
    const ratio = v10 / price;
    const target = dcfMult(gRef, 0.025, 0.10) / ratio;
    let lo = 0.0255, hi = 0.65;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (dcfMult(gRef, 0.025, mid) > target) lo = mid;
      else hi = mid;
    }
    return ((lo + hi) / 2) * 100;
  }
  function estimate10yConv(v10, price) {
    if (!v10 || !price || price <= 0 || v10 <= 0) return null;
    return (1.10 * Math.pow(v10 / price, 0.1) - 1) * 100;
  }

  // Position classification
  function evaluatePosition(pos) {
    if (pos.outsideMethod) {
      return {
        code: 'outside',
        filter: 'watch',
        label: 'Fuera del método',
        badgeClass: 'badge-neutral',
        cardClass: 'status-outside',
        rule3Triggered: false,
        rank: 1,
      };
    }
    const p = Number(pos.currentPrice);
    const { pes, base, opt } = pos.scenarios || {};
    if (opt && p > opt) {
      return {
        code: 'sell',
        filter: 'sell',
        label: 'Regla 3 · Supera Bueno',
        badgeClass: 'badge-bad',
        cardClass: 'status-sell',
        rule3Triggered: true,
        rank: 5,
      };
    }
    if (pes && p <= pes) {
      return {
        code: 'deepbuy',
        filter: 'buy',
        label: 'Bajo Pesimista',
        badgeClass: 'badge-ok',
        cardClass: 'status-buy',
        rule3Triggered: false,
        rank: 4,
      };
    }
    if (base && p <= base) {
      return {
        code: 'buy',
        filter: 'buy',
        label: 'Zona de compra',
        badgeClass: 'badge-ok',
        cardClass: 'status-buy',
        rule3Triggered: false,
        rank: 3,
      };
    }
    if (base && p > base) {
      return {
        code: 'mid',
        filter: 'watch',
        label: 'Entre Base y Bueno',
        badgeClass: 'badge-warn',
        cardClass: 'status-watch',
        rule3Triggered: false,
        rank: 2,
      };
    }
    return {
      code: 'incomplete',
      filter: 'watch',
      label: 'Sin escenarios',
      badgeClass: 'badge-neutral',
      cardClass: 'status-outside',
      rule3Triggered: false,
      rank: 0,
    };
  }

  function evaluateWatch(w) {
    const p = Number(w.currentPrice);
    const { pes, base, opt } = w.scenarios || {};
    const atTarget = Boolean(w.targetBuy && p <= w.targetBuy);
    const underPes = Boolean(pes && p <= pes);
    const underBase = Boolean(base && p <= base);

    if (underPes) {
      return { code: 'deepbuy', label: 'Bajo Pesimista', badgeClass: 'badge-ok', rowClass: 'status-buy', atTarget, underPes };
    }
    if (atTarget) {
      return { code: 'target', label: '¡En tu objetivo!', badgeClass: 'badge-ok', rowClass: 'status-buy', atTarget, underPes };
    }
    if (underBase) {
      return { code: 'underbase', label: `Obj. ≤ ${fmtMoney(w.targetBuy || base, w.currency, 0)}`, badgeClass: 'badge-gold', rowClass: 'status-watch', atTarget, underPes };
    }
    if (opt && p > opt) {
      return { code: 'expensive', label: 'Sobre Optimista', badgeClass: 'badge-bad', rowClass: 'status-sell', atTarget, underPes };
    }
    return { code: 'wait', label: `Esperar ≤ ${fmtMoney(w.targetBuy || base, w.currency, 0)}`, badgeClass: 'badge-neutral', rowClass: 'status-outside', atTarget, underPes };
  }

  // --- Persistence ---
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.positions)) return parsed;
      }
    } catch (e) { console.warn('Error loading state', e); }
    return deepClone(DEFAULT_DATA);
  }
  function loadSyncCfg() {
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return { token: '', gistId: '', lastSync: '' };
  }
  function loadViewMode() {
    try {
      const v = localStorage.getItem(VIEW_MODE_KEY);
      if (v === 'table' || v === 'cards') return v;
    } catch (e) {}
    return 'table';
  }
  function setViewMode(mode) {
    viewMode = mode === 'cards' ? 'cards' : 'table';
    try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch (e) {}
    document.querySelectorAll('.view-toggle .vt-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.viewMode === viewMode);
    });
    renderPositions();
    renderWatchlist();
  }
  function saveSyncCfg() {
    localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
  }
  function saveState(triggerSync = true) {
    state.updatedAt = new Date().toISOString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (triggerSync && syncCfg.token && syncCfg.gistId) {
      clearTimeout(syncTimer);
      setSyncUI('syncing', 'Guardando…');
      syncTimer = setTimeout(() => pushToGist(true), 1200);
    }
  }

  // --- Toast ---
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  // --- Cloud Sync (GitHub Private Gist) ---
  function setSyncUI(status, text) {
    const dot = document.getElementById('syncDot');
    const lbl = document.getElementById('syncLabel');
    const badge = document.getElementById('syncCardBadge');
    dot.className = 'sync-dot ' + (status === 'synced' ? 'synced' : status === 'syncing' ? 'syncing' : status === 'error' ? 'error' : '');
    lbl.textContent = text;
    if (badge) {
      badge.textContent = status === 'synced' ? 'Conectado' : status === 'syncing' ? 'Sincronizando…' : status === 'error' ? 'Error' : 'Sin configurar';
      badge.className = 'badge ' + (status === 'synced' ? 'badge-ok' : status === 'syncing' ? 'badge-warn' : status === 'error' ? 'badge-bad' : 'badge-neutral');
    }
  }

  async function pushToGist(silent = false) {
    if (!syncCfg.token) return false;
    setSyncUI('syncing', 'Subiendo…');
    try {
      const payload = {
        description: 'Mi Diario de Inversión (privado)',
        public: false,
        files: {
          [GIST_FILENAME]: { content: JSON.stringify(state, null, 2) }
        }
      };
      const isCreate = !syncCfg.gistId;
      const url = isCreate ? 'https://api.github.com/gists' : `https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`;
      const res = await fetch(url, {
        method: isCreate ? 'POST' : 'PATCH',
        cache: 'no-store',
        headers: {
          'Authorization': `Bearer ${syncCfg.token}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (isCreate && data.id) {
        syncCfg.gistId = data.id;
        const inp = document.getElementById('syncGistId');
        if (inp) inp.value = data.id;
      }
      syncCfg.lastSync = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
      saveSyncCfg();
      setSyncUI('synced', `Nube · ${syncCfg.lastSync}`);
      if (!silent) showToast(isCreate ? 'Respaldo privado creado en GitHub' : 'Sincronizado con la nube');
      updateSyncMessage();
      return true;
    } catch (err) {
      setSyncUI('error', 'Error sync');
      if (!silent) showToast('Error al sincronizar: revisa el token o el ID');
      console.error(err);
      return false;
    }
  }

  async function pullFromGist(silent = false) {
    if (!syncCfg.token || !syncCfg.gistId) {
      if (!silent) showToast('Introduce tu token y el ID del Gist');
      return false;
    }
    setSyncUI('syncing', 'Leyendo…');
    try {
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`, {
        cache: 'no-store',
        headers: {
          'Authorization': `Bearer ${syncCfg.token}`,
          'Accept': 'application/vnd.github+json'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const file = data.files && data.files[GIST_FILENAME];
      if (!file || !file.content) throw new Error('Archivo no encontrado en el Gist');
      const remote = JSON.parse(file.content);
      const localTs = state.updatedAt ? (Date.parse(state.updatedAt) || 0) : 0;
      const remoteTs = remote.updatedAt ? (Date.parse(remote.updatedAt) || 0) : 0;

      if (!silent || remoteTs > localTs) {
        state = remote;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        renderAll();
        if (!silent) showToast('Datos actualizados desde la nube');
      } else if (localTs > remoteTs) {
        await pushToGist(true);
      }
      syncCfg.lastSync = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
      saveSyncCfg();
      setSyncUI('synced', `Nube · ${syncCfg.lastSync}`);
      updateSyncMessage();
      return true;
    } catch (err) {
      setSyncUI('error', 'Error sync');
      if (!silent) showToast('No se pudo leer de la nube');
      console.error(err);
      return false;
    }
  }

  function updateSyncMessage() {
    const el = document.getElementById('syncMessage');
    if (!el) return;
    if (syncCfg.token && syncCfg.gistId) {
      el.textContent = `Sincronizado automáticamente con Gist privado (${syncCfg.gistId.slice(0, 8)}…). Última vez: ${syncCfg.lastSync || 'ahora'}.`;
    } else {
      el.textContent = 'Tus datos están guardados en este navegador. Conecta un Gist privado de GitHub si quieres sincronizar móvil y PC.';
    }
  }

  // --- Portfolio Totals ---
  function computeTotals() {
    let stocksEur = 0;
    let costEur = 0;
    let countBuy = 0, countSell = 0, countOutside = 0, countWarnChecks = 0;

    state.positions.forEach(p => {
      const valEur = toEur(p.shares * p.currentPrice, p.currency);
      const cstEur = toEur(p.shares * p.avgPrice, p.currency);
      stocksEur += valEur;
      costEur += cstEur;
      const ev = evaluatePosition(p);
      if (ev.code === 'buy' || ev.code === 'deepbuy') countBuy++;
      if (ev.code === 'sell') countSell++;
      if (ev.code === 'outside') countOutside++;
      if ((p.checks || []).some(c => c.status === 'bad')) countWarnChecks++;
    });

    const cashEur = Number(state.settings.cashEur) || 0;
    const accountEur = stocksEur + cashEur;
    const indexedEur = Number(state.settings.indexedEur) || 0;
    const totalWealthEur = accountEur + indexedEur;
    const pnlEur = stocksEur - costEur;
    const pnlPct = costEur > 0 ? (pnlEur / costEur) * 100 : 0;

    return { stocksEur, costEur, cashEur, accountEur, indexedEur, totalWealthEur, pnlEur, pnlPct, countBuy, countSell, countOutside, countWarnChecks };
  }

  // --- Thermometer HTML ---
  function renderThermometer(item, ev, isWatch = false) {
    const { pes, base, opt } = item.scenarios || {};
    const p = Number(item.currentPrice);
    const avg = isWatch ? Number(item.targetBuy || 0) : Number(item.avgPrice || 0);

    if (item.outsideMethod || (!pes && !base && !opt)) {
      return `
        <div class="thermo-wrap">
          <div class="thermo-legend">
            <span>Sin escenarios DCF · Paso 5: No</span>
            ${!isWatch && avg ? `<span>Precio medio: <strong>${fmtMoney(avg, item.currency)}</strong></span>` : ''}
          </div>
        </div>`;
    }

    const pts = [p];
    if (pes) pts.push(pes);
    if (base) pts.push(base);
    if (opt) pts.push(opt);
    if (avg) pts.push(avg);
    const minRef = Math.min(...pts) * 0.88;
    const maxRef = Math.max(...pts) * 1.08;
    const span = Math.max(maxRef - minRef, 1);
    const pct = v => Math.max(2, Math.min(98, ((v - minRef) / span) * 100));

    const dotClass = (ev.code === 'sell' || ev.code === 'expensive')
      ? 'is-sell'
      : (ev.code === 'buy' || ev.code === 'deepbuy' || ev.code === 'target')
        ? 'is-buy'
        : '';

    return `
      <div class="thermo-wrap">
        <div class="thermo-labels">
          <span>Malo: <strong>${pes ? fmtMoney(pes, item.currency, 0) : '—'}</strong></span>
          <span>Base: <strong>${base ? fmtMoney(base, item.currency, 0) : '—'}</strong></span>
          <span>Bueno: <strong>${opt ? fmtMoney(opt, item.currency, 0) : '—'}</strong></span>
        </div>
        <div class="thermo-track">
          ${pes ? `<span class="thermo-tick" style="left:${pct(pes)}%" title="Pesimista: ${fmtMoney(pes, item.currency)}"></span>` : ''}
          ${base ? `<span class="thermo-tick base" style="left:${pct(base)}%" title="Base: ${fmtMoney(base, item.currency)}"></span>` : ''}
          ${opt ? `<span class="thermo-tick" style="left:${pct(opt)}%" title="Optimista: ${fmtMoney(opt, item.currency)}"></span>` : ''}
          ${avg ? `<span class="thermo-avg" style="left:${pct(avg)}%" title="${isWatch ? 'Objetivo entrada' : 'Tu precio medio'}: ${fmtMoney(avg, item.currency)}"></span>` : ''}
          <span class="thermo-dot ${dotClass}" style="left:${pct(p)}%" title="Precio actual: ${fmtMoney(p, item.currency)}"></span>
        </div>
        <div class="thermo-legend">
          <span>● Hoy: <strong>${fmtMoney(p, item.currency)}</strong></span>
          <span>${avg ? `◇ ${isWatch ? 'Objetivo' : 'Medio'}: <strong>${fmtMoney(avg, item.currency)}</strong>` : ''}</span>
        </div>
      </div>`;
  }

  function renderScenarioPills(item) {
    const p = Number(item.currentPrice);
    const box = (lbl, val, isBase) => {
      const m = val && p > 0 ? ((val / p) - 1) * 100 : null;
      const tir = val && p > 0 ? estimateDcfIrr(val, p) : null;
      return `
        <div class="drawer-sc-pill ${isBase ? 'base' : ''}">
          <span>${lbl}</span>
          <strong>${val ? fmtMoney(val, item.currency) : '—'}</strong>
          <small class="${m !== null ? (m >= 0 ? 'text-ok' : 'text-bad') : 'muted'}">
            ${m !== null ? `${fmtPct(m, 0)} · ~${fmtNum(tir, 1)}%/a` : 'Sin dato'}
          </small>
        </div>`;
    };
    return `
      <div class="drawer-sc-pills">
        ${box('Pesimista', item.scenarios?.pes, false)}
        ${box('Base (10 %)', item.scenarios?.base, true)}
        ${box('Optimista', item.scenarios?.opt, false)}
      </div>`;
  }

  function sortHeaderHtml(table, key, label, currentSort, isNum = false) {
    const active = currentSort.key === key;
    const arrow = active ? (currentSort.dir === 'asc' ? '↑' : '↓') : '↕';
    return `
      <div class="dt-th ${isNum ? 'num' : ''}">
        <button type="button" class="dt-sort ${active ? 'active' : ''}" data-sort-table="${table}" data-sort-key="${key}">
          <span>${label}</span>
          <span class="sort-arrow">${arrow}</span>
        </button>
      </div>`;
  }

  // --- Render Views ---
  function renderKpis(tot) {
    const el = document.getElementById('kpiStrip');
    const idxPct = tot.totalWealthEur > 0 ? (tot.indexedEur / tot.totalWealthEur) * 100 : 0;
    const actPct = 100 - idxPct;
    const sellSub = tot.countSell > 0
      ? `${tot.countSell} en Regla 3 · revisar venta`
      : `0 en Regla 3 · ${tot.countBuy} en precio`;

    el.innerHTML = `
      <div class="kpi-card accent">
        <div class="kpi-lbl">Patrimonio total</div>
        <div class="kpi-val">${fmtNum(tot.totalWealthEur, 0)} €</div>
        <div class="kpi-sub">${fmtNum(idxPct, 0)}% indexados · ${fmtNum(actPct, 0)}% acciones</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Cuenta acciones</div>
        <div class="kpi-val">${fmtNum(tot.accountEur, 0)} €</div>
        <div class="kpi-sub">${fmtNum(tot.stocksEur, 0)} € invertido · ${fmtNum(tot.cashEur, 0)} € libre</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">G/P acciones abiertas</div>
        <div class="kpi-val ${tot.pnlEur >= 0 ? 'text-ok' : 'text-bad'}">${tot.pnlEur >= 0 ? '+' : ''}${fmtNum(tot.pnlEur, 0)} €</div>
        <div class="kpi-sub">${fmtPct(tot.pnlPct)} sobre coste actual</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Estado del sistema</div>
        <div class="kpi-val">${tot.countBuy}/${state.positions.length}</div>
        <div class="kpi-sub ${tot.countSell > 0 ? 'text-bad' : ''}">${sellSub}</div>
      </div>
    `;
  }

  function filterAndSortPositions(tot) {
    const q = portfolioSearch.trim().toLowerCase();
    const filtered = state.positions.filter(p => {
      const ev = evaluatePosition(p);
      if (portfolioFilter === 'deepbuy' && ev.code !== 'deepbuy') return false;
      else if (portfolioFilter !== 'all' && portfolioFilter !== 'deepbuy' && ev.filter !== portfolioFilter) return false;
      if (q) {
        const hay = [
          p.ticker, p.name, p.sector, p.summary, p.description,
          ...(p.thesis || []), ...(p.antithesis || []), p.sellNote
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = portfolioSort.dir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (portfolioSort.key === 'ticker') return a.ticker.localeCompare(b.ticker) * dir;
      if (portfolioSort.key === 'weight') {
        const va = toEur(a.shares * a.currentPrice, a.currency);
        const vb = toEur(b.shares * b.currentPrice, b.currency);
        return (va - vb) * dir;
      }
      if (portfolioSort.key === 'base') {
        return ((a.scenarios?.base || -1) - (b.scenarios?.base || -1)) * dir;
      }
      if (portfolioSort.key === 'price') {
        return (a.currentPrice - b.currentPrice) * dir;
      }
      if (portfolioSort.key === 'margin') {
        const ma = a.scenarios?.base ? (a.scenarios.base / a.currentPrice - 1) : -999;
        const mb = b.scenarios?.base ? (b.scenarios.base / b.currentPrice - 1) : -999;
        return (ma - mb) * dir;
      }
      if (portfolioSort.key === 'review') {
        return (parseSpanishDateSort(a.nextReview) - parseSpanishDateSort(b.nextReview)) * dir;
      }
      if (portfolioSort.key === 'status') {
        return (evaluatePosition(a).rank - evaluatePosition(b).rank) * dir;
      }
      return 0;
    });
  }

  function renderPositionDrawer(pos, ev, tot) {
    const valEur = toEur(pos.shares * pos.currentPrice, pos.currency);
    const costEur = toEur(pos.shares * pos.avgPrice, pos.currency);
    const pnlEur = valEur - costEur;
    const pnlPct = pos.avgPrice > 0 ? ((pos.currentPrice - pos.avgPrice) / pos.avgPrice) * 100 : 0;
    const wAcct = tot.accountEur > 0 ? (valEur / tot.accountEur) * 100 : 0;
    const wTot = tot.totalWealthEur > 0 ? (valEur / tot.totalWealthEur) * 100 : 0;

    const checks = pos.checks || [];
    const hasRedCheck = checks.some(c => c.status === 'bad');
    const warnCount = checks.filter(c => c.status === 'warn').length;
    const checksHtml = checks.map((c, idx) => {
      const stLabel = c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'VIGILAR' : 'ROTA';
      return `
        <div class="drawer-check-item">
          <div class="dc-label">
            <span class="dc-name">${esc(c.name)}</span>
            ${c.current ? `<span class="muted"> · ${esc(c.current)}</span>` : ''}
            ${c.rule ? `<span class="dc-rule">${esc(c.rule)}</span>` : ''}
          </div>
          <button type="button" class="status-cycle ${esc(c.status)}" data-cycle-check-inline="${esc(pos.id)}:${idx}" title="Toca para cambiar estado">${stLabel}</button>
        </div>`;
    }).join('');

    const hasSummary = Boolean(pos.summary && pos.summary.trim());
    const metaChipsHtml = `
      <div class="drawer-meta-chips">
        <span class="meta-chip"><strong>${fmtNum(pos.shares, pos.shares % 1 === 0 ? 0 : 2)}</strong> acc. · Medio <strong>${fmtMoney(pos.avgPrice, pos.currency)}</strong></span>
        <span class="meta-chip">Valor <strong>${fmtNum(valEur, 0)} €</strong> (${fmtNum(wAcct, 1)}% cta · ${fmtNum(wTot, 1)}% tot)</span>
        <span class="meta-chip">G/P <strong class="${pnlEur >= 0 ? 'text-ok' : 'text-bad'}">${pnlEur >= 0 ? '+' : ''}${fmtNum(pnlEur, 0)} € (${fmtPct(pnlPct)})</strong></span>
      </div>`;

    return `
      <div class="dt-drawer">
        ${!pos.outsideMethod ? `
          <div class="drawer-top-strip">
            ${renderThermometer(pos, ev, false)}
            ${renderScenarioPills(pos)}
          </div>
        ` : ''}

        ${hasSummary ? `
          <div class="human-card">
            <div class="human-card-head">
              <span class="human-eyebrow">En cristiano · Lo esencial</span>
              <span class="muted small">${esc(pos.analysisDate || '—')}</span>
            </div>
            <p class="human-card-text">${esc(pos.summary)}</p>
            ${metaChipsHtml}
          </div>
        ` : ''}

        <div class="drawer-col col-checks">
          <div class="drawer-col-head">
            <h4>Semáforo y reglas de venta</h4>
            <span class="muted small">${hasRedCheck ? 'Hay alerta roja' : (warnCount ? `${warnCount} a vigilar` : 'Todo en verde')}</span>
          </div>
          ${checksHtml ? `<div class="drawer-checks-inline">${checksHtml}</div>` : '<p class="muted small" style="margin:0;">Sin indicadores configurados.</p>'}
          <div class="drawer-sell-rules">
            <span class="badge ${hasRedCheck ? 'badge-bad' : 'badge-ok'}">R1 Tesis: ${hasRedCheck ? 'REVISAR' : 'OK'}</span>
            <button type="button" class="status-cycle ${pos.rule2Better ? 'bad' : 'ok'}" data-toggle-rule2-inline="${esc(pos.id)}" title="Toca para marcar si hay alternativa mejor">R2 Mejor opción: ${pos.rule2Better ? 'SÍ' : 'NO'}</button>
            <span class="badge ${ev.rule3Triggered ? 'badge-bad' : 'badge-ok'}">R3 > Bueno: ${ev.rule3Triggered ? 'SÍ' : 'NO'}</span>
          </div>
        </div>

        <details class="forensic-details" ${hasSummary ? '' : 'open'}>
          <summary class="forensic-summary">
            <div class="forensic-summary-left">
              <span class="forensic-badge">Análisis forense</span>
              <span class="forensic-summary-title">Descripción del negocio · Tesis de compra · Tesis de venta y plan</span>
            </div>
            <span class="forensic-chev">▾</span>
          </summary>

          <div class="drawer-rows">
            <div class="drawer-col col-desc">
              <div class="drawer-col-head">
                <h4>1. Descripción del negocio y cifras clave</h4>
                <span class="muted small">${esc(pos.analysisDate || '—')}</span>
              </div>
              <p class="drawer-desc-text">${esc(pos.description || `${pos.name} · ${pos.sector || 'Sin descripción todavía. Pulsa Editar ficha para añadirla.'}`)}</p>
              ${!hasSummary ? metaChipsHtml : ''}
            </div>

            <div class="drawer-col col-buy">
              <div class="drawer-col-head">
                <h4>2. Tesis de compra (Por qué la tengo)</h4>
              </div>
              <ul class="bullet-list">
                ${(pos.thesis || []).map(t => `<li>${esc(t)}</li>`).join('') || '<li class="muted">Sin tesis escrita todavía.</li>'}
              </ul>
            </div>

            <div class="drawer-col col-sell">
              <div class="drawer-col-head">
                <h4>3. Tesis de venta, riesgos y plan</h4>
              </div>
              <ul class="bullet-list">
                ${(pos.antithesis || []).map(t => `<li>${esc(t)}</li>`).join('') || '<li class="muted">Sin riesgos/antítesis anotados.</li>'}
              </ul>
              ${pos.sellNote ? `<p class="drawer-note"><strong>Plan:</strong> ${esc(pos.sellNote)}</p>` : ''}
            </div>
          </div>

          <div class="forensic-glossary-bar">
            <span class="muted small">¿Alguna sigla técnica (OCF, CapEx, SBC, DSO, Leases…)?</span>
            <button type="button" class="btn btn-ghost btn-xs" data-open-glossary>Abrir Traductor en cristiano →</button>
          </div>
        </details>

        <div class="drawer-footer">
          <div class="btn-group">
            <button type="button" class="btn btn-primary btn-xs" data-edit-pos="${esc(pos.id)}">Editar ficha</button>
            <button type="button" class="btn btn-secondary btn-xs" data-note-pos="${esc(pos.id)}">+ Nota revisión</button>
            <button type="button" class="btn btn-ghost btn-xs" data-open-pos="${esc(pos.id)}">Abrir detalle completo</button>
          </div>
          <button type="button" class="btn btn-danger btn-xs" data-sell-pos="${esc(pos.id)}">Registrar venta</button>
        </div>
      </div>`;
  }

  function renderPositions() {
    const tot = computeTotals();
    renderKpis(tot);

    const container = document.getElementById('positionsContainer');
    const sorted = filterAndSortPositions(tot);

    if (!sorted.length) {
      if (!state.positions.length) {
        container.innerHTML = `
          <div class="empty-state">
            <p style="margin:0 0 12px;font-weight:700;color:var(--navy);">Tu diario está vacío en este navegador</p>
            <p class="muted small" style="margin:0 auto 14px;max-width:480px;">
              Tus datos son 100 % privados y nunca se guardan en el código público. Conecta tu Gist secreto de GitHub, importa un archivo JSON o añade tu primera empresa.
            </p>
            <div class="btn-group" style="justify-content:center;">
              <button type="button" class="btn btn-primary btn-sm" data-view="sistema">Conectar nube / Importar JSON</button>
              <button type="button" class="btn btn-secondary btn-sm" data-new-pos>+ Añadir empresa</button>
            </div>
          </div>`;
      } else {
        container.innerHTML = `<div class="empty-state">No hay posiciones que coincidan con este filtro o búsqueda.</div>`;
      }
      return;
    }

    if (viewMode === 'cards') {
      container.innerHTML = `<div class="positions-grid">${sorted.map(pos => {
        const ev = evaluatePosition(pos);
        const valEur = toEur(pos.shares * pos.currentPrice, pos.currency);
        const wAcct = tot.accountEur > 0 ? (valEur / tot.accountEur) * 100 : 0;
        const wTot = tot.totalWealthEur > 0 ? (valEur / tot.totalWealthEur) * 100 : 0;
        const pnlPct = pos.avgPrice > 0 ? ((pos.currentPrice - pos.avgPrice) / pos.avgPrice) * 100 : 0;
        const base = pos.scenarios && pos.scenarios.base;
        const marginBase = base ? ((base / pos.currentPrice) - 1) * 100 : null;
        const tirBase = base ? estimateDcfIrr(base, pos.currentPrice) : null;

        const checks = pos.checks || [];
        const badCnt = checks.filter(c => c.status === 'bad').length;
        const warnCnt = checks.filter(c => c.status === 'warn').length;
        const healthHtml = badCnt > 0
          ? `<span class="text-bad">● ${badCnt} alerta roja</span>`
          : warnCnt > 0
            ? `<span class="text-warn">● ${warnCnt} a vigilar</span>`
            : `<span class="text-ok">● Semáforo OK</span>`;
        const overWeight = wAcct > (state.settings.maxWeightPct || 15);
        const thesis1 = pos.summary || pos.description || (pos.thesis && pos.thesis[0]) || 'Toca para añadir tu tesis de inversión.';

        return `
          <article class="pos-card ${ev.cardClass}" data-open-pos="${esc(pos.id)}">
            <div class="pos-top">
              <div>
                <div class="ticker-row">
                  <span class="ticker">${esc(pos.ticker)}</span>
                  <span class="company-name">${esc(pos.name)}</span>
                </div>
                <div class="pos-sector">${esc(pos.sector)} · ${fmtNum(pos.shares, pos.shares % 1 === 0 ? 0 : 2)} acc.</div>
              </div>
              <span class="badge ${ev.badgeClass}">${esc(ev.label)}</span>
            </div>

            <div class="pos-metrics">
              <div class="m-cell">
                <span class="m-lbl">Hoy</span>
                <span class="m-val">${fmtMoney(pos.currentPrice, pos.currency)}</span>
                <span class="m-sub ${pnlPct >= 0 ? 'text-ok' : 'text-bad'}">${fmtPct(pnlPct)} vs compra</span>
              </div>
              <div class="m-cell">
                <span class="m-lbl">Vs Base · TIR</span>
                <span class="m-val ${marginBase !== null ? (marginBase >= 0 ? 'pos' : 'neg') : ''}">${marginBase !== null ? fmtPct(marginBase) : '—'}</span>
                <span class="m-sub">${tirBase !== null ? `~${fmtNum(tirBase, 1)}%/año` : 'Sin DCF'}</span>
              </div>
              <div class="m-cell">
                <span class="m-lbl">Valor · Peso</span>
                <span class="m-val">${fmtNum(valEur, 0)} €</span>
                <span class="m-sub ${overWeight ? 'text-warn' : ''}">${fmtNum(wAcct, 1)}% cta · ${fmtNum(wTot, 1)}% tot</span>
              </div>
            </div>

            ${renderThermometer(pos, ev, false)}
            <p class="pos-thesis-preview">${esc(thesis1)}</p>

            <div class="pos-foot">
              <span class="health-dots">${healthHtml}</span>
              <span>Próx. revisión: <strong>${esc(pos.nextReview || 'Sin fecha')}</strong></span>
            </div>
          </article>`;
      }).join('')}</div>`;
      return;
    }

    // Table view (default)
    const rowsHtml = sorted.map(pos => {
      const ev = evaluatePosition(pos);
      const valEur = toEur(pos.shares * pos.currentPrice, pos.currency);
      const wAcct = tot.accountEur > 0 ? (valEur / tot.accountEur) * 100 : 0;
      const pnlPct = pos.avgPrice > 0 ? ((pos.currentPrice - pos.avgPrice) / pos.avgPrice) * 100 : 0;
      const base = pos.scenarios && pos.scenarios.base;
      const pes = pos.scenarios && pos.scenarios.pes;
      const opt = pos.scenarios && pos.scenarios.opt;
      const marginBase = base ? ((base / pos.currentPrice) - 1) * 100 : null;
      const tirBase = base ? estimateDcfIrr(base, pos.currentPrice) : null;

      const checks = pos.checks || [];
      const badCnt = checks.filter(c => c.status === 'bad').length;
      const warnCnt = checks.filter(c => c.status === 'warn').length;
      const healthText = badCnt > 0
        ? `<span class="dt-mini neg">● ${badCnt} alerta roja</span>`
        : warnCnt > 0
          ? `<span class="dt-mini warn">● ${warnCnt} a vigilar</span>`
          : `<span class="dt-mini pos">● Semáforo OK</span>`;
      const overWeight = wAcct > (state.settings.maxWeightPct || 15);
      const isExpanded = expandedPosIds.has(pos.id);

      return `
        <div class="dt-item ${ev.cardClass} ${isExpanded ? 'expanded' : ''}" data-pos-item="${esc(pos.id)}">
          <div class="dt-row" data-toggle-pos="${esc(pos.id)}">
            <!-- 1. Empresa -->
            <div class="dt-company">
              <div class="ticker-avatar">${esc(shortTickerBadge(pos.ticker))}</div>
              <div class="dt-co-text">
                <div class="dt-co-line">
                  <span class="dt-ticker">${esc(pos.ticker)}</span>
                  <span class="dt-name">${esc(pos.name)}</span>
                </div>
                <div class="dt-sub">${esc(pos.sector)} · ${fmtNum(pos.shares, pos.shares % 1 === 0 ? 0 : 2)} acc.</div>
              </div>
            </div>

            <!-- 2. Posición (desktop) -->
            <div class="dt-cell num dt-mob-hide">
              <span class="dt-val">${fmtNum(valEur, 0)} €</span>
              <span class="dt-mini ${overWeight ? 'warn' : ''}">${fmtNum(wAcct, 1)}% cta · <span class="${pnlPct >= 0 ? 'text-ok' : 'text-bad'}">${fmtPct(pnlPct, 0)}</span></span>
            </div>

            <!-- 3. Valor Base & Rango (desktop) -->
            <div class="dt-cell num dt-mob-hide">
              <span class="dt-val">${base ? fmtMoney(base, pos.currency) : '—'}</span>
              <span class="dt-mini">${pes || opt ? `${pes ? fmtNum(pes, 0) : '—'} – ${opt ? fmtNum(opt, 0) : '—'} ${sym(pos.currency)}` : 'Paso 5: No'}</span>
            </div>

            <!-- 4. Precio actual -->
            <div class="dt-cell num">
              <span class="dt-val strong">${fmtMoney(pos.currentPrice, pos.currency)}</span>
              <span class="dt-mini">Medio ${fmtMoney(pos.avgPrice, pos.currency)}</span>
            </div>

            <!-- 5. Margen Base & TIR (desktop) -->
            <div class="dt-cell num dt-mob-hide">
              <span class="dt-val strong ${marginBase !== null ? (marginBase >= 0 ? 'pos' : 'neg') : ''}">${marginBase !== null ? fmtPct(marginBase) : '—'}</span>
              <span class="dt-mini">${tirBase !== null ? `~${fmtNum(tirBase, 1)}%/año` : 'Sin DCF'}</span>
            </div>

            <!-- 6. Revisión & Semáforo (desktop) -->
            <div class="dt-cell dt-mob-hide">
              <span class="dt-val" style="font-size:13px;font-weight:600;">${esc(pos.nextReview || 'Sin fecha')}</span>
              ${healthText}
            </div>

            <!-- 7. Estado + Tesis pill (desktop) -->
            <div class="dt-actions-cell dt-mob-hide">
              <span class="badge ${ev.badgeClass}">${esc(ev.code === 'sell' ? 'Regla 3' : ev.label)}</span>
              <button type="button" class="thesis-pill" data-toggle-pos="${esc(pos.id)}">
                <span>${isExpanded ? 'Ocultar' : 'Tesis'}</span>
                <span class="chev">▾</span>
              </button>
            </div>

            <!-- Mobile compact summary bar -->
            <div class="dt-mob-meta">
              <div class="dt-mob-meta-vals">
                <span>Base <strong>${base ? fmtMoney(base, pos.currency, 0) : '—'}</strong></span>
                <span class="${marginBase !== null ? (marginBase >= 0 ? 'text-ok' : 'text-bad') : ''}"><strong>${marginBase !== null ? fmtPct(marginBase) : '—'}</strong>${tirBase ? ` (~${fmtNum(tirBase, 1)}%)` : ''}</span>
                <span>${fmtNum(valEur, 0)} € (${fmtNum(wAcct, 0)}%)</span>
              </div>
              <div class="dt-actions-cell">
                <span class="badge ${ev.badgeClass}">${esc(ev.code === 'sell' ? 'Regla 3' : ev.label)}</span>
                <button type="button" class="thesis-pill" data-toggle-pos="${esc(pos.id)}"><span>Tesis</span><span class="chev">▾</span></button>
              </div>
            </div>
          </div>
          ${renderPositionDrawer(pos, ev, tot)}
        </div>`;
    }).join('');

    container.innerHTML = `
      <div class="data-table dt-cartera">
        <div class="dt-mobile-bar">
          <span>${sorted.length} ${sorted.length === 1 ? 'empresa' : 'empresas'} · toca una fila para ver tesis</span>
          <select class="dt-mobile-sort" data-mobile-sort="cartera" aria-label="Ordenar cartera">
            <option value="weight:desc" ${portfolioSort.key === 'weight' ? 'selected' : ''}>Orden: Mayor peso</option>
            <option value="margin:desc" ${portfolioSort.key === 'margin' ? 'selected' : ''}>Orden: Mayor margen</option>
            <option value="ticker:asc" ${portfolioSort.key === 'ticker' ? 'selected' : ''}>Orden: A–Z</option>
            <option value="status:desc" ${portfolioSort.key === 'status' ? 'selected' : ''}>Orden: Estado</option>
          </select>
        </div>
        <div class="dt-head">
          ${sortHeaderHtml('cartera', 'ticker', 'Empresa', portfolioSort, false)}
          ${sortHeaderHtml('cartera', 'weight', 'Posición', portfolioSort, true)}
          ${sortHeaderHtml('cartera', 'base', 'Valor base', portfolioSort, true)}
          ${sortHeaderHtml('cartera', 'price', 'Precio actual', portfolioSort, true)}
          ${sortHeaderHtml('cartera', 'margin', 'Margen · TIR', portfolioSort, true)}
          ${sortHeaderHtml('cartera', 'review', 'Revisión / Semáforo', portfolioSort, false)}
          <div class="dt-th num">Estado · Ficha</div>
        </div>
        ${rowsHtml}
      </div>`;
  }

  function filterAndSortWatchlist() {
    const q = watchSearch.trim().toLowerCase();
    const indexed = state.watchlist.map((w, idx) => ({ w, idx }));

    const filtered = indexed.filter(({ w }) => {
      const ev = evaluateWatch(w);
      const base = w.scenarios && w.scenarios.base;
      const margin = base && w.currentPrice > 0 ? ((base / w.currentPrice) - 1) * 100 : null;

      if (watchFilter === 'target' && !ev.atTarget) return false;
      if (watchFilter === 'deepbuy' && !ev.underPes) return false;
      if (watchFilter === 'margin30' && (margin === null || margin < 30)) return false;

      if (q) {
        const hay = [
          w.ticker, w.name, w.sector, w.summary, w.description, w.note,
          ...(w.buyThesis || []), ...(w.sellThesis || [])
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (watchSort.key === 'default') return filtered.map(x => x.w);

    const dir = watchSort.dir === 'asc' ? 1 : -1;
    return filtered.sort((a, b) => {
      const wa = a.w, wb = b.w;
      if (watchSort.key === 'ticker') return wa.ticker.localeCompare(wb.ticker) * dir;
      if (watchSort.key === 'analysis') return (parseSpanishDateSort(wa.analysisDate) - parseSpanishDateSort(wb.analysisDate)) * dir;
      if (watchSort.key === 'base') return ((wa.scenarios?.base || -1) - (wb.scenarios?.base || -1)) * dir;
      if (watchSort.key === 'price') return (wa.currentPrice - wb.currentPrice) * dir;
      if (watchSort.key === 'margin') {
        const ma = wa.scenarios?.base && wa.currentPrice > 0 ? (wa.scenarios.base / wa.currentPrice - 1) : -999;
        const mb = wb.scenarios?.base && wb.currentPrice > 0 ? (wb.scenarios.base / wb.currentPrice - 1) : -999;
        return (ma - mb) * dir;
      }
      return (a.idx - b.idx);
    }).map(x => x.w);
  }

  function renderWatchDrawer(w, ev) {
    const buyList = (w.buyThesis && w.buyThesis.length)
      ? w.buyThesis
      : (w.note ? [w.note] : []);
    const sellList = (w.sellThesis && w.sellThesis.length)
      ? w.sellThesis
      : [];
    const hasSummary = Boolean(w.summary && w.summary.trim());
    const metaChipsHtml = `
      <div class="drawer-meta-chips">
        <span class="meta-chip">Objetivo entrada: <strong>${w.targetBuy ? `≤ ${fmtMoney(w.targetBuy, w.currency)}` : 'Sin definir'}</strong></span>
        <span class="meta-chip">Próx. resultados: <strong>${esc(w.nextReview || '—')}</strong></span>
      </div>`;

    return `
      <div class="dt-drawer">
        <div class="drawer-top-strip">
          ${renderThermometer(w, ev, true)}
          ${renderScenarioPills(w)}
        </div>

        ${hasSummary ? `
          <div class="human-card">
            <div class="human-card-head">
              <span class="human-eyebrow">En cristiano · Lo esencial</span>
              <span class="muted small">${esc(w.analysisDate || '—')}</span>
            </div>
            <p class="human-card-text">${esc(w.summary)}</p>
            ${metaChipsHtml}
          </div>
        ` : ''}

        <details class="forensic-details" ${hasSummary ? '' : 'open'}>
          <summary class="forensic-summary">
            <div class="forensic-summary-left">
              <span class="forensic-badge">Análisis completo</span>
              <span class="forensic-summary-title">Descripción del negocio · Tesis de compra · Tesis de venta y riesgos</span>
            </div>
            <span class="forensic-chev">▾</span>
          </summary>

          <div class="drawer-rows">
            <div class="drawer-col col-desc">
              <div class="drawer-col-head">
                <h4>1. Descripción y cifras clave</h4>
                <span class="muted small">${esc(w.analysisDate || '—')}</span>
              </div>
              <p class="drawer-desc-text">${esc(w.description || w.note || 'Sin descripción todavía. Pulsa Editar para completarla.')}</p>
              ${!hasSummary ? metaChipsHtml : ''}
            </div>

            <div class="drawer-col col-buy">
              <div class="drawer-col-head">
                <h4>2. Tesis de compra (Por qué entraría)</h4>
              </div>
              <ul class="bullet-list">
                ${buyList.map(t => `<li>${esc(t)}</li>`).join('') || '<li class="muted">Sin tesis de compra escrita todavía.</li>'}
              </ul>
            </div>

            <div class="drawer-col col-sell">
              <div class="drawer-col-head">
                <h4>3. Tesis de venta y riesgos a vigilar</h4>
              </div>
              <ul class="bullet-list">
                ${sellList.map(t => `<li>${esc(t)}</li>`).join('') || '<li class="muted">Sin criterios de venta o riesgos escritos todavía.</li>'}
              </ul>
            </div>
          </div>

          <div class="forensic-glossary-bar">
            <span class="muted small">¿Alguna sigla técnica (OCF, CapEx, SBC, DSO, Leases…)?</span>
            <button type="button" class="btn btn-ghost btn-xs" data-open-glossary>Abrir Traductor en cristiano →</button>
          </div>
        </details>

        <div class="drawer-footer">
          <div class="btn-group">
            <button type="button" class="btn btn-gold btn-xs" data-promote-watch="${esc(w.id)}">¡Ya la compré! → Pasar a cartera</button>
            <button type="button" class="btn btn-secondary btn-xs" data-open-watch="${esc(w.id)}">Editar ficha</button>
          </div>
          <button type="button" class="btn btn-danger-ghost btn-xs" data-del-watch="${esc(w.id)}">Eliminar de watchlist</button>
        </div>
      </div>`;
  }

  function renderWatchlist() {
    const container = document.getElementById('watchlistContainer');
    if (!state.watchlist.length) {
      container.innerHTML = `<div class="empty-state">Tu lista de deseos está vacía. Añade grandes empresas para tener la tesis lista antes de que caigan.</div>`;
      return;
    }

    const sorted = filterAndSortWatchlist();
    if (!sorted.length) {
      container.innerHTML = `<div class="empty-state">No hay empresas en la Watchlist que coincidan con este filtro o búsqueda.</div>`;
      return;
    }

    if (viewMode === 'cards') {
      container.innerHTML = `<div class="positions-grid">${sorted.map(w => {
        const ev = evaluateWatch(w);
        const base = w.scenarios && w.scenarios.base;
        const margin = base ? ((base / w.currentPrice) - 1) * 100 : null;
        const tir = base ? estimateDcfIrr(base, w.currentPrice) : null;

        return `
          <article class="pos-card ${ev.rowClass}" data-open-watch="${esc(w.id)}">
            <div class="pos-top">
              <div>
                <div class="ticker-row">
                  <span class="ticker">${esc(w.ticker)}</span>
                  <span class="company-name">${esc(w.name)}</span>
                </div>
                <div class="pos-sector">${esc(w.sector || '')}</div>
              </div>
              <span class="badge ${ev.badgeClass}">${esc(ev.label)}</span>
            </div>

            <div class="pos-metrics">
              <div class="m-cell">
                <span class="m-lbl">Precio hoy</span>
                <span class="m-val">${fmtMoney(w.currentPrice, w.currency)}</span>
                <span class="m-sub">${esc(w.analysisDate || '')}</span>
              </div>
              <div class="m-cell">
                <span class="m-lbl">Valor Base</span>
                <span class="m-val">${base ? fmtMoney(base, w.currency) : '—'}</span>
                <span class="m-sub ${margin !== null && margin >= 0 ? 'text-ok' : 'text-bad'}">${margin !== null ? fmtPct(margin) : '—'}</span>
              </div>
              <div class="m-cell">
                <span class="m-lbl">TIR Base</span>
                <span class="m-val">${tir ? `~${fmtNum(tir, 1)}%` : '—'}</span>
                <span class="m-sub">anual aprox.</span>
              </div>
            </div>

            <p class="pos-thesis-preview">${esc(w.summary || w.description || w.note || 'Sin notas todavía.')}</p>

            <div class="pos-foot">
              <span>Malo ${w.scenarios?.pes ? fmtMoney(w.scenarios.pes, w.currency, 0) : '—'} · Bueno ${w.scenarios?.opt ? fmtMoney(w.scenarios.opt, w.currency, 0) : '—'}</span>
              <span>Próx.: <strong>${esc(w.nextReview || '—')}</strong></span>
            </div>
          </article>`;
      }).join('')}</div>`;
      return;
    }

    // Table view (default, editorial style)
    const rowsHtml = sorted.map(w => {
      const ev = evaluateWatch(w);
      const pes = w.scenarios && w.scenarios.pes;
      const base = w.scenarios && w.scenarios.base;
      const opt = w.scenarios && w.scenarios.opt;
      const margin = base && w.currentPrice > 0 ? ((base / w.currentPrice) - 1) * 100 : null;
      const tir = base && w.currentPrice > 0 ? estimateDcfIrr(base, w.currentPrice) : null;
      const isExpanded = expandedWatchIds.has(w.id);

      return `
        <div class="dt-item ${ev.rowClass} ${isExpanded ? 'expanded' : ''}" data-watch-item="${esc(w.id)}">
          <div class="dt-row" data-toggle-watch="${esc(w.id)}">
            <!-- 1. Empresa -->
            <div class="dt-company">
              <div class="ticker-avatar">${esc(shortTickerBadge(w.ticker))}</div>
              <div class="dt-co-text">
                <div class="dt-co-line">
                  <span class="dt-ticker">${esc(w.ticker)}</span>
                  <span class="dt-name">${esc(w.name)}</span>
                </div>
                <div class="dt-sub">${esc(w.sector || '')}</div>
              </div>
            </div>

            <!-- 2. Análisis / Próx. rev. (desktop) -->
            <div class="dt-cell dt-mob-hide">
              <span class="dt-val" style="font-size:13px;font-weight:600;">${esc(w.analysisDate || '—')}</span>
              <span class="dt-mini">Próx. ${esc(w.nextReview || '—')}</span>
            </div>

            <!-- 3. Valor Base + rango (desktop) -->
            <div class="dt-cell num dt-mob-hide">
              <span class="dt-val">${base ? fmtMoney(base, w.currency) : '—'}</span>
              <span class="dt-mini">${pes || opt ? `${pes ? fmtNum(pes, 0) : '—'} – ${opt ? fmtNum(opt, 0) : '—'} ${sym(w.currency)}` : '—'}</span>
            </div>

            <!-- 4. Precio actual + objetivo -->
            <div class="dt-cell num">
              <span class="dt-val strong">${fmtMoney(w.currentPrice, w.currency)}</span>
              <span class="dt-mini">${w.targetBuy ? `Obj. ≤ ${fmtMoney(w.targetBuy, w.currency, 0)}` : 'Sin objetivo'}</span>
            </div>

            <!-- 5. Margen Base + TIR (desktop) -->
            <div class="dt-cell num dt-mob-hide">
              <span class="dt-val strong ${margin !== null ? (margin >= 0 ? 'pos' : 'neg') : ''}">${margin !== null ? fmtPct(margin) : '—'}</span>
              <span class="dt-mini">${tir !== null ? `~${fmtNum(tir, 1)}%/año` : '—'}</span>
            </div>

            <!-- 6. Estado (desktop) -->
            <div class="dt-cell dt-mob-hide" style="align-items:flex-end;">
              <span class="badge ${ev.badgeClass}">${esc(ev.label)}</span>
            </div>

            <!-- 7. Tesis pill + Editar (desktop) -->
            <div class="dt-actions-cell dt-mob-hide">
              <button type="button" class="thesis-pill" data-toggle-watch="${esc(w.id)}">
                <span>${isExpanded ? 'Ocultar' : 'Tesis'}</span>
                <span class="chev">▾</span>
              </button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-watch="${esc(w.id)}" title="Editar ficha">Editar</button>
            </div>

            <!-- Mobile compact summary bar -->
            <div class="dt-mob-meta">
              <div class="dt-mob-meta-vals">
                <span>Base <strong>${base ? fmtMoney(base, w.currency, 0) : '—'}</strong></span>
                <span class="${margin !== null ? (margin >= 0 ? 'text-ok' : 'text-bad') : ''}"><strong>${margin !== null ? fmtPct(margin) : '—'}</strong>${tir ? ` (~${fmtNum(tir, 1)}%)` : ''}</span>
              </div>
              <div class="dt-actions-cell">
                <span class="badge ${ev.badgeClass}">${esc(ev.label)}</span>
                <button type="button" class="thesis-pill" data-toggle-watch="${esc(w.id)}"><span>Tesis</span><span class="chev">▾</span></button>
              </div>
            </div>
          </div>
          ${renderWatchDrawer(w, ev)}
        </div>`;
    }).join('');

    container.innerHTML = `
      <div class="data-table dt-watchlist">
        <div class="dt-mobile-bar">
          <span>${sorted.length} ${sorted.length === 1 ? 'empresa' : 'empresas'} · toca una fila para ver tesis</span>
          <select class="dt-mobile-sort" data-mobile-sort="watchlist" aria-label="Ordenar watchlist">
            <option value="default:asc" ${watchSort.key === 'default' ? 'selected' : ''}>Orden: Mi prioridad</option>
            <option value="margin:desc" ${watchSort.key === 'margin' ? 'selected' : ''}>Orden: Mayor margen</option>
            <option value="analysis:desc" ${watchSort.key === 'analysis' ? 'selected' : ''}>Orden: Análisis reciente</option>
            <option value="ticker:asc" ${watchSort.key === 'ticker' ? 'selected' : ''}>Orden: A–Z</option>
          </select>
        </div>
        <div class="dt-head">
          ${sortHeaderHtml('watchlist', 'ticker', 'Empresa', watchSort, false)}
          ${sortHeaderHtml('watchlist', 'analysis', 'Análisis', watchSort, false)}
          ${sortHeaderHtml('watchlist', 'base', 'Valor base', watchSort, true)}
          ${sortHeaderHtml('watchlist', 'price', 'Precio actual', watchSort, true)}
          ${sortHeaderHtml('watchlist', 'margin', 'Margen · TIR', watchSort, true)}
          <div class="dt-th num">Estado</div>
          <div class="dt-th num">Tesis · Acción</div>
        </div>
        ${rowsHtml}
      </div>`;
  }

  function renderJournal() {
    const list = document.getElementById('journalList');
    const items = state.journal
      .filter(j => journalFilter === 'all' || j.type === journalFilter)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    if (!items.length) {
      list.innerHTML = `<div class="empty-state">No hay entradas en este filtro todavía.</div>`;
      return;
    }

    const typeMeta = {
      compra: { label: 'Compra', cls: 'badge-ok' },
      venta: { label: 'Venta', cls: 'badge-bad' },
      revision: { label: 'Revisión', cls: 'badge-gold' }
    };

    list.innerHTML = items.map(j => {
      const tm = typeMeta[j.type] || { label: j.type, cls: 'badge-neutral' };
      return `
        <article class="j-card">
          <div class="j-head">
            <div class="j-meta">
              <span class="badge ${tm.cls}">${tm.label}</span>
              ${j.ticker ? `<span class="badge badge-neutral">${esc(j.ticker)}</span>` : ''}
              <span class="j-date">${esc(fmtDateES(j.date))}</span>
            </div>
            <button type="button" class="btn btn-danger-ghost btn-xs" data-del-journal="${esc(j.id)}" title="Eliminar entrada">✕</button>
          </div>
          <h4 class="j-title">${esc(j.title)}</h4>
          <p class="j-body">${esc(j.body)}</p>
        </article>`;
    }).join('');
  }

  function renderSettings() {
    document.getElementById('setIndexed').value = state.settings.indexedEur ?? 0;
    document.getElementById('setCash').value = state.settings.cashEur ?? 0;
    document.getElementById('setFx').value = state.settings.fxUsdToEur ?? 0.92;
    document.getElementById('setMaxWeight').value = state.settings.maxWeightPct ?? 15;
    document.getElementById('syncToken').value = syncCfg.token || '';
    document.getElementById('syncGistId').value = syncCfg.gistId || '';
    updateSyncMessage();
    renderCalc();
  }

  function renderCalc() {
    const p = parseFloat(document.getElementById('calcPrice').value);
    const v = parseFloat(document.getElementById('calcValue').value);
    const out = document.getElementById('calcOutput');
    if (!p || !v || p <= 0 || v <= 0) {
      out.innerHTML = `<div style="grid-column:1/-1" class="muted small">Introduce precio y valor positivos.</div>`;
      return;
    }
    const margin = (v / p - 1) * 100;
    const tir = estimateDcfIrr(v, p);
    const conv10 = estimate10yConv(v, p);
    const mult10 = Math.pow(1 + tir / 100, 10);
    out.innerHTML = `
      <div>
        <div class="m-lbl">Margen</div>
        <div class="m-val ${margin >= 0 ? 'pos' : 'neg'}">${fmtPct(margin)}</div>
      </div>
      <div>
        <div class="m-lbl">TIR anual DCF</div>
        <div class="m-val ${tir >= 10 ? 'pos' : 'neg'}">~${fmtNum(tir, 1)}%</div>
        <div class="m-sub">10a conv: ${fmtNum(conv10, 1)}%</div>
      </div>
      <div>
        <div class="m-lbl">1.000 € en 10a</div>
        <div class="m-val">${fmtNum(1000 * mult10, 0)} €</div>
        <div class="m-sub">${fmtNum(mult10, 2)}x</div>
      </div>
    `;
  }

  function renderCalendarStrip() {
    const strip = document.getElementById('calendarStrip');
    const navBadge = document.getElementById('navCalBadge');
    const bnavBadge = document.getElementById('bnavCalBadge');
    const { dated } = buildCalendarEvents('cartera');

    const overdueCount = dated.filter(e => e.timing.urgency === 'overdue').length;
    const soonCount = dated.filter(e => e.timing.urgency === 'soon').length;
    const alertCount = overdueCount + soonCount;

    [navBadge, bnavBadge].forEach(b => {
      if (!b) return;
      b.classList.toggle('hidden', alertCount === 0);
      b.classList.toggle('is-overdue', overdueCount > 0);
      b.textContent = alertCount > 0 ? String(alertCount) : '';
    });

    if (!strip) return;
    if (!dated.length) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }

    strip.classList.remove('hidden', 'is-soon', 'is-overdue');
    if (overdueCount > 0) strip.classList.add('is-overdue');
    else if (soonCount > 0) strip.classList.add('is-soon');

    const topEvents = dated.slice(0, 3);
    const labelText = overdueCount > 0
      ? `${overdueCount} revisión${overdueCount > 1 ? 'es' : ''} vencida${overdueCount > 1 ? 's' : ''}`
      : (soonCount > 0 ? 'Revisión esta semana' : 'Próximas revisiones');

    strip.innerHTML = `
      <div class="cal-strip-left">
        <span class="cal-strip-label">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
          <span>${esc(labelText)}</span>
        </span>
        <div class="cal-strip-chips">
          ${topEvents.map(ev => {
            const cls = ev.timing.urgency === 'overdue' ? 'is-overdue' : (ev.timing.urgency === 'soon' ? 'is-soon' : '');
            const dateStr = ev.parsed.approximate
              ? `${MONTHS_ES_SHORT[ev.parsed.month - 1].toLowerCase()} ${String(ev.parsed.year).slice(-2)}`
              : `${ev.parsed.day} ${MONTHS_ES_SHORT[ev.parsed.month - 1].toLowerCase()}`;
            return `
              <button type="button" class="cal-chip ${cls}" data-cal-jump="cartera:${esc(ev.id)}" title="${esc(ev.name)} · ${esc(ev.nextReview)}">
                <strong>${esc(ev.ticker)}</strong>
                <span>${esc(dateStr)}</span>
                <span class="cal-chip-days">· ${esc(ev.timing.label)}</span>
              </button>`;
          }).join('')}
        </div>
      </div>
      <div class="cal-strip-actions">
        <button type="button" class="btn btn-ghost btn-xs" data-cal-ics-cartera title="Descargar alertas de cartera (.ics)">↓ .ics</button>
        <button type="button" class="btn btn-secondary btn-xs" data-view="calendario">Calendario (${dated.length}) →</button>
      </div>
    `;
  }

  function renderCalendar() {
    renderCalendarStrip();
    const sumEl = document.getElementById('calendarSummary');
    const listEl = document.getElementById('calendarTimeline');
    const hintEl = document.getElementById('calendarHint');
    if (!sumEl || !listEl) return;

    const { dated, undated } = buildCalendarEvents(calendarFilter);
    const portfolioEvents = buildCalendarEvents('cartera').dated;

    const nextPort = portfolioEvents.find(e => e.timing.urgency !== 'overdue') || portfolioEvents[0] || null;
    const within30 = dated.filter(e => e.timing.diffDays >= 0 && e.timing.diffDays <= 30).length;
    const overdue = dated.filter(e => e.timing.urgency === 'overdue').length;

    sumEl.innerHTML = `
      <div class="cal-sum-card">
        <div class="cal-sum-lbl">Próxima cita (Cartera)</div>
        <div class="cal-sum-val">${nextPort ? esc(nextPort.ticker) : '—'}</div>
        <div class="cal-sum-sub">${nextPort ? `${esc(nextPort.nextReview)} · ${esc(nextPort.timing.label)}` : 'Sin fechas en cartera'}</div>
      </div>
      <div class="cal-sum-card">
        <div class="cal-sum-lbl">En los próximos 30 días</div>
        <div class="cal-sum-val ${within30 > 0 ? 'warn' : ''}">${within30}</div>
        <div class="cal-sum-sub">${calendarFilter === 'cartera' ? 'Empresas de tu cartera' : (calendarFilter === 'watchlist' ? 'Empresas vigiladas' : 'Cartera + Watchlist')}</div>
      </div>
      <div class="cal-sum-card">
        <div class="cal-sum-lbl">Vencidas / por revisar</div>
        <div class="cal-sum-val ${overdue > 0 ? 'bad' : ''}">${overdue}</div>
        <div class="cal-sum-sub">${overdue > 0 ? 'Actualiza la fecha tras revisar' : 'Todo al día'}</div>
      </div>
    `;

    if (hintEl) {
      hintEl.textContent = `${dated.length} fecha${dated.length === 1 ? '' : 's'} programada${dated.length === 1 ? '' : 's'}${undated.length ? ` · ${undated.length} sin fecha` : ''}`;
    }

    if (!dated.length && !undated.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>Sin revisiones programadas</h3>
          <p class="muted">Cuando añadas empresas con fecha en «Próxima revisión» (ej. <code>17-mar-2027</code>), aparecerán aquí ordenadas automáticamente.</p>
        </div>`;
      return;
    }

    // Group overdue first, then by YYYY-MM
    const overdueList = dated.filter(e => e.timing.urgency === 'overdue');
    const upcomingList = dated.filter(e => e.timing.urgency !== 'overdue');

    const groups = [];
    if (overdueList.length) {
      groups.push({ key: 'overdue', title: 'Vencidas · Revisar ya', isOverdue: true, items: overdueList });
    }
    const monthMap = new Map();
    upcomingList.forEach(ev => {
      const k = `${ev.parsed.year}-${pad2(ev.parsed.month)}`;
      if (!monthMap.has(k)) {
        monthMap.set(k, { key: k, title: `${MONTHS_ES_FULL[ev.parsed.month - 1]} ${ev.parsed.year}`, isOverdue: false, items: [] });
      }
      monthMap.get(k).items.push(ev);
    });
    monthMap.forEach(g => groups.push(g));

    const renderEventRow = (ev) => {
      const urg = ev.timing.urgency;
      const boxCls = urg === 'overdue' ? 'is-overdue' : (urg === 'soon' ? 'is-soon' : '');
      const pillCls = urg === 'overdue' ? 'badge-bad' : (urg === 'soon' ? 'badge-warn' : (urg === 'upcoming' ? 'badge-gold' : 'badge-neutral'));
      const sourceBadge = ev.source === 'cartera'
        ? '<span class="badge badge-ok">Cartera</span>'
        : '<span class="badge badge-neutral">Watchlist</span>';

      const base = ev.scenarios && ev.scenarios.base;
      const marginBase = (base && ev.currentPrice > 0) ? ((base / ev.currentPrice) - 1) * 100 : null;
      const healthBits = [];
      if (ev.badCount > 0) healthBits.push(`<span class="text-bad"><strong>${ev.badCount} ROTA</strong></span>`);
      if (ev.warnCount > 0) healthBits.push(`<span class="text-warn"><strong>${ev.warnCount} VIGILAR</strong></span>`);
      if (ev.source === 'cartera' && ev.checks.length && ev.badCount === 0 && ev.warnCount === 0) {
        healthBits.push('<span class="text-ok">Semáforo OK</span>');
      }
      if (marginBase !== null) {
        healthBits.push(`Base ${fmtMoney(base, ev.currency)} (${fmtPct(marginBase, 0)})`);
      }

      const dayLine = ev.parsed.approximate
        ? `<span class="cal-date-day approx">${MONTHS_ES_SHORT[ev.parsed.month - 1]}</span><span class="cal-date-mon">${ev.parsed.year}</span>`
        : `<span class="cal-date-day">${ev.parsed.day}</span><span class="cal-date-mon">${MONTHS_ES_SHORT[ev.parsed.month - 1]} ${String(ev.parsed.year).slice(-2)}</span>`;

      const editAttr = ev.source === 'cartera' ? `data-edit-pos="${esc(ev.id)}"` : `data-open-watch="${esc(ev.id)}"`;

      return `
        <div class="cal-event-row">
          <div class="cal-date-box ${boxCls}">${dayLine}</div>
          <div class="cal-event-main">
            <div class="cal-event-top">
              <span class="cal-event-ticker">${esc(ev.ticker)}</span>
              <span class="cal-event-name">${esc(ev.name)}</span>
              ${sourceBadge}
            </div>
            <div class="cal-event-note"><strong>${esc(ev.nextReview)}</strong>${ev.parsed.approximate ? ' <span class="muted small">(fecha aproximada de mes)</span>' : ''}</div>
            <div class="cal-event-meta">
              ${ev.sector ? `<span>${esc(ev.sector)}</span>` : ''}
              ${healthBits.length ? `<span>·</span><span>${healthBits.join(' · ')}</span>` : ''}
            </div>
          </div>
          <div class="cal-event-actions">
            <span class="badge ${pillCls}">${esc(ev.timing.label)}</span>
            <div class="cal-event-btns">
              <button type="button" class="btn btn-secondary btn-xs" data-cal-jump="${ev.source}:${esc(ev.id)}">Abrir ficha</button>
              <button type="button" class="btn btn-ghost btn-xs" ${editAttr}>Fecha</button>
              <button type="button" class="btn btn-ghost btn-xs" data-cal-ics-one="${ev.source}:${esc(ev.id)}" title="Descargar recordatorio .ics para calendario del móvil">↓ .ics</button>
            </div>
          </div>
        </div>`;
    };

    let html = groups.map(g => `
      <section class="cal-group ${g.isOverdue ? 'is-overdue-group' : ''}">
        <div class="cal-group-head">
          <h3 class="cal-group-title">${esc(g.title)}</h3>
          <span class="badge ${g.isOverdue ? 'badge-bad' : 'badge-neutral'}">${g.items.length} cita${g.items.length === 1 ? '' : 's'}</span>
        </div>
        ${g.items.map(renderEventRow).join('')}
      </section>
    `).join('');

    if (undated.length) {
      html += `
        <div class="cal-undated">
          <div class="cal-undated-head">Sin fecha concreta de calendario (${undated.length})</div>
          <div class="cal-undated-list">
            ${undated.map(u => {
              const editAttr = u.source === 'cartera' ? `data-edit-pos="${esc(u.id)}"` : `data-open-watch="${esc(u.id)}"`;
              return `<button type="button" class="cal-chip" ${editAttr}><strong>${esc(u.ticker)}</strong> <span>${esc(u.nextReview || 'Añadir fecha')}</span></button>`;
            }).join('')}
          </div>
        </div>`;
    }

    listEl.innerHTML = html;
  }

  function renderAll() {
    document.querySelectorAll('.view-toggle .vt-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.viewMode === viewMode);
    });
    renderPositions();
    renderWatchlist();
    renderCalendar();
    renderJournal();
    renderSettings();
  }

  // --- Modals ---
  function openModal(html) {
    const bd = document.getElementById('modalBackdrop');
    const sheet = document.getElementById('modalSheet');
    sheet.innerHTML = html;
    bd.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
    document.body.style.overflow = '';
  }

  // 1) Position Detail Modal
  function openPositionDetail(posId) {
    const pos = state.positions.find(p => p.id === posId);
    if (!pos) return;
    const ev = evaluatePosition(pos);
    const tot = computeTotals();
    const valEur = toEur(pos.shares * pos.currentPrice, pos.currency);
    const costEur = toEur(pos.shares * pos.avgPrice, pos.currency);
    const pnlEur = valEur - costEur;
    const pnlPct = pos.avgPrice > 0 ? ((pos.currentPrice - pos.avgPrice) / pos.avgPrice) * 100 : 0;
    const wAcct = tot.accountEur > 0 ? (valEur / tot.accountEur) * 100 : 0;
    const wTot = tot.totalWealthEur > 0 ? (valEur / tot.totalWealthEur) * 100 : 0;

    const scBox = (lbl, val, isBase) => {
      const m = val ? ((val / pos.currentPrice) - 1) * 100 : null;
      const tir = val ? estimateDcfIrr(val, pos.currentPrice) : null;
      return `
        <div class="sc-box ${isBase ? 'base' : ''}">
          <div class="sc-lbl">${lbl}</div>
          <div class="sc-val">${val ? fmtMoney(val, pos.currency) : '—'}</div>
          <div class="sc-tir ${m !== null ? (m >= 0 ? 'text-ok' : 'text-bad') : 'muted'}">
            ${m !== null ? `${fmtPct(m, 0)} · ~${fmtNum(tir, 1)}%` : 'Añadir'}
          </div>
        </div>`;
    };

    const checksHtml = (pos.checks || []).map((c, idx) => {
      const stLabel = c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'VIGILAR' : 'ROTA';
      return `
        <div class="check-row">
          <div class="check-info">
            <div class="check-name">${esc(c.name)} <span class="muted small">· ${esc(c.current || '')}</span></div>
            <div class="check-rule">${esc(c.rule || '')}</div>
          </div>
          <button type="button" class="status-cycle ${esc(c.status)}" data-cycle-check="${esc(pos.id)}:${idx}" title="Toca para cambiar estado">${stLabel}</button>
        </div>`;
    }).join('');

    const hasRedCheck = (pos.checks || []).some(c => c.status === 'bad');

    openModal(`
      <div class="modal-header">
        <div>
          <div class="ticker-row">
            <h2>${esc(pos.ticker)} · ${esc(pos.name)}</h2>
            <span class="badge ${ev.badgeClass}">${esc(ev.label)}</span>
          </div>
          <p class="muted small">${esc(pos.sector)} · Análisis: ${esc(pos.analysisDate || '—')} · Próx. revisión: <strong>${esc(pos.nextReview || '—')}</strong></p>
        </div>
        <button type="button" class="close-btn" data-close-modal aria-label="Cerrar">✕</button>
      </div>

      ${pos.summary ? `
        <div class="human-card" style="margin-bottom:12px;">
          <div class="human-card-head">
            <span class="human-eyebrow">En cristiano · Lo esencial</span>
            <button type="button" class="btn btn-ghost btn-xs" data-open-glossary>Traductor →</button>
          </div>
          <p class="human-card-text">${esc(pos.summary)}</p>
        </div>
      ` : ''}

      ${pos.description ? `
        <div class="detail-section">
          <h4>Descripción del negocio (forense)</h4>
          <p class="drawer-desc-text">${esc(pos.description)}</p>
        </div>
      ` : ''}

      <div class="detail-section">
        <h4>Posición y valoración (10 % anual)</h4>
        <div class="pos-metrics" style="margin-bottom:10px;">
          <div class="m-cell">
            <span class="m-lbl">Precio hoy</span>
            <span class="m-val">${fmtMoney(pos.currentPrice, pos.currency)}</span>
            <span class="m-sub">Medio: ${fmtMoney(pos.avgPrice, pos.currency)}</span>
          </div>
          <div class="m-cell">
            <span class="m-lbl">${fmtNum(pos.shares, pos.shares % 1 === 0 ? 0 : 2)} acciones</span>
            <span class="m-val">${fmtNum(valEur, 0)} €</span>
            <span class="m-sub ${pnlEur >= 0 ? 'text-ok' : 'text-bad'}">${pnlEur >= 0 ? '+' : ''}${fmtNum(pnlEur, 0)} € (${fmtPct(pnlPct)})</span>
          </div>
          <div class="m-cell">
            <span class="m-lbl">Peso en cartera</span>
            <span class="m-val">${fmtNum(wAcct, 1)}%</span>
            <span class="m-sub">${fmtNum(wTot, 1)}% de tu patrimonio</span>
          </div>
        </div>
        ${!pos.outsideMethod ? `
          <div class="scenario-trio">
            ${scBox('Pesimista', pos.scenarios?.pes, false)}
            ${scBox('Base', pos.scenarios?.base, true)}
            ${scBox('Optimista', pos.scenarios?.opt, false)}
          </div>
        ` : ''}
        ${renderThermometer(pos, ev, false)}
      </div>

      <div class="detail-section">
        <h4>Tesis de compra (Por qué compré)</h4>
        <ul class="bullet-list">
          ${(pos.thesis || []).map(t => `<li>${esc(t)}</li>`).join('') || '<li class="muted">Sin tesis escrita todavía.</li>'}
        </ul>
      </div>

      <div class="detail-section">
        <h4>Qué puede salir mal (Antítesis)</h4>
        <ul class="bullet-list">
          ${(pos.antithesis || []).map(t => `<li>${esc(t)}</li>`).join('') || '<li class="muted">Sin antítesis escrita todavía.</li>'}
        </ul>
      </div>

      <div class="detail-section">
        <h4>Semáforo · Qué rompería la tesis <span class="muted" style="text-transform:none;font-weight:500;">(toca el estado para cambiarlo)</span></h4>
        ${checksHtml || '<p class="muted small">Sin indicadores configurados.</p>'}
      </div>

      <div class="detail-section">
        <h4>Cuándo vender (mis 3 únicos motivos)</h4>
        <div class="sell-rule-box">
          <span>1. ¿Se ha roto la razón por la que compré?</span>
          <span class="badge ${hasRedCheck ? 'badge-bad' : 'badge-ok'}">${hasRedCheck ? 'REVISAR' : 'NO'}</span>
        </div>
        <div class="sell-rule-box">
          <span>2. ¿Aparece algo claramente mejor por el mismo riesgo?</span>
          <button type="button" class="status-cycle ${pos.rule2Better ? 'bad' : 'ok'}" data-toggle-rule2="${esc(pos.id)}">${pos.rule2Better ? 'SÍ' : 'NO'}</button>
        </div>
        <div class="sell-rule-box">
          <span>3. ¿El precio supera el escenario optimista (${pos.scenarios?.opt ? fmtMoney(pos.scenarios.opt, pos.currency) : '—'})?</span>
          <span class="badge ${ev.rule3Triggered ? 'badge-bad' : 'badge-ok'}">${ev.rule3Triggered ? 'SÍ · REGLA 3' : 'NO'}</span>
        </div>
        ${pos.sellNote ? `<p class="muted small" style="margin-top:8px;"><strong>Nota:</strong> ${esc(pos.sellNote)}</p>` : ''}
      </div>

      <div class="btn-group" style="justify-content:space-between; margin-top:6px;">
        <div class="btn-group">
          <button type="button" class="btn btn-primary btn-sm" data-edit-pos="${esc(pos.id)}">Editar ficha</button>
          <button type="button" class="btn btn-secondary btn-sm" data-note-pos="${esc(pos.id)}">+ Nota revisión</button>
        </div>
        <button type="button" class="btn btn-danger btn-sm" data-sell-pos="${esc(pos.id)}">Registrar venta</button>
      </div>
    `);
  }

  // 2) Edit / Add Position Modal
  function openPositionForm(posId = null, prefill = null) {
    const existing = posId ? state.positions.find(p => p.id === posId) : null;
    const p = existing || prefill || {
      ticker: '', name: '', sector: '', currency: 'USD',
      shares: '', avgPrice: '', currentPrice: '',
      scenarios: { pes: '', base: '', opt: '' },
      analysisDate: fmtDateES(todayISO()), nextReview: '',
      outsideMethod: false, summary: '', description: '', thesis: [], antithesis: [], checks: [], sellNote: '', rule2Better: false
    };

    const checksText = (p.checks || []).map(c => `${c.name} | ${c.current || ''} | ${c.rule || ''} | ${c.status || 'ok'}`).join('\n');

    openModal(`
      <div class="modal-header">
        <h2>${existing ? `Editar ${esc(p.ticker)}` : 'Nueva empresa en cartera'}</h2>
        <button type="button" class="close-btn" data-close-modal aria-label="Cerrar">✕</button>
      </div>
      <form id="posForm" data-pos-id="${esc(posId || '')}">
        <div class="form-row-3">
          <label class="field"><span>Ticker *</span><input name="ticker" required value="${esc(p.ticker)}" placeholder="Ej. AAPL" /></label>
          <label class="field"><span>Divisa</span>
            <select name="currency">
              <option value="USD" ${p.currency === 'USD' ? 'selected' : ''}>USD ($)</option>
              <option value="EUR" ${p.currency === 'EUR' ? 'selected' : ''}>EUR (€)</option>
              <option value="GBP" ${p.currency === 'GBP' ? 'selected' : ''}>GBP (£)</option>
            </select>
          </label>
          <label class="field"><span>En el método</span>
            <select name="outsideMethod">
              <option value="no" ${!p.outsideMethod ? 'selected' : ''}>Sí (Paso 5 = Sí)</option>
              <option value="yes" ${p.outsideMethod ? 'selected' : ''}>Fuera del método</option>
            </select>
          </label>
        </div>

        <div class="form-row-2">
          <label class="field"><span>Nombre *</span><input name="name" required value="${esc(p.name)}" placeholder="Nombre de la empresa" /></label>
          <label class="field"><span>Sector</span><input name="sector" value="${esc(p.sector)}" placeholder="Ej. Consumo EE. UU." /></label>
        </div>

        <div class="form-row-3">
          <label class="field"><span>Acciones *</span><input name="shares" type="number" step="any" required value="${p.shares ?? ''}" /></label>
          <label class="field"><span>Precio medio *</span><input name="avgPrice" type="number" step="any" required value="${p.avgPrice ?? ''}" /></label>
          <label class="field"><span>Precio hoy *</span><input name="currentPrice" type="number" step="any" required value="${p.currentPrice ?? ''}" /></label>
        </div>

        <div class="form-row-3">
          <label class="field"><span>Esc. Pesimista</span><input name="pes" type="number" step="any" value="${p.scenarios?.pes ?? ''}" placeholder="Opcional" /></label>
          <label class="field"><span>Esc. Base (10 %)</span><input name="base" type="number" step="any" value="${p.scenarios?.base ?? ''}" placeholder="Opcional" /></label>
          <label class="field"><span>Esc. Optimista</span><input name="opt" type="number" step="any" value="${p.scenarios?.opt ?? ''}" placeholder="Opcional" /></label>
        </div>

        <div class="form-row-2">
          <label class="field"><span>Fecha análisis</span><input name="analysisDate" value="${esc(p.analysisDate || '')}" placeholder="Ej. 10-ene-2027" /></label>
          <label class="field"><span>Próxima revisión</span><input name="nextReview" value="${esc(p.nextReview || '')}" placeholder="Ej. 15-abr-2027" /></label>
        </div>

        <div class="form-stack">
          <label class="field">
            <span>En cristiano · Resumen sencillo (2 líneas sin tecnicismos)</span>
            <textarea name="summary" rows="2" placeholder="Qué hace el negocio y qué es lo único importante que debes vigilar...">${esc(p.summary || '')}</textarea>
          </label>
          <label class="field">
            <span>Descripción del negocio y cifras clave (análisis forense)</span>
            <textarea name="description" rows="3" placeholder="A qué se dedica, margen operativo, caja libre, deuda...">${esc(p.description || '')}</textarea>
          </label>
          <label class="field">
            <span>Tesis de compra · Por qué compro (una línea por punto)</span>
            <textarea name="thesis" rows="4" placeholder="1 punto por línea...">${esc((p.thesis || []).join('\n'))}</textarea>
          </label>
          <label class="field">
            <span>Tesis de venta / Antítesis · Qué puede salir mal (una línea por punto)</span>
            <textarea name="antithesis" rows="3" placeholder="1 punto por línea...">${esc((p.antithesis || []).join('\n'))}</textarea>
          </label>
          <label class="field">
            <span>Indicadores del semáforo (formato: Nombre | Dato hoy | Regla de alerta | ok/warn/bad)</span>
            <textarea name="checks" rows="4" placeholder="Margen operativo | 20 % | Alerta < 15 % · Rota < 12 % | ok">${esc(checksText)}</textarea>
          </label>
          <label class="field">
            <span>Nota sobre cuándo vender / seguimiento</span>
            <input name="sellNote" value="${esc(p.sellNote || '')}" />
          </label>
          ${!existing ? `
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--navy);font-weight:600;">
              <input type="checkbox" name="logBuy" checked style="width:auto;" />
              Apuntar también la compra automáticamente en el Diario
            </label>
          ` : ''}
        </div>

        <div class="btn-group" style="justify-content:space-between;">
          ${existing ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-delete-pos="${esc(existing.id)}">Eliminar ficha</button>` : '<span></span>'}
          <div class="btn-group">
            <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary btn-sm">Guardar</button>
          </div>
        </div>
      </form>
    `);
  }

  // 3) Quick Update Prices Modal (supports both Cartera & Watchlist)
  function openBulkPriceModal(scope = 'positions') {
    const isWatch = scope === 'watchlist';
    const items = isWatch ? state.watchlist : state.positions;
    const rows = items.map(item => `
      <div class="check-row">
        <div class="check-info">
          <div class="check-name">${esc(item.ticker)} <span class="muted small">· ${esc(item.name)}</span></div>
          <div class="check-rule">Base: ${item.scenarios?.base ? fmtMoney(item.scenarios.base, item.currency) : '—'} · Bueno: ${item.scenarios?.opt ? fmtMoney(item.scenarios.opt, item.currency) : '—'}</div>
        </div>
        <div style="width:120px;">
          <input type="number" step="any" data-bulk-price="${esc(item.id)}" value="${item.currentPrice}" style="width:100%;padding:7px 9px;border:1.5px solid var(--border-strong);border-radius:8px;font-family:inherit;font-weight:700;text-align:right;color:var(--navy);" />
        </div>
      </div>`).join('');

    openModal(`
      <div class="modal-header">
        <div>
          <h2>Actualizar precios · ${isWatch ? 'Watchlist' : 'Cartera'}</h2>
          <p class="muted small">Cambia las cotizaciones en 10 segundos para recalcular márgenes, TIR y Regla 3.</p>
        </div>
        <button type="button" class="close-btn" data-close-modal>✕</button>
      </div>
      <form id="bulkPriceForm" data-bulk-scope="${scope}">
        <div class="detail-section">${rows || '<p class="muted small">No hay empresas en esta lista.</p>'}</div>
        <div class="btn-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancelar</button>
          <button type="submit" class="btn btn-primary btn-sm">Guardar precios</button>
        </div>
      </form>
    `);
  }

  // 4) Sell Position Modal
  function openSellModal(posId) {
    const pos = state.positions.find(p => p.id === posId);
    if (!pos) return;
    openModal(`
      <div class="modal-header">
        <div>
          <h2>Registrar venta · ${esc(pos.ticker)}</h2>
          <p class="muted small">Tienes ${fmtNum(pos.shares, pos.shares % 1 === 0 ? 0 : 2)} acc. a precio medio ${fmtMoney(pos.avgPrice, pos.currency)}.</p>
        </div>
        <button type="button" class="close-btn" data-close-modal>✕</button>
      </div>
      <form id="sellForm" data-pos-id="${esc(pos.id)}">
        <div class="form-row-3">
          <label class="field"><span>Acciones vendidas *</span><input name="qty" type="number" step="any" required value="${pos.shares}" max="${pos.shares}" /></label>
          <label class="field"><span>Precio venta *</span><input name="price" type="number" step="any" required value="${pos.currentPrice}" /></label>
          <label class="field"><span>Fecha *</span><input name="date" type="date" required value="${todayISO()}" /></label>
        </div>
        <div class="form-stack">
          <label class="field">
            <span>Motivo de la venta (regla aplicada)</span>
            <select name="reason">
              <option value="Regla 3: El precio supera el escenario bueno">Regla 3 · El precio ya no me da el 10 % ni en el bueno</option>
              <option value="Regla 2: Rotación a algo claramente mejor por el mismo riesgo">Regla 2 · Aparece algo claramente mejor por el mismo riesgo</option>
              <option value="Regla 1: Tesis rota">Regla 1 · La razón por la que compré se ha roto</option>
              <option value="Limpieza de posición fuera del método">Limpieza de posición fuera del método / control de peso</option>
            </select>
          </label>
          <label class="field">
            <span>Comentario para el diario</span>
            <textarea name="note" rows="3" placeholder="Qué aprendí o por qué tomé la decisión..."></textarea>
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--navy);font-weight:600;">
            <input type="checkbox" name="addCash" checked style="width:auto;" />
            Sumar automáticamente el importe (en €) al efectivo de la cuenta
          </label>
        </div>
        <div class="btn-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancelar</button>
          <button type="submit" class="btn btn-danger btn-sm">Confirmar venta</button>
        </div>
      </form>
    `);
  }

  // 5) Add Journal Entry Modal
  function openJournalModal(presetTicker = '', presetType = 'revision') {
    openModal(`
      <div class="modal-header">
        <h2>Nueva anotación en el diario</h2>
        <button type="button" class="close-btn" data-close-modal>✕</button>
      </div>
      <form id="journalForm">
        <div class="form-row-3">
          <label class="field"><span>Tipo</span>
            <select name="type">
              <option value="revision" ${presetType === 'revision' ? 'selected' : ''}>Revisión / Nota</option>
              <option value="compra" ${presetType === 'compra' ? 'selected' : ''}>Compra</option>
              <option value="venta" ${presetType === 'venta' ? 'selected' : ''}>Venta</option>
            </select>
          </label>
          <label class="field"><span>Ticker</span><input name="ticker" value="${esc(presetTicker)}" placeholder="Ej. AAPL" /></label>
          <label class="field"><span>Fecha</span><input name="date" type="date" value="${todayISO()}" /></label>
        </div>
        <div class="form-stack">
          <label class="field"><span>Titular *</span><input name="title" required placeholder="Ej. Revisión resultados T4 2026..." /></label>
          <label class="field"><span>Reflexión / datos clave *</span><textarea name="body" required rows="4" placeholder="Qué ha pasado, cómo sigue la tesis, qué decido hacer..."></textarea></label>
        </div>
        <div class="btn-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancelar</button>
          <button type="submit" class="btn btn-primary btn-sm">Guardar entrada</button>
        </div>
      </form>
    `);
  }

  // 6) Watchlist Modal (now with Description, Buy Thesis & Sell Thesis)
  function openWatchModal(watchId = null) {
    const existing = watchId ? state.watchlist.find(w => w.id === watchId) : null;
    const w = existing || {
      ticker: '', name: '', sector: '', currency: 'USD',
      currentPrice: '', targetBuy: '', scenarios: { pes: '', base: '', opt: '' },
      analysisDate: fmtDateES(todayISO()), nextReview: '',
      description: '', summary: '', buyThesis: [], sellThesis: [], note: ''
    };
    const buyText = (w.buyThesis && w.buyThesis.length) ? w.buyThesis.join('\n') : (w.note || '');
    const sellText = (w.sellThesis && w.sellThesis.length) ? w.sellThesis.join('\n') : '';

    openModal(`
      <div class="modal-header">
        <h2>${existing ? `Watchlist · ${esc(w.ticker)}` : 'Añadir a Watchlist'}</h2>
        <button type="button" class="close-btn" data-close-modal>✕</button>
      </div>
      <form id="watchForm" data-watch-id="${esc(watchId || '')}">
        <div class="form-row-3">
          <label class="field"><span>Ticker *</span><input name="ticker" required value="${esc(w.ticker)}" /></label>
          <label class="field"><span>Divisa</span>
            <select name="currency">
              <option value="USD" ${w.currency === 'USD' ? 'selected' : ''}>USD ($)</option>
              <option value="EUR" ${w.currency === 'EUR' ? 'selected' : ''}>EUR (€)</option>
              <option value="GBP" ${w.currency === 'GBP' ? 'selected' : ''}>GBP (£)</option>
            </select>
          </label>
          <label class="field"><span>Precio hoy *</span><input name="currentPrice" type="number" step="any" required value="${w.currentPrice ?? ''}" /></label>
        </div>
        <div class="form-row-2">
          <label class="field"><span>Nombre *</span><input name="name" required value="${esc(w.name)}" /></label>
          <label class="field"><span>Sector</span><input name="sector" value="${esc(w.sector || '')}" /></label>
        </div>
        <div class="form-row-3">
          <label class="field"><span>Pesimista</span><input name="pes" type="number" step="any" value="${w.scenarios?.pes ?? ''}" /></label>
          <label class="field"><span>Base (10 %)</span><input name="base" type="number" step="any" value="${w.scenarios?.base ?? ''}" /></label>
          <label class="field"><span>Optimista</span><input name="opt" type="number" step="any" value="${w.scenarios?.opt ?? ''}" /></label>
        </div>
        <div class="form-row-3">
          <label class="field"><span>Mi precio objetivo</span><input name="targetBuy" type="number" step="any" value="${w.targetBuy ?? ''}" placeholder="Ej. bajo Base" /></label>
          <label class="field"><span>Fecha análisis</span><input name="analysisDate" value="${esc(w.analysisDate || '')}" /></label>
          <label class="field"><span>Próx. resultados</span><input name="nextReview" value="${esc(w.nextReview || '')}" /></label>
        </div>
        <div class="form-stack">
          <label class="field">
            <span>En cristiano · Resumen sencillo (2 líneas sin tecnicismos)</span>
            <textarea name="summary" rows="2" placeholder="Qué hace el negocio y por qué la tienes vigilada...">${esc(w.summary || '')}</textarea>
          </label>
          <label class="field">
            <span>Descripción del negocio y cifras clave</span>
            <textarea name="description" rows="3" placeholder="Qué hace, margen operativo, FCF yield, deuda...">${esc(w.description || '')}</textarea>
          </label>
          <label class="field">
            <span>Tesis de compra (una línea por punto)</span>
            <textarea name="buyThesis" rows="3" placeholder="Por qué la compraría...">${esc(buyText)}</textarea>
          </label>
          <label class="field">
            <span>Tesis de venta y riesgos a vigilar (una línea por punto)</span>
            <textarea name="sellThesis" rows="3" placeholder="Qué rompería la tesis o cuándo vendería...">${esc(sellText)}</textarea>
          </label>
        </div>
        <div class="btn-group" style="justify-content:space-between;">
          <div class="btn-group">
            ${existing ? `<button type="button" class="btn btn-gold btn-sm" data-promote-watch="${esc(existing.id)}">¡Ya la compré!</button>` : ''}
            ${existing ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-del-watch="${esc(existing.id)}">Eliminar</button>` : ''}
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost btn-sm" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary btn-sm">Guardar</button>
          </div>
        </div>
      </form>
    `);
  }

  // --- Navigation ---
  function switchView(viewName) {
    currentView = viewName;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${viewName}`));
    document.querySelectorAll('.nav-tab, .bnav-item').forEach(b => b.classList.toggle('active', b.dataset.view === viewName));
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // --- Event Listeners ---
  document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('[data-view]');
    if (navBtn) { switchView(navBtn.dataset.view); return; }

    if (e.target.closest('[data-open-glossary]')) {
      closeModal();
      switchView('sistema');
      setTimeout(() => {
        const el = document.getElementById('glossaryCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
      return;
    }

    const vtBtn = e.target.closest('[data-view-mode]');
    if (vtBtn) { setViewMode(vtBtn.dataset.viewMode); return; }

    const filterBtn = e.target.closest('[data-filter]');
    if (filterBtn) {
      portfolioFilter = filterBtn.dataset.filter;
      document.querySelectorAll('#portfolioFilters .pill').forEach(b => b.classList.toggle('active', b === filterBtn));
      renderPositions();
      return;
    }

    const wFilterBtn = e.target.closest('[data-wfilter]');
    if (wFilterBtn) {
      watchFilter = wFilterBtn.dataset.wfilter;
      document.querySelectorAll('#watchFilters .pill').forEach(b => b.classList.toggle('active', b === wFilterBtn));
      renderWatchlist();
      return;
    }

    const jFilterBtn = e.target.closest('[data-jfilter]');
    if (jFilterBtn) {
      journalFilter = jFilterBtn.dataset.jfilter;
      document.querySelectorAll('#journalFilters .pill').forEach(b => b.classList.toggle('active', b === jFilterBtn));
      renderJournal();
      return;
    }

    const cFilterBtn = e.target.closest('[data-cfilter]');
    if (cFilterBtn) {
      calendarFilter = cFilterBtn.dataset.cfilter;
      document.querySelectorAll('#calendarFilters .pill').forEach(b => b.classList.toggle('active', b === cFilterBtn));
      renderCalendar();
      return;
    }

    const calJump = e.target.closest('[data-cal-jump]');
    if (calJump) {
      const [src, targetId] = calJump.dataset.calJump.split(':');
      jumpToCalendarItem(src, targetId);
      return;
    }

    const calIcsOne = e.target.closest('[data-cal-ics-one]');
    if (calIcsOne) {
      const [src, targetId] = calIcsOne.dataset.calIcsOne.split(':');
      const found = buildCalendarEvents(src).dated.find(ev => ev.id === targetId);
      if (found) downloadIcs([found], `revision-${found.ticker.toLowerCase()}.ics`);
      return;
    }

    if (e.target.closest('[data-cal-ics-cartera]')) {
      const evs = buildCalendarEvents('cartera').dated;
      downloadIcs(evs, `diario-inversion-cartera-${todayISO()}.ics`);
      return;
    }

    // Table column sorting
    const sortBtn = e.target.closest('[data-sort-table]');
    if (sortBtn) {
      const table = sortBtn.dataset.sortTable;
      const key = sortBtn.dataset.sortKey;
      const target = table === 'watchlist' ? watchSort : portfolioSort;
      if (target.key === key) {
        target.dir = target.dir === 'asc' ? 'desc' : 'asc';
      } else {
        target.key = key;
        target.dir = (key === 'ticker') ? 'asc' : 'desc';
      }
      if (table === 'watchlist') renderWatchlist();
      else renderPositions();
      return;
    }

    // Action buttons inside rows / drawers MUST run before row toggle
    const openPos = e.target.closest('[data-open-pos]');
    if (openPos) { openPositionDetail(openPos.dataset.openPos); return; }

    const openWatch = e.target.closest('[data-open-watch]');
    if (openWatch) { openWatchModal(openWatch.dataset.openWatch); return; }

    if (e.target.closest('[data-close-modal]') || e.target.id === 'modalBackdrop') {
      closeModal(); return;
    }

    const cycleInline = e.target.closest('[data-cycle-check-inline]');
    if (cycleInline) {
      const [pid, idxStr] = cycleInline.dataset.cycleCheckInline.split(':');
      const pos = state.positions.find(p => p.id === pid);
      if (pos && pos.checks && pos.checks[Number(idxStr)]) {
        const order = ['ok', 'warn', 'bad'];
        const cur = pos.checks[Number(idxStr)].status || 'ok';
        pos.checks[Number(idxStr)].status = order[(order.indexOf(cur) + 1) % 3];
        saveState();
        renderPositions();
        renderCalendar();
      }
      return;
    }

    const cycleBtn = e.target.closest('[data-cycle-check]');
    if (cycleBtn) {
      const [pid, idxStr] = cycleBtn.dataset.cycleCheck.split(':');
      const pos = state.positions.find(p => p.id === pid);
      if (pos && pos.checks && pos.checks[Number(idxStr)]) {
        const order = ['ok', 'warn', 'bad'];
        const cur = pos.checks[Number(idxStr)].status || 'ok';
        pos.checks[Number(idxStr)].status = order[(order.indexOf(cur) + 1) % 3];
        saveState();
        renderPositions();
        renderCalendar();
        openPositionDetail(pid);
      }
      return;
    }

    const r2Inline = e.target.closest('[data-toggle-rule2-inline]');
    if (r2Inline) {
      const pos = state.positions.find(p => p.id === r2Inline.dataset.toggleRule2Inline);
      if (pos) {
        pos.rule2Better = !pos.rule2Better;
        saveState();
        renderPositions();
      }
      return;
    }

    const r2Btn = e.target.closest('[data-toggle-rule2]');
    if (r2Btn) {
      const pos = state.positions.find(p => p.id === r2Btn.dataset.toggleRule2);
      if (pos) {
        pos.rule2Better = !pos.rule2Better;
        saveState();
        openPositionDetail(pos.id);
      }
      return;
    }

    const newPos = e.target.closest('[data-new-pos]');
    if (newPos) { openPositionForm(); return; }

    const editPos = e.target.closest('[data-edit-pos]');
    if (editPos) { openPositionForm(editPos.dataset.editPos); return; }

    const notePos = e.target.closest('[data-note-pos]');
    if (notePos) {
      const pos = state.positions.find(p => p.id === notePos.dataset.notePos);
      openJournalModal(pos ? pos.ticker : '', 'revision');
      return;
    }

    const sellPos = e.target.closest('[data-sell-pos]');
    if (sellPos) { openSellModal(sellPos.dataset.sellPos); return; }

    const delPos = e.target.closest('[data-delete-pos]');
    if (delPos) {
      if (confirm('¿Eliminar esta ficha de la cartera?')) {
        state.positions = state.positions.filter(p => p.id !== delPos.dataset.deletePos);
        expandedPosIds.delete(delPos.dataset.deletePos);
        saveState();
        closeModal();
        renderAll();
        showToast('Ficha eliminada');
      }
      return;
    }

    const delJournal = e.target.closest('[data-del-journal]');
    if (delJournal) {
      if (confirm('¿Eliminar esta anotación del diario?')) {
        state.journal = state.journal.filter(j => j.id !== delJournal.dataset.delJournal);
        saveState();
        renderJournal();
        showToast('Anotación eliminada');
      }
      return;
    }

    const delWatch = e.target.closest('[data-del-watch]');
    if (delWatch) {
      if (confirm('¿Eliminar esta empresa de la Watchlist?')) {
        state.watchlist = state.watchlist.filter(w => w.id !== delWatch.dataset.delWatch);
        expandedWatchIds.delete(delWatch.dataset.delWatch);
        saveState();
        closeModal();
        renderWatchlist();
        renderCalendar();
        showToast('Eliminada de la watchlist');
      }
      return;
    }

    const promote = e.target.closest('[data-promote-watch]');
    if (promote) {
      const w = state.watchlist.find(x => x.id === promote.dataset.promoteWatch);
      if (w) {
        state.watchlist = state.watchlist.filter(x => x.id !== w.id);
        expandedWatchIds.delete(w.id);
        saveState(false);
        openPositionForm(null, {
          ticker: w.ticker, name: w.name, sector: w.sector, currency: w.currency,
          shares: '', avgPrice: w.currentPrice, currentPrice: w.currentPrice,
          scenarios: deepClone(w.scenarios || { pes: null, base: null, opt: null }),
          analysisDate: w.analysisDate, nextReview: w.nextReview, outsideMethod: false,
          summary: w.summary || '',
          description: w.description || '',
          thesis: (w.buyThesis && w.buyThesis.length) ? deepClone(w.buyThesis) : (w.note ? [w.note] : []),
          antithesis: (w.sellThesis && w.sellThesis.length) ? deepClone(w.sellThesis) : [],
          checks: [], sellNote: '', rule2Better: false
        });
      }
      return;
    }

    // Inline drawer toggles (after all specific button handlers)
    const togglePos = e.target.closest('[data-toggle-pos]');
    if (togglePos) {
      const pid = togglePos.dataset.togglePos;
      if (expandedPosIds.has(pid)) expandedPosIds.delete(pid);
      else expandedPosIds.add(pid);
      const itemEl = document.querySelector(`[data-pos-item="${CSS.escape(pid)}"]`);
      if (itemEl) {
        const exp = expandedPosIds.has(pid);
        itemEl.classList.toggle('expanded', exp);
        itemEl.querySelectorAll('.thesis-pill span:first-child').forEach(s => { s.textContent = exp ? 'Ocultar' : 'Tesis'; });
      } else {
        renderPositions();
      }
      return;
    }

    const toggleWatch = e.target.closest('[data-toggle-watch]');
    if (toggleWatch) {
      const wid = toggleWatch.dataset.toggleWatch;
      if (expandedWatchIds.has(wid)) expandedWatchIds.delete(wid);
      else expandedWatchIds.add(wid);
      const itemEl = document.querySelector(`[data-watch-item="${CSS.escape(wid)}"]`);
      if (itemEl) {
        const exp = expandedWatchIds.has(wid);
        itemEl.classList.toggle('expanded', exp);
        itemEl.querySelectorAll('.thesis-pill span:first-child').forEach(s => { s.textContent = exp ? 'Ocultar' : 'Tesis'; });
      } else {
        renderWatchlist();
      }
      return;
    }
  });

  // Mobile sort dropdown handler
  document.addEventListener('change', (e) => {
    const mobSort = e.target.closest('[data-mobile-sort]');
    if (mobSort) {
      const [key, dir] = mobSort.value.split(':');
      if (mobSort.dataset.mobileSort === 'watchlist') {
        watchSort = { key, dir };
        renderWatchlist();
      } else {
        portfolioSort = { key, dir };
        renderPositions();
      }
    }
  });

  // Search inputs
  const pSearchEl = document.getElementById('portfolioSearch');
  const pClearEl = document.getElementById('portfolioSearchClear');
  pSearchEl.addEventListener('input', () => {
    portfolioSearch = pSearchEl.value;
    pClearEl.classList.toggle('hidden', !portfolioSearch);
    renderPositions();
  });
  pClearEl.addEventListener('click', () => {
    pSearchEl.value = '';
    portfolioSearch = '';
    pClearEl.classList.add('hidden');
    renderPositions();
    pSearchEl.focus();
  });

  const wSearchEl = document.getElementById('watchSearch');
  const wClearEl = document.getElementById('watchSearchClear');
  wSearchEl.addEventListener('input', () => {
    watchSearch = wSearchEl.value;
    wClearEl.classList.toggle('hidden', !watchSearch);
    renderWatchlist();
  });
  wClearEl.addEventListener('click', () => {
    wSearchEl.value = '';
    watchSearch = '';
    wClearEl.classList.add('hidden');
    renderWatchlist();
    wSearchEl.focus();
  });

  // Form submissions inside modal
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (form.id === 'posForm') {
      e.preventDefault();
      const fd = new FormData(form);
      const id = form.dataset.posId;
      const toNumOrNull = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
      const lines = v => String(v || '').split('\n').map(s => s.trim()).filter(Boolean);
      const parseChecks = v => lines(v).map(line => {
        const [name, current, rule, st] = line.split('|').map(s => s.trim());
        const status = ['ok', 'warn', 'bad'].includes((st || '').toLowerCase()) ? st.toLowerCase() : 'ok';
        return { name: name || line, current: current || '', rule: rule || '', status };
      });

      const obj = {
        id: id || uid('pos'),
        ticker: String(fd.get('ticker')).trim().toUpperCase(),
        name: String(fd.get('name')).trim(),
        sector: String(fd.get('sector') || '').trim(),
        currency: fd.get('currency') || 'USD',
        shares: parseFloat(fd.get('shares')) || 0,
        avgPrice: parseFloat(fd.get('avgPrice')) || 0,
        currentPrice: parseFloat(fd.get('currentPrice')) || 0,
        scenarios: { pes: toNumOrNull(fd.get('pes')), base: toNumOrNull(fd.get('base')), opt: toNumOrNull(fd.get('opt')) },
        analysisDate: String(fd.get('analysisDate') || '').trim(),
        nextReview: String(fd.get('nextReview') || '').trim(),
        outsideMethod: fd.get('outsideMethod') === 'yes',
        summary: String(fd.get('summary') || '').trim(),
        description: String(fd.get('description') || '').trim(),
        thesis: lines(fd.get('thesis')),
        antithesis: lines(fd.get('antithesis')),
        checks: parseChecks(fd.get('checks')),
        sellNote: String(fd.get('sellNote') || '').trim(),
        rule2Better: id ? (state.positions.find(x => x.id === id)?.rule2Better || false) : false,
      };

      if (id) {
        const i = state.positions.findIndex(x => x.id === id);
        if (i >= 0) state.positions[i] = obj;
      } else {
        state.positions.push(obj);
        if (fd.get('logBuy')) {
          state.journal.unshift({
            id: uid('j'),
            date: todayISO(),
            type: 'compra',
            ticker: obj.ticker,
            title: `Compra ${obj.shares} acc. de ${obj.name} @ ${fmtMoney(obj.avgPrice, obj.currency)}`,
            body: obj.thesis.length ? `Tesis: ${obj.thesis.join(' · ')}` : 'Nueva posición añadida a la cartera.'
          });
        }
      }
      saveState();
      closeModal();
      renderAll();
      showToast(id ? `${obj.ticker} actualizada` : `${obj.ticker} añadida a tu cartera`);
    }

    if (form.id === 'bulkPriceForm') {
      e.preventDefault();
      const scope = form.dataset.bulkScope === 'watchlist' ? 'watchlist' : 'positions';
      const list = scope === 'watchlist' ? state.watchlist : state.positions;
      form.querySelectorAll('[data-bulk-price]').forEach(inp => {
        const item = list.find(x => x.id === inp.dataset.bulkPrice);
        const v = parseFloat(inp.value);
        if (item && Number.isFinite(v) && v > 0) item.currentPrice = v;
      });
      saveState();
      closeModal();
      renderAll();
      showToast('Precios actualizados');
    }

    if (form.id === 'sellForm') {
      e.preventDefault();
      const fd = new FormData(form);
      const pos = state.positions.find(p => p.id === form.dataset.posId);
      if (!pos) return;
      const qty = Math.min(pos.shares, parseFloat(fd.get('qty')) || 0);
      const price = parseFloat(fd.get('price')) || 0;
      const date = fd.get('date') || todayISO();
      const reason = fd.get('reason');
      const note = String(fd.get('note') || '').trim();
      const pnlCurr = qty * (price - pos.avgPrice);
      const pnlPct = pos.avgPrice > 0 ? ((price - pos.avgPrice) / pos.avgPrice) * 100 : 0;

      if (fd.get('addCash')) {
        state.settings.cashEur = Math.round(((Number(state.settings.cashEur) || 0) + toEur(qty * price, pos.currency)) * 100) / 100;
      }

      if (qty >= pos.shares - 1e-9) {
        state.positions = state.positions.filter(p => p.id !== pos.id);
        expandedPosIds.delete(pos.id);
      } else {
        pos.shares = Math.round((pos.shares - qty) * 10000) / 10000;
      }

      state.journal.unshift({
        id: uid('j'),
        date,
        type: 'venta',
        ticker: pos.ticker,
        title: `Venta ${qty} acc. de ${pos.name} @ ${fmtMoney(price, pos.currency)} (${pnlCurr >= 0 ? '+' : ''}${fmtMoney(pnlCurr, pos.currency)} / ${fmtPct(pnlPct)})`,
        body: `Motivo: ${reason}. Coste medio: ${fmtMoney(pos.avgPrice, pos.currency)}.${note ? '\n' + note : ''}`
      });

      saveState();
      closeModal();
      renderAll();
      showToast(`Venta de ${pos.ticker} registrada en el Diario`);
    }

    if (form.id === 'journalForm') {
      e.preventDefault();
      const fd = new FormData(form);
      state.journal.unshift({
        id: uid('j'),
        date: fd.get('date') || todayISO(),
        type: fd.get('type') || 'revision',
        ticker: String(fd.get('ticker') || '').trim().toUpperCase(),
        title: String(fd.get('title')).trim(),
        body: String(fd.get('body')).trim()
      });
      saveState();
      closeModal();
      renderJournal();
      showToast('Anotación guardada');
    }

    if (form.id === 'watchForm') {
      e.preventDefault();
      const fd = new FormData(form);
      const id = form.dataset.watchId;
      const toNumOrNull = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
      const lines = v => String(v || '').split('\n').map(s => s.trim()).filter(Boolean);
      const desc = String(fd.get('description') || '').trim();
      const buyThesis = lines(fd.get('buyThesis'));
      const sellThesis = lines(fd.get('sellThesis'));

      const obj = {
        id: id || uid('wl'),
        ticker: String(fd.get('ticker')).trim().toUpperCase(),
        name: String(fd.get('name')).trim(),
        sector: String(fd.get('sector') || '').trim(),
        currency: fd.get('currency') || 'USD',
        currentPrice: parseFloat(fd.get('currentPrice')) || 0,
        targetBuy: toNumOrNull(fd.get('targetBuy')),
        scenarios: { pes: toNumOrNull(fd.get('pes')), base: toNumOrNull(fd.get('base')), opt: toNumOrNull(fd.get('opt')) },
        analysisDate: String(fd.get('analysisDate') || '').trim(),
        nextReview: String(fd.get('nextReview') || '').trim(),
        summary: String(fd.get('summary') || '').trim(),
        description: desc,
        buyThesis,
        sellThesis,
        note: desc || buyThesis[0] || ''
      };
      if (id) {
        const i = state.watchlist.findIndex(w => w.id === id);
        if (i >= 0) state.watchlist[i] = obj;
      } else {
        state.watchlist.push(obj);
      }
      saveState();
      closeModal();
      renderWatchlist();
      renderCalendar();
      showToast(`${obj.ticker} guardada en Watchlist`);
    }
  });

  // Topbar & static buttons
  document.getElementById('btnQuickAdd').addEventListener('click', () => {
    if (currentView === 'watchlist') openWatchModal();
    else if (currentView === 'diario') openJournalModal();
    else openPositionForm();
  });
  document.getElementById('btnUpdatePrices').addEventListener('click', () => openBulkPriceModal('positions'));
  document.getElementById('btnUpdateWatchPrices').addEventListener('click', () => openBulkPriceModal('watchlist'));
  document.getElementById('btnAddWatch').addEventListener('click', () => openWatchModal());
  document.getElementById('btnAddEntry').addEventListener('click', () => openJournalModal());
  document.getElementById('btnExportAllIcs').addEventListener('click', () => {
    const evs = buildCalendarEvents(calendarFilter).dated;
    downloadIcs(evs, `diario-inversion-${calendarFilter}-${todayISO()}.ics`);
  });
  document.getElementById('btnSyncPill').addEventListener('click', () => {
    if (syncCfg.token && syncCfg.gistId) pullFromGist(false);
    else switchView('sistema');
  });

  // Calculator live update
  document.getElementById('calcPrice').addEventListener('input', renderCalc);
  document.getElementById('calcValue').addEventListener('input', renderCalc);

  // Glossary live filter
  const glSearchEl = document.getElementById('glossarySearch');
  if (glSearchEl) {
    glSearchEl.addEventListener('input', () => {
      const q = glSearchEl.value.trim().toLowerCase();
      let visible = 0;
      document.querySelectorAll('#glossaryGrid .glossary-item').forEach(item => {
        const match = !q || item.textContent.toLowerCase().includes(q);
        item.classList.toggle('hidden', !match);
        if (match) visible++;
      });
      const emptyEl = document.getElementById('glossaryEmpty');
      if (emptyEl) emptyEl.classList.toggle('hidden', visible > 0);
    });
  }

  // Settings save
  document.getElementById('btnSaveSettings').addEventListener('click', () => {
    state.settings.indexedEur = parseFloat(document.getElementById('setIndexed').value) || 0;
    state.settings.cashEur = parseFloat(document.getElementById('setCash').value) || 0;
    state.settings.fxUsdToEur = parseFloat(document.getElementById('setFx').value) || 0.916;
    state.settings.maxWeightPct = parseFloat(document.getElementById('setMaxWeight').value) || 15;
    saveState();
    renderAll();
    showToast('Parámetros guardados');
  });

  // Cloud Sync controls
  document.getElementById('btnSyncConnect').addEventListener('click', async () => {
    const token = document.getElementById('syncToken').value.trim();
    const gistId = document.getElementById('syncGistId').value.trim();
    if (!token) { showToast('Introduce tu GitHub Token con permiso gist'); return; }
    syncCfg.token = token;
    syncCfg.gistId = gistId;
    saveSyncCfg();
    if (gistId) await pullFromGist(false);
    else await pushToGist(false);
  });

  document.getElementById('btnSyncPull').addEventListener('click', async () => {
    syncCfg.token = document.getElementById('syncToken').value.trim();
    syncCfg.gistId = document.getElementById('syncGistId').value.trim();
    saveSyncCfg();
    await pullFromGist(false);
  });

  document.getElementById('btnSyncCopySetup').addEventListener('click', async () => {
    if (!syncCfg.token || !syncCfg.gistId) {
      showToast('Primero conecta la sincronización en este dispositivo');
      return;
    }
    const snippet = `Token: ${syncCfg.token}\nGist ID: ${syncCfg.gistId}`;
    try {
      await navigator.clipboard.writeText(snippet);
      showToast('Token y Gist ID copiados (pégalos en tu móvil)');
    } catch (e) {
      prompt('Copia estos datos para configurarlos en tu móvil:', snippet);
    }
  });

  // Export / Import / Reset
  document.getElementById('btnExportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diario-inversion-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Copia JSON descargada');
  });

  document.getElementById('inputImportJson').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed || !Array.isArray(parsed.positions)) throw new Error('Formato inválido');
        state = parsed;
        saveState();
        renderAll();
        showToast('Diario importado correctamente');
      } catch (err) {
        showToast('El archivo JSON no es válido');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  document.getElementById('btnResetDemo').addEventListener('click', () => {
    if (confirm('¿Vaciar los datos locales de este navegador? (Tu Gist privado en GitHub no se borra al hacer esto.)')) {
      state = deepClone(DEFAULT_DATA);
      localStorage.removeItem(STORAGE_KEY);
      renderAll();
      showToast('Datos locales vaciados');
    }
  });

  // ESC closes modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  // --- Init ---
  renderAll();
  if (syncCfg.token && syncCfg.gistId) {
    setSyncUI('synced', syncCfg.lastSync ? `Nube · ${syncCfg.lastSync}` : 'Conectado');
    pullFromGist(true);
  } else {
    setSyncUI('local', 'Local');
  }
})();
