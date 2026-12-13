import * as E from './engine.js';

const KEY = 'margin.state';
const PREV = 'margin.prev';
const VERSION = '2.0.1';

let S = null;               // app state
let bootError = null;       // { kind, raw }
let setupToken = null;      // from #s= in the URL
let lastToday = null;
let saveFailed = false;
const ui = { tab: 'today', logFilter: 'all', logQuery: '', logLimit: 120, laterBackup: false, setupStep: null, setupData: null };

/* ---------------- environment ---------------- */
const params = new URLSearchParams(location.search);
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
function today() { return (isLocal && params.get('today')) || E.todayISO(); }
function hourNow() { return isLocal && params.get('hour') ? Number(params.get('hour')) : new Date().getHours(); }
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------------- dom helpers ---------------- */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
function put(el, ...kids) { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false)); return el; }
const NS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of kids) if (c) el.append(c);
  return el;
}
const icon = {
  plus: () => sv('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round' }, sv('path', { d: 'M12 5v14M5 12h14' })),
  back: () => sv('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, sv('path', { d: 'M9 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5-6z' }), sv('path', { d: 'M12 10l4 4m0-4l-4 4' })),
  share: () => sv('svg', { class: 'share-glyph', viewBox: '0 0 16 20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, sv('path', { d: 'M8 1v11M4.5 4.5L8 1l3.5 3.5' }), sv('path', { d: 'M5 8H2.5v10.5h11V8H11' })),
};
const dots = () => h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
const money = (p, o) => E.fmt(p, o);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

/* ---------------- storage ---------------- */
function load() {
  let raw;
  try { raw = localStorage.getItem(KEY); } catch { bootError = { kind: 'blocked' }; return; }
  if (!raw) { S = E.emptyState(); return; }
  try { S = E.validateState(JSON.parse(raw)); return; } catch { /* fall through */ }
  try {
    const prev = localStorage.getItem(PREV);
    if (prev) { S = E.validateState(JSON.parse(prev)); toastLater('Recovered your data from the last good save.'); return; }
  } catch { /* fall through */ }
  bootError = { kind: 'corrupt', raw };
}
function save() {
  try {
    const json = JSON.stringify(S);
    const old = localStorage.getItem(KEY);
    let oldOk = false; try { oldOk = !!old && !!JSON.parse(old).v; } catch { oldOk = false; }
    if (oldOk && old !== json) localStorage.setItem(PREV, old);
    else if (!oldOk) localStorage.setItem(PREV, json); // always keep a good fallback copy
    localStorage.setItem(KEY, json);
    saveFailed = false;
    return true;
  } catch {
    saveFailed = true;
    toast('This phone wouldn’t let Margin save. Make a backup from the menu.');
    return false;
  }
}
let pendingToast = null;
function toastLater(msg) { pendingToast = msg; }

// Every change goes through commit(): it saves, re-renders and offers Undo.
function commit(mutate, message, { undo = true, celebrate = false, react = null } = {}) {
  const before = JSON.stringify(S);
  mutate();
  const queued = [];
  if (S.plan && S.meta.reactions && (celebrate || react)) {
    const prev = E.validateState(JSON.parse(before));
    if (react) { const r = react(prev); if (r) queued.push(r); }
    if (celebrate) for (const d of E.clearedDebts(prev, S)) { S.meta.fx.debts[d.id] = 1; queued.push({ kind: 'debt', debt: d }); }
  }
  if (!save()) { S = E.validateState(JSON.parse(before)); render(); return; }
  const after = JSON.stringify(S);
  render();
  queued.forEach(showReaction);
  if (message) toast(message, undo ? () => {
    if (JSON.stringify(S) !== after) { toast('Too late to undo that one.'); return; }
    S = E.validateState(JSON.parse(before)); save(); render(); toast('Undone.');
  } : null);
}

/* ---------------- toast ---------------- */
let toastTimer = null;
function toast(msg, onUndo = null) {
  const root = document.getElementById('toast-root');
  root.replaceChildren();
  clearTimeout(toastTimer);
  const el = h('div', { class: 'toast', role: 'status' }, h('div', { class: 'msg', text: msg }),
    onUndo && h('button', { text: 'Undo', onclick: () => { root.replaceChildren(); clearTimeout(toastTimer); onUndo(); } }));
  root.append(el);
  toastTimer = setTimeout(() => root.replaceChildren(), onUndo ? 4000 : 3000);
}

/* ---------------- sheets ---------------- */
let currentSheet = null;
function openSheet(title, build, { onClose } = {}) {
  closeSheet(true);
  document.getElementById('toast-root').replaceChildren();
  const root = document.getElementById('sheet-root');
  const backdrop = h('div', { class: 'backdrop' });
  const body = h('div', { class: 'body' });
  const actionsEl = h('div', { class: 'head-acts' });
  const head = h('div', { class: 'head' }, h('h3', { text: title }), h('div', { class: 'head-r' }, actionsEl, h('button', { class: 'btn quiet', text: 'Close', onclick: () => close() })));
  const grab = h('div', { class: 'grab', 'aria-hidden': 'true' }, h('i'));
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, grab, head, body);
  let closed = false;
  function close(instant = false) {
    if (closed) return; closed = true;
    currentSheet = null;
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
    if (instant || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { backdrop.remove(); sheet.remove(); return; }
    sheet.classList.add('closing'); backdrop.classList.add('closing');
    setTimeout(() => { backdrop.remove(); sheet.remove(); }, 200);
  }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('click', () => close());
  // drag down to close
  let y0 = null, dy = 0;
  grab.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; dy = 0; }, { passive: true });
  grab.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = `translateY(${dy}px)`; }, { passive: true });
  grab.addEventListener('touchend', () => { if (dy > 90) close(); else sheet.style.transform = ''; y0 = null; });
  const api = { close, body, setTitle: (t) => { head.firstChild.textContent = t; }, setActions: (els) => { actionsEl.replaceChildren(...(els || [])); }, refresh: () => { const y = body.scrollTop; body.replaceChildren(); build(body, api); body.scrollTop = y; } };
  build(body, api);
  root.append(backdrop, sheet);
  currentSheet = api;
  return api;
}
function closeSheet(instant) { if (currentSheet) currentSheet.close(instant); }

/* ---------------- render root ---------------- */
function render() {
  lastToday = today();
  const app = document.getElementById('app');
  const keepScroll = app.dataset.tab === ui.tab ? window.scrollY : 0;
  app.replaceChildren();
  if (bootError) { app.append(recoveryScreen()); return; }
  if (setupToken && ui.setupStep) { app.append(setupScreen()); return; }
  if (!S.plan) { app.append(welcomeScreen()); return; }
  app.dataset.tab = ui.tab;
  const screens = { today: () => (E.planStarted(S, today()) ? monthScreen() : todayScreen()), spare: spareScreen, plan: planScreen, road: roadScreen, log: logScreen };
  app.append((screens[ui.tab] || screens.today)(), tabBar());
  window.scrollTo(0, keepScroll);
  if (pendingToast) { toast(pendingToast); pendingToast = null; }
}

function tabBar() {
  const tab = (id, label) => h('button', { class: 'tab' + (ui.tab === id ? ' on' : ''), text: label, 'aria-current': ui.tab === id ? 'page' : null, onclick: () => { if (ui.tab !== id) { ui.tab = id; if (id !== 'log') ui.logFilter = 'all'; render(); window.scrollTo(0, 0); } } });
  return h('nav', { class: 'tabs', 'aria-label': 'Sections' }, h('div', { class: 'in' },
    tab('today', E.planStarted(S, today()) ? 'Month' : 'Today'), tab('spare', 'Spare'),
    h('button', { class: 'plus', 'aria-label': 'Add spending', onclick: () => openAdd() }, icon.plus()),
    tab('log', 'Log'), h('button', { class: 'tab', text: 'More', onclick: openMenu })));
}

function topline(text) {
  return h('div', { class: 'topline' }, h('div', { class: 'eyebrow', text }),
    h('button', { class: 'iconbtn', 'aria-label': 'Menu', onclick: openMenu }, dots()));
}

/* ================= TODAY ================= */
function todayScreen() {
  const t = today();
  const started = E.planStarted(S, t);
  const sf = E.safeToSpend(S, t);
  const scr = h('main', { class: 'screen' });
  put(scr, topline(E.longDate(t)));
  if (sf.mode === 'warmup' && sf.unset) put(scr, warmupSetup(sf));
  else put(scr, hero(sf, t));
  put(scr, ...actionCards(t, started));
  put(scr, ...bucketsBlock(t, started));
  put(scr, roadTeaser(t));
  const n = E.streak(S, t);
  if (n >= 2) put(scr, h('p', { class: 'muted', style: { textAlign: 'center', fontSize: '13px', marginTop: '28px' }, text: `${n} days logged in a row` }));
  return scr;
}

function hero(sf, t) {
  const over = sf.leftToday < 0;
  const wrap = h('section', { class: 'hero' });
  put(wrap, h('div', { class: 'label', text: over ? 'Over today’s share by' : 'Safe to spend today' }));
  const tag = sf.delta ? h('span', { class: 'delta-tag num ' + (sf.delta > 0 ? 'up' : 'down'), title: sf.delta > 0 ? 'More than yesterday: unspent money rolls forward' : 'Less than yesterday: yesterday’s spending is spread over the days left', text: (sf.delta > 0 ? '+' : '−') + money(Math.abs(sf.delta)) }) : null;
  put(wrap, h('div', { class: 'big num' + (over ? ' over' : '') }, h('span', { text: money(Math.abs(sf.leftToday)) }), h('span', { class: 'cur', text: 'EGP' }), tag));
  let line;
  if (sf.mode === 'cycle') {
    line = sf.cycleLeft >= 0
      ? h('div', {}, h('b', { class: 'num', text: money(sf.cycleLeft) }), ` flexible left until payday, ${E.shortDate(sf.cycle.nextPayday)}.`)
      : h('div', {}, h('b', { class: 'num', text: money(-sf.cycleLeft) }), ' over the flexible budget this cycle.');
  } else {
    line = sf.cycleLeft >= 0
      ? h('div', {}, h('b', { class: 'num', text: money(sf.cycleLeft) }), ` left until your plan starts, ${E.shortDate(sf.planStart)}. `, h('button', { class: 'link', text: 'Change', onclick: editWarmup }))
      : h('div', {}, h('b', { class: 'num', text: money(-sf.cycleLeft) }), ' past what you set aside until payday. ', h('button', { class: 'link', text: 'Change', onclick: editWarmup }));
  }
  put(wrap, h('div', { class: 'sub' }, line));
  let start, end;
  if (sf.mode === 'cycle') { start = sf.cycle.start; end = sf.cycle.end; } else { start = S.warmup.setOn; end = E.addDays(sf.planStart, -1); }
  const len = Math.max(1, E.daysBetween(start, end) + 1);
  const idx = Math.min(len - 1, Math.max(0, E.daysBetween(start, t)));
  const ruler = h('div', { class: 'ruler', 'aria-hidden': 'true' }, h('div', { class: 'track' }));
  const done = h('div', { class: 'done' }); done.style.width = `${(idx / len) * 100}%`; ruler.append(done);
  if (len <= 40) for (let i = 1; i < len; i++) { const tk = h('div', { class: 'tick' }); tk.style.left = `${(i / len) * 100}%`; ruler.append(tk); }
  const now = h('div', { class: 'now' }); now.style.left = `calc(${((idx + 0.5) / len) * 100}% - 1px)`; ruler.append(now);
  put(wrap, ruler, h('div', { class: 'ruler-cap' },
    h('span', { text: sf.mode === 'cycle' ? `Day ${sf.cycle.dayIndex} of ${sf.cycle.length}` : 'Until payday' }),
    h('span', { text: `${plural(sf.daysLeft, 'day', 'days')} left` })));
  return wrap;
}

function warmupSetup(sf) {
  const wrap = h('section', { class: 'hero' });
  const input = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'e.g. 6,000', autocomplete: 'off', 'aria-label': 'Money left until payday' });
  const err = h('div', { class: 'errmsg' });
  const set = () => {
    const p = E.parseAmount(input.value);
    if (p == null) { err.textContent = 'Type an amount, like 6000.'; return; }
    commit(() => { S.warmup = { amount: p, setOn: today() }; S.meta.fx.lastSeen = today(); }, 'Set. Your daily share is ready.');
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') set(); });
  put(wrap,
    h('div', { class: 'label', text: 'Before your plan starts' }),
    h('h1', { class: 'title', text: `Your plan starts on payday, ${E.longDate(sf.planStart)}.` }),
    h('p', { class: 'lede', text: 'Until then, how much money do you have left to spend? Count everything — fuel and groceries too.' }),
    h('div', { class: 'field' }, input),
    err,
    h('button', { class: 'btn ink wide', text: 'Show my daily share', onclick: set }),
  );
  return wrap;
}
function editWarmup() {
  amountSheet({ title: 'Money until payday', label: 'Left to spend until your plan starts', initial: S.warmup ? S.warmup.amount : null, hint: 'Count from today. Spending you log from today on comes out of this.', confirm: 'Update' }, (p) => {
    commit(() => { S.warmup = { amount: p, setOn: today() }; }, 'Updated.');
  });
}

function card(cls, k, t, d, acts) {
  return h('div', { class: 'card ' + (cls || '') },
    k && h('div', { class: 'k', text: k }),
    t && h('div', { class: 't num', text: t }),
    d && h('div', { class: 'd' }, d),
    acts && acts.length ? h('div', { class: 'acts' }, acts) : null);
}

// Cards only for things that need a decision. At most two at a time, most important first.
function actionCards(t, started) {
  const out = [];
  if (saveFailed) out.push(card('red', 'Not saved', 'Margin couldn’t save on this phone', 'Your last change may be lost if you close the app. Make a backup now.', [h('button', { class: 'btn ink', text: 'Back up now', onclick: exportBackup })]));
  const queue = [];
  for (const task of E.pendingTasks(S)) {
    const until = E.daysBetween(t, task.due);
    if (until > 3) continue;
    const when = until > 1 ? `Due in ${until} days · ${E.shortDate(task.due)}` : until === 1 ? 'Due tomorrow' : until === 0 ? 'Due today' : `Overdue since ${E.shortDate(task.due)}`;
    queue.push(card(until < 0 ? 'red' : '', when, `${task.title} · ${money(task.amount)} EGP`,
      task.from === 'savings' ? `Pay this from your savings (${money(E.savingsBalance(S))} EGP).` : 'Pay this from this cycle’s money.',
      [h('button', { class: 'btn ink', text: 'Mark as paid', onclick: () => payTask(task) })]));
  }
  if (started && S.meta.paidAsk !== t) {
    const c = E.cycleInfo(S, t);
    if (c.daysLeft <= 5) {
      queue.push(card('', 'Payday', 'Got paid already?', `Your new month starts ${c.daysLeft === 1 ? 'tomorrow' : `on ${E.shortDate(c.nextPayday)}`}. If your salary came early, start it from the day it landed.`, [
        h('button', { class: 'btn ink', text: 'I got paid', onclick: openPaidOn }),
        h('button', { class: 'btn quiet', text: 'Not yet', onclick: () => commit(() => { S.meta.paidAsk = t; }, null) }),
      ]));
    }
  }
  if (started) {
    const c = E.cycleInfo(S, t);
    const pk = E.prevKey(c.key);
    if (pk >= S.plan.startKey && !S.sweeps[pk] && c.dayIndex <= 10) {
      const ps = E.cycleStart(S, pk), pe = E.cycleEnd(S, pk);
      const pool = E.budgetFor(S, pk).lifestyle;
      const spent = E.entriesBetween(S, ps, pe).filter((e) => E.isLifestyleEntry(S, e)).reduce((a, e) => a + e.amount, 0) + E.fixedOverage(S, pk, pe);
      const counted = pool - spent;
      const edited = S.sweepEdits[pk] != null;
      const left = edited ? S.sweepEdits[pk] : counted;
      const change = h('button', { class: 'btn quiet', text: 'Change amount', onclick: () => editLeftover(pk, counted, left) });
      const dismiss = (label, cls) => h('button', { class: 'btn ' + cls, text: label, onclick: () => commit(() => { S.sweeps[pk] = 'dismissed'; }, null) });
      const note = edited ? ` You changed this from ${money(Math.max(0, counted))} EGP.` : '';
      if (left > 0) {
        const toDebt = E.totalDebt(S) > 0;
        queue.push(card('green', 'Last cycle', `You finished with ${money(left)} EGP unspent`, (toDebt ? 'Put it toward your debt? It brings the debt-free date closer.' : 'Move it to savings so it doesn’t drift away?') + note, [
          h('button', { class: 'btn green', text: toDebt ? 'Put toward debt' : 'Move to savings', onclick: () => sweep(pk, left, toDebt) }),
          dismiss('Keep it', 'quiet'), change,
        ]));
      } else if (edited) {
        queue.push(card('', 'Last cycle', 'Nothing left over', 'Fair enough. This cycle is a clean slate.' + note, [dismiss('Got it', 'line'), change]));
      } else if (left < 0) {
        queue.push(card('', 'Last cycle', `${money(-left)} EGP over the flexible budget`, 'That’s okay. This cycle is a clean slate — the daily share keeps you on track.', [
          dismiss('Got it', 'line'), change,
        ]));
      }
    }
  }
  const hasToday = S.entries.some((e) => e.date === t) || S.checkins[t];
  if (hourNow() >= 18 && !hasToday && E.tracking(S, t)) {
    queue.push(card('', 'Evening check-in', 'Anything you spent today?', 'Cash counts too — takeout, coffee, a ride.', [
      h('button', { class: 'btn ink', text: 'Add spending', onclick: () => openAdd() }),
      h('button', { class: 'btn line', text: 'Nothing today', onclick: () => commit(() => { S.checkins[t] = 'none'; }, null, {
        react: () => { if (!E.tracking(S, t) || E.flexSpentOn(S, t) !== 0 || S.meta.fx.nospend[t]) return null; S.meta.fx.nospend[t] = 1; return { kind: 'nospend', when: 'today' }; },
      }) }),
    ]));
  }
  const lb = S.meta.lastBackup;
  if (!ui.laterBackup && S.entries.length >= 10 && (!lb || Date.now() - lb > 14 * 864e5)) {
    queue.push(card('', 'Keep it safe', 'Back up your log', 'Everything lives only on this phone. A backup saves a copy to your Files.', [
      h('button', { class: 'btn ink', text: 'Back up now', onclick: exportBackup }),
      h('button', { class: 'btn quiet', text: 'Later', onclick: () => { ui.laterBackup = true; render(); } }),
    ]));
  }
  if (isIOS() && !isStandalone()) {
    queue.push(card('', 'Make it an app', 'Add Margin to your Home Screen', 'It opens full screen, works offline, and Safari won’t tidy away your data.', [h('button', { class: 'btn line', text: 'Show me how', onclick: openSetupTips })]));
  }
  return out.concat(queue.slice(0, 2));
}

// The cycle at a glance: every bucket with planned / left, and the action right on its row.
// Before payday it shows the first cycle as a preview.
function bucketsBlock(t, live) {
  const key = live ? E.cycleKeyFor(S, t) : S.plan.startKey;
  const c = live ? E.cycleInfo(S, t) : null;
  const all = live ? E.buckets(S, key, t) : E.activeLines(S, key).filter((l) => l.amount > 0).map((l) => ({ line: l, planned: l.amount, spent: 0, left: l.amount, over: 0, paid: l.kind === 'bill' ? false : null }));
  const pace = c ? (c.dayIndex - 0.5) / c.length : 0;
  const goLog = (id) => () => { ui.tab = 'log'; ui.logFilter = id; render(); window.scrollTo(0, 0); };
  const bar = (pct, over, green, showPace) => {
    const b = h('div', { class: 'bar' + (over ? ' r' : green ? ' g' : '') }, h('i'));
    b.firstChild.style.width = `${Math.min(1, Math.max(0, pct)) * 100}%`;
    if (showPace) { const pm = h('span', { class: 'pace' }); pm.style.left = `${pace * 100}%`; b.append(pm); }
    return b;
  };
  const rowEl = ({ name, right, small, tone, pct, green, showPace, onTap, action }) =>
    h('div', { class: 'env' + (action ? ' has-act' : '') },
      h(onTap ? 'button' : 'div', { class: 'env-main', onclick: onTap || null },
        h('div', { class: 'top' }, h('span', { class: 'name', text: name }),
          h('span', { class: 'left num' + (tone ? ' ' + tone : '') }, right, small ? h('small', { text: small }) : null)),
        bar(pct, tone === 'over', green, showPace)),
      action || null);
  const bucketRow = (bk) => {
    const l = bk.line;
    const isBill = l.kind === 'bill';
    let right, small, tone = '', action = null;
    if (!live) { right = money(l.amount); small = isBill ? 'a month' : 'for the month'; }
    else if (isBill) {
      if (!bk.paid) {
        const due = E.billDue(S, l, key);
        right = money(l.amount); small = due <= t ? 'due now' : `due ${E.shortDate(due)}`;
        if (due <= t) action = h('button', { class: 'btn line act', text: 'Paid', onclick: () => payBill(key, l) });
      } else if (bk.over > 0) { right = money(bk.over); small = 'over · from flexible'; tone = 'over'; }
      else { right = 'Paid'; small = bk.left > 0 ? `${money(bk.left)} under` : money(bk.spent); tone = 'ok'; }
    } else if (bk.over > 0) { right = money(bk.over); small = l.group === 'fixed' ? 'over · from flexible' : 'over'; tone = 'over'; }
    else { right = money(bk.left); small = `left of ${money(l.amount)}`; }
    const pct = !live ? 0 : l.amount > 0 ? bk.spent / l.amount : (bk.spent > 0 ? 1 : 0);
    return rowEl({ name: l.name, right, small, tone, pct, green: isBill, showPace: live && !isBill && l.amount > 0, onTap: live ? (isBill ? () => payBillAmount(key, l) : goLog(l.id)) : null, action });
  };
  const flexible = all.filter((b) => b.line.group === 'lifestyle');
  const essential = all.filter((b) => b.line.group === 'fixed' && b.line.kind === 'envelope');
  const bills = all.filter((b) => b.line.kind === 'bill');
  const sum = (arr, f) => arr.reduce((a, b) => a + f(b), 0);
  const head = (title, arr) => {
    const left = sum(arr, (b) => b.left);
    const txt = !live ? money(sum(arr, (b) => b.planned)) : left >= 0 ? `${money(left)} left` : `${money(-left)} over`;
    return h('h2', { class: 'sec' }, title, h('span', { class: 'r num' + (live && left < 0 ? ' neg' : ' muted'), text: txt }));
  };
  const frag = [];
  const L = (rows) => h('div', { class: 'list' + (live ? '' : ' is-preview') }, rows);
  if (!live) {
    const sd = E.cycleStart(S, key);
    const days = E.daysBetween(t, sd);
    frag.push(h('div', { class: 'preview-head' },
      h('div', { class: 'eyebrow', text: days === 1 ? 'From tomorrow' : `From payday · in ${days} days` }),
      h('h2', { class: 'preview-title', text: `Your first cycle starts ${E.shortDate(sd)}` }),
      h('p', { class: 'why', style: { margin: '6px 0 0' }, text: `This is how your ${money(E.budgetFor(S, key).income)} EGP will split. Until then, what you log comes out of your money until payday.` })));
  }
  if (flexible.length) frag.push(head('Flexible', flexible), L(flexible.map(bucketRow)));
  if (live) {
    const known = new Set(all.map((b) => b.line.id));
    const orphan = E.entriesBetween(S, c.start, t).filter((e) => !known.has(e.lineId) && !E.lineById(S, e.lineId)).reduce((a, e) => a + e.amount, 0);
    if (orphan) frag.push(h('p', { class: 'why', style: { marginTop: '8px' }, text: `${money(orphan)} EGP logged to buckets you’ve since removed counts as flexible spending.` }));
  }
  if (essential.length) frag.push(head('Essentials', essential), L(essential.map(bucketRow)));
  if (bills.length) {
    let right;
    if (!live) right = h('span', { class: 'r muted num', text: money(sum(bills, (b) => b.planned)) });
    else {
      const dueNow = bills.filter((b) => !b.paid && E.billDue(S, b.line, key) <= t);
      right = dueNow.length > 1
        ? h('button', { class: 'r link', text: 'Mark all paid', onclick: () => payBills(key, dueNow.map((b) => b.line)) })
        : h('span', { class: 'r muted num', text: `${bills.filter((b) => b.paid).length} of ${bills.length} paid` });
    }
    frag.push(h('h2', { class: 'sec' }, 'Bills', right), L(bills.map(bucketRow)));
  }
  // debt & savings
  const mv = E.cycleMoneyMoves(S, key);
  const rows = [];
  if (!live) {
    for (const x of E.pendingTasks(S).filter((x) => x.due <= E.cycleEnd(S, key))) rows.push(rowEl({ name: x.title, right: money(x.amount), small: `${x.from === 'savings' ? 'from savings' : ''} · ${E.shortDate(x.due)}`.replace(/^ · /, ''), pct: 0 }));
    if (mv.debtTarget > 0) rows.push(rowEl({ name: 'Toward your debt', right: money(mv.debtTarget), small: 'for the month', pct: 0 }));
    if (mv.saveTarget > 0) rows.push(rowEl({ name: 'To savings', right: money(mv.saveTarget), small: 'for the month', pct: 0 }));
  } else {
    if (mv.debtTarget > 0 || mv.paidFromCycle > 0) {
      const left = mv.debtTarget - mv.paidFromCycle;
      const first = E.debtsOrdered(S).find((d) => E.debtBalance(S, d) > 0);
      rows.push(rowEl({ name: 'Toward your debt', right: left > 0 ? money(left) : 'Done', small: left > 0 ? (first ? `to ${E.lcName(first.name)}` : `to go of ${money(mv.debtTarget)}`) : `${money(mv.paidFromCycle)} this cycle`, tone: left > 0 ? '' : 'ok', pct: mv.debtTarget ? mv.paidFromCycle / mv.debtTarget : 1, green: true,
        onTap: () => amountSheet({ title: 'Toward your debt', label: 'How much did you pay?', initial: left > 0 ? left : null, confirm: 'Save payment' }, (p) => payDebt(p, 'cycle')),
        action: left > 0 ? h('button', { class: 'btn line act', text: 'Done', onclick: () => payDebt(left, 'cycle') }) : null }));
    }
    if (mv.saveTarget > 0 || mv.savedFromCycle > 0) {
      const left = mv.saveTarget - mv.savedFromCycle;
      rows.push(rowEl({ name: 'To savings', right: left > 0 ? money(left) : 'Done', small: left > 0 ? `to go of ${money(mv.saveTarget)}` : `${money(mv.savedFromCycle)} this cycle`, tone: left > 0 ? '' : 'ok', pct: mv.saveTarget ? mv.savedFromCycle / mv.saveTarget : 1, green: true,
        onTap: () => amountSheet({ title: 'To savings', label: 'How much did you move?', initial: left > 0 ? left : null, confirm: 'Save' }, (p) => addSavings(p, 'cycle')),
        action: left > 0 ? h('button', { class: 'btn line act', text: 'Done', onclick: () => addSavings(left, 'cycle') }) : null }));
    }
  }
  if (rows.length) frag.push(h('h2', { class: 'sec', text: 'Debt & savings' }), L(rows));
  return frag;
}

function roadTeaser(t) {
  const pr = E.project(S, t);
  const debt = E.totalDebt(S);
  const next = pr.events[0];
  if (!next && debt === 0) return h('div');
  const head = debt > 0 && pr.debtFreeKey && pr.debtFreeKey !== 'now'
    ? `Free of debt by ${E.monthYear(pr.debtFreeKey)}` : debt === 0 ? 'You’re free of debt' : 'Debt will take longer than 5 years at this pace';
  return h('button', { class: 'card', style: { width: '100%', textAlign: 'left', marginTop: '30px' }, onclick: () => { ui.tab = 'road'; render(); window.scrollTo(0, 0); } },
    h('div', { class: 'k', text: 'The road' }),
    h('div', { class: 't', text: head }),
    next ? h('div', { class: 'd', text: `Next: ${next.title} · ${E.monthShort(next.key)}` }) : null);
}

/* ---------------- actions ---------------- */
function payBill(key, line) {
  commit(() => { (S.bills[key] ||= {})[line.id] = { date: today(), amount: line.amount, ts: Date.now() }; }, `${line.name} marked paid.`);
}
function payBillAmount(key, line) {
  const rec = S.bills[key] && S.bills[key][line.id];
  amountSheet({ title: line.name, label: 'How much did you actually pay?', initial: rec ? rec.amount : line.amount, allowZero: true, hint: `Planned: ${money(line.amount)} EGP. If you paid more, the extra comes out of your flexible money.`, confirm: 'Save' }, (p) => {
    commit(() => {
      const m = (S.bills[key] ||= {});
      if (p === 0) { delete m[line.id]; if (!Object.keys(m).length) delete S.bills[key]; }
      else m[line.id] = { date: rec ? rec.date : today(), amount: p, ts: Date.now() };
    }, p === 0 ? `${line.name} marked not paid.` : p > line.amount ? `${line.name}: ${money(p - line.amount)} over plan.` : `${line.name} saved.`);
  });
}
function payBills(key, lines) {
  commit(() => { const m = (S.bills[key] ||= {}); for (const l of lines) m[l.id] = { date: today(), amount: l.amount, ts: Date.now() }; }, `${plural(lines.length, 'bill', 'bills')} marked paid.`);
}
function recordDebtPayment(amount, from, extra = {}) {
  const { parts, leftover } = E.splitAcrossDebts(S, amount, extra.debtId || null);
  const group = E.uid();
  let ts = Date.now();
  for (const p of parts) S.debtPays.push({ id: E.uid(), debtId: p.debtId, amount: p.amount, date: today(), from, taskId: extra.taskId || null, group, ts: ts++ });
  return leftover;
}
function payDebt(amount, from) {
  if (E.totalDebt(S) <= 0) { addSavings(amount, from === 'cycle' ? 'cycle' : 'manual'); return; }
  commit(() => {
    const leftover = recordDebtPayment(amount, from);
    if (leftover > 0) S.savingsLog.push({ id: E.uid(), amount: leftover, date: today(), src: from === 'cycle' ? 'cycle' : 'manual', note: 'Extra after debt', ts: Date.now() });
  }, `${money(amount)} EGP paid toward debt.`, { celebrate: true });
}
function payTask(task) {
  const sv = E.savingsBalance(S);
  const go = () => commit(() => {
    const leftover = task.debtId ? recordDebtPayment(task.amount, task.from, { taskId: task.id, debtId: task.debtId }) : task.amount;
    if (leftover > 0 && task.from === 'savings') S.savingsLog.push({ id: E.uid(), amount: -leftover, date: today(), src: 'manual', note: task.title, ts: Date.now() });
    const tt = S.plan.tasks.find((x) => x.id === task.id); if (tt) tt.done = true;
  }, `${task.title} marked paid.`, { celebrate: true });
  if (task.from === 'savings' && sv < task.amount) {
    confirmSheet('Not enough in savings', `Your savings show ${money(sv)} EGP, less than ${money(task.amount)}. Mark it paid anyway? Savings will go below zero until you update them.`, 'Mark as paid', go);
  } else go();
}
function addSavings(amount, src, note = '') {
  commit(() => { S.savingsLog.push({ id: E.uid(), amount, date: today(), src, note, ts: Date.now() }); }, amount >= 0 ? `${money(amount)} EGP moved to savings.` : `${money(-amount)} EGP taken from savings.`);
}
// "It's not 100% accurate": let her say what was really left at the end of last cycle.
function editLeftover(key, counted, current) {
  const how = counted >= 0 ? `Margin counted ${money(counted)} EGP from what you logged.` : `Margin counted ${money(-counted)} EGP over budget from what you logged.`;
  amountSheet({ title: 'Left from last cycle', label: 'How much is really left?', initial: Math.max(0, current), hint: `${how} If your bank says otherwise, use the real number.`, confirm: 'Use this amount', allowZero: true }, (v) => {
    commit(() => { if (v === Math.max(0, counted) && counted >= 0) delete S.sweepEdits[key]; else S.sweepEdits[key] = v; }, `Left from last cycle: ${money(v)} EGP.`);
  });
}

function sweep(key, amount, toDebt) {
  commit(() => {
    if (toDebt) {
      const leftover = recordDebtPayment(amount, 'extra');
      if (leftover > 0) S.savingsLog.push({ id: E.uid(), amount: leftover, date: today(), src: 'sweep', note: 'Leftover from last cycle', ts: Date.now() });
    } else S.savingsLog.push({ id: E.uid(), amount, date: today(), src: 'sweep', note: 'Leftover from last cycle', ts: Date.now() });
    S.sweeps[key] = 'saved';
  }, toDebt ? `${money(amount)} EGP put toward debt.` : `${money(amount)} EGP moved to savings.`, { celebrate: true });
}

/* ================= MONTH (2.0) =================
   The month at a glance: what's left in every spending category, how the month is pacing,
   the bills as tickets, the last debt, and spare money. */
const CAT_COLORS = ['#3F8463', '#B08A2E', '#C2714F', '#8A6690', '#4F78A3', '#6B7F3A', '#A0525F', '#2F7C86'];
function catColor(id) {
  const env = S.plan.lines.filter((l) => l.kind === 'envelope' && l.id !== 'other');
  const i = env.findIndex((l) => l.id === id);
  return i < 0 ? '#7C766A' : CAT_COLORS[i % CAT_COLORS.length];
}
const PACE = { ahead: ['Room to spare', 'g'], onpace: ['On pace', 'n'], slow: ['Slow down', 'w'], over: ['Over', 'o'], none: ['No plan', 'n'] };
const weeksOf = (amount, monthly) => { const w = monthly > 0 ? (amount / monthly) * 4.3 : 0; return w < 1 ? 'less than a week' : w < 1.5 ? 'about a week' : `about ${Math.round(w)} weeks`; };
const nameIn = (id) => { const l = E.lineById(S, id); return l ? l.name : 'Other'; };

function monthScreen() {
  const t = today();
  const c = E.cycleInfo(S, t);
  const cats = E.categories(S, c.key, t);
  const left = cats.reduce((a, x) => a + x.left, 0);
  const plan = cats.reduce((a, x) => a + x.plan, 0);
  const scr = h('main', { class: 'screen month' });
  put(scr, topline(E.longDate(t)));

  // hero: left this month + pace
  const even = Math.round((plan * c.daysLeft) / c.length / 100) * 100; // whole pounds, a pace line never needs piastres
  const ahead = left - even;
  const pb = h('div', { class: 'pacebar', 'aria-hidden': 'true' }, h('i'), h('b'));
  pb.firstChild.style.width = `${Math.max(0, Math.min(100, plan > 0 ? (left / plan) * 100 : 0))}%`;
  pb.lastChild.style.left = `${(c.daysLeft / c.length) * 100}%`;
  const paceTxt = c.dayIndex === 1
    ? h('p', { class: 'pacet', text: 'A fresh month. The line moves as the days pass, so you can see if you’re ahead.' })
    : h('p', { class: 'pacet' }, h('b', { class: 'num', text: ahead >= 0 ? `${money(ahead)} ahead` : `${money(-ahead)} behind` }), ahead >= 0 ? ' of an even month.' : ' an even month. Go easy for a few days.', ' The line is where you’d be spending the same every day.');
  put(scr, h('section', { class: 'hero' },
    h('div', { class: 'label', text: 'Left this month' }),
    h('div', { class: 'big num' + (left < 0 ? ' over' : '') }, h('span', { text: (left < 0 ? '−' : '') + money(Math.abs(left)) }), h('span', { class: 'cur', text: 'EGP' })),
    h('div', { class: 'subrow' },
      h('span', { class: 'sub', text: c.daysLeft === 1 ? 'Last day before payday' : `${plural(c.daysLeft, 'day', 'days')} to payday · ${E.shortDate(c.nextPayday)}` }),
      h('button', { class: 'paidbtn', text: 'I got paid', onclick: () => openIncome() })),
    pb, paceTxt));

  put(scr, ...monthCards(t, c));

  // spending tiles
  put(scr, h('h2', { class: 'sec' }, 'Spending', h('span', { class: 'r muted', text: 'tap to log or move money' })));
  const tiles = h('div', { class: 'tiles' });
  for (const x of cats) {
    const p = x.plan > 0 ? Math.max(0, Math.min(1, x.left / x.plan)) : 0;
    const [pt, pc] = PACE[E.paceOf(x, c.daysLeft, c.length)];
    const tile = h('button', { class: 'tile', 'data-id': x.line.id, onclick: () => openCat(x.line.id) },
      h('i', { class: 'fill' }), x.plan > 0 ? h('i', { class: 'pl' }) : null,
      h('span', { class: 'tn', text: x.line.name }),
      h('span', { class: 'tp ' + pc, text: pt }),
      h('span', { class: 'tv num', text: (x.left < 0 ? '−' : '') + money(Math.abs(x.left)) }),
      h('span', { class: 'to', text: (x.plan === 0 ? 'spent, no plan' : x.left < 0 ? `over the ${money(x.plan)}` : `left of ${money(x.plan)}`) + (x.moved ? ` · ${money(x.moved)} to spare` : '') + (x.line.usual != null ? ' · this month' : '') }));
    tile.style.setProperty('--c', catColor(x.line.id));
    tile.querySelector('.fill').style.height = `${p * 100}%`;
    const pl = tile.querySelector('.pl'); if (pl) pl.style.bottom = `${(c.daysLeft / c.length) * 100}%`;
    tiles.append(tile);
  }
  put(scr, tiles);

  // bills as tickets
  const tk = E.billTickets(S, c.key);
  if (tk.length) {
    const tot = tk.reduce((a, b) => a + b.line.amount, 0), paid = tk.filter((b) => b.paid).reduce((a, b) => a + b.line.amount, 0);
    put(scr, h('h2', { class: 'sec' }, 'Bills', h('span', { class: 'r muted', text: 'tap one to change it' })),
      h('div', { class: 'billsum' }, h('span', { class: 'serif num', text: money(paid) }), ` of ${money(tot)} paid${paid >= tot ? ' · all done' : ''}`));
    const seg = h('div', { class: 'bseg', 'aria-hidden': 'true' });
    for (const b of tk) { const i = h('i', { class: b.paid ? 'p' : '' }); i.style.flex = String(Math.max(1, b.line.amount)); seg.append(i); }
    put(scr, seg);
    const row = h('div', { class: 'tickets' });
    for (const b of tk) {
      const dotsEl = b.more != null && b.more <= 11 ? h('span', { class: 'bdots', 'aria-hidden': 'true' }, Array.from({ length: b.more + 1 }, (_, k) => h('i', { class: k === 0 ? (b.paid ? 'd' : 'now') : '' }))) : null;
      const foot = b.more != null
        ? [dotsEl, h('span', { text: b.more === 0 ? 'This is the last one' : `${b.more} more · last ${E.monthShort(b.line.until)}` })]
        : [h('span', { text: b.paid ? 'Every month' : b.due <= today() ? 'Not paid yet' : `Due ${E.shortDate(b.due)}` })];
      row.append(h('button', { class: 'ticket' + (b.paid ? '' : ' due'), 'data-id': b.line.id, onclick: () => openBill(b.line.id) },
        h('span', { class: 'tk', text: b.line.name }),
        h('span', { class: 'ta num', text: money(b.line.amount) }),
        b.line.usual != null ? h('span', { class: 'tonce', text: 'this month only' }) : null,
        h('span', { class: 'tf' }, foot),
        b.paid ? h('span', { class: 'stamp', text: 'Paid' }) : h('span', { class: 'paynow', text: 'Tap when paid' })));
    }
    row.append(h('button', { class: 'ticket add', onclick: () => openBill(null) }, h('span', { class: 'plus2', 'aria-hidden': 'true', text: '+' }), h('span', { class: 'tk', text: 'Add a bill' })));
    put(scr, row);
  }

  const n = E.streak(S, t);
  if (n >= 2) put(scr, h('p', { class: 'muted', style: { textAlign: 'center', fontSize: '13px', marginTop: '28px' }, text: `${n} days logged in a row` }));
  return scr;
}
function goTab(id) { ui.tab = id; render(); window.scrollTo(0, 0); }

// Cards that need a decision on the month screen, at most two. Spare money and debts live on the Spare tab only.
function monthCards(t, c) {
  const out = [];
  if (saveFailed) out.push(card('red', 'Not saved', 'Margin couldn’t save on this phone', 'Your last change may be lost if you close the app. Make a backup now.', [h('button', { class: 'btn ink', text: 'Back up now', onclick: exportBackup })]));
  const queue = [];
  const due = E.paydayDue(S, t);
  if (due && S.meta.paidAsk !== t && E.prevKey(due) >= S.plan.startKey) {
    queue.push(card('green', 'Payday', 'Did your salary come in?', 'Record it, and what’s left from last month moves to spare money.', [
      h('button', { class: 'btn green', text: 'I got paid', onclick: () => openIncome() }),
      h('button', { class: 'btn quiet', text: 'Later', onclick: () => commit(() => { S.meta.paidAsk = t; }, null) })]));
  } else if (c.daysLeft <= 5 && S.meta.paidAsk !== t) {
    queue.push(card('', 'Payday', 'Got paid already?', `Your new month starts ${c.daysLeft === 1 ? 'tomorrow' : `on ${E.shortDate(c.nextPayday)}`}. If your salary came early, start it from the day it landed.`, [
      h('button', { class: 'btn ink', text: 'I got paid', onclick: () => openIncome() }),
      h('button', { class: 'btn quiet', text: 'Not yet', onclick: () => commit(() => { S.meta.paidAsk = t; }, null) })]));
  }
  for (const task of E.pendingTasks(S)) {
    const until = E.daysBetween(t, task.due);
    if (until > 3) continue;
    const when = until > 1 ? `Due in ${until} days · ${E.shortDate(task.due)}` : until === 1 ? 'Due tomorrow' : until === 0 ? 'Due today' : `Overdue since ${E.shortDate(task.due)}`;
    queue.push(card(until < 0 ? 'red' : '', when, `${task.title} · ${money(task.amount)} EGP`, task.from === 'savings' ? 'Pay this from spare money.' : 'Pay this from this month’s money.', [h('button', { class: 'btn ink', text: 'Mark as paid', onclick: () => payTask(task) })]));
  }
  const lb = S.meta.lastBackup;
  if (!ui.laterBackup && S.entries.length >= 10 && (!lb || Date.now() - lb > 14 * 864e5)) {
    queue.push(card('', 'Keep it safe', 'Back up your log', 'Everything lives only on this phone. A backup saves a copy to your Files.', [
      h('button', { class: 'btn ink', text: 'Back up now', onclick: exportBackup }),
      h('button', { class: 'btn quiet', text: 'Later', onclick: () => { ui.laterBackup = true; render(); } })]));
  }
  if (isIOS() && !isStandalone()) queue.push(card('', 'Make it an app', 'Add Margin to your Home Screen', 'It opens full screen, works offline, and Safari won’t tidy away your data.', [h('button', { class: 'btn line', text: 'Show me how', onclick: openSetupTips })]));
  return out.concat(queue.slice(0, 2));
}

/* ---------------- a spending category ---------------- */
function openCat(lineId) {
  const t = today();
  openSheet(nameIn(lineId), (body, api) => {
    const c = E.cycleInfo(S, t);
    const x = E.categories(S, c.key, t).find((y) => y.line.id === lineId);
    if (!x) { api.close(); return; }
    api.setTitle(x.line.name);
    const lede = x.left >= 0 ? [h('b', { class: 'num', text: money(x.left) }), ` left of ${money(x.plan)} this month.`] : [h('b', { class: 'num neg', text: money(-x.left) }), ` over the ${money(x.plan)} plan.`];
    put(body, h('p', { class: 'lede' }, lede, x.moved ? ` You moved ${money(x.moved)} to spare.` : '', x.line.usual != null ? ` Usually ${money(x.line.usual)}.` : ''),
      h('button', { class: 'btn ink wide', style: { marginTop: '16px' }, text: 'Log a spend here', onclick: () => { api.close(); openAdd({ lineId }); } }),
      x.left > 0 ? h('button', { class: 'btn line wide', style: { marginTop: '8px' }, text: 'Move to spare', onclick: () => { api.close(); openMove(lineId); } }) : null,
      x.left > 0 ? h('p', { class: 'why', style: { margin: '6px 4px 0' }, text: `Won’t need all of it this month? Move what you won’t use. Next month it’s back to ${money(x.line.usual != null ? x.line.usual : x.plan)}.` }) : null,
      x.moved ? h('button', { class: 'btn quiet wide', style: { marginTop: '6px' }, text: `Bring the ${money(x.moved)} back`, onclick: () => {
        api.close();
        commit(() => { S.savingsLog = S.savingsLog.filter((s) => !(s.src === 'move' && s.key === c.key && s.lineId === lineId)); }, `${money(x.moved)} EGP back in ${x.line.name}.`);
      } }) : null,
      x.line.id !== 'other' ? h('button', { class: 'btn line wide', style: { marginTop: '8px' }, text: 'Change the plan', onclick: () => { api.close(); openPlanAmount(lineId); } }) : null,
      h('button', { class: 'btn quiet wide', style: { marginTop: '6px' }, text: 'See what you spent', onclick: () => { api.close(); ui.tab = 'log'; ui.logFilter = lineId; render(); window.scrollTo(0, 0); } }));
  });
}
function openMove(lineId) {
  const t = today(); const c = E.cycleInfo(S, t);
  const x = E.categories(S, c.key, t).find((y) => y.line.id === lineId);
  if (!x || x.left <= 0) return;
  amountSheet({ title: 'Move to spare', label: `How much of ${x.line.name} won’t you need?`, initial: x.left, hint: `Up to ${money(x.left)}. It goes to spare money, and ${x.line.name} has that much less this month.`, confirm: 'Move to spare' }, (p) => {
    if (p > x.left) { toast(`${x.line.name} only has ${money(x.left)} left.`); return; }
    commit(() => { S.savingsLog.push({ id: E.uid(), amount: p, date: t, src: 'move', key: c.key, lineId, note: '', ts: Date.now() }); }, `${money(p)} EGP moved to spare money.`);
  });
}
// "This month only" or "every month": the same choice for categories and bills.
function whenPicker(st, onChange) {
  const wrap = h('div', { class: 'seg2', role: 'group', 'aria-label': 'When' });
  const b = (id, label) => h('button', { class: st.when === id ? 'on' : '', 'aria-pressed': st.when === id ? 'true' : 'false', text: label, onclick: () => { st.when = id; wrap.querySelectorAll('button').forEach((x) => { const on = x.textContent === label; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); }); onChange && onChange(); } });
  wrap.append(b('once', 'This month only'), b('all', 'Every month'));
  return wrap;
}
function setAmount(key, lineId, p, when) {
  const line = E.lineById(S, lineId);
  if (when === 'once') {
    if (p === line.amount) { if (S.overrides[key]) { delete S.overrides[key][lineId]; if (!Object.keys(S.overrides[key]).length) delete S.overrides[key]; } }
    else (S.overrides[key] ||= {})[lineId] = p;
  } else {
    line.amount = p;
    if (S.overrides[key]) { delete S.overrides[key][lineId]; if (!Object.keys(S.overrides[key]).length) delete S.overrides[key]; }
  }
}
function openPlanAmount(lineId) {
  const t = today(); const c = E.cycleInfo(S, t);
  const st = { when: 'all' };
  openSheet(`Plan for ${nameIn(lineId)}`, (body, api) => {
    const x = E.categories(S, c.key, t).find((y) => y.line.id === lineId) || { plan: E.lineIn(S, c.key, lineId).amount, spent: 0 };
    const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: rawFromP(x.plan), 'aria-label': 'Amount' });
    const msg = h('div', { class: 'why', style: { marginTop: '10px', minHeight: '20px' } });
    const hint = () => {
      const p = E.parseAmount(input.value);
      if (p == null || p === x.plan) { msg.textContent = ''; return; }
      msg.textContent = p < x.spent ? `You’ve already spent ${money(x.spent)}, so it will show as over.` : `${p > x.plan ? money(p - x.plan) + ' more' : money(x.plan - p) + ' less'} ${st.when === 'once' ? 'this month only.' : 'every month from now on.'}`;
    };
    input.addEventListener('input', hint);
    put(body, h('p', { class: 'lede', text: `Now ${money(x.plan)} this month. You’ve spent ${money(x.spent)}.` }),
      h('div', { class: 'field' }, h('label', { text: 'New amount' }), input), whenPicker(st, hint), msg,
      h('button', { class: 'btn ink wide', style: { marginTop: '12px' }, text: 'Save plan', onclick: () => {
        const p = E.parseAmount(input.value);
        if (p == null || p <= 0) { msg.textContent = 'Type an amount, like 5000.'; return; }
        api.close();
        commit(() => setAmount(c.key, lineId, p, st.when), `${nameIn(lineId)}: ${money(p)} ${st.when === 'once' ? 'this month' : 'a month'}.`);
      } }));
  });
}

/* ---------------- bills ---------------- */
function openBill(lineId) {
  const t = today(); const c = E.cycleInfo(S, t);
  const st = { when: 'all', more: null, confirmRemove: false };
  openSheet(lineId ? nameIn(lineId) : 'Add a bill', (body, api) => {
    const b = lineId ? E.billTickets(S, c.key).find((x) => x.line.id === lineId) : null;
    if (lineId && !b) { api.close(); return; }
    if (b && st.more == null) st.more = b.more;
    const name = h('input', { type: 'text', maxlength: '40', placeholder: 'Internet', autocomplete: 'off', 'aria-label': 'Name' });
    const amount = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: b ? rawFromP(b.line.amount) : '', placeholder: '500', 'aria-label': 'Amount' });
    const msg = h('div', { class: 'why', style: { marginTop: '10px', minHeight: '20px' } });
    const hint = () => {
      if (!b) return; const p = E.parseAmount(amount.value);
      msg.textContent = p == null || p === b.line.amount ? '' : `${p > b.line.amount ? money(p - b.line.amount) + ' more' : money(b.line.amount - p) + ' less'} ${st.when === 'once' ? `this month only. Next month it’s ${money(b.line.usual != null ? b.line.usual : b.line.amount)} again.` : 'every month from now on.'}`;
    };
    amount.addEventListener('input', hint);
    if (b) {
      put(body, h('p', { class: 'lede', text: `${money(b.line.amount)} EGP${b.line.usual != null ? ` this month (usually ${money(b.line.usual)})` : ' every month'}. ${b.paid ? 'Paid.' : 'Not paid yet.'}` }),
        h('button', { class: 'btn wide ' + (b.paid ? 'line' : 'ink'), style: { marginTop: '14px' }, text: b.paid ? 'Mark as not paid' : 'Mark as paid', onclick: () => {
          api.close();
          commit(() => {
            if (b.paid) { if (S.bills[c.key]) { delete S.bills[c.key][lineId]; if (!Object.keys(S.bills[c.key]).length) delete S.bills[c.key]; } }
            else (S.bills[c.key] ||= {})[lineId] = { date: t, amount: b.line.amount, ts: Date.now() };
          }, b.paid ? `${b.line.name} marked as not paid.` : `${b.line.name} paid.`);
        } }));
    } else put(body, h('p', { class: 'lede', text: 'A fixed payment that comes every month.' }), h('div', { class: 'field' }, h('label', { text: 'What is it?' }), name));
    put(body, h('div', { class: 'field' }, h('label', { text: 'Amount' }), amount));
    if (b) put(body, whenPicker(st, hint));
    if (b && b.more != null) {
      const val = h('b', { class: 'num', text: String(st.more) });
      const ends = h('span', { class: 'why', style: { margin: 0 } });
      const show = () => { val.textContent = String(st.more); ends.textContent = st.more === 0 ? 'this is the last one' : `last one ${E.monthShort(E.addKeys(c.key, st.more))}`; };
      const step = (d) => h('button', { 'aria-label': d < 0 ? 'One fewer' : 'One more', text: d < 0 ? '−' : '+', onclick: () => { st.more = Math.max(0, Math.min(120, st.more + d)); show(); } });
      put(body, h('div', { class: 'field' }, h('label', { text: 'Payments left after this month' }), h('div', { class: 'stepper' }, step(-1), val, step(1), ends)));
      show();
    }
    put(body, msg, h('button', { class: 'btn green wide', style: { marginTop: '12px' }, text: b ? 'Save changes' : 'Add bill', onclick: () => {
      const p = E.parseAmount(amount.value);
      const nm = b ? b.line.name : name.value.trim().slice(0, 40);
      if (!nm) { msg.textContent = 'Give it a name.'; return; }
      if (p == null || p <= 0) { msg.textContent = 'Type an amount, like 500.'; return; }
      api.close();
      commit(() => {
        if (!b) { S.plan.lines.push({ id: E.uid(), name: nm, group: 'fixed', kind: 'bill', amount: p, from: c.key, until: null, dueDay: null, note: '', system: false }); return; }
        if (p !== b.line.amount) setAmount(c.key, lineId, p, st.when);
        if (b.more != null && st.more !== b.more) E.lineById(S, lineId).until = E.addKeys(c.key, st.more);
      }, b ? `${nm} updated.` : `${nm} added to your bills.`);
    } }));
    if (b) put(body, h('button', { class: 'btn quiet wide danger', style: { marginTop: '4px' }, text: st.confirmRemove ? 'Tap again to remove' : 'Remove this bill', onclick: () => {
      if (!st.confirmRemove) { st.confirmRemove = true; api.refresh(); return; }
      api.close();
      commit(() => { const l = E.lineById(S, lineId); l.until = b.paid ? c.key : E.prevKey(c.key); if (l.from && l.until < l.from) l.from = l.until; }, `${b.line.name} removed${b.paid ? ' from next month' : ''}.`);
    } }));
    if (!b) setTimeout(() => name.focus(), 250);
  });
}

/* ---------------- debt, spare money, jars ---------------- */
function openPayDebt(id) {
  const d = S.plan.debts.find((x) => x.id === id);
  if (!d) return;
  const debt = E.debtBalance(S, d);
  const can = Math.max(0, E.savingsBalance(S) - E.inJars(S));
  amountSheet({ title: `Pay ${d.name}`, label: 'How much are you paying now?', initial: Math.min(debt, can) || debt,
    hint: can >= debt ? `All ${money(debt)} clears it. Spare money after: ${money(E.savingsBalance(S) - debt)}.` : `Spare money outside jars: ${money(can)}. Pay what you can now, the rest later.`, confirm: 'Pay from spare' }, (p) => {
    if (p > debt) { toast(`Only ${money(debt)} is left to pay.`); return; }
    if (p > can) { toast(`That’s more than your spare money outside jars (${money(can)}).`); return; }
    commit(() => { recordDebtPayment(p, 'savings', { debtId: id }); }, p >= debt ? `${d.name} paid off.` : `${money(p)} EGP paid. ${money(debt - p)} to go.`, { celebrate: true });
  });
}
// She adds and edits her own debts. Changing the amount restarts it from today.
function openDebtEdit(id) {
  const d = id ? S.plan.debts.find((x) => x.id === id) : null;
  let confirmDel = false;
  openSheet(d ? 'Edit debt' : 'New debt', (body, api) => {
    const name = h('input', { type: 'text', maxlength: '40', placeholder: 'Borrowed from Mona', autocomplete: 'off', value: d ? d.name : '', 'aria-label': 'Who or what is it?' });
    const amt = h('input', { type: 'text', inputmode: 'decimal', placeholder: '5,000', autocomplete: 'off', value: d ? rawFromP(E.debtBalance(S, d)) : '', 'aria-label': 'How much is left to pay?' });
    const err = h('div', { class: 'errmsg' });
    const save = () => {
      const nm = name.value.trim(); const p = E.parseAmount(amt.value.trim());
      if (!nm) { err.textContent = 'Give it a name.'; return; }
      if (p == null || p <= 0) { err.textContent = 'Type what’s left to pay, like 5000.'; return; }
      api.close();
      commit(() => {
        if (d) { const x = S.plan.debts.find((y) => y.id === id); x.name = nm; if (p !== E.debtBalance(S, x)) { x.balance = p; x.asOf = Date.now(); } }
        else S.plan.debts.push({ id: E.uid(), name: nm, balance: p, order: S.plan.debts.reduce((a, y) => Math.max(a, y.order), 0) + 1, note: '', asOf: Date.now() });
      }, d ? `${nm} updated.` : `${nm} added.`);
    };
    put(body, h('p', { class: 'lede', text: d ? 'Change the name or what’s left.' : 'Money you owe. It’s set aside from your spare money until you pay it.' }),
      h('div', { class: 'field' }, h('label', { text: 'Who or what is it?' }), name),
      h('div', { class: 'field' }, h('label', { text: 'How much is left to pay?' }), amt), err,
      h('button', { class: 'btn ink wide', style: { marginTop: '14px' }, text: d ? 'Save' : 'Add debt', onclick: save }));
    if (d) put(body, h('button', { class: 'btn quiet wide danger', style: { marginTop: '4px' }, text: confirmDel ? 'Tap again to remove' : 'Remove this debt', onclick: () => {
      if (!confirmDel) { confirmDel = true; api.refresh(); return; }
      api.close();
      commit(() => {
        // payments already made from spare stay spent: keep them as a plain spare record
        const asOf = S.plan.savings.asOf;
        for (const p of S.debtPays) if (p.debtId === id && p.from === 'savings' && p.ts > asOf) S.savingsLog.push({ id: E.uid(), amount: -p.amount, date: p.date, src: 'fix', note: `Paid ${d.name}`.slice(0, 60), ts: p.ts });
        S.debtPays = S.debtPays.filter((p) => p.debtId !== id);
        S.plan.debts = S.plan.debts.filter((x) => x.id !== id);
      }, `${d.name} removed.`);
    } }));
    if (!d) setTimeout(() => name.focus(), 250);
  });
}
// Set spare money to what she really has. Jars and debts stay as they are.
function editSpare() {
  const bal = E.savingsBalance(S);
  amountSheet({ title: 'Spare money', label: 'How much do you have in spare now?', initial: bal, allowZero: true, hint: 'Count what you really have. Jars and debts stay as they are.', confirm: 'Save' }, (p) => {
    if (p === bal) { toast('Nothing changed.'); return; }
    commit(() => { S.savingsLog.push({ id: E.uid(), amount: p - bal, date: today(), src: 'fix', note: '', ts: Date.now() }); }, `Spare money is now ${money(p)} EGP.`);
  });
}
function addToSpare() {
  amountSheet({ title: 'Add to spare', label: 'How much?', hint: 'Money from outside the plan: a bonus, a gift, cash you’re putting aside.', confirm: 'Add to spare' }, (p) => {
    commit(() => { S.savingsLog.push({ id: E.uid(), amount: p, date: today(), src: 'manual', note: '', ts: Date.now() }); }, `${money(p)} EGP added to spare money.`);
  });
}
function spareScreen() {
  const t = today();
  const bal = E.savingsBalance(S), inJ = E.inJars(S), debt = E.totalDebt(S), free = bal - inJ - debt;
  const key = E.planStarted(S, t) ? E.cycleKeyFor(S, t) : S.plan.startKey;
  const scr = h('main', { class: 'screen' });
  put(scr, topline('Spare money'));
  put(scr, h('section', { class: 'hero' },
    h('div', { class: 'label', text: 'Free to use' }),
    h('div', { class: 'big num' + (free < 0 ? ' over' : '') }, h('span', { text: (free < 0 ? '−' : '') + money(Math.abs(free)) }), h('span', { class: 'cur', text: 'EGP' })),
    h('div', { class: 'sub', text: bal === 0 && !inJ && !debt ? 'Nothing here yet. Add what you’ve saved so far.' : free > 0 ? `Covers ${weeksOf(free, E.planTotal(S, key))} of your usual month.` : free === 0 ? 'Everything here has a job.' : 'You’ve promised more than you have. Add money, shrink a jar or pay a debt.' })));
  const whole = Math.max(bal, Math.max(0, free) + inJ + debt, 1);
  const split = h('div', { class: 'split spare', 'aria-hidden': 'true' });
  [[Math.max(0, free), 'var(--green-2)'], [inJ, '#9DB8A8'], [Math.min(debt, Math.max(0, bal)), '#D9A894']].forEach(([v, col]) => { if (v > 0) { const i = h('i'); i.style.flex = String(v / whole); i.style.background = col; split.append(i); } });
  put(scr, split, h('div', { class: 'keys' },
    h('span', { class: 'k1', text: `Free ${money(Math.max(0, free))}` }), inJ ? h('span', { class: 'k2', text: `In jars ${money(inJ)}` }) : null,
    debt ? h('span', { class: 'k3', text: `For debt ${money(debt)}` }) : null, h('button', { class: 'kt edit', text: `Total ${money(bal)} · Change`, 'aria-label': `Total spare money ${money(bal)}. Change it`, onclick: editSpare })),
    h('div', { class: 'acts-row' }, h('button', { class: 'btn ink', text: 'Add to spare', onclick: addToSpare }), h('button', { class: 'btn line', text: 'Spend from spare', onclick: () => openAdd({ pot: 'spare' }) })));
  const ds = E.debtsOrdered(S).filter((d) => E.debtBalance(S, d) > 0);
  put(scr, h('h2', { class: 'sec' }, 'Debts', h('span', { class: 'r muted', text: ds.length ? 'set aside until you pay' : 'money you owe' })));
  for (const d of ds) {
    const left = E.debtBalance(S, d), paid = Math.max(0, d.balance - left);
    put(scr, card('red', d.name, `${money(left)} EGP to pay back`, paid > 0 ? `${money(paid)} paid so far.` : null,
      [h('button', { class: 'btn ink', text: 'Pay from spare', onclick: () => openPayDebt(d.id) }), h('button', { class: 'btn quiet', text: 'Edit', onclick: () => openDebtEdit(d.id) })]));
  }
  put(scr, h('button', { class: 'btn line wide', style: { marginTop: ds.length ? '10px' : '0' }, text: 'Add a debt', onclick: () => openDebtEdit(null) }));
  put(scr, h('h2', { class: 'sec' }, 'Jars', h('span', { class: 'r muted', text: 'for costs you can see coming' })));
  if (!S.jars.length) put(scr, h('p', { class: 'why', style: { margin: '0 0 6px' }, text: 'Car service in March? Eid gifts? Give a coming cost its own jar so you don’t spend that money by mistake.' }));
  const shelf = h('div', { class: 'shelf' });
  S.jars.forEach((j, k) => {
    const need = j.goal - j.have;
    const months = j.month ? Math.max(1, E.keyDiff(key, j.month)) : null;
    const b = h('button', { class: 'jarb', 'data-id': j.id, onclick: () => openJar(j.id) });
    b.innerHTML = jarSvg(j, k);
    put(b, h('i', { class: 'ledge' }), h('b', { text: j.name }), h('span', { class: 'num', text: `${money(j.have)} / ${money(j.goal)}` }),
      h('small', { text: need <= 0 ? 'Ready' : months && j.month > key ? `about ${money(Math.ceil(need / months / 5000) * 5000)}/mo · ${E.monthShort(j.month).slice(0, 3)}` : `${money(need)} to go` }));
    if (need <= 0) b.querySelector('small').classList.add('ready');
    shelf.append(b);
  });
  if (S.jars.length < E.MAX_JARS) {
    const add = h('button', { class: 'jarb add', onclick: () => openJarEdit(null) });
    add.innerHTML = jarSvg(null, 0);
    put(add, h('i', { class: 'ledge' }), h('b', { text: 'New jar' }), h('small', { text: S.jars.length ? 'a coming cost' : 'car service, Eid…' }));
    shelf.append(add);
  }
  put(scr, shelf);
  if (S.jars.length >= E.MAX_JARS) put(scr, h('p', { class: 'why', style: { marginTop: '10px' }, text: 'Five jars is the most, to keep this calm. Use or delete one to make room.' }));
  return scr;
}
const JAR_COLS = ['#3F8463', '#C2714F', '#4F78A3', '#8A6690', '#B08A2E'];
// Drawn from numbers and fixed colours only (no user text inside), so it's safe as markup.
function jarSvg(j, k) {
  const body = 'M22 34 Q18 34 18 42 V108 Q18 120 32 120 H68 Q82 120 82 108 V42 Q82 34 78 34 Z';
  if (!j) return `<svg viewBox="0 0 100 128" aria-hidden="true"><rect x="28" y="16" width="44" height="12" rx="3" fill="none" stroke="#A9A293" stroke-width="2" stroke-dasharray="4 4"/><path d="${body}" fill="none" stroke="#A9A293" stroke-width="2" stroke-dasharray="5 5"/><path d="M50 62v28M36 76h28" stroke="#7C766A" stroke-width="3" stroke-linecap="round"/></svg>`;
  const p = Math.max(0, Math.min(1, j.have / j.goal)), lvl = (118 - 84 * p).toFixed(1), col = JAR_COLS[k % JAR_COLS.length], ready = p >= 1;
  return `<svg viewBox="0 0 100 128" aria-hidden="true"><defs><clipPath id="jc${k}"><path d="${body}"/></clipPath></defs>
  <rect x="28" y="16" width="44" height="12" rx="3" fill="${ready ? col : '#1B1A17'}"/><rect x="25" y="26" width="50" height="9" rx="3" fill="#45423B"/>
  <path d="${body}" fill="#FAF8F3"/><g clip-path="url(#jc${k})"><rect x="0" y="${lvl}" width="100" height="130" fill="${col}" opacity=".85"/>${p > 0 && p < 1 ? `<path d="M0 ${lvl} q12 -5 25 0 t25 0 t25 0 t25 0 v6 H0z" fill="${col}"/>` : ''}</g>
  <path d="${body}" fill="none" stroke="#1B1A17" stroke-width="2.5"/><path d="M27 46 V96" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".55"/>
  ${ready ? `<circle cx="74" cy="20" r="11" fill="${col}" stroke="#FAF8F3" stroke-width="3"/><path d="M69 20l4 4 7-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>` : ''}</svg>`;
}
function openJar(id) {
  let confirmDel = false;
  openSheet('Jar', (body, api) => {
    const j = S.jars.find((x) => x.id === id);
    if (!j) { api.close(); return; }
    api.setTitle(j.name);
    const need = j.goal - j.have;
    put(body, h('p', { class: 'lede' }, h('b', { class: 'num', text: money(j.have) }), ` of ${money(j.goal)} ready${j.month ? `, for ${E.monthYear(j.month)}` : ''}.`),
      need > 0 ? h('button', { class: 'btn green wide', style: { marginTop: '16px' }, text: 'Add money to this jar', onclick: () => { api.close(); fillJar(id); } }) : null,
      h('button', { class: 'btn wide ' + (need > 0 ? 'line' : 'ink'), style: { marginTop: need > 0 ? '8px' : '16px' }, text: 'Pay for it now', onclick: () => { api.close(); openAdd({ pot: id }); } }),
      h('button', { class: 'btn quiet wide', style: { marginTop: '6px' }, text: 'Edit', onclick: () => { api.close(); openJarEdit(id); } }),
      h('button', { class: 'btn quiet wide danger', text: confirmDel ? 'Tap again to delete' : `Delete jar${j.have ? ' (money goes back to spare)' : ''}`, onclick: () => {
        if (!confirmDel) { confirmDel = true; api.refresh(); return; }
        api.close(); commit(() => { S.jars = S.jars.filter((x) => x.id !== id); }, `${j.name} jar deleted. Its money is free again.`);
      } }));
  });
}
function openJarEdit(id) {
  const t = today();
  const key = E.planStarted(S, t) ? E.cycleKeyFor(S, t) : S.plan.startKey;
  const j = id ? S.jars.find((x) => x.id === id) : null;
  if (!j && S.jars.length >= E.MAX_JARS) { toast('Five jars is the most.'); return; }
  openSheet(j ? 'Edit jar' : 'New jar', (body, api) => {
    const free = Math.max(0, E.freeSpare(S));
    const name = h('input', { type: 'text', maxlength: '30', placeholder: 'Car service', autocomplete: 'off', value: j ? j.name : '', 'aria-label': 'What is it for?' });
    const goal = h('input', { type: 'text', inputmode: 'decimal', placeholder: '5,000', autocomplete: 'off', value: j ? rawFromP(j.goal) : '', 'aria-label': 'How much will it cost?' });
    const month = h('select', { 'aria-label': 'When, roughly?' }, h('option', { value: '', text: 'No date' }), Array.from({ length: 18 }, (_, i) => { const k = E.addKeys(key, i + 1); return h('option', { value: k, text: E.monthYear(k), selected: j && j.month === k ? true : null }); }));
    const have = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0', autocomplete: 'off', 'aria-label': 'Put in now' });
    const err = h('div', { class: 'errmsg' });
    put(body, h('p', { class: 'lede', text: j ? 'Change the name, cost or month.' : 'A cost you can see coming. The money stays in spare money, it just gets a job.' }),
      h('div', { class: 'field' }, h('label', { text: 'What is it for?' }), name),
      h('div', { class: 'field' }, h('label', { text: 'How much will it cost?' }), goal),
      h('div', { class: 'field' }, h('label', { text: 'When, roughly?' }), month),
      j ? null : h('div', { class: 'field' }, h('label', { text: `Put in now · ${money(free)} free` }), have),
      err, h('button', { class: 'btn ink wide', style: { marginTop: '14px' }, text: j ? 'Save' : 'Make jar', onclick: () => {
        const n = name.value.trim().slice(0, 30), g = E.parseAmount(goal.value), hv = j ? j.have : (have.value.trim() ? E.parseAmount(have.value) : 0);
        if (!n) { err.textContent = 'Give it a name.'; return; }
        if (g == null || g <= 0) { err.textContent = 'How much will it cost?'; return; }
        if (hv == null || hv < 0) { err.textContent = 'Type an amount to put in, or leave it empty.'; return; }
        if (!j && hv > free) { err.textContent = `You have ${money(free)} free to put in.`; return; }
        if (!j && hv > g) { err.textContent = 'That’s more than it costs.'; return; }
        api.close();
        commit(() => {
          if (j) { const x = S.jars.find((y) => y.id === id); x.name = n; x.goal = g; x.month = month.value || null; x.have = Math.min(x.have, g); }
          else S.jars.push({ id: E.uid(), name: n, goal: g, have: hv, month: month.value || null, ts: Date.now() });
        }, j ? 'Jar updated.' : `${n} jar made.`, { react: () => (!j && hv >= g ? { kind: 'jar', name: n } : null) });
      } }));
    if (!j) setTimeout(() => name.focus(), 250);
  });
}
function fillJar(id) {
  const j = S.jars.find((x) => x.id === id); if (!j) return;
  const need = j.goal - j.have, free = Math.max(0, E.freeSpare(S));
  amountSheet({ title: `Add to ${j.name}`, label: 'How much?', initial: Math.min(need, free) || null, hint: `${money(need)} to go. You have ${money(free)} free spare money.`, confirm: 'Add to jar' }, (p) => {
    if (p > free) { toast(`You have ${money(free)} free.`); return; }
    const add = Math.min(p, need);
    commit(() => { const x = S.jars.find((y) => y.id === id); x.have += add; }, add < p ? `${money(add)} EGP added. That fills it.` : `${money(add)} EGP added to ${j.name}.`, { react: () => (j.have + add >= j.goal ? { kind: 'jar', name: j.name } : null) });
  });
}

/* ---------------- I got paid ---------------- */
function openIncome() {
  const t = today();
  const st = { date: t, raw: null, lo: null, loFor: null };
  openSheet('I got paid', (body, api) => {
    const res = E.paidOn(S, st.date);
    const pick = h('input', { type: 'date', value: st.date, max: t, min: E.addDays(t, -45), 'aria-label': 'Pick a date' });
    Object.assign(pick.style, { position: 'absolute', inset: '0', opacity: '0', width: '100%', height: '100%' });
    pick.addEventListener('change', () => { if (E.isValidISO(pick.value) && pick.value <= t) { st.date = pick.value; api.refresh(); } });
    const d = (iso, label) => h('button', { class: 'opt' + (st.date === iso ? ' on' : ''), onclick: () => { st.date = iso; api.refresh(); } }, label);
    const older = st.date < E.addDays(t, -1);
    put(body, h('div', { class: 'add-lbl', style: { textAlign: 'left', margin: '4px 0 8px' }, text: 'When did it land?' }),
      h('div', { class: 'daypick' }, d(t, 'Today'), d(E.addDays(t, -1), 'Yesterday'), h('label', { class: 'opt' + (older ? ' on' : ''), style: { position: 'relative' } }, older ? E.shortDate(st.date) : 'Pick a date', pick)));
    if (!res.ok) {
      put(body, h('p', { class: 'warnline', style: { marginTop: '14px', textAlign: 'left' }, text: res.reason === 'far' ? `That’s more than ${E.PAID_WINDOW} days from your usual payday, the ${ordinal(S.plan.payday)}. If your payday has changed for good, change it in Edit plan.` : res.reason === 'before-plan' ? 'Your plan hadn’t started yet on that day.' : 'That day would squeeze out a whole month. Pick a day closer to your usual payday.' }));
      if (res.reason === 'far') put(body, h('button', { class: 'btn line wide', style: { marginTop: '8px' }, text: 'Edit plan', onclick: () => { api.close(); openEditor(); } }));
      return;
    }
    const key = res.key, pk = E.prevKey(key);
    const sim = E.validateState(JSON.parse(JSON.stringify(S))); E.applyPaidOn(sim, res);
    const needLeft = pk >= S.plan.startKey && !S.sweeps[pk];
    const counted = needLeft ? Math.max(0, E.cycleLeftover(sim, pk)) : 0;
    const prev = S.paydays[key];
    if (st.raw == null) st.raw = rawFromP(prev ? prev.amount : S.plan.income);
    if (st.loFor !== st.date) { st.lo = rawFromP(counted); st.loFor = st.date; }
    const planned = E.planTotal(sim, key);
    const salary = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: st.raw, 'aria-label': 'How much came in?' });
    const info = h('div', { class: 'why', style: { margin: '8px 2px 0' } });
    const showInfo = () => {
      const p = E.parseAmount(salary.value);
      if (p == null) { info.textContent = ''; return; }
      const extra = p - planned;
      info.textContent = extra > 0 ? `Your plan this month is ${money(planned)}. The other ${money(extra)} goes to spare money.` : extra < 0 ? `That’s ${money(-extra)} less than your plan (${money(planned)}). It comes out of spare money.` : 'Exactly your plan.';
    };
    salary.addEventListener('input', () => { st.raw = salary.value; showInfo(); });
    put(body, h('div', { class: 'field' }, h('label', { text: 'How much came in?' }), salary), info);
    showInfo();
    let lo = null;
    if (needLeft) {
      lo = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: st.lo, 'aria-label': 'Left from last month' });
      lo.addEventListener('input', () => { st.lo = lo.value; });
      put(body, h('div', { class: 'field' }, h('label', { text: 'Left from last month, moving to spare' }), lo,
        h('div', { class: 'hint', text: `Margin counted ${money(counted)} from what you logged. Change it if your bank says otherwise.` })));
    }
    put(body, h('div', { class: 'found', style: { marginTop: '14px' } }, h('div', { class: 'r' }, h('span', { text: 'New month' }), h('span', { class: 'v num', text: `${E.shortDate(res.start)} – ${E.shortDate(res.end)}` }))));
    if (prev) put(body, h('p', { class: 'why', style: { marginTop: '8px' }, text: `You recorded ${money(prev.amount)} on ${E.shortDate(prev.date)}. Saving again replaces it.` }));
    const err = h('div', { class: 'errmsg' });
    put(body, err, h('button', { class: 'btn green wide', style: { marginTop: '14px' }, text: prev ? 'Save' : 'Start my new month', onclick: () => {
      const amount = E.parseAmount(salary.value);
      const left = lo && lo.value.trim() ? E.parseAmount(lo.value) : 0;
      if (amount == null || amount <= 0) { err.textContent = 'How much came in?'; return; }
      if (left == null || left < 0) { err.textContent = 'Type what was left, or 0.'; return; }
      api.close();
      commit(() => {
        E.applyPaidOn(S, res);
        S.savingsLog = S.savingsLog.filter((x) => !(x.src === 'income' && x.key === key));
        const extra = amount - E.planTotal(S, key);
        if (extra !== 0) S.savingsLog.push({ id: E.uid(), amount: extra, date: st.date, src: 'income', key, note: '', ts: Date.now() });
        S.paydays[key] = { amount, date: st.date, ts: Date.now() };
        if (needLeft) {
          if (left > 0) S.savingsLog.push({ id: E.uid(), amount: left, date: st.date, src: 'sweep', key: pk, note: '', ts: Date.now() + 1 });
          S.sweeps[pk] = left > 0 ? 'saved' : 'dismissed';
          S.meta.fx.cycles[pk] = 1;
        }
      }, prev ? 'Salary updated.' : 'New month started.', { react: () => (needLeft && left > 0 ? { kind: 'cycle', left } : null) });
    } }));
  });
}

/* ================= PLAYFUL REACTIONS ================= */
const reactQueue = [];
let reactShowing = false;
function reactionContent(r) {
  if (r.kind === 'over') return { art: artWallet(), title: 'E5th.', sub: `Over today’s share by ${money(r.over)}. Tomorrow’s share: ${money(r.tomorrow)} EGP.`, ms: 2600 };
  if (r.kind === 'bucket') return { art: artReceipt(), title: 'Yalahweeey', sub: `${r.line.name} is ${money(r.over)} over for this cycle. It comes out of your other flexible money.`, ms: 3000 };
  if (r.kind === 'nospend') return { art: artCoin(), title: r.when === 'yesterday' ? 'Zero spend yesterday.' : 'Zero spend today.', sub: 'Your future self says thokran.', ms: 2800 };
  if (r.kind === 'big') return { art: artWallet(), title: 'E5th.', sub: `That one spend took more than half of what was left in ${r.line.name}. ${money(r.left)} to go.`, ms: 2800 };
  if (r.kind === 'jar') return { art: artJar(), title: 'Jar ready', sub: `${r.name} is fully covered.`, ms: 2600 };
  if (r.kind === 'cycle') return { art: artStamp(), title: 'Bravooo Thara', sub: `You closed the month with ${money(r.left)} EGP left. It’s in your spare money now.`, ms: 3400 };
  if (r.kind === 'debt') {
    const card = r.debt.id === 'card' || /card/i.test(r.debt.name);
    return { art: card ? artCardSnap() : artConfetti(), title: card ? 'Elhamdullah 2adar w lataf' : 'yaaaay', sub: `${r.debt.name} is fully paid.`, ms: 3600, party: true };
  }
  return null;
}
function showReaction(r) { reactQueue.push(r); if (!reactShowing) nextReaction(); }
function nextReaction() {
  const r = reactQueue.shift();
  if (!r) { reactShowing = false; return; }
  const c = reactionContent(r);
  if (!c) return nextReaction();
  reactShowing = true;
  const root = document.getElementById('toast-root');
  const el = h('div', { class: 'react' + (c.party ? ' party' : ''), role: 'status', 'aria-live': 'assertive' },
    h('div', { class: 'react-card' }, h('div', { class: 'react-art', 'aria-hidden': 'true' }, c.art),
      h('div', { class: 'react-title', text: c.title }), h('div', { class: 'react-sub num', text: c.sub })));
  if (c.party) el.append(confettiLayer());
  let done = false;
  const close = () => { if (done) return; done = true; el.classList.add('out'); setTimeout(() => { el.remove(); nextReaction(); }, 220); };
  el.addEventListener('click', close);
  document.body.append(el);
  setTimeout(close, c.ms);
  void root;
}
const INK = '#1B1A17', GREEN = '#1E5A43', RED = '#A3452B', GOLD = '#B9A27A', PAPER = '#FAF8F3';
function artJar() {
  const w = h('div', { class: 'art' }); w.innerHTML = jarSvg({ have: 1, goal: 1 }, 0); return w;
}
function artWallet() {
  return sv('svg', { viewBox: '0 0 120 120', class: 'a-wallet' },
    sv('ellipse', { cx: 60, cy: 104, rx: 34, ry: 4, fill: '#E6E0D2', class: 'shadow' }),
    sv('g', { class: 'body' },
      sv('rect', { x: 22, y: 42, width: 76, height: 54, rx: 9, fill: PAPER, stroke: INK, 'stroke-width': 3 }),
      sv('path', { d: 'M22 58 h76', stroke: INK, 'stroke-width': 3 }),
      sv('rect', { x: 70, y: 62, width: 28, height: 18, rx: 5, fill: PAPER, stroke: INK, 'stroke-width': 3 }),
      sv('circle', { cx: 80, cy: 71, r: 2.5, fill: INK }),
      sv('path', { d: 'M40 74 q4 -4 8 0 M52 74 q4 -4 8 0', stroke: INK, 'stroke-width': 2.5, fill: 'none', 'stroke-linecap': 'round', class: 'eyes' }),
      sv('path', { d: 'M45 86 q6 -4 12 0', stroke: INK, 'stroke-width': 2.5, fill: 'none', 'stroke-linecap': 'round' }),
      sv('path', { d: 'M104 40 q6 2 4 10', stroke: '#7C766A', 'stroke-width': 2, fill: 'none', 'stroke-linecap': 'round', class: 'sweat' })));
}
function artReceipt() {
  const lines = [];
  for (let i = 0; i < 9; i++) lines.push(sv('path', { d: `M42 ${38 + i * 9} h${i % 3 === 2 ? 22 : 36}`, stroke: '#A9A293', 'stroke-width': 2.5, 'stroke-linecap': 'round' }));
  return sv('svg', { viewBox: '0 0 120 130', class: 'a-receipt' },
    sv('rect', { x: 24, y: 18, width: 72, height: 14, rx: 4, fill: INK }),
    sv('g', { class: 'paper' },
      sv('path', { d: 'M34 30 h52 v92 l-6.5 -5 l-6.5 5 l-6.5 -5 l-6.5 5 l-6.5 -5 l-6.5 5 l-6.5 -5 l-6.5 5 z', fill: PAPER, stroke: INK, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }),
      ...lines,
      sv('path', { d: 'M42 116 h36', stroke: RED, 'stroke-width': 3, 'stroke-linecap': 'round' })));
}
function artCoin() {
  return sv('svg', { viewBox: '0 0 120 120', class: 'a-coin' },
    sv('ellipse', { cx: 60, cy: 106, rx: 24, ry: 3.5, fill: '#E6E0D2' }),
    sv('g', { class: 'spin' },
      sv('circle', { cx: 60, cy: 58, r: 36, fill: '#E9DFC6', stroke: INK, 'stroke-width': 3 }),
      sv('circle', { cx: 60, cy: 58, r: 28, fill: 'none', stroke: GOLD, 'stroke-width': 2, 'stroke-dasharray': '3 4' }),
      sv('text', { x: 60, y: 72, 'text-anchor': 'middle', 'font-family': 'M Serif, Georgia, serif', 'font-size': 40, 'font-weight': 500, fill: INK }, document.createTextNode('0'))));
}
function artStamp() {
  const t = sv('text', { x: 60, y: 66, 'text-anchor': 'middle', 'font-family': 'M Sans, Arial, sans-serif', 'font-size': 10.5, 'font-weight': 600, 'letter-spacing': 1, fill: GREEN });
  t.textContent = 'UNDER BUDGET';
  return sv('svg', { viewBox: '0 0 120 120', class: 'a-stamp' },
    sv('g', { class: 'ink' },
      sv('circle', { cx: 60, cy: 60, r: 44, fill: 'none', stroke: GREEN, 'stroke-width': 4 }),
      sv('circle', { cx: 60, cy: 60, r: 37, fill: 'none', stroke: GREEN, 'stroke-width': 1.5 }),
      sv('path', { d: 'M30 52 h60 M30 74 h60', stroke: GREEN, 'stroke-width': 1.5 }), t));
}
function artCardSnap() {
  const half = (cls, x) => sv('g', { class: cls },
    sv('rect', { x, y: 34, width: 40, height: 52, rx: 6, fill: '#2D2B26' }),
    cls === 'l' ? sv('rect', { x: x + 10, y: 46, width: 14, height: 10, rx: 2, fill: GOLD }) : sv('path', { d: `M${x + 8} 74 h22`, stroke: '#7C766A', 'stroke-width': 3, 'stroke-linecap': 'round' }));
  return sv('svg', { viewBox: '0 0 120 120', class: 'a-card' },
    half('l', 20), half('r', 60),
    sv('path', { d: 'M60 26 l-4 10 l7 8 l-6 9 l7 9 l-6 9 l7 9 l-5 10', stroke: RED, 'stroke-width': 2.5, fill: 'none', class: 'crack' }));
}
function artConfetti() {
  return sv('svg', { viewBox: '0 0 120 120', class: 'a-pop' },
    sv('path', { d: 'M38 98 L60 40 L82 98 Z', fill: GOLD, stroke: INK, 'stroke-width': 3, 'stroke-linejoin': 'round' }),
    sv('path', { d: 'M46 78 h28 M52 62 h16', stroke: INK, 'stroke-width': 2.5 }),
    sv('path', { d: 'M60 30 v-12 M44 34 l-8 -9 M76 34 l8 -9', stroke: GREEN, 'stroke-width': 3, 'stroke-linecap': 'round', class: 'burst' }));
}
function confettiLayer() {
  const layer = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  const cols = [GREEN, GOLD, INK, RED, '#2F7458'];
  for (let i = 0; i < 34; i++) {
    const p = h('i');
    Object.assign(p.style, { left: `${(i * 37) % 100}%`, background: cols[i % cols.length], animationDelay: `${(i % 9) * 0.07}s`, animationDuration: `${1.9 + (i % 5) * 0.25}s`, width: `${5 + (i % 3) * 2}px`, height: `${9 + (i % 4) * 2}px`, transform: `rotate(${(i * 47) % 180}deg)` });
    layer.append(p);
  }
  return layer;
}
// Run when the app opens or the day changes: no-spend yesterday, cycle under budget.
function checkOpenReactions() {
  if (!S || !S.plan || bootError || ui.setupStep) return;
  const t = today();
  const fx = S.meta.fx;
  const list = S.meta.reactions ? E.openReactions(S, t) : [];
  for (const r of list) { if (r.kind === 'cycle') fx.cycles[r.key] = 1; if (r.kind === 'nospend') fx.nospend[r.date] = 1; }
  if (fx.lastSeen !== t || list.length) { fx.lastSeen = t; save(); }
  list.forEach(showReaction);
}

/* ================= ADD / EDIT SPENDING ================= */
function rawFromP(p) { const a = Math.abs(p); const w = Math.floor(a / 100), f = a % 100; return f ? `${w}.${String(f).padStart(2, '0').replace(/0$/, '')}` : String(w); }
function displayRaw(raw) {
  if (!raw) return '0';
  const [w, d] = raw.split('.');
  const ws = Number(w || '0').toLocaleString('en-US');
  return d !== undefined ? `${ws}.${d}` : ws;
}

/* ================= ADD SPENDING (v1.4) =================
   Type an amount → see what it does to today's share → tap the bucket it went to (that saves it). */
const rankLine = (l) => (l.id === 'other' ? 2 : l.group === 'lifestyle' ? 0 : 1);
function shareLabel(date) { const t = today(); return date === t ? 'Today’s share' : date === E.addDays(t, -1) ? 'Yesterday’s share' : `${E.shortDate(date)} share`; }
function withEntry(entry) { return { ...S, entries: [...S.entries, entry] }; }

function openAdd(opts = {}) {
  const t = today();
  const st = { raw: '', date: t, note: '', panel: null, confirmId: null, busy: false, mode: 'pad', smsText: '', smsErr: '', sms: null, prefer: opts.lineId || opts.pot || null };
  let confirmTimer = null;
  openSheet('Add spending', (body, api) => {
    api.setTitle(st.mode === 'sms' ? 'Paste bank SMS' : 'Add spending');
    api.setActions(st.mode === 'sms' ? [] : [h('button', { class: 'smsbtn', text: 'Paste SMS', onclick: () => { st.mode = 'sms'; st.panel = null; api.refresh(); } })]);
    if (st.mode === 'sms') return buildSms(body, api);
    const p = E.parseAmount(st.raw || '0') || 0;
    const started = E.planStarted(S, st.date);
    const key = started ? E.cycleKeyFor(S, st.date) : S.plan.startKey;
    const lines = E.activeLines(S, key).filter((l) => l.kind === 'envelope' && (l.amount > 0 || (l.id === 'other' && !started))).sort((a, b) => rankLine(a) - rankLine(b));
    const cs = started ? E.cycleInfo(S, st.date) : null;
    const catLeft = {};
    if (cs) for (const x of E.categories(S, cs.key)) catLeft[x.line.id] = x.left;
    const guess = st.prefer && !st.prefer.startsWith('pot:') ? st.prefer : st.note ? E.guessLine(S, st.note) : null;

    // usuals: only on a fresh, today entry
    if (!st.raw && st.date === t && !st.note) {
      const us = E.usuals(S, t, hourNow());
      if (us.length) put(body, h('div', { class: 'add-lbl', text: 'Your usuals' }), h('div', { class: 'usuals' }, us.map((u) => {
        const l = E.lineById(S, u.lineId);
        return h('button', { class: 'usual', 'aria-label': `Log ${u.note || l.name} ${money(u.amount)} to ${l.name}`, onclick: () => save(l, u.amount, { note: u.note }) },
          u.note || l.name, h('b', { class: 'num', text: money(u.amount) }));
      })));
    }

    // amount + live impact
    put(body, h('div', { class: 'amount-display' },
      h('div', { class: 'v num' + (st.raw ? '' : ' placeholder'), text: displayRaw(st.raw) }), h('div', { class: 'c', text: 'EGP' })));
    let impact = null;
    if (cs) {
      const ml = E.monthLeft(S, cs.key);
      const lbl = cs.key === E.cycleKeyFor(S, t) ? 'Left this month ' : 'Left that month ';
      impact = h('div', { class: 'impact' + (ml < 0 ? ' red' : '') }, lbl, h('b', { class: 'num', text: (ml < 0 ? '−' : '') + money(Math.abs(ml)) }));
    } else if (E.tracking(S, st.date)) {
      const before = E.safeToSpend(S, st.date);
      impact = h('div', { class: 'impact' }, 'Until payday you can spend ', h('b', { class: 'num', text: money(Math.max(0, before.leftToday)) }), ' today');
    }
    put(body, impact || h('div', { class: 'impact' }));

    // day + note
    const dayTxt = st.date === t ? 'Today' : st.date === E.addDays(t, -1) ? 'Yesterday' : E.shortDate(st.date);
    put(body, h('div', { class: 'opts' },
      h('button', { class: 'opt' + (st.panel === 'day' ? ' on' : st.date !== t ? ' set' : ''), 'aria-expanded': st.panel === 'day' ? 'true' : 'false', onclick: () => { st.panel = st.panel === 'day' ? null : 'day'; api.refresh(); } }, `${dayTxt} ▾`),
      h('button', { class: 'opt' + (st.panel === 'note' ? ' on' : st.note ? ' set' : ''), 'aria-expanded': st.panel === 'note' ? 'true' : 'false', onclick: () => { st.panel = st.panel === 'note' ? null : 'note'; api.refresh(); } }, st.note ? st.note : 'Add a note')));
    if (st.panel === 'day') {
      const pick = h('input', { type: 'date', value: st.date, max: t, min: E.addDays(t, -400), 'aria-label': 'Pick a date' });
      Object.assign(pick.style, { position: 'absolute', inset: '0', opacity: '0', width: '100%', height: '100%' });
      pick.addEventListener('change', () => { if (E.isValidISO(pick.value) && pick.value <= t) { st.date = pick.value; st.panel = null; api.refresh(); } });
      const d = (iso, label) => h('button', { class: 'opt' + (st.date === iso ? ' on' : ''), onclick: () => { st.date = iso; st.panel = null; api.refresh(); } }, label);
      put(body, h('div', { class: 'daypick' }, d(t, 'Today'), d(E.addDays(t, -1), 'Yesterday'),
        h('label', { class: 'opt' + (st.date < E.addDays(t, -1) ? ' on' : ''), style: { position: 'relative' } }, st.date < E.addDays(t, -1) ? E.shortDate(st.date) : 'Pick a date', pick)));
    }
    if (st.panel === 'note') {
      const inp = h('input', { class: 'note-input', type: 'text', placeholder: 'Where? e.g. Talabat', value: st.note, maxlength: '60', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done', 'aria-label': 'Note' });
      inp.addEventListener('input', () => { st.note = inp.value; });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { st.panel = null; api.refresh(); } });
      inp.addEventListener('blur', () => { setTimeout(() => { if (st.panel === 'note' && document.activeElement !== inp) { st.panel = null; api.refresh(); } }, 150); });
      const sug = E.recentNotes(S, null, 3).filter((n) => n.toLowerCase() !== st.note.trim().toLowerCase());
      put(body, inp, sug.length ? h('div', { class: 'places' }, sug.map((n) => h('button', { class: 'place', onclick: () => { st.note = n; st.panel = null; api.refresh(); } }, n))) : null);
      setTimeout(() => inp.focus(), 60);
    }

    // buckets: tap = save
    put(body, h('div', { class: 'grid6', role: 'group', 'aria-label': 'Where did it go? Tap to save' }, lines.map((l) => {
      const left = catLeft[l.id] != null ? catLeft[l.id] : l.amount;
      let sub, cls = '';
      if (!cs) sub = '';
      else if (l.amount === 0) sub = 'no limit';
      else if (p && left - p < 0) { sub = `${money(p - left)} over after`; cls = ' warn'; }
      else if (p && guess === l.id) sub = `${money(left)} → ${money(left - p)}`;
      else sub = left >= 0 ? `${money(left)} left` : `${money(-left)} over`;
      if (st.confirmId === l.id) { sub = 'Tap again to save'; cls = ' confirm'; }
      const b = h('button', { class: 'bk' + cls + (!p ? ' dim' : '') + (guess === l.id && p ? ' sugg' : ''), 'aria-disabled': p ? 'false' : 'true', onclick: () => tapBucket(l, p) },
        h('span', { class: 'n', text: l.name }), h('span', { class: 'l num', text: sub }));
      if (cs && l.amount > 0) { const m = h('span', { class: 'm' }, h('i')); m.firstChild.style.width = `${Math.min(100, Math.max(0, ((l.amount - left + p) / l.amount) * 100))}%`; b.append(m); }
      return b;
    })));
    // or from spare money / a jar: outside the month
    if (started) {
      const free = E.freeSpare(S);
      const pots = [{ id: 'spare', name: 'Spare', have: free, sub: `${money(Math.max(0, free))} free` }, ...S.jars.map((j) => ({ id: j.id, name: j.name, have: j.have, jar: j, sub: `${money(j.have)} in jar` }))];
      put(body, h('div', { class: 'add-lbl pots-lbl', text: 'Or from spare money' }), h('div', { class: 'grid6 pots' }, pots.map((pt) => {
        let sub = pt.sub, cls = '';
        const fr = Math.max(0, free);
        if (p && pt.jar) { const over = Math.max(0, p - pt.jar.have); if (over > fr) { sub = `${money(over - fr)} short`; cls = ' warn'; } else if (over > 0) sub = `+${money(over)} from free spare`; }
        else if (p && p > fr) { sub = `${money(p - fr)} more than free`; cls = ' warn'; }
        if (st.confirmId === 'pot:' + pt.id) { sub = 'Tap again to save'; cls = ' confirm'; }
        return h('button', { class: 'bk pot' + cls + (!p ? ' dim' : '') + (st.prefer === pt.id || st.prefer === 'pot:' + pt.id ? ' sugg' : ''), 'aria-disabled': p ? 'false' : 'true', onclick: () => tapPot(pt, p) },
          h('span', { class: 'n', text: pt.name }), h('span', { class: 'l num', text: sub }));
      })));
    }
    put(body, h('div', { class: 'hint', text: p ? 'Tap where it went to save' : 'Type an amount, then tap where it went' }));

    // keypad
    const press = (k) => {
      let r = st.raw;
      if (k === 'del') r = r.slice(0, -1);
      else if (k === '.') { if (r.includes('.')) return; r = (r || '0') + '.'; }
      else if (r.includes('.')) { if (r.split('.')[1].length >= 2) return; r += k; }
      else if (r === '0') r = k;
      else { if (r.length >= 8) return; r += k; }
      st.raw = r; st.confirmId = null; if (st.panel === 'note') st.panel = null; api.refresh();
    };
    put(body, h('div', { class: 'keypad' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'].map((k) =>
      h('button', { class: 'key num', 'aria-label': k === 'del' ? 'Delete digit' : k === '.' ? 'Decimal point' : k, onclick: () => press(k) }, k === 'del' ? icon.back() : k))));

    function tapBucket(l, amount) {
      if (!amount) { const v = body.querySelector('.amount-display .v'); if (v) { v.classList.remove('nudge'); void v.offsetWidth; v.classList.add('nudge'); } return; }
      const big = amount > E.toP(20000) || (l.amount > 0 && amount > l.amount * 2 && amount > E.toP(1000));
      if (big && st.confirmId !== l.id) { st.confirmId = l.id; clearTimeout(confirmTimer); confirmTimer = setTimeout(() => { if (st.confirmId === l.id) { st.confirmId = null; api.refresh(); } }, 3000); api.refresh(); return; }
      save(l, amount);
    }
    function tapPot(pt, amount) {
      if (!amount) { const v = body.querySelector('.amount-display .v'); if (v) { v.classList.remove('nudge'); void v.offsetWidth; v.classList.add('nudge'); } return; }
      const free = Math.max(0, E.freeSpare(S));
      const short = (pt.jar ? Math.max(0, amount - pt.jar.have) : amount) > free;
      const big = short || amount > E.toP(20000);
      if (big && st.confirmId !== 'pot:' + pt.id) { st.confirmId = 'pot:' + pt.id; clearTimeout(confirmTimer); confirmTimer = setTimeout(() => { if (st.confirmId === 'pot:' + pt.id) { st.confirmId = null; api.refresh(); } }, 3000); api.refresh(); return; }
      savePot(pt, amount);
    }
    function savePot(pt, amount, extra = {}) {
      if (st.busy) return;
      st.busy = true; clearTimeout(confirmTimer);
      const took = pt.jar ? Math.min(amount, pt.jar.have) : 0;
      const entry = { id: E.uid(), date: st.date, amount, lineId: E.POT, pot: pt.id, note: String(extra.note != null ? extra.note : st.note).trim().slice(0, 60), src: extra.src || 'quick', ts: Date.now(), ...(took ? { jarTook: took } : {}), ...(pt.jar ? { jarName: pt.jar.name } : {}) };
      api.close();
      commit(() => {
        S.entries.push(entry);
        if (pt.jar) { const j = S.jars.find((x) => x.id === pt.id); if (j) { j.have -= took; if (j.have <= 0) S.jars = S.jars.filter((x) => x.id !== j.id); } } // a used-up jar closes itself
      }, pt.jar ? `${money(amount)} EGP from the ${pt.jar.name} jar.` : `${money(amount)} EGP from spare money.`);
    }
    function save(l, amount, extra = {}) {
      if (st.busy) return;
      st.busy = true; clearTimeout(confirmTimer);
      const entry = { id: E.uid(), date: st.date, amount: extra.refund ? -amount : amount, lineId: l.id, note: String(extra.note != null ? extra.note : st.note).trim().slice(0, 60), src: extra.src || 'quick', ts: Date.now() };
      api.close();
      commit(() => {
        S.entries.push(entry);
        const mk = E.merchantKey(entry.note);
        if (mk && entry.amount > 0) S.merchants[mk] = entry.lineId;
      }, extra.refund ? `${money(amount)} EGP back to ${l.name}.` : `${money(amount)} EGP to ${l.name}.`, {
        react: (prev) => {
          const r = E.spendReaction(prev, S, entry, today());
          if (!r) return null;
          if (r.kind === 'bucket') S.meta.fx.buckets[r.key] = 1;
          return r;
        },
      });
    }
    function buildSms() {
      const ta = h('textarea', { placeholder: 'Long-press the bank message, Copy, then tap Paste.', 'aria-label': 'Bank message' });
      ta.value = st.smsText;
      ta.addEventListener('input', () => { st.smsText = ta.value; st.sms = null; });
      const read = () => {
        const r = E.parseSMS(st.smsText);
        if (!r) { st.smsErr = 'Couldn’t find an amount in that message. Go back and type it instead.'; st.sms = null; api.refresh(); return; }
        st.smsErr = ''; st.sms = r; api.refresh();
      };
      const canRead = navigator.clipboard && typeof navigator.clipboard.readText === 'function';
      put(body, h('p', { class: 'why', style: { marginTop: '4px' }, text: 'Copy the message from your bank, then tap Paste. Margin reads it on your phone — nothing is sent anywhere.' }),
        h('div', { class: 'field', style: { marginTop: '10px' } }, ta), h('div', { class: 'errmsg', text: st.smsErr }),
        h('div', { style: { display: 'flex', gap: '8px' } },
          canRead ? h('button', { class: 'btn line', text: 'Paste', onclick: async () => { try { const x = await navigator.clipboard.readText(); if (x) { st.smsText = x; read(); } } catch { ta.focus(); } } }) : null,
          h('button', { class: 'btn ink', style: { flex: '1' }, text: 'Read it', onclick: read })));
      if (st.sms) {
        const r = st.sms;
        const guessL = E.guessLine(S, r.merchant);
        const started = E.planStarted(S, t);
        const key = started ? E.cycleKeyFor(S, t) : S.plan.startKey;
        const ls = E.activeLines(S, key).filter((l) => l.kind === 'envelope' && (l.amount > 0 || (l.id === 'other' && !started))).sort((a, b) => rankLine(a) - rankLine(b));
        put(body, h('div', { class: 'found' },
          h('div', { class: 'r' }, h('span', { text: r.isCredit ? 'Money in' : 'Amount' }), h('span', { class: 'v num' + (r.isCredit ? ' pos' : ''), text: (r.isCredit ? '+' : '') + money(r.amount) })),
          r.merchant ? h('div', { class: 'r' }, h('span', { text: 'Where' }), h('span', { class: 'v', text: r.merchant })) : null),
          r.isCredit ? h('p', { class: 'why', style: { marginTop: '8px' }, text: 'This looks like money coming back to you. It will be saved as money back.' }) : null,
          h('div', { class: 'add-lbl', style: { textAlign: 'center', marginTop: '16px' }, text: r.isCredit ? 'Back to which bucket?' : 'Where did it go?' }),
          h('div', { class: 'grid6' }, ls.map((l) => h('button', { class: 'bk' + (guessL === l.id ? ' sugg' : ''), onclick: () => save(l, r.amount, { note: r.merchant, src: 'sms', refund: r.isCredit }) },
            h('span', { class: 'n', text: l.name }), h('span', { class: 'l', text: guessL === l.id ? 'usual for this place' : '' }))),
            started && !r.isCredit ? h('button', { class: 'bk pot', onclick: () => savePot({ id: 'spare', name: 'Spare money' }, r.amount, { note: r.merchant, src: 'sms' }) }, h('span', { class: 'n', text: 'Spare' }), h('span', { class: 'l', text: `${money(Math.max(0, E.freeSpare(S)))} free` })) : null));
      }
      put(body, h('button', { class: 'btn quiet wide', style: { marginTop: '10px' }, text: 'Back to keypad', onclick: () => { st.mode = 'pad'; api.refresh(); } }));
      if (!st.smsText) setTimeout(() => ta.focus(), 250);
    }
  });
}

/* ---------------- edit a logged entry ---------------- */
function openEntry(entry) {
  const find = () => S.entries.find((e) => e.id === entry.id);
  let confirmDelete = false;
  openSheet('Entry', (body, api) => {
    const e = find();
    if (!e) { api.close(); return; }
    const l = e.pot ? null : E.lineById(S, e.lineId);
    const where = e.pot ? potName(e) : l ? l.name : 'Other';
    api.setTitle(`${where}${e.note ? ' · ' + e.note : ''}`);
    const refund = e.amount < 0;
    const update = (patch, msg) => commit(() => { const x = S.entries.find((y) => y.id === e.id); if (x) Object.assign(x, patch); }, msg);
    const row = (label, value, fn, cls = '') => h('button', { class: 'row ' + cls, onclick: fn }, h('div', { class: 'main' }, h('div', { class: 'name', text: label })), value != null ? h('div', { class: 'tag', text: value }) : null, h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }));
    const dateInput = h('input', { type: 'date', value: e.date, max: today(), min: E.addDays(today(), -400), 'aria-label': 'Change day' });
    Object.assign(dateInput.style, { position: 'absolute', inset: '0', opacity: '0', width: '100%', height: '100%' });
    dateInput.addEventListener('change', () => { if (E.isValidISO(dateInput.value) && dateInput.value <= today()) { update({ date: dateInput.value }, 'Day changed.'); api.refresh(); } });
    const dayRow = h('label', { class: 'row', style: { position: 'relative' } }, h('div', { class: 'main' }, h('div', { class: 'name', text: 'Change day' })), h('div', { class: 'tag', text: E.longDate(e.date) }), h('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }), dateInput);
    put(body,
      h('div', { class: 'amount-display' }, h('div', { class: 'v num' + (refund ? ' refund' : ''), text: (refund ? '+' : '') + money(Math.abs(e.amount)) }), h('div', { class: 'c', text: refund ? 'EGP BACK' : 'EGP' })),
      h('div', { class: 'list', style: { marginTop: '16px' } },
        row('Change amount', null, () => amountSheet({ title: 'Change amount', label: refund ? 'Money back' : 'Amount', initial: Math.abs(e.amount), confirm: 'Save' }, (p) => { update({ amount: refund ? -p : p }, 'Amount changed.'); })),
        row('Change bucket', where, () => pickBucket(e)),
        dayRow,
        row(e.note ? 'Edit note' : 'Add a note', e.note || null, () => noteSheet(e)),
        !refund && !e.pot ? row('Got money back', null, () => amountSheet({ title: 'Got money back', label: 'How much came back?', initial: e.amount, hint: `It goes back into ${l ? l.name : 'Other'}.`, confirm: 'Add money back' }, (p) => {
          commit(() => { S.entries.push({ id: E.uid(), date: today(), amount: -Math.min(p, e.amount), lineId: e.lineId, note: `${e.note || (l ? l.name : 'Other')} refund`.slice(0, 60), src: 'quick', ts: Date.now() }); }, `${money(Math.min(p, e.amount))} EGP back to ${l ? l.name : 'Other'}.`);
        }), 'pos-row') : null,
        h('button', { class: 'row danger-row', onclick: () => {
          if (!confirmDelete) { confirmDelete = true; api.refresh(); return; }
          api.close(); commit(() => { dropEntry(e.id); }, 'Deleted.');
        } }, h('div', { class: 'main' }, h('div', { class: 'name', text: confirmDelete ? 'Tap again to delete' : 'Delete' })))));
  });
}
function pickBucket(e) {
  openSheet('Change bucket', (body, api) => {
    const key = E.planStarted(S, e.date) ? E.cycleKeyFor(S, e.date) : S.plan.startKey;
    const ls = E.activeLines(S, key).filter((l) => l.kind === 'envelope' && (l.amount > 0 || l.id === 'other' || l.id === e.lineId)).sort((a, b) => rankLine(a) - rankLine(b));
    // moving out of a jar gives the jar's part back
    const unjar = (x) => { if (x.jarTook) { const j = S.jars.find((y) => y.id === x.pot); if (j) j.have = Math.min(j.goal, j.have + x.jarTook); } delete x.jarTook; delete x.jarName; };
    put(body, h('div', { class: 'grid6' }, ls.map((l) => h('button', { class: 'bk' + (!e.pot && l.id === e.lineId ? ' press' : ''), onclick: () => {
      api.close();
      commit(() => { const x = S.entries.find((y) => y.id === e.id); if (x) { unjar(x); delete x.pot; x.lineId = l.id; } const mk = E.merchantKey(e.note); if (mk) S.merchants[mk] = l.id; }, `Moved to ${l.name}.`);
    } }, h('span', { class: 'n', text: l.name }), h('span', { class: 'l', text: !e.pot && l.id === e.lineId ? 'current' : '' }))),
    E.planStarted(S, e.date) ? h('button', { class: 'bk pot' + (e.pot === 'spare' ? ' press' : ''), onclick: () => {
      api.close();
      commit(() => { const x = S.entries.find((y) => y.id === e.id); if (x) { unjar(x); x.pot = 'spare'; x.lineId = E.POT; } }, 'Moved to spare money.');
    } }, h('span', { class: 'n', text: 'Spare money' }), h('span', { class: 'l', text: e.pot === 'spare' ? 'current' : 'outside the month' })) : null));
  });
}
function noteSheet(e) {
  openSheet(e.note ? 'Edit note' : 'Add a note', (body, api) => {
    const inp = h('input', { type: 'text', value: e.note || '', maxlength: '60', placeholder: 'Where? e.g. Talabat', autocomplete: 'off', autocapitalize: 'words' });
    const done = () => { api.close(); commit(() => { const x = S.entries.find((y) => y.id === e.id); if (x) x.note = inp.value.trim().slice(0, 60); }, 'Note saved.'); };
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') done(); });
    put(body, h('div', { class: 'field' }, inp), h('button', { class: 'btn ink wide', style: { marginTop: '14px' }, text: 'Save note', onclick: done }));
    setTimeout(() => inp.focus(), 250);
  });
}

/* ---------------- small reusable sheets ---------------- */
function amountSheet({ title, label, initial, hint, confirm = 'Save', allowZero = false, allowNegative = false }, onDone) {
  openSheet(title, (body, api) => {
    const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: initial != null ? rawFromP(initial) : '' });
    if (initial != null && initial < 0) input.value = '-' + input.value;
    const err = h('div', { class: 'errmsg' });
    const go = () => {
      let v = input.value.trim(); let neg = false;
      if (allowNegative && /^[-−]/.test(v)) { neg = true; v = v.slice(1); }
      const p = E.parseAmount(v);
      if (p == null || (!allowZero && p === 0)) { err.textContent = 'Type an amount, like 1500.'; return; }
      api.close(); onDone(neg ? -p : p);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    put(body, h('div', { class: 'field' }, h('label', { text: label }), input, hint ? h('div', { class: 'hint', text: hint }) : null), err,
      h('button', { class: 'btn ink wide', style: { marginTop: '14px' }, text: confirm, onclick: go }));
    setTimeout(() => input.focus(), 260);
  });
}
/* ---------------- when I got paid ---------------- */
// Shown once the plan has started, or in the days just before its first payday.
function canSetPaidOn(t) {
  if (!S.plan) return false;
  if (E.planStarted(S, t)) return true;
  return E.daysBetween(t, E.cycleStart(S, S.plan.startKey)) <= E.PAID_WINDOW;
}
function openPaidOn() {
  const t = today();
  const st = { date: t };
  openSheet('When did you get paid?', (body, api) => {
    const res = E.paidOn(S, st.date);
    put(body, h('p', { class: 'lede', text: `Your month starts the day your salary lands. Usually that’s the ${ordinal(S.plan.payday)}.` }));
    const pick = h('input', { type: 'date', value: st.date, max: t, min: E.addDays(t, -45), 'aria-label': 'Pick a date' });
    Object.assign(pick.style, { position: 'absolute', inset: '0', opacity: '0', width: '100%', height: '100%' });
    pick.addEventListener('change', () => { if (E.isValidISO(pick.value) && pick.value <= t) { st.date = pick.value; api.refresh(); } });
    const d = (iso, label) => h('button', { class: 'opt' + (st.date === iso ? ' on' : ''), onclick: () => { st.date = iso; api.refresh(); } }, label);
    const older = st.date < E.addDays(t, -1);
    put(body, h('div', { class: 'daypick', style: { marginTop: '16px' } }, d(t, 'Today'), d(E.addDays(t, -1), 'Yesterday'),
      h('label', { class: 'opt' + (older ? ' on' : ''), style: { position: 'relative' } }, older ? E.shortDate(st.date) : 'Pick a date', pick)));
    if (res.ok) {
      const days = E.daysBetween(res.start, res.end) + 1;
      put(body, h('div', { class: 'found' },
        h('div', { class: 'r' }, h('span', { text: 'New month' }), h('span', { class: 'v num', text: `${E.shortDate(res.start)} – ${E.shortDate(res.end)}` })),
        h('div', { class: 'r' }, h('span', { text: 'Length' }), h('span', { class: 'v num', text: `${days} days` }))),
        h('p', { class: 'why', style: { marginTop: '10px' }, text: res.changed ? `Spending from ${E.shortDate(res.start)} on counts in the new month, and the daily share starts fresh. Bills you already marked as paid stay paid.` : 'That’s already when this month started.' }));
    } else {
      const msg = res.reason === 'far' ? `That’s more than ${E.PAID_WINDOW} days from your usual payday. If your payday has changed for good, change it in Edit plan.`
        : res.reason === 'before-plan' ? 'Your plan hadn’t started yet on that day.'
        : 'That day would squeeze out a whole month. Pick a day closer to your usual payday.';
      put(body, h('p', { class: 'warnline', style: { marginTop: '14px', textAlign: 'left' }, text: msg }));
      if (res.reason === 'far') put(body, h('button', { class: 'btn line wide', style: { marginTop: '8px' }, text: 'Edit plan', onclick: () => { api.close(); openEditor(); } }));
    }
    if (res.ok && res.changed) {
      put(body, h('button', { class: 'btn ink wide', style: { marginTop: '18px' }, text: res.isUsual ? 'Back to my usual payday' : `Start my month on ${E.shortDate(res.start)}`, onclick: () => {
        api.close();
        commit(() => { E.applyPaidOn(S, res); }, res.isUsual ? 'Back to your usual payday.' : `Your month now starts ${E.shortDate(res.start)}.`);
      } }));
    }
  });
}

function confirmSheet(title, text, yes, onYes, { danger = false } = {}) {
  openSheet(title, (body, api) => {
    put(body, h('p', { class: 'lede', text }),
      h('button', { class: 'btn wide ' + (danger ? 'danger line' : 'ink'), style: { marginTop: '20px' }, text: yes, onclick: () => { api.close(); onYes(); } }),
      h('button', { class: 'btn quiet wide', style: { marginTop: '6px' }, text: 'Cancel', onclick: () => api.close() }));
  });
}

/* ================= PLAN ================= */
function planScreen() {
  const t = today();
  const started = E.planStarted(S, t);
  const key = started ? E.cycleKeyFor(S, t) : S.plan.startKey;
  const b = E.budgetFor(S, key);
  const mv = E.cycleMoneyMoves(S, key);
  const scr = h('main', { class: 'screen' });
  put(scr, topline(started ? `${E.shortDate(E.cycleStart(S, key))} – ${E.shortDate(E.cycleEnd(S, key))}` : `Starts ${E.shortDate(E.cycleStart(S, key))}`));
  put(scr, h('h1', { class: 'title', text: 'The plan' }),
    h('p', { class: 'lede num', text: `${money(b.income)} EGP comes in on the ${ordinal(S.plan.payday)}. Every pound has a job.` }));

  if (b.free < 0) put(scr, card('red', 'Needs a fix', `This plan spends ${money(-b.free)} EGP more than comes in`, 'Trim a flexible bucket in Edit plan so the month closes.', [h('button', { class: 'btn ink', text: 'Edit plan', onclick: openEditor })]));

  const segs = [['Fixed bills & essentials', b.fixed, 'c-fixed'], ['Flexible', b.lifestyle, 'c-life'], ['Toward your debt', mv.debtTarget, 'c-debt'], ['To savings', mv.saveTarget, 'c-save']];
  const total = Math.max(b.income, segs.reduce((a, s) => a + s[1], 0));
  const split = h('div', { class: 'split', role: 'img', 'aria-label': segs.map((s) => `${s[0]} ${money(s[1])}`).join(', ') });
  for (const [, v, c] of segs) if (v > 0) { const i = h('i', { class: c }); i.style.flex = String(v / total); split.append(i); }
  const COLORS = { 'c-fixed': '#2D2B26', 'c-life': '#B9A27A', 'c-debt': '#A3452B', 'c-save': '#1E5A43' };
  put(scr, split, h('div', { class: 'legend' }, segs.map(([l, v, c]) => h('div', { style: { borderColor: COLORS[c] } }, h('div', { class: 'v num', text: money(v) }), h('div', { class: 'l', text: l })))));

  const lines = E.activeLines(S, key);
  const paid = S.bills[key] || {};
  const lineRow = (l, withStatus) => {
    const metaBits = [];
    if (l.note) metaBits.push(l.note);
    if (l.until) metaBits.push(`last payment ${E.monthShort(l.until)}`);
    const tag = null;
    return h('div', { class: 'row' }, h('div', { class: 'main' }, h('div', { class: 'name', text: l.name }), metaBits.length ? h('div', { class: 'meta wrap', text: metaBits.join(' · ') }) : null),
      h('div', { style: { textAlign: 'right' } }, h('div', { class: 'amt num', text: money(l.amount) }), tag));
  };
  const sec = (title, why, rows, right) => [h('h2', { class: 'sec' }, title, right ? h('span', { class: 'r num', text: right }) : null), why ? h('p', { class: 'why', text: why }) : null, h('div', { class: 'list' }, rows)];

  const bills = lines.filter((l) => l.kind === 'bill');
  const ess = lines.filter((l) => l.group === 'fixed' && l.kind === 'envelope');
  const flex = lines.filter((l) => l.group === 'lifestyle' && l.amount > 0);
  if (bills.length) put(scr, ...sec('Fixed bills', 'Paid once each cycle. You mark them paid on Today.', bills.map((l) => lineRow(l)), money(b.fixedBills)));
  if (ess.length) put(scr, ...sec('Essentials', 'Spent through the month. These don’t eat into your flexible money.', ess.map((l) => lineRow(l)), money(b.fixedSpend)));
  if (flex.length) put(scr, ...sec('Flexible', 'Where the plan bends. Your daily safe-to-spend comes from here.', flex.map((l) => lineRow(l)), money(b.lifestyle)));

  // debts
  if (S.plan.debts.length) {
    const rows = E.debtsOrdered(S).map((d) => {
      const bal = E.debtBalance(S, d);
      const paidSince = d.balance - bal;
      const bar = h('div', { class: 'bar g' }, h('i')); bar.firstChild.style.width = `${d.balance ? (paidSince / d.balance) * 100 : 100}%`;
      return h('button', { class: 'row', style: { display: 'block' }, onclick: () => updateDebtBalance(d) },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px' } },
          h('div', { class: 'main' }, h('div', { class: 'name', text: d.name }), h('div', { class: 'meta', text: bal === 0 ? 'Cleared' : (d.note || `${money(paidSince)} paid so far`) })),
          h('div', { class: 'amt num' + (bal === 0 ? ' pos' : ''), text: bal === 0 ? '0' : money(bal) })),
        bar);
    });
    put(scr, ...sec('Debt', mv.debtTarget > 0 ? `${money(mv.debtTarget)} EGP goes to debt this cycle, highest-cost first. Tap a debt to match it to your latest statement.` : 'Tap a debt to match it to your latest statement.', rows, money(E.totalDebt(S))));
  }
  // savings
  const svb = E.savingsBalance(S);
  put(scr, ...sec('Savings', mv.saveTarget > 0 ? `${money(mv.saveTarget)} EGP goes to savings this cycle.` : 'Grows once the debt is cleared.', [
    h('button', { class: 'row', onclick: openSavingsSheet }, h('div', { class: 'main' }, h('div', { class: 'name', text: 'Savings balance' }), h('div', { class: 'meta', text: 'Tap to add or take money out' })), h('div', { class: 'amt num' + (svb < 0 ? ' neg' : ''), text: money(svb) })),
  ]));
  const tasks = E.pendingTasks(S);
  if (tasks.length) put(scr, ...sec('Scheduled', null, tasks.map((x) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('div', { class: 'name', text: x.title }), h('div', { class: 'meta', text: `${E.shortDate(x.due)} · ${x.from === 'savings' ? 'from savings' : 'from the cycle'}` })), h('div', { class: 'amt num', text: money(x.amount) })))));

  put(scr, h('button', { class: 'btn line wide', style: { marginTop: '30px' }, text: 'Edit plan', onclick: openEditor }));
  return scr;
}

function updateDebtBalance(d) {
  amountSheet({ title: d.name, label: 'Balance on your latest statement', initial: E.debtBalance(S, d), allowZero: true, hint: 'Use this when interest or fees change the number. Payments you log from now on come off this.', confirm: 'Update balance' }, (p) => {
    commit(() => { const x = S.plan.debts.find((y) => y.id === d.id); x.balance = p; x.asOf = Date.now(); }, `${d.name} updated.`);
  });
}
function openSavingsSheet() {
  openSheet('Savings', (body, api) => {
    const bal = E.savingsBalance(S);
    put(body, h('p', { class: 'lede num', text: `Balance: ${money(bal)} EGP` }),
      h('button', { class: 'btn ink wide', style: { marginTop: '18px' }, text: 'Add to savings', onclick: () => { api.close(); amountSheet({ title: 'Add to savings', label: 'Amount', confirm: 'Add' }, (p) => addSavings(p, 'manual')); } }),
      h('button', { class: 'btn line wide', style: { marginTop: '10px' }, text: 'Take money out', onclick: () => { api.close(); amountSheet({ title: 'Take from savings', label: 'Amount', confirm: 'Take out' }, (p) => addSavings(-p, 'manual')); } }),
      h('button', { class: 'btn quiet wide', style: { marginTop: '10px' }, text: 'Correct the balance', onclick: () => { api.close(); amountSheet({ title: 'Savings balance', label: 'What’s actually in savings now?', initial: bal, allowZero: true, confirm: 'Update' }, (p) => commit(() => { S.plan.savings.balance = p; S.plan.savings.asOf = Date.now(); }, 'Savings updated.')); } }));
  });
}

/* ================= ROAD ================= */
function roadScreen() {
  const t = today();
  const pr = E.project(S, t);
  const scr = h('main', { class: 'screen' });
  put(scr, topline('The road'));
  const debt = E.totalDebt(S);
  const longest = S.plan.lines.filter((l) => l.until && l.until >= (E.planStarted(S, t) ? E.cycleKeyFor(S, t) : S.plan.startKey)).sort((a, b) => (a.until < b.until ? 1 : -1))[0];
  const hero = h('section', { class: 'hero' });
  if (debt === 0) put(hero, h('div', { class: 'label', text: 'Debt' }), h('div', { class: 'big', style: { fontSize: '52px' }, text: 'All clear.' }));
  else if (pr.debtFreeKey && pr.debtFreeKey !== 'now') put(hero, h('div', { class: 'label', text: 'Free of debt by' }), h('div', { class: 'big', style: { fontSize: '56px' }, text: E.monthYear(pr.debtFreeKey) }));
  else put(hero, h('div', { class: 'label', text: 'Debt' }), h('div', { class: 'big', style: { fontSize: '40px' }, text: 'More than 5 years away' }), h('div', { class: 'sub', text: 'Your plan has no room for debt payments. Look at Edit plan.' }));
  if (longest) put(hero, h('div', { class: 'sub', text: `${longest.name}: last payment ${E.monthYear(longest.until)}.` }));
  put(scr, hero);

  // chart: debt falling, savings rising
  const horizon = Math.min(pr.series.length, Math.max(15, (pr.debtFreeKey && pr.debtFreeKey !== 'now' ? E.keyDiff(pr.startKey, pr.debtFreeKey) : 0) + 10));
  const ser = pr.series.slice(0, horizon);
  if (ser.length > 1) put(scr, chart(ser, debt));

  // timeline
  const items = [];
  const nowKey = E.planStarted(S, t) ? E.cycleKeyFor(S, t) : null;
  for (const task of S.plan.tasks.filter((x) => x.done)) items.push({ state: 'done', when: E.shortDate(task.due), what: `${task.title} paid`, det: `${money(task.amount)} EGP` });
  for (const d of S.plan.debts) if (d.balance > 0 && E.debtBalance(S, d) === 0) {
    const last = S.debtPays.filter((p) => p.debtId === d.id).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    items.push({ state: 'done', when: last ? E.shortDate(last.date) : '', what: `${d.name} cleared`, det: null });
  }
  if (nowKey) for (const l of S.plan.lines) if (l.until && l.until < nowKey && l.until >= S.plan.startKey) items.push({ state: 'done', when: E.monthShort(l.until), what: `Last ${E.lcName(l.name)} payment`, det: `Frees ${money(l.amount)} EGP a month` });
  items.push({ state: 'now', when: 'Today', what: debt > 0 ? `${money(debt)} EGP of debt left` : `${money(E.savingsBalance(S))} EGP saved`, det: debt > 0 ? `${money(E.savingsBalance(S))} EGP in savings` : null });
  const future = [];
  for (const task of E.pendingTasks(S)) future.push({ sort: task.due, when: E.shortDate(task.due), what: task.title, det: `${money(task.amount)} EGP ${task.from === 'savings' ? 'from savings' : ''}`.trim() });
  for (const ev of pr.events) {
    const det = ev.type === 'debt' ? nextDebtLine(ev.debtId) : `Frees ${money(ev.frees)} EGP a month`;
    future.push({ sort: E.cycleStart(S, ev.key), when: E.monthShort(ev.key), what: ev.title, det });
  }
  // savings milestones
  const sv0 = E.savingsBalance(S);
  const essentials = E.budgetFor(S, nowKey || S.plan.startKey).fixed;
  const goals = [];
  if (S.plan.savings.balance > 0 && sv0 < S.plan.savings.balance) goals.push([S.plan.savings.balance, 'Savings back where they started']);
  goals.push([essentials * 3, '3 months of essentials saved']);
  goals.push([essentials * 6, '6 months of essentials saved']);
  for (const [target, title] of goals) {
    if (sv0 >= target) continue;
    const hit = pr.series.find((x) => x.savings >= target);
    if (hit) future.push({ sort: E.cycleStart(S, hit.key) + 'z', when: E.monthShort(hit.key), what: title, det: `${money(target)} EGP` });
  }
  future.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  future.forEach((f, i) => items.push({ ...f, state: i === 0 ? 'next' : '' }));

  put(scr, h('h2', { class: 'sec', text: 'Milestones' }), h('div', { class: 'tl' }, items.map((it) =>
    h('div', { class: 'item ' + it.state }, h('span', { class: 'dot', 'aria-hidden': 'true' }),
      h('div', { class: 'when', text: it.when }), h('div', { class: 'what num', text: it.what }), it.det ? h('div', { class: 'det num', text: it.det }) : null))));
  const end = pr.series.find((x) => x.key === `${Number(t.slice(0, 4)) + 1}-12`);
  if (end) put(scr, h('p', { class: 'why', style: { marginTop: '6px' }, text: `If every cycle follows the plan, you’d have about ${money(Math.round(end.savings / 100000) * 100000)} EGP saved by ${E.monthYear(end.key)}.` }));
  put(scr, h('p', { class: 'why', style: { marginTop: '14px' }, text: 'Dates assume each pay cycle follows the plan. They move with the payments you actually log.' }));
  return scr;
}
function nextDebtLine(id) {
  const order = E.debtsOrdered(S);
  const i = order.findIndex((d) => d.id === id);
  const nxt = order.slice(i + 1).find((d) => E.debtBalance(S, d) > 0);
  return nxt ? `Then everything goes to ${E.lcName(nxt.name)}` : 'Then the money goes to savings';
}
function chart(ser, debtNow) {
  const W = 340, H = 150, pl = 4, pr = 4, pt = 12, pb = 22;
  const max = Math.max(1, ...ser.map((x) => Math.max(x.savings, x.debt)));
  const X = (i) => pl + (i / (ser.length - 1)) * (W - pl - pr);
  const Y = (v) => pt + (1 - Math.max(0, v) / max) * (H - pt - pb);
  const path = (f) => ser.map((x, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(f(x)).toFixed(1)}`).join('');
  const svg = sv('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Projected debt going down and savings going up' });
  svg.append(sv('line', { x1: pl, x2: W - pr, y1: H - pb, y2: H - pb, stroke: '#DAD3C3', 'stroke-width': '1' }));
  svg.append(sv('path', { d: `${path((x) => x.savings)}L${X(ser.length - 1)},${H - pb}L${X(0)},${H - pb}Z`, fill: '#1E5A43', opacity: '.08' }));
  if (debtNow > 0) svg.append(sv('path', { d: path((x) => x.debt), fill: 'none', stroke: '#A3452B', 'stroke-width': '1.6', 'vector-effect': 'non-scaling-stroke' }));
  svg.append(sv('path', { d: path((x) => x.savings), fill: 'none', stroke: '#1E5A43', 'stroke-width': '2', 'vector-effect': 'non-scaling-stroke' }));
  const lab = (i, anchor) => { const tx = sv('text', { x: X(i), y: H - 6, 'text-anchor': anchor, class: 'ax' }); tx.textContent = E.monthShort(ser[i].key); return tx; };
  svg.append(lab(0, 'start'), lab(Math.floor((ser.length - 1) / 2), 'middle'), lab(ser.length - 1, 'end'));
  const key = h('div', { class: 'ruler-cap', style: { justifyContent: 'flex-start', gap: '16px', marginTop: '4px' } },
    debtNow > 0 ? h('span', { style: { color: '#A3452B' }, text: '— Debt' }) : null, h('span', { style: { color: '#1E5A43' }, text: '— Savings' }));
  return h('div', { style: { marginTop: '18px' } }, svg, key);
}

/* ================= LOG ================= */
function logItems() {
  const items = [];
  for (const e of S.entries) {
    const l = E.lineById(S, e.lineId);
    const where = e.pot ? potName(e) : l ? l.name : 'Other';
    items.push({ kind: 'spend', id: e.id, date: e.date, ts: e.ts, amount: e.amount, title: e.note || where, sub: (e.pot ? `From ${e.pot === 'spare' ? 'spare money' : `the ${where} jar`}` : where) + (e.src === 'sms' ? ' · from SMS' : ''), lineId: e.lineId, pot: e.pot || null, ref: e });
  }
  for (const [key, m] of Object.entries(S.bills)) for (const [lid, rec] of Object.entries(m)) {
    const l = E.lineById(S, lid);
    items.push({ kind: 'bill', id: `${key}:${lid}`, date: rec.date, ts: rec.ts, amount: rec.amount, title: l ? l.name : 'Bill', sub: 'Bill paid', key, lineId: lid });
  }
  const groups = {};
  for (const p of S.debtPays) { const g = p.group || p.id; (groups[g] ||= []).push(p); }
  for (const [g, ps] of Object.entries(groups)) {
    const names = ps.map((p) => (S.plan.debts.find((d) => d.id === p.debtId) || {}).name || 'debt').join(' & ');
    const from = ps[0].from === 'savings' ? 'from spare money' : ps[0].from === 'extra' ? 'leftover money' : 'this cycle';
    items.push({ kind: 'debt', id: g, date: ps[0].date, ts: ps[0].ts, amount: ps.reduce((a, p) => a + p.amount, 0), title: `Paid ${E.lcName(names)}`, sub: `Toward your debt · ${from}`, group: g });
  }
  for (const s of S.savingsLog) {
    const title = s.src === 'move' ? `${nameIn(s.lineId)} to spare` : s.src === 'income' ? (s.amount >= 0 ? 'Salary above plan' : 'Salary below plan')
      : s.src === 'sweep' ? 'Left from last month' : s.src === 'fix' ? (s.note || 'Spare money changed') : s.amount >= 0 ? 'Added to spare' : 'Taken from spare';
    items.push({ kind: 'save', id: s.id, date: s.date, ts: s.ts, amount: s.amount, title, sub: s.note || 'Spare money' });
  }
  return items.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : b.ts - a.ts));
}
function potName(e) { if (e.pot === 'spare') return 'Spare money'; const j = S.jars.find((x) => x.id === e.pot); return j ? j.name : e.jarName || 'Jar'; }
// Deleting a spend that came out of a jar puts the jar's part back, if the jar still exists.
function dropEntry(id) {
  const e = S.entries.find((x) => x.id === id);
  if (e && e.jarTook) { const j = S.jars.find((x) => x.id === e.pot); if (j) j.have = Math.min(j.goal, j.have + e.jarTook); }
  S.entries = S.entries.filter((x) => x.id !== id);
}
function logScreen() {
  const scr = h('main', { class: 'screen' });
  put(scr, topline('Log'), h('h1', { class: 'title', text: 'Everything, in order' }), S.entries.length || S.debtPays.length ? h('p', { class: 'why', style: { marginTop: '8px' }, text: 'Tap to edit. Swipe left to delete.' }) : null);
  const search = h('input', { class: 'search', type: 'search', placeholder: 'Search', value: ui.logQuery, 'aria-label': 'Search the log', autocomplete: 'off' });
  let tmr;
  search.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { ui.logQuery = search.value; const list = scr.querySelector('#loglist'); list.replaceWith(buildList()); }, 120); });
  const used = new Set(S.entries.map((e) => e.lineId));
  const rank = (l) => (l.id === 'other' ? 2 : l.group === 'lifestyle' ? 0 : 1);
  const filters = [['all', 'All'], ...S.plan.lines.filter((l) => l.kind === 'envelope' && (l.amount > 0 || used.has(l.id))).sort((a, b) => rank(a) - rank(b)).map((l) => [l.id, l.name]), ['spare', 'Spare'], ['payments', 'Payments']];
  if (!filters.some((f) => f[0] === ui.logFilter)) ui.logFilter = 'all';
  const chips = h('div', { class: 'chips', role: 'tablist' }, filters.map(([id, n]) => h('button', { class: 'chip' + (ui.logFilter === id ? ' on' : ''), role: 'tab', 'aria-selected': ui.logFilter === id ? 'true' : 'false', text: n, onclick: () => { ui.logFilter = id; ui.logLimit = 120; render(); } })));
  put(scr, search, chips);

  function buildList() {
    let items = logItems();
    if (ui.logFilter === 'payments') items = items.filter((i) => i.kind !== 'spend');
    else if (ui.logFilter === 'spare') items = items.filter((i) => (i.kind === 'spend' && i.pot) || i.kind === 'save');
    else if (ui.logFilter !== 'all') items = items.filter((i) => i.kind === 'spend' && i.lineId === ui.logFilter);
    const q = ui.logQuery.trim().toLowerCase();
    if (q) items = items.filter((i) => `${i.title} ${i.sub} ${money(i.amount)} ${E.fromP(i.amount)}`.toLowerCase().includes(q));
    const wrap = h('div', { id: 'loglist' });
    if (!items.length) {
      put(wrap, h('div', { class: 'empty' }, h('span', { class: 'serif', text: q ? 'Nothing matches.' : 'Nothing here yet.' }), q ? 'Try another word or amount.' : 'Tap + to log your first spend. It takes two taps.'));
      return wrap;
    }
    const shown = items.slice(0, ui.logLimit);
    let day = null, block = null;
    const dayTotals = {};
    for (const i of items) if (i.kind === 'spend') dayTotals[i.date] = (dayTotals[i.date] || 0) + i.amount;
    for (const i of shown) {
      if (i.date !== day) {
        day = i.date;
        put(wrap, h('div', { class: 'dayhead' }, h('span', { text: day === today() ? 'Today' : day === E.addDays(today(), -1) ? 'Yesterday' : E.longDate(day) }), dayTotals[day] ? h('span', { class: 'num', text: `${money(dayTotals[day])} spent` }) : null));
        block = h('div'); put(wrap, block);
      }
      const isIn = i.kind === 'spend' ? i.amount < 0 : i.kind === 'save' && i.amount < 0 ? false : false;
      const amtTxt = i.kind === 'spend' ? (i.amount < 0 ? `+${money(-i.amount)}` : money(i.amount)) : i.kind === 'save' ? (i.amount >= 0 ? money(i.amount) : `−${money(-i.amount)}`) : money(i.amount);
      const rowEl = h('button', { class: 'row', onclick: () => openLogItem(i) },
        h('div', { class: 'main' }, h('div', { class: 'name', text: i.title }), h('div', { class: 'meta', text: i.sub })),
        h('div', { class: 'amt num' + (isIn ? ' pos' : '') + (i.kind !== 'spend' ? ' muted' : ''), text: amtTxt }));
      block.append(swipeRow(rowEl, i.kind === 'spend' ? 'Delete' : 'Remove', () => removeLogItem(i)));
    }
    if (items.length > shown.length) put(wrap, h('button', { class: 'btn line wide', style: { marginTop: '18px' }, text: `Show ${Math.min(120, items.length - shown.length)} more`, onclick: () => { ui.logLimit += 120; const list = scr.querySelector('#loglist'); list.replaceWith(buildList()); } }));
    return wrap;
  }
  put(scr, buildList());
  return scr;
}
function removeLogItem(i) {
  commit(() => {
    if (i.kind === 'spend') dropEntry(i.id);
    else if (i.kind === 'bill') { if (S.bills[i.key]) { delete S.bills[i.key][i.lineId]; if (!Object.keys(S.bills[i.key]).length) delete S.bills[i.key]; } }
    else if (i.kind === 'debt') {
      const ps = S.debtPays.filter((p) => (p.group || p.id) === i.group);
      for (const p of ps) if (p.taskId) { const tk = S.plan.tasks.find((x) => x.id === p.taskId); if (tk) tk.done = false; }
      S.debtPays = S.debtPays.filter((p) => (p.group || p.id) !== i.group);
    } else S.savingsLog = S.savingsLog.filter((s) => s.id !== i.id);
  }, i.kind === 'spend' ? 'Deleted.' : 'Payment removed.');
}
function openLogItem(i) {
  if (i.kind === 'spend') return openEntry(i.ref);
  const text = i.kind === 'bill' ? `This marks ${i.title} as not paid for that cycle.` : i.kind === 'debt' ? 'This removes the payment. Your debt balance goes back up by the same amount.' : 'This removes it from your spare money.';
  confirmSheet(`${i.title} · ${money(Math.abs(i.amount))} EGP`, `${E.longDate(i.date)}. ${text}`, 'Undo this payment', () => removeLogItem(i), { danger: true });
}
// Swipe left on a row to reveal Delete. A tap elsewhere or a swipe back closes it.
let openSwipe = null;
function swipeRow(rowEl, label, onAction) {
  const act = h('button', { class: 'swipe-act', text: label, 'aria-hidden': 'true', tabindex: '-1', onclick: (e) => { e.stopPropagation(); onAction(); } });
  const wrap = h('div', { class: 'swipe' }, act, rowEl);
  const W = 92;
  let x0 = null, y0 = null, dx = 0, base = 0, horiz = null;
  const setX = (x, anim) => { rowEl.style.transition = anim ? 'transform .2s ease' : 'none'; rowEl.style.transform = x ? `translateX(${x}px)` : ''; };
  const close = () => { setX(0, true); wrap.classList.remove('open'); if (openSwipe === close) openSwipe = null; };
  rowEl.addEventListener('touchstart', (e) => { if (openSwipe && openSwipe !== close) openSwipe(); x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; horiz = null; base = wrap.classList.contains('open') ? -W : 0; }, { passive: true });
  rowEl.addEventListener('touchmove', (e) => {
    if (x0 == null) return;
    const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
    if (horiz == null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) horiz = Math.abs(mx) > Math.abs(my);
    if (!horiz) return;
    dx = Math.min(0, Math.max(-W * 1.3, base + mx)); setX(dx, false);
  }, { passive: true });
  rowEl.addEventListener('touchend', () => {
    if (x0 == null) return; x0 = null;
    if (!horiz) return;
    if (dx < -W / 2) { setX(-W, true); wrap.classList.add('open'); openSwipe = close; } else close();
  });
  rowEl.addEventListener('click', (e) => { if (wrap.classList.contains('open')) { e.stopImmediatePropagation(); e.preventDefault(); close(); } }, true);
  return wrap;
}

/* ================= MENU ================= */
function openMenu() {
  openSheet('Margin', (body, api) => {
    const t = today();
    const item = (label, sub, fn, cls = '') => h('button', { class: 'row ' + cls, onclick: () => { api.close(); fn(); } }, h('div', { class: 'main' }, h('div', { class: 'name', text: label }), sub ? h('div', { class: 'meta', text: sub }) : null));
    const group = (title, items) => { const its = items.filter(Boolean); return its.length ? [h('h2', { class: 'sec', text: title }), h('div', { class: 'list' }, its)] : []; };
    const plan = [item('Edit plan', 'Income, bills, categories, debts', openEditor)];
    if (canSetPaidOn(t)) plan.push(item('I got paid', 'Start your month on the day your salary came', openIncome));
    plan.push(item('Use a setup link', 'Load a new plan. What you’ve logged stays', openPasteLink));
    plan.push(item('Playful reactions', S.meta.reactions ? 'On — tap to turn off' : 'Off — tap to turn on', () => commit(() => { S.meta.reactions = !S.meta.reactions; }, S.meta.reactions ? 'Reactions off.' : 'Reactions on. Yalla.', { undo: false })));
    plan.push(item('Setup tips', 'Evening reminder · Home Screen', openSetupTips));
    const snap = readSnapshot();
    const data = [
      item('Back up', S.meta.lastBackup ? `Last backup ${E.shortDate(E.todayISO(new Date(S.meta.lastBackup)))}` : 'Save a copy to Files', exportBackup),
      item('Restore from a backup', 'Replace what’s on this phone', importBackup),
      snap ? item('Bring back what I had', `From before the reset on ${E.shortDate(E.todayISO(new Date(snap.at)))}`, restoreSnapshot) : null,
    ];
    const over = [
      item('Start fresh from today', 'Keep the plan, set today’s real balances, clear the history', openFreshStart),
      item('Clear spending log', 'Delete logged spending, keep payments and the plan', clearSpending),
      item('Erase everything', 'Remove the plan and all data from this phone', eraseAll, 'danger'),
    ];
    put(body, ...group('Your plan', plan), ...group('Your data', data), ...group('Start over', over),
      h('p', { class: 'why', style: { marginTop: '16px', textAlign: 'center' }, text: `Margin ${VERSION} · Your data stays on this phone.` }));
  });
}

function openSetupTips() {
  openSheet('Setup tips', (body) => {
    put(body,
      h('h2', { class: 'sec', text: 'Evening reminder' }),
      h('ol', { class: 'steps' },
        h('li', { text: 'Open Reminders and tap New Reminder: “Log today in Margin”.' }),
        h('li', { text: 'Tap the info button, turn on Date and Time, set 9:00 PM.' }),
        h('li', { text: 'Set Repeat to Daily.' })),
      h('p', { class: 'why', text: 'After 6pm, Today asks “Anything you spent today?”' }),
      h('h2', { class: 'sec', text: 'Home Screen' }),
      isStandalone() ? h('p', { class: 'why', text: 'You’re already using Margin from your Home Screen.' }) :
        h('ol', { class: 'steps' },
          h('li', {}, 'In Safari, tap the Share button ', icon.share(), '.'),
          h('li', { text: 'Tap “Add to Home Screen”, then Add.' }),
          h('li', { text: 'Open Margin from your Home Screen from now on.' })),
      !isStandalone() && S.plan && S.entries.length ? h('p', { class: 'why', text: 'The Home Screen app keeps its own storage. Back up here first, then use Restore from a backup in the app.' }) : null,
      !isStandalone() && S.plan && S.entries.length ? h('button', { class: 'btn ink wide', style: { marginTop: '10px' }, text: 'Back up now', onclick: exportBackup }) : null);
  });
}

function openReminderHelp() {
  openSheet('Evening reminder', (body) => {
    put(body, h('p', { class: 'lede', text: 'A daily nudge keeps the log honest. It takes 30 seconds to set up:' }),
      h('ol', { class: 'steps' },
        h('li', { text: 'Open the Reminders app and tap New Reminder.' }),
        h('li', { text: 'Name it “Log today in Margin”.' }),
        h('li', { text: 'Tap the info button, turn on Date and Time, set 9:00 PM.' }),
        h('li', { text: 'Set Repeat to Daily. Done.' })),
      h('p', { class: 'why', text: 'When it pops up, open Margin — after 6pm Today asks “Anything you spent today?”' }));
  });
}
function openInstallHelp() {
  openSheet('Add to Home Screen', (body) => {
    put(body, 
      h('ol', { class: 'steps' },
        h('li', {}, 'In Safari, tap the Share button ', icon.share(), ' in the toolbar.'),
        h('li', { text: 'Scroll down and tap “Add to Home Screen”, then Add.' }),
        h('li', { text: 'Open Margin from your Home Screen from now on.' })),
      S.plan && S.entries.length ? h('p', { class: 'why', text: 'The Home Screen app keeps its own storage, separate from Safari. To bring what you’ve logged here: tap Back up first, then in the app use Restore from a backup.' }) : null,
      S.plan && S.entries.length ? h('button', { class: 'btn ink wide', style: { marginTop: '14px' }, text: 'Back up now', onclick: exportBackup }) : null,
    );
  });
}

/* ---------------- backup ---------------- */
async function exportBackup() {
  const date = today();
  const data = JSON.stringify(S, null, 1);
  const name = `margin-backup-${date}.json`;
  let file = null;
  try { file = new File([data], name, { type: 'application/json' }); } catch { /* old Safari */ }
  const download = () => {
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  try {
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Margin backup' }); }
      catch (e) { if (e && e.name === 'AbortError') return; download(); }
    } else download();
  } catch {
    toast('Couldn’t make the backup. Try again.'); return;
  }
  S.meta.lastBackup = Date.now(); save(); render();
  toast('Backup saved. Keep it somewhere safe, like Files › iCloud Drive.');
}
function importBackup() {
  const input = h('input', { type: 'file', accept: 'application/json,.json' });
  input.addEventListener('change', async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    if (f.size > 5e6) { toast('That file is too big to be a Margin backup.'); return; }
    let next;
    try { next = E.validateState(JSON.parse(await f.text())); } catch { toast('That file isn’t a Margin backup.'); return; }
    if (!next.plan) { toast('That backup has no plan in it.'); return; }
    confirmSheet('Restore this backup?', `It has ${plural(next.entries.length, 'entry', 'entries')}. Everything currently on this phone will be replaced.`, 'Restore', () => {
      const before = JSON.stringify(S);
      S = next; if (!save()) { S = E.validateState(JSON.parse(before)); return; }
      bootError = null; ui.tab = 'today'; render(); toast('Restored.');
    }, { danger: true });
  });
  input.click();
}
const SNAP = 'margin.snapshot';
function takeSnapshot() { try { localStorage.setItem(SNAP, JSON.stringify({ at: Date.now(), state: S })); return true; } catch { return false; } }
function readSnapshot() { try { const x = JSON.parse(localStorage.getItem(SNAP) || 'null'); return x && x.state && x.at ? x : null; } catch { return null; } }
function restoreSnapshot() {
  const snap = readSnapshot(); if (!snap) return;
  let st; try { st = E.validateState(snap.state); } catch { toast('That saved copy can’t be read.'); return; }
  confirmSheet('Bring back the old data?', `This replaces what’s on this phone now with everything as it was before the reset on ${E.shortDate(E.todayISO(new Date(snap.at)))}.`, 'Bring it back', () => {
    commit(() => { S = st; }, 'Your old data is back.');
  });
}
function clearSpending() {
  confirmSheet('Clear the spending log?', `This deletes ${plural(S.entries.length, 'logged spend', 'logged spends')}. Your plan, bills, debt payments and savings stay. A copy is kept so you can bring it back from the menu.`, 'Clear spending', () => {
    if (!takeSnapshot()) { toast('Couldn’t keep a copy first, so nothing was cleared.'); return; }
    commit(() => { S.entries = []; S.checkins = {}; S.sweeps = {}; }, 'Spending log cleared.');
  }, { danger: true });
}
function openFreshStart() {
  const t = today();
  const started = E.planStarted(S, t);
  const c = started ? E.cycleInfo(S, t) : null;
  const d = {
    debts: E.debtsOrdered(S).map((x) => ({ id: x.id, name: x.name, raw: rawFromP(E.debtBalance(S, x)) })),
    sav: rawFromP(E.savingsBalance(S)),
    tasks: E.pendingTasks(S).map((x) => ({ id: x.id, title: x.title, amount: x.amount, done: false })),
    flexLeft: c ? rawFromP(Math.max(0, E.safeToSpend(S, t).cycleLeft)) : '',
    bills: c ? E.billsForCycle(S, c.key).map((b) => ({ id: b.line.id, name: b.line.name, amount: b.line.amount, paid: !!b.paid })) : [],
    debtPaid: c ? E.cycleMoneyMoves(S, c.key).paidFromCycle > 0 : false,
    err: '',
  };
  openSheet('Start fresh from today', (body, api) => {
    const fld = (label, val, on, hint) => { const i = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: val }); i.addEventListener('input', () => on(i.value)); return h('div', { class: 'field' }, h('label', { text: label }), i, hint ? h('div', { class: 'hint', text: hint }) : null); };
    const tick = (label, on, val) => { const b = h('button', { class: 'tickrow' + (val ? ' on' : ''), 'aria-pressed': val ? 'true' : 'false' }, h('span', { class: 'box' }), label); b.addEventListener('click', () => { on(!val); api.refresh(); }); return b; };
    put(body, h('p', { class: 'why', style: { marginTop: '4px' }, text: 'Your plan stays. Tell Margin where things really stand today, and it starts counting from here. A copy of everything is kept in the menu in case you change your mind.' }));
    if (d.debts.length) put(body, h('h2', { class: 'sec', text: 'What you owe today' }), d.debts.map((x) => fld(x.name, x.raw, (v) => { x.raw = v; })));
    put(body, h('h2', { class: 'sec', text: 'Savings today' }), fld('In savings now', d.sav, (v) => { d.sav = v; }));
    if (d.tasks.length) put(body, h('h2', { class: 'sec', text: 'Scheduled payments' }), d.tasks.map((x) => tick(`${x.title} (${money(x.amount)}) is already paid`, (v) => { x.done = v; }, x.done)));
    if (c) {
      put(body, h('h2', { class: 'sec', text: 'This pay cycle' }),
        fld('Flexible money left until payday', d.flexLeft, (v) => { d.flexLeft = v; }, `For takeout, shopping and going out until ${E.shortDate(c.nextPayday)}.`));
      if (d.bills.length) put(body, h('div', { class: 'field' }, h('label', { text: 'Bills already paid this cycle' })), d.bills.map((b) => tick(`${b.name} · ${money(b.amount)}`, (v) => { b.paid = v; }, b.paid)));
      if (E.cycleMoneyMoves(S, c.key).debtTarget > 0) put(body, tick('I already paid this cycle’s debt amount', (v) => { d.debtPaid = v; }, d.debtPaid));
    }
    const err = h('div', { class: 'errmsg', text: d.err });
    put(body, err, h('button', { class: 'btn ink wide', style: { marginTop: '14px' }, text: 'Start fresh', onclick: () => {
      try {
        const bals = d.debts.map((x) => { const p = E.parseAmount(x.raw || '0'); if (p == null) throw new Error(`Check the amount for ${x.name}.`); return [x.id, p]; });
        const sav = E.parseAmount(d.sav || '0'); if (sav == null) throw new Error('Check the savings amount.');
        let flexLeft = null;
        if (c) { flexLeft = E.parseAmount(d.flexLeft || '0'); if (flexLeft == null) throw new Error('Check the flexible money amount.'); }
        if (!takeSnapshot()) throw new Error('Couldn’t keep a copy first, so nothing was changed.');
        api.close();
        commit(() => {
          const now = Date.now();
          const mvTarget = c ? E.cycleMoneyMoves(S, c.key).debtTarget : 0;
          S.entries = []; S.bills = {}; S.debtPays = []; S.savingsLog = []; S.checkins = {}; S.sweeps = {}; S.warmup = null;
          for (const [id, p] of bals) { const x = S.plan.debts.find((y) => y.id === id); x.balance = p; x.asOf = now; }
          S.plan.savings.balance = sav; S.plan.savings.asOf = now;
          for (const tk of d.tasks) { const x = S.plan.tasks.find((y) => y.id === tk.id); if (x && tk.done) x.done = true; }
          if (c) {
            const pool = E.budgetFor(S, c.key).lifestyle;
            const used = pool - flexLeft;
            if (used !== 0) S.entries.push({ id: E.uid(), date: c.start, amount: used, lineId: 'other', note: 'Spent before starting fresh', src: 'quick', ts: now - 2 });
            for (const b of d.bills) if (b.paid) (S.bills[c.key] ||= {})[b.id] = { date: c.start, amount: b.amount, ts: now - 2 };
            // already-paid debt counts for this cycle but not again against the balances you just entered
            const first = E.debtsOrdered(S)[0];
            if (d.debtPaid && mvTarget > 0 && first) S.debtPays.push({ id: E.uid(), debtId: first.id, amount: mvTarget, date: c.start, from: 'cycle', taskId: null, group: E.uid(), ts: now - 1 - 1e9 });
          }
        }, 'Fresh start. Counting from today.', { undo: true });
      } catch (e) { d.err = e.message; err.textContent = e.message; }
    } }));
  });
}
function eraseAll() {
  openSheet('Erase everything', (body, api) => {
    const input = h('input', { type: 'text', placeholder: 'Type ERASE', autocapitalize: 'characters', autocomplete: 'off' });
    const btn = h('button', { class: 'btn danger line wide', style: { marginTop: '14px' }, text: 'Erase this phone’s data', disabled: true, onclick: () => {
      try { localStorage.removeItem(KEY); localStorage.removeItem(PREV); localStorage.removeItem(SNAP); } catch { /* ignore */ }
      S = E.emptyState(); bootError = null; api.close(); ui.tab = 'today'; render(); toast('Erased.');
    } });
    input.addEventListener('input', () => { btn.disabled = input.value.trim().toUpperCase() !== 'ERASE'; });
    put(body, h('p', { class: 'lede', text: 'This deletes your plan and every entry on this phone. It can’t be undone unless you have a backup.' }), h('div', { class: 'field' }, input), btn);
  });
}

/* ================= PLAN EDITOR ================= */
const TYPE_OPTS = [['bill', 'Fixed bill (paid once a cycle)'], ['essential', 'Essential spending'], ['flex', 'Flexible spending']];
const typeOf = (l) => (l.kind === 'bill' ? 'bill' : l.group === 'fixed' ? 'essential' : 'flex');
function openEditor({ creating = false } = {}) {
  const base = S.plan;
  const egp = (p) => (p == null ? '' : rawFromP(p));
  const d = {
    name: base ? base.name : '',
    income: base ? egp(base.income) : '',
    payday: base ? String(base.payday) : '25',
    lines: base ? base.lines.filter((l) => !l.system).map((l) => ({ ...l, amountRaw: egp(l.amount), type: typeOf(l) })) : [
      { id: E.uid(), name: 'Rent', amountRaw: '', type: 'bill', until: null, dueDay: null, note: '' },
      { id: E.uid(), name: 'Groceries', amountRaw: '', type: 'essential', until: null, note: '' },
      { id: E.uid(), name: 'Eating out', amountRaw: '', type: 'flex', until: null, note: '' },
    ],
    debts: base ? base.debts.map((x) => ({ ...x, balRaw: egp(E.debtBalance(S, x)), origBal: E.debtBalance(S, x) })) : [],
    savRaw: base ? egp(E.savingsBalance(S)) : '0',
    savOrig: base ? E.savingsBalance(S) : 0,
    err: '',
  };
  openSheet(creating ? 'Build your plan' : 'Edit plan', (body, api) => {
    const fld = (label, input, hint) => h('div', { class: 'field' }, h('label', { text: label }), input, hint ? h('div', { class: 'hint', text: hint }) : null);
    const inp = (val, on, extra = {}) => { const i = h('input', { value: val ?? '', autocomplete: 'off', ...extra }); i.addEventListener('input', () => on(i.value)); return i; };
    const sel = (val, opts, on) => { const s = h('select', {}, opts.map(([v, l]) => h('option', { value: v, text: l, selected: v === val ? true : null }))); s.addEventListener('change', () => on(s.value)); return s; };

    put(body, 
      fld('Your name (optional)', inp(d.name, (v) => { d.name = v; }, { maxlength: '30' })),
      h('div', { class: 'grid2' },
        fld('Monthly income', inp(d.income, (v) => { d.income = v; }, { inputmode: 'decimal', placeholder: 'EGP' })),
        fld('Payday', inp(d.payday, (v) => { d.payday = v; }, { inputmode: 'numeric', placeholder: '1–31' }), 'Day of the month')),
      h('h2', { class: 'sec', text: 'Bills & buckets' }),
    );
    d.lines.forEach((l, idx) => {
      const box = h('div', { class: 'editor-line' },
        fld('Name', inp(l.name, (v) => { l.name = v; }, { maxlength: '40' })),
        h('div', { class: 'grid2' },
          fld('Amount a month', inp(l.amountRaw, (v) => { l.amountRaw = v; }, { inputmode: 'decimal' })),
          fld('Type', sel(l.type, TYPE_OPTS.map(([v, t]) => [v, t.split(' (')[0]]), (v) => { l.type = v; api.refresh(); }))),
        l.type === 'bill' ? h('div', { class: 'grid2' },
          fld('Last payment', inp(l.until || '', (v) => { l.until = v || null; }, { type: 'month' }), 'Leave empty if it never ends'),
          fld('Due day', inp(l.dueDay || '', (v) => { l.dueDay = v; }, { inputmode: 'numeric', placeholder: 'Payday' }))) : null,
        h('button', { class: 'rm', text: 'Remove', onclick: () => { d.lines.splice(idx, 1); api.refresh(); } }));
      put(body, box);
    });
    put(body, h('button', { class: 'btn line wide', style: { marginTop: '12px' }, text: 'Add a bill or bucket', onclick: () => { d.lines.push({ id: E.uid(), name: '', amountRaw: '', type: 'flex', until: null, note: '' }); api.refresh(); } }));

    put(body, h('h2', { class: 'sec', text: 'Debts' }), h('p', { class: 'why', text: 'Listed in the order they get paid. Put the most expensive one first.' }));
    d.debts.forEach((x, idx) => {
      put(body, h('div', { class: 'editor-line' },
        h('div', { class: 'grid2' },
          fld('Name', inp(x.name, (v) => { x.name = v; }, { maxlength: '40' })),
          fld('Balance now', inp(x.balRaw, (v) => { x.balRaw = v; }, { inputmode: 'decimal' }))),
        h('div', { style: { display: 'flex', gap: '16px' } },
          idx > 0 ? h('button', { class: 'link', text: 'Move up', onclick: () => { d.debts.splice(idx - 1, 0, d.debts.splice(idx, 1)[0]); api.refresh(); } }) : null,
          h('button', { class: 'rm', text: 'Remove', onclick: () => { d.debts.splice(idx, 1); api.refresh(); } }))));
    });
    put(body, h('button', { class: 'btn line wide', style: { marginTop: '12px' }, text: 'Add a debt', onclick: () => { d.debts.push({ id: E.uid(), name: '', balRaw: '', origBal: null, note: '' }); api.refresh(); } }));
    put(body, h('h2', { class: 'sec', text: 'Savings' }), fld('Saved right now', inp(d.savRaw, (v) => { d.savRaw = v; }, { inputmode: 'decimal' })));

    const err = h('div', { class: 'errmsg', text: d.err });
    put(body, err, h('button', { class: 'btn ink wide', style: { marginTop: '10px' }, text: creating ? 'Start my plan' : 'Save plan', onclick: () => {
      try {
        const income = E.parseAmount(d.income);
        if (!income) throw new Error('Add your monthly income.');
        const payday = Number(d.payday);
        if (!Number.isInteger(payday) || payday < 1 || payday > 31) throw new Error('Payday should be a day between 1 and 31.');
        const lines = d.lines.map((l) => {
          if (!l.name.trim()) throw new Error('Every bill or bucket needs a name.');
          const amount = E.parseAmount(l.amountRaw || '0');
          if (amount == null) throw new Error(`Check the amount for ${l.name}.`);
          const [group, kind] = l.type === 'bill' ? ['fixed', 'bill'] : l.type === 'essential' ? ['fixed', 'envelope'] : ['lifestyle', 'envelope'];
          const dueDay = l.dueDay ? Number(l.dueDay) : null;
          if (dueDay != null && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) throw new Error(`${l.name}: due day should be 1–31.`);
          return { id: l.id, name: l.name, amount, group, kind, from: l.from || null, until: kind === 'bill' ? (l.until || null) : null, dueDay: kind === 'bill' ? dueDay : null, note: l.note || '' };
        });
        const other = base ? base.lines.find((l) => l.id === 'other') : null;
        if (other) lines.push(other);
        const now = Date.now();
        const debts = d.debts.map((x, i) => {
          if (!x.name.trim()) throw new Error('Every debt needs a name.');
          const bal = E.parseAmount(x.balRaw || '0');
          if (bal == null) throw new Error(`Check the balance for ${x.name}.`);
          const changed = x.origBal == null || bal !== x.origBal;
          return { id: x.id, name: x.name, balance: changed ? bal : x.balance, asOf: changed ? now : x.asOf, order: i + 1, note: x.note || '' };
        });
        const sav = E.parseAmount(d.savRaw || '0');
        if (sav == null) throw new Error('Check the savings amount.');
        const savings = sav !== d.savOrig || !base ? { balance: sav, asOf: now } : { ...base.savings };
        let startKey = base ? base.startKey : null;
        if (!startKey) { const tmp = { plan: { payday }, cycleStarts: {} }; startKey = E.cycleKeyFor(tmp, today()); }
        const plan = E.normalisePlan({ name: d.name, currency: 'EGP', income, payday, startKey, lines, debts, savings, tasks: base ? base.tasks : [] });
        api.close();
        commit(() => { S.plan = plan; }, creating ? 'Your plan is ready.' : 'Plan saved.', { undo: !creating });
      } catch (e) { d.err = e.message; err.textContent = e.message; err.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    } }));
  });
}

/* ================= ONBOARDING ================= */
function welcomeScreen() {
  return h('main', { class: 'welcome' },
    h('div', { class: 'mark', text: 'Margin' }),
    h('h1', { text: 'A calm plan for your money.' }),
    h('p', { class: 'p', text: 'One number each morning: what’s safe to spend today. Bills, debt and savings are already taken care of.' }),
    h('div', { class: 'grow' }),
    h('button', { class: 'btn ink wide', text: 'I have a setup link', onclick: openPasteLink }),
    h('button', { class: 'btn line wide', style: { marginTop: '10px' }, text: 'Build my own plan', onclick: () => openEditor({ creating: true }) }),
    h('button', { class: 'btn quiet wide', style: { marginTop: '6px' }, text: 'Restore from a backup', onclick: importBackup }));
}
function openPasteLink() {
  openSheet('Your setup link', (body, api) => {
    const ta = h('textarea', { placeholder: 'Paste the link you were sent', 'aria-label': 'Setup link' });
    const err = h('div', { class: 'errmsg' });
    const go = (text) => {
      const tok = E.extractSetupToken(text);
      if (!tok) { err.textContent = 'That doesn’t look like a Margin setup link. Copy the whole link and try again.'; return; }
      api.close(); setupToken = tok; ui.setupStep = 'code'; render();
    };
    const canRead = navigator.clipboard && typeof navigator.clipboard.readText === 'function';
    put(body, h('div', { class: 'field' }, ta), err,
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } },
        canRead ? h('button', { class: 'btn line', text: 'Paste', onclick: async () => { try { const x = await navigator.clipboard.readText(); ta.value = x; go(x); } catch { ta.focus(); } } }) : null,
        h('button', { class: 'btn ink', style: { flex: '1' }, text: 'Continue', onclick: () => go(ta.value) })));
  });
}

function setupScreen() {
  const step = ui.setupStep;
  if (step === 'install') {
    let copied = false;
    const copyBtn = h('button', { class: 'btn ink wide', text: 'Copy my setup link' });
    copyBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(location.href); copied = true; copyBtn.textContent = 'Copied ✓'; }
      catch { copyBtn.textContent = 'Couldn’t copy — keep the message with the link'; }
    });
    return h('main', { class: 'welcome' },
      h('div', { class: 'mark', text: 'Margin' }),
      h('h1', { text: 'First, make it an app.' }),
      h('p', { class: 'p', text: 'Margin works best from your Home Screen — full screen, offline, and your data stays put.' }),
      h('ol', { class: 'steps' },
        h('li', { text: 'Tap Copy my setup link below.' }),
        h('li', {}, 'Tap the Share button ', icon.share(), ' in Safari, then “Add to Home Screen”.'),
        h('li', { text: 'Open Margin from your Home Screen, tap “I have a setup link” and paste.' })),
      h('div', { class: 'grow' }),
      copyBtn,
      h('button', { class: 'btn quiet wide', style: { marginTop: '8px' }, text: 'Or continue here in Safari', onclick: () => { ui.setupStep = 'code'; render(); } }));
  }
  if (step === 'code') {
    const input = h('input', { class: 'code-input num', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '••••••', 'aria-label': 'Six-digit code' });
    const err = h('div', { class: 'errmsg' });
    const btn = h('button', { class: 'btn ink wide', text: 'Unlock my plan' });
    const go = async () => {
      const code = E.normaliseDigits(input.value).replace(/\D/g, '');
      if (code.length !== 6) { err.textContent = 'The code has 6 digits.'; return; }
      btn.disabled = true; btn.textContent = 'Unlocking…'; err.textContent = '';
      try {
        const obj = await E.openSetup(setupToken, code);
        const plan = E.normalisePlan(obj.plan, { amountsInEGP: true });
        ui.setupData = { plan, id: String(obj.id || '') }; ui.setupStep = 'preview'; render();
      } catch (e) { btn.disabled = false; btn.textContent = 'Unlock my plan'; err.textContent = e.message || 'Something went wrong. Try again.'; input.select(); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    input.addEventListener('input', () => { if (E.normaliseDigits(input.value).replace(/\D/g, '').length === 6) go(); });
    btn.addEventListener('click', go);
    setTimeout(() => input.focus(), 300);
    return h('main', { class: 'welcome' },
      h('div', { class: 'mark', text: 'Margin' }),
      h('h1', { text: 'Unlock your plan.' }),
      h('p', { class: 'p', text: 'Enter the 6-digit code you were given with the link. It keeps your numbers private.' }),
      h('div', { class: 'field', style: { marginTop: '26px' } }, input), err,
      h('div', { class: 'grow' }),
      btn,
      h('button', { class: 'btn quiet wide', style: { marginTop: '8px' }, text: 'Cancel', onclick: cancelSetup }));
  }
  if (step === 'preview') {
    const { plan } = ui.setupData;
    const tmp = { ...E.emptyState(), plan };
    const k = plan.startKey;
    const b = E.budgetFor(tmp, k);
    const mv = E.cycleMoneyMoves(tmp, k);
    const pr = E.project(tmp, today());
    const replacing = S.plan && S.meta.setupId !== ui.setupData.id;
    const row = (n, v) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('div', { class: 'name', text: n })), h('div', { class: 'amt num', text: v }));
    return h('main', { class: 'welcome' },
      h('div', { class: 'mark', text: 'Margin' }),
      h('h1', { text: plan.name ? `Hi ${plan.name}. Here’s your plan.` : 'Here’s your plan.' }),
      h('p', { class: 'p', text: `It starts on payday, ${E.longDate(E.cycleStart(tmp, k))}.` }),
      h('div', { class: 'preview' },
        row('Income', money(b.income)), row('Bills & essentials', money(b.fixed)), row('Flexible spending', money(b.lifestyle)),
        mv.debtTarget ? row('Toward your debt', money(mv.debtTarget)) : null, mv.saveTarget ? row('To savings', money(mv.saveTarget)) : null,
        pr.debtFreeKey && pr.debtFreeKey !== 'now' ? row('Free of debt by', E.monthYear(pr.debtFreeKey)) : null),
      replacing ? h('p', { class: 'why', style: { marginTop: '14px' }, text: 'This replaces the plan on this phone. Spending you’ve already logged stays.' }) : null,
      h('div', { class: 'grow' }),
      h('button', { class: 'btn ink wide', style: { marginTop: '24px' }, text: 'Start my plan', onclick: acceptSetup }),
      h('button', { class: 'btn quiet wide', style: { marginTop: '8px' }, text: 'Cancel', onclick: cancelSetup }));
  }
  return h('div');
}
function clearHash() { try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ } }
function cancelSetup() { setupToken = null; ui.setupStep = null; ui.setupData = null; clearHash(); render(); }
function acceptSetup() {
  const { plan, id } = ui.setupData;
  const before = JSON.stringify(S);
  S.plan = plan; S.meta.setupId = id || null; S.meta.fx.lastSeen = today();
  if (!save()) { S = E.validateState(JSON.parse(before)); return; }
  try { localStorage.setItem('margin.lastToken', setupToken); } catch { /* ignore */ }
  setupToken = null; ui.setupStep = null; ui.setupData = null; ui.tab = 'today';
  clearHash();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  render();
  toast('Your plan is ready.');
}

/* ---------------- recovery ---------------- */
function recoveryScreen() {
  if (bootError.kind === 'blocked') {
    return h('main', { class: 'welcome' }, h('div', { class: 'mark', text: 'Margin' }), h('h1', { text: 'Storage is turned off.' }),
      h('p', { class: 'p', text: 'This browser isn’t letting Margin save anything — often because of Private Browsing. Open Margin in a normal Safari tab or from your Home Screen.' }));
  }
  return h('main', { class: 'welcome' }, h('div', { class: 'mark', text: 'Margin' }), h('h1', { text: 'Something’s off with your saved data.' }),
    h('p', { class: 'p', text: 'Margin couldn’t read what’s saved on this phone. Nothing has been deleted. Save a copy of the raw data first, then restore a backup or start fresh.' }),
    h('div', { class: 'grow' }),
    h('button', { class: 'btn ink wide', text: 'Save a copy of the raw data', onclick: async () => {
      const blob = new Blob([bootError.raw || ''], { type: 'text/plain' });
      const f = new File([blob], `margin-raw-${today()}.txt`, { type: 'text/plain' });
      try { if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f] }); else { const u = URL.createObjectURL(blob); const a = h('a', { href: u, download: f.name }); document.put(body, a); a.click(); a.remove(); } } catch { /* cancelled */ }
    } }),
    h('button', { class: 'btn line wide', style: { marginTop: '10px' }, text: 'Restore from a backup', onclick: () => { S = E.emptyState(); importBackup(); } }),
    h('button', { class: 'btn quiet wide danger', style: { marginTop: '6px' }, text: 'Start fresh', onclick: () => confirmSheet('Start fresh?', 'This clears the unreadable data from this phone.', 'Start fresh', () => { try { localStorage.removeItem(KEY); localStorage.removeItem(PREV); } catch { /* ignore */ } bootError = null; S = E.emptyState(); render(); }, { danger: true }) }));
}

/* ================= BOOT ================= */
function readHash() {
  const tok = E.extractSetupToken(location.hash);
  if (!tok) return;
  let last = null;
  try { last = localStorage.getItem('margin.lastToken'); } catch { /* ignore */ }
  if (S && S.plan && last === tok) { clearHash(); return; }
  setupToken = tok;
  ui.setupStep = isIOS() && !isStandalone() && !(S && S.plan) ? 'install' : 'code';
}

function boot() {
  load();
  if (!bootError) readHash();
  render();
  setTimeout(checkOpenReactions, 600);
  window.addEventListener('hashchange', () => { readHash(); render(); });
  const tick = () => { if (today() !== lastToday && !currentSheet) { render(); checkOpenReactions(); } };
  setInterval(tick, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { reloadFromStorage(); tick(); } });
  window.addEventListener('storage', (e) => { if (e.key === KEY) reloadFromStorage(true); });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || isLocal)) registerSW();
}
function reloadFromStorage(force = false) {
  if (bootError) return;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return;
    if (!force && raw === JSON.stringify(S)) return;
    S = E.validateState(JSON.parse(raw));
    if (!currentSheet) render();
  } catch { /* keep current state */ }
}
function registerSW() {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (refreshing) return; refreshing = true; location.reload(); });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const offer = (w) => showUpdate(w);
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  }).catch(() => { /* offline-first is a bonus, not a requirement */ });
}
function showUpdate(worker) {
  const root = document.getElementById('toast-root');
  root.replaceChildren(h('div', { class: 'toast', role: 'status' }, h('div', { class: 'msg', text: 'A new version of Margin is ready.' }),
    h('button', { text: 'Update', onclick: () => worker.postMessage('skipWaiting') })));
  clearTimeout(toastTimer);
}

boot();
