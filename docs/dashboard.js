'use strict';

const officialLeaderboardUrl = 'https://raw.githubusercontent.com/exofri/ensim-trade-center/main/docs/data/leaderboard.json';
const leaderboardRefreshMs = 60_000;
const series = [
  { id: 'clement', name: 'Clément', color: '--trace-own', width: 3 },
  { id: 'random_trader', name: 'Trader aléatoire', color: '--trace-trader', width: 1.7 },
  { id: 'random_buyer', name: 'Acheteur aléatoire', color: '--trace-buyer', width: 1.7 },
  { id: 'random_seller', name: 'Vendeur aléatoire', color: '--trace-seller', width: 1.7 },
];
const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const price = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Paris' });
const time = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'short', timeZone: 'Europe/Paris' });
const $ = (id) => document.getElementById(id);
const format = (formatter, value) => Number.isFinite(value) ? formatter.format(value) : '—';
const formatDate = (value) => date.format(new Date(value));
let data = { performance: [], decisions: [] };
let officialLeaderboard;
let leaderboardCheckedAt;
let leaderboardUnavailable = false;
let leaderboardRequest = null;
let logLimit = 20;
let points = [];
let plotBounds;
const priceChartObserver = new ResizeObserver((entries) => {
  for (const { target } of entries) target.redraw();
});

const themeButtons = [...document.querySelectorAll('[data-theme-choice]')];

function syncThemeButtons() {
  for (const button of themeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === document.documentElement.dataset.theme));
  }
}

for (const button of themeButtons) {
  button.addEventListener('click', () => {
    const theme = button.dataset.themeChoice;
    if (document.documentElement.dataset.theme === theme) return;
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('ensim-theme', theme); } catch {}
    syncThemeButtons();
    drawChart();
    for (const chart of document.querySelectorAll('.price-chart')) chart.redraw();
  });
}
syncThemeButtons();

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function orderBadge(signal) {
  const units = number.format(Math.abs(signal * 100));
  if (signal > 0) return element('span', `Acheter ${units}`, 'badge buy');
  if (signal < 0) return element('span', `Vendre ${units}`, 'badge sell');
  return element('span', 'Attendre', 'badge');
}

function withDrawdown(rows) {
  const peaks = {};
  return rows.map((row) => {
    const risk = {};
    for (const { id } of series) {
      const value = row.values[id];
      if (!Number.isFinite(value)) continue;
      peaks[id] = Math.max(peaks[id] ?? value, value);
      risk[id] = peaks[id] > 0 ? (value / peaks[id]) - 1 : 0;
    }
    return { ...row, risk };
  });
}

function renderLeaderboard() {
  const saved = data.leaderboard;
  const useOfficial = officialLeaderboard && (!saved || Date.parse(officialLeaderboard.at) >= Date.parse(saved.at));
  const leaderboard = useOfficial ? officialLeaderboard : saved;
  const rows = leaderboard?.rows ?? [];
  $('leaderboard-table').hidden = rows.length === 0;
  $('leaderboard-empty').hidden = !leaderboard || rows.length > 0;
  const ownPosition = rows.findIndex((entry) => entry.id === 'clement');
  $('leaderboard-position').hidden = ownPosition < 0;
  if (ownPosition >= 0) $('leaderboard-position').textContent = `Ton rang ${ownPosition + 1} sur ${rows.length}`;
  if (leaderboard) {
    const source = useOfficial ? 'Publié par le prof' : 'Dernier classement sauvegardé';
    $('leaderboard-note').textContent = `${source} · ${formatDate(leaderboard.at)} (Paris)`;
  } else if (officialLeaderboard === null) {
    $('leaderboard-note').textContent = 'Classement indisponible. Réessaie avec Actualiser.';
  }
  const check = $('leaderboard-check');
  check.hidden = !leaderboardCheckedAt && !leaderboardUnavailable;
  if (leaderboardUnavailable) {
    check.textContent = 'Le GitHub du prof ne répond pas pour le moment.';
  } else if (leaderboardCheckedAt) {
    check.textContent = `Dernière vérification à ${time.format(leaderboardCheckedAt)} (Paris)`;
  }

  $('leaderboard-rows').replaceChildren(...rows.map((entry, index) => {
    const own = entry.id === 'clement';
    const row = element('tr', undefined, own ? 'leaderboard-own' : undefined);
    const name = element('th', entry.name);
    name.scope = 'row';
    if (own || entry.baseline) name.append(element('span', own ? 'Toi' : 'Référence', 'badge leaderboard-label'));
    row.append(element('td', index + 1), name, element('td', format(number, entry.total_value)));
    return row;
  }));
}

async function fetchLeaderboard() {
  const url = new URL(officialLeaderboardUrl, window.location.href);
  url.searchParams.set('check', Date.now());
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  $('leaderboard-refresh').disabled = true;
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { leaderboard, generated_at: at } = await response.json();
    if (!Array.isArray(leaderboard) || !Number.isFinite(Date.parse(at))) throw new Error('Format du classement inattendu');
    if (!officialLeaderboard || Date.parse(at) >= Date.parse(officialLeaderboard.at)) {
      officialLeaderboard = { rows: leaderboard, at };
    }
    leaderboardCheckedAt = new Date();
    leaderboardUnavailable = false;
  } catch (error) {
    officialLeaderboard ??= null;
    leaderboardUnavailable = true;
    console.warn('Classement officiel indisponible', error);
  } finally {
    clearTimeout(timeout);
    $('leaderboard-refresh').disabled = false;
  }
  renderLeaderboard();
}

function refreshLeaderboard() {
  leaderboardRequest ??= fetchLeaderboard().finally(() => { leaderboardRequest = null; });
  return leaderboardRequest;
}

function renderPerformance() {
  const rows = withDrawdown(data.performance);
  const own = rows.filter((row) => Number.isFinite(row.values.clement));
  const last = own.at(-1);
  if (last) {
    const first = own[0];
    $('value').textContent = number.format(last.values.clement);
    $('return').textContent = first.values.clement > 0 ? percent.format(last.values.clement / first.values.clement - 1) : '—';
    $('return-note').textContent = `Depuis le tour ${first.turn}`;
    $('drawdown').textContent = percent.format(-Math.min(0, ...own.map((row) => row.risk.clement)));
  }
  $('cash').textContent = format(number, data.market?.cash);
  const lastRound = rows.at(-1);
  if (lastRound) $('market-round').textContent = `Tour ${lastRound.turn}`;
  $('legend').replaceChildren(...series.map(({ name, color }) => {
    const item = element('li');
    const swatch = element('span', undefined, 'swatch');
    swatch.style.background = `var(${color})`;
    swatch.setAttribute('aria-hidden', 'true');
    item.append(swatch, document.createTextNode(name));
    return item;
  }));
  const limit = Number($('chart-range').value);
  points = limit ? rows.slice(-limit) : rows;
  $('chart-empty').hidden = points.length > 0;
  $('chart').parentElement.hidden = points.length === 0;
  $('cursor').disabled = points.length < 2;
  $('cursor').max = Math.max(0, points.length - 1);
  $('cursor').value = $('cursor').max;
  drawChart();
}

function drawChart() {
  const measure = $('chart-mode').value === 'risk' ? 'risk' : 'values';
  const formatter = measure === 'risk' ? percent : number;
  $('chart-note').textContent = measure === 'risk' ? 'Écart par rapport au meilleur niveau observé jusque-là' : 'Valeurs du classement officiel';
  if (!points.length) return;
  const canvas = $('chart');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const pixelRatio = window.devicePixelRatio || 1;
  canvas.width = width * pixelRatio;
  canvas.height = height * pixelRatio;
  const ctx = canvas.getContext('2d');
  ctx.scale(pixelRatio, pixelRatio);
  const style = getComputedStyle(canvas);
  const themed = (name) => style.getPropertyValue(name).trim();
  const padding = { left: measure === 'values' ? 74 : 60, right: 18, top: 15, bottom: 30 };
  const spanX = width - padding.left - padding.right;
  const spanY = height - padding.top - padding.bottom;
  const firstTurn = points[0].turn;
  const lastTurn = points.at(-1).turn;
  const x = (turn) => padding.left + (lastTurn === firstTurn ? spanX / 2 : (turn - firstTurn) * spanX / (lastTurn - firstTurn));
  plotBounds = { x };
  const values = points.flatMap((row) => Object.values(row[measure])).filter(Number.isFinite);
  if (!values.length) {
    $('chart-point').textContent = 'Valeurs indisponibles pour cette mesure.';
    return;
  }
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (measure === 'risk') max = 0;
  const buffer = (max - min) * .05 || (measure === 'risk' ? .01 : 1);
  min -= buffer;
  if (measure !== 'risk') max += buffer;
  const y = (value) => padding.top + spanY * (max - value) / (max - min);

  ctx.font = `12px ${themed('--mono')}`;
  ctx.fillStyle = themed('--chart-muted');
  ctx.strokeStyle = themed('--chart-grid');
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let j = 0; j <= 4; j++) {
    const tick = max - (max - min) * j / 4;
    const ordinate = y(tick);
    ctx.beginPath();
    ctx.moveTo(padding.left, ordinate);
    ctx.lineTo(width - padding.right, ordinate);
    ctx.stroke();
    ctx.fillText(formatter.format(tick), padding.left - 8, ordinate);
  }
  const tickCount = Math.min(points.length, width < 480 ? 3 : 6);
  ctx.textAlign = 'center';
  for (let j = 0; j < tickCount; j++) {
    const index = tickCount === 1 ? 0 : Math.round(j * (points.length - 1) / (tickCount - 1));
    ctx.fillText(points[index].turn, x(points[index].turn), height - 14);
  }

  if (points.length > 1 && points.every((row) => Number.isFinite(row[measure].clement))) {
    const bottom = height - padding.bottom;
    const area = ctx.createLinearGradient(0, padding.top, 0, bottom);
    area.addColorStop(0, themed('--chart-glow'));
    area.addColorStop(1, themed('--chart-transparent'));
    ctx.fillStyle = area;
    ctx.beginPath();
    ctx.moveTo(x(firstTurn), bottom);
    for (const entry of points) ctx.lineTo(x(entry.turn), y(entry[measure].clement));
    ctx.lineTo(x(lastTurn), bottom);
    ctx.closePath();
    ctx.fill();
  }

  for (const { id, color, width: strokeWidth } of [...series].reverse()) {
    ctx.strokeStyle = themed(color);
    ctx.lineWidth = strokeWidth;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let active = false;
    for (const row of points) {
      const value = row[measure][id];
      if (!Number.isFinite(value)) { active = false; continue; }
      if (active) ctx.lineTo(x(row.turn), y(value));
      else ctx.moveTo(x(row.turn), y(value));
      active = true;
    }
    ctx.stroke();
  }

  const row = points[Number($('cursor').value)] ?? points.at(-1);
  ctx.strokeStyle = themed('--chart-cursor');
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.moveTo(x(row.turn), padding.top);
  ctx.lineTo(x(row.turn), height - padding.bottom);
  ctx.stroke();
  ctx.setLineDash([]);
  for (const { id, color } of series) {
    if (!Number.isFinite(row[measure][id])) continue;
    ctx.fillStyle = themed(color);
    ctx.beginPath();
    ctx.arc(x(row.turn), y(row[measure][id]), 4, 0, 2 * Math.PI);
    ctx.fill();
  }
  const selected = series.map(({ id, name }) => `${name} ${format(formatter, row[measure][id])}`);
  $('cursor').setAttribute('aria-valuetext', `Tour ${row.turn}`);
  $('chart-point').textContent = [`Tour ${row.turn}`, ...selected].join(' · ');
}

function productChart(product, entries) {
  const container = element('div', undefined, 'price-chart');
  const canvas = element('canvas');
  const readout = element('p', undefined, 'price-readout');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Prix et seuils de ${product}. Utilise les flèches du clavier pour explorer les tours.`);
  canvas.tabIndex = 0;
  container.append(canvas);
  let selected = entries.length - 1;
  let turnPosition;
  const traces = [
    { key: 'buy', color: '--trace-buy-limit', dash: [6, 4], width: 1.65 },
    { key: 'sell', color: '--trace-sell-limit', dash: [6, 4], width: 1.65 },
    { key: 'price', color: '--product-color', dash: [], width: 2 },
  ];
  const values = entries.flatMap((row) => traces.map(({ key }) => row[key])).filter(Number.isFinite);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const margin = (high - low) * .10 || Math.max(Math.abs(low) * .05, .05);

  function draw() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 65 || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    const style = getComputedStyle(canvas);
    const themed = (name) => style.getPropertyValue(name).trim();
    const left = 48;
    const right = width - 11;
    const top = 12;
    const bottom = height - 24;
    const firstTurn = entries[0].turn;
    const turnSpan = entries.at(-1).turn - firstTurn;
    turnPosition = (turn) => turnSpan ? left + (right - left) * (turn - firstTurn) / turnSpan : (left + right) / 2;
    const y = (value) => bottom - (bottom - top) * (value - low + margin) / (high - low + 2 * margin);

    function horizontal(at, color) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(left, at);
      ctx.lineTo(right, at);
      ctx.stroke();
    }

    ctx.font = `11px ${themed('--mono')}`;
    ctx.fillStyle = themed('--chart-muted');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 4; i++) {
      const value = (high + margin) - (high - low + 2 * margin) * i / 3;
      horizontal(y(value), themed('--chart-grid'));
      ctx.fillText(number.format(value), left - 6, y(value));
    }
    ctx.textAlign = 'center';
    const ticks = width < 450 ? 3 : 6;
    const tickIndices = new Set(Array.from({ length: ticks }, (_, i) => Math.round(i * (entries.length - 1) / (ticks - 1))));
    for (const i of tickIndices) {
      ctx.fillText(entries[i].turn, turnPosition(entries[i].turn), height - 10);
    }
    ctx.lineJoin = 'round';
    for (const trace of traces) {
      ctx.strokeStyle = themed(trace.color);
      ctx.setLineDash(trace.dash);
      ctx.lineWidth = trace.width;
      ctx.beginPath();
      let previous;
      for (const row of entries) {
        const value = row[trace.key];
        if (!Number.isFinite(value)) { previous = undefined; continue; }
        const x = turnPosition(row.turn);
        if (previous === undefined) {
          ctx.moveTo(x, y(value));
        } else {
          if (trace.key !== 'price') ctx.lineTo(x, y(previous));
          ctx.lineTo(x, y(value));
        }
        previous = value;
      }
      ctx.stroke();
    }

    const row = entries[selected];
    const x = turnPosition(row.turn);
    ctx.strokeStyle = themed('--chart-cursor');
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const { key, color } of traces) {
      if (!Number.isFinite(row[key])) continue;
      ctx.beginPath();
      ctx.arc(x, y(row[key]), key === 'price' ? 4 : 3, 0, 2 * Math.PI);
      ctx.fillStyle = themed(color);
      ctx.fill();
    }
    readout.textContent = `Tour ${row.turn} · Prix ${price.format(row.price)} · Achat ≤ ${format(price, row.buy)} · Vente ≥ ${format(price, row.sell)}`;
  }

  canvas.addEventListener('pointermove', (event) => {
    if (!turnPosition) return;
    const cursor = event.clientX - canvas.getBoundingClientRect().left;
    const nearest = entries.reduce((best, row, i) =>
      Math.abs(turnPosition(row.turn) - cursor) < Math.abs(turnPosition(entries[best].turn) - cursor) ? i : best, 0);
    if (nearest !== selected) { selected = nearest; draw(); }
  });
  canvas.addEventListener('pointerleave', () => { selected = entries.length - 1; draw(); });
  canvas.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') selected = 0;
    else if (event.key === 'End') selected = entries.length - 1;
    else selected = Math.max(0, Math.min(entries.length - 1, selected + (event.key === 'ArrowLeft' ? -1 : 1)));
    draw();
  });
  container.redraw = draw;
  priceChartObserver.observe(container);
  return [container, readout];
}

function sellDistance(entry) {
  if (entry.signal < 0 && entry.mode === 'direct_sale') return 'Prix au-dessus du seuil · Vente du surplus.';
  if (entry.signal < 0) return 'Seuil atteint au tour précédent · Vente confirmée par la baisse.';
  if (!Number.isFinite(entry.sell_limit) || entry.price <= 0) return 'Seuil de vente indisponible.';
  const gap = entry.sell_limit - entry.price;
  if (gap <= 0) return 'Seuil atteint · Voir le motif du signal.';
  return `Encore +${price.format(gap)} (+${percent.format(gap / entry.price)}) pour atteindre le seuil de vente.`;
}

function renderSignals() {
  const last = data.decisions.at(-1);
  if (!last) return;
  priceChartObserver.disconnect();
  $('signals-note').textContent = `Tour ${last.turn} · calcul du ${formatDate(last.at)}`;
  const maxRows = Number($('price-range').value);
  const history = data.market?.prices ?? [];
  const start = maxRows ? Math.max(0, history.length - maxRows) : 0;
  const recent = history.slice(start);
  $('signals').replaceChildren(...Object.entries(last.products).map(([product, entry]) => {
    const card = element('article', undefined, 'card signal-card');
    card.dataset.product = product;
    const heading = element('div', undefined, 'signal-header');
    const name = element('div', undefined, 'product-heading');
    const mark = element('span', product, 'product-mark');
    mark.setAttribute('aria-hidden', 'true');
    name.append(mark, element('h3', `Produit ${product}`));
    heading.append(name, orderBadge(entry.signal));
    const stock = element('p', 'Stock détenu · ', 'stock-line');
    stock.append(element('strong', `${format(number, data.market?.stocks?.[product])} unités`));
    const values = element('dl', undefined, 'signal-values');
    const indicators = [['Prix', entry.price]];
    if (entry.mode !== 'liquidation') indicators.push(['Achat ≤', entry.buy_limit], ['Vente ≥', entry.sell_limit]);
    for (const [name, value] of indicators) {
      const pair = element('div');
      pair.append(element('dt', name), element('dd', format(price, value)));
      values.append(pair);
    }
    const details = element('div', undefined, 'product-details');
    details.append(heading, stock, values);
    if (entry.mode === 'liquidation') details.append(element('p', 'Vente continue', 'sell-gap'));
    else details.append(element('p', sellDistance(entry), 'sell-gap'));
    details.append(element('p', entry.reason, 'signal-reason'));
    card.append(details);
    const thresholds = data.market?.thresholds?.[product];
    const rows = recent.map((row, index) => ({
      turn: row.turn,
      price: row[product],
      buy: thresholds?.buy[start + index],
      sell: thresholds?.sell[start + index],
    })).filter((row) => Number.isFinite(row.price));
    if (rows.length) {
      const plot = element('div', undefined, 'product-plot');
      plot.append(...productChart(product, rows));
      card.append(plot);
    }
    return card;
  }));
}

function renderJournal() {
  const productFilter = $('product-filter').value;
  const entries = [...data.decisions].reverse().flatMap((decision) =>
    Object.entries(decision.products)
      .filter(([product]) => !productFilter || product === productFilter)
      .map(([product, values]) => ({ ...values, product, turn: decision.turn, at: decision.at })));
  $('journal').replaceChildren(...entries.slice(0, logLimit).map((entry) => {
    const row = element('tr');
    const order = element('td');
    order.append(orderBadge(entry.signal));
    row.append(element('td', entry.turn), element('td', formatDate(entry.at)), element('td', entry.product), order, element('td', entry.reason));
    return row;
  }));
  $('journal-empty').hidden = entries.length > 0;
  $('show-more').hidden = entries.length <= logLimit;
}

async function refresh() {
  $('refresh').disabled = true;
  const leaderboardReady = refreshLeaderboard();
  $('status').classList.remove('error');
  $('status').textContent = 'Chargement des données…';
  try {
    const response = await fetch('./data/observations.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const snapshot = await response.json();
    if (!Array.isArray(snapshot.performance) || !Array.isArray(snapshot.decisions)) throw new Error('Format inattendu');
    data = snapshot;
    renderLeaderboard();
    renderPerformance();
    renderSignals();
    renderJournal();
    const last = data.performance.at(-1);
    $('status').textContent = last ? `Relevé marché du ${formatDate(last.at)} (Paris)` : 'En attente du premier relevé.';
  } catch (error) {
    $('status').classList.add('error');
    $('status').textContent = 'Impossible de charger les données. Réessaie avec Actualiser.';
    console.error(error);
  } finally {
    await leaderboardReady;
    $('refresh').disabled = false;
  }
}

$('refresh').addEventListener('click', refresh);
$('leaderboard-refresh').addEventListener('click', refreshLeaderboard);
function refreshVisibleLeaderboard() {
  if (document.visibilityState === 'visible') refreshLeaderboard();
}
document.addEventListener('visibilitychange', refreshVisibleLeaderboard);
setInterval(refreshVisibleLeaderboard, leaderboardRefreshMs);
$('chart-mode').addEventListener('change', drawChart);
$('chart-range').addEventListener('change', renderPerformance);
$('price-range').addEventListener('change', renderSignals);
$('cursor').addEventListener('input', drawChart);
$('chart').addEventListener('pointermove', (event) => {
  if (!plotBounds || !points.length) return;
  const pointerX = event.clientX - $('chart').getBoundingClientRect().left;
  const nearest = points.reduce((best, row, i) =>
    Math.abs(plotBounds.x(row.turn) - pointerX) < Math.abs(plotBounds.x(points[best].turn) - pointerX) ? i : best, 0);
  if (nearest !== Number($('cursor').value)) {
    $('cursor').value = nearest;
    drawChart();
  }
});
$('product-filter').addEventListener('change', () => { logLimit = 20; renderJournal(); });
$('show-more').addEventListener('click', () => { logLimit += 20; renderJournal(); });
new ResizeObserver(drawChart).observe($('chart').parentElement);
refresh();
