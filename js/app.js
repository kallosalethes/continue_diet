/* =========================================================
   つづけるダイエット — 第1段階
   データはこの端末（ブラウザ）の中だけに保存します。
   ========================================================= */
'use strict';

const STORE_KEY = 'tsuzukeru.v1';
const APP_VERSION = '1.0.0';
const DEFAULT_SHORTCUT = 'ダイエット記録取込';

/* ---------- 日付ユーティリティ（YYYY-MM-DD 文字列で扱う） ---------- */
const pad = n => String(n).padStart(2, '0');
const toKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const todayKey = () => toKey(new Date());
const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return toKey(d); };
const diffDays = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 86400000); // b - a
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const fmtDate = k => { const d = fromKey(k); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`; };
const fmtMD = k => { const d = fromKey(k); return `${d.getMonth() + 1}/${d.getDate()}`; };
const mondayOf = k => { const d = fromKey(k); const wd = (d.getDay() + 6) % 7; return addDays(k, -wd); };

/* ---------- 小物 ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const f1 = n => (Math.round(n * 10) / 10).toFixed(1);
const signed = n => { const r = Math.round(n * 10) / 10; return (r > 0 ? '+' : r < 0 ? '−' : '±') + Math.abs(r).toFixed(1); };
const isNum = v => typeof v === 'number' && !isNaN(v);

/* ---------- 保存データ ---------- */
let state = loadState();
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.entries) return s;
  } catch (e) { /* 壊れていたら初期化 */ }
  return { settings: null, entries: {}, meta: {} };
}
function saveState() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { toast('保存できませんでした（容量不足の可能性）'); }
}
const getEntry = k => state.entries[k] || {};
function setEntry(k, patch) {
  state.entries[k] = Object.assign({}, state.entries[k], patch, { updatedAt: Date.now() });
  saveState();
}

/* ---------- 運動・食事の定義 ---------- */
const EX = {
  commute:  { label: '通勤ウォーキング', icon: '🚶', extra: false },
  strength: { label: '筋トレ',          icon: '💪', extra: true },
  jog:      { label: 'ジョグ&ウォーク',  icon: '🏃', extra: true },
  walk:     { label: '散歩',            icon: '👟', extra: true },
  other:    { label: 'その他の運動',     icon: '✨', extra: true },
};
const PLANNED_EXTRA_PER_WEEK = 3; // 筋トレ2 + ジョグ1

const DIET_Q = [
  { id: 'snack',  q: '間食・甘い飲み物をとらなかった', s: '中性脂肪にいちばん効くポイント', yes: 'とらなかった', no: 'とった' },
  { id: 'staple', q: '夕食の主食は普通盛り以下だった', s: 'ご飯・麺・パンの量', yes: 'できた', no: '多めだった' },
];

/* 食事スコア：できた数 / 対象の数 */
function dietScore(e) {
  if (!e || !e.diet) return null;
  const d = e.diet; let good = 0, total = 0;
  ['snack', 'staple'].forEach(id => { if (d[id] === 1 || d[id] === 0) { total++; if (d[id] === 1) good++; } });
  if (d.eatout === 1 && (d.oily === 1 || d.oily === 0)) { total++; if (d.oily === 1) good++; }
  return total ? { good, total } : null;
}

/* ---------- 体重系列・判定 ---------- */
function weightSeries() {
  return Object.keys(state.entries)
    .filter(k => isNum(state.entries[k].weight))
    .sort()
    .map(k => ({ k, w: state.entries[k].weight }));
}
function avgWindow(series, endKey, days = 7) {
  const start = addDays(endKey, -(days - 1));
  const ws = series.filter(p => p.k >= start && p.k <= endKey);
  if (!ws.length) return null;
  return { avg: ws.reduce((a, p) => a + p.w, 0) / ws.length, n: ws.length };
}
function latestWeight(series = weightSeries(), beforeOrOn = '9999-12-31') {
  const xs = series.filter(p => p.k <= beforeOrOn);
  return xs.length ? xs[xs.length - 1] : null;
}
/* 目標ライン：開始日から目標日まで直線で下げる */
function targetAt(k) {
  const s = state.settings;
  const T = Math.max(1, diffDays(s.startDate, s.targetDate));
  const t = clamp(diffDays(s.startDate, k), 0, T);
  return s.startWeight - (s.startWeight - s.targetWeight) * t / T;
}

const LEVEL = {
  collect: { label: 'データ集め中', icon: '🌱', desc: '最初の1週間は記録に慣れる期間です' },
  good:    { label: '順調です',     icon: '😊', desc: '目標ラインに乗っています' },
  caution: { label: '少し注意',     icon: '🤔', desc: '目標ラインより少し上です' },
  adjust:  { label: '調整しよう',   icon: '💡', desc: '今週はプログラムを少し足しましょう' },
};

function evaluate(k = todayKey()) {
  const series = weightSeries();
  const elapsed = diffDays(state.settings.startDate, k);
  const a = avgWindow(series, k);
  const res = { elapsed, a, target: targetAt(k), level: 'collect' };
  if (a) res.diff = a.avg - res.target;
  const prev = avgWindow(series, addDays(k, -7));
  if (a && prev && a.n >= 3 && prev.n >= 3) res.weekly = a.avg - prev.avg;
  if (!a || a.n < 3 || elapsed < 6) return res;
  res.level = res.diff <= 0.3 ? 'good' : res.diff <= 0.8 ? 'caution' : 'adjust';
  return res;
}

/* 期間の集計 */
function blockStats(a, b) {
  const r = { days: 0, rec: 0, wsum: 0, wn: 0, extra: 0, strength: 0, jog: 0, dietGood: 0, dietTot: 0, knee: 0, reports: 0 };
  for (let k = a; k <= b; k = addDays(k, 1)) {
    r.days++;
    const e = state.entries[k];
    if (!e) continue;
    if (isNum(e.weight)) { r.wsum += e.weight; r.wn++; }
    if (e.report) r.reports++;
    if (isNum(e.weight) || e.report) r.rec++;
    (e.exercises || []).forEach(x => {
      if (EX[x] && EX[x].extra) r.extra++;
      if (x === 'strength') r.strength++;
      if (x === 'jog') r.jog++;
    });
    const d = dietScore(e);
    if (d) { r.dietGood += d.good; r.dietTot += d.total; }
    if (e.knee === 'some' || e.knee === 'pain') r.knee++;
  }
  r.avg = r.wn ? r.wsum / r.wn : null;
  r.dietRate = r.dietTot ? r.dietGood / r.dietTot : null;
  return r;
}

/* 今日の予定（曜日ベース。最初の2週間は慣らし） */
function planFor(k) {
  const wd = fromKey(k).getDay();
  const week = Math.floor(Math.max(0, diffDays(state.settings.startDate, k)) / 7);
  const ramp = week < 2;
  const items = [];
  if (wd >= 1 && wd <= 5) items.push({ id: 'commute', label: '通勤ウォーキング', sub: '往復 約4km' });
  if (wd === 2 || wd === 5) items.push({ id: 'strength', label: '筋トレ', sub: ramp ? '15分' : '20分' });
  if (wd === 6) items.push({ id: 'jog', label: 'ジョグ&ウォーク', sub: ramp ? '3〜4km' : '5〜6km' });
  if (wd === 0) items.push(ramp
    ? { id: 'rest', label: '休養日', sub: 'しっかり休む' }
    : { id: 'walk', label: '散歩 or ジョグ&ウォーク', sub: '任意・30分〜' });
  if (wd === 3 || wd === 1 || wd === 4) items.push({ id: 'rest', label: '追加運動なし', sub: '通勤だけでOK' });
  return items;
}

/* 進捗に応じた提案（週単位の自動調整） */
function suggestions(ev) {
  const k = todayKey();
  const ws = blockStats(addDays(k, -6), k);
  const out = [];
  if (ev.level === 'collect') {
    out.push({ cls: '', icon: '🌱', t: 'まずは記録に慣れましょう',
      b: '体重は毎朝同じ条件（起床後・トイレ後）で計るだけでOK。判定は記録が3日分以上たまった8日目から始まります。' });
  } else if (ev.level === 'good') {
    if (isNum(ev.weekly) && ev.weekly < -1.0) {
      out.push({ cls: 'caution', icon: '⚡', t: 'ペースが少し速めです',
        b: `この1週間で${f1(-ev.weekly)}kg減。食事を減らしすぎると続きにくくなります。主食を抜かず、量を整える程度で大丈夫です。` });
    } else {
      out.push({ cls: 'good', icon: '👍', t: '今のやり方で順調です', b: '特別なことは不要。いまの生活リズムをそのまま続けましょう。' });
    }
    if (ev.diff < -1.0) out.push({ cls: '', icon: '🎯', t: '予定より先行しています', b: '貯金ができています。無理に増やさず、このペースを保ちましょう。' });
  } else {
    if (ws.dietRate !== null && ws.dietRate < 0.7) {
      out.push({ cls: ev.level, icon: '🍙', t: '食事を1つだけ見直し',
        b: `この1週間の食事チェックは「できた」が${Math.round(ws.dietRate * 100)}%。まずは「間食・甘い飲み物ゼロ」を優先しましょう。` });
    }
    if (ws.extra < PLANNED_EXTRA_PER_WEEK) {
      out.push({ cls: ev.level, icon: '🏃', t: `追加運動は直近7日で${ws.extra}回`,
        b: `目安は週${PLANNED_EXTRA_PER_WEEK}回（筋トレ2・ジョグ&ウォーク1）。週末のジョグ&ウォークを優先して取り戻しましょう。` });
    }
    if (ev.level === 'adjust' || out.length === 0) {
      out.push({ cls: ev.level, icon: '➕', t: 'プログラムを少し追加',
        b: ev.level === 'adjust'
          ? '日曜日に30分の散歩（またはジョグ&ウォーク）を追加しましょう。2週間続けて様子を見ます。'
          : '通勤の帰りに10分だけ遠回りして歩いてみましょう。' });
    }
  }
  if (ws.knee >= 2) {
    out.push({ cls: 'caution', icon: '🦵', t: '膝をいたわりましょう',
      b: '直近7日で膝の痛みの記録が2回以上あります。ジョグの区間を短く・歩きを多めに。痛みが続くときは無理をせず受診を。' });
  }
  return out;
}

/* ---------- ルーティング ---------- */
let route = { name: 'home', arg: null };
function parseHash() {
  const h = (location.hash || '#home').slice(1);
  const [name, arg] = h.split('/');
  return { name: name || 'home', arg: arg || null };
}
function go(name, arg) { location.hash = arg ? `${name}/${arg}` : name; }
window.addEventListener('hashchange', render);

function render() {
  route = parseHash();
  closeSheet(true);
  const view = $('#view');
  const tabbar = $('#tabbar');
  if (!state.settings) {
    tabbar.hidden = true;
    view.innerHTML = viewOnboarding();
    window.scrollTo(0, 0);
    return;
  }
  tabbar.hidden = false;
  const views = { home: viewHome, weight: viewWeight, report: viewReport, graph: viewGraph, settings: viewSettings, guide: viewGuide };
  const fn = views[route.name] || viewHome;
  view.innerHTML = fn(route.arg);
  $$('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.nav === (route.name === 'guide' ? 'settings' : route.name)));
  if (route.name === 'graph' || route.name === 'home') bindChart();
  window.scrollTo(0, 0);
}

/* ---------- 画面：はじめに ---------- */
function viewOnboarding() {
  return `
  <section class="welcome">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>つづけるダイエット</h1>
    <p>毎日10秒の記録で、続けられる体づくり。</p>
  </section>
  <section class="card">
    <h2>最初に目標を決めましょう</h2>
    <div class="form" id="onb">
      <div class="row">
        <div><label for="o-h">身長（cm）</label><input id="o-h" type="number" inputmode="decimal" step="0.1" placeholder="例 170"></div>
        <div><label for="o-w">今の体重（kg）</label><input id="o-w" type="number" inputmode="decimal" step="0.1" placeholder="例 76.6"></div>
      </div>
      <div class="row">
        <div><label for="o-t">目標体重（kg）</label><input id="o-t" type="number" inputmode="decimal" step="0.1" placeholder="例 70.6"></div>
        <div><label for="o-m">期間</label>
          <select id="o-m">
            <option value="3">3か月</option><option value="4" selected>4か月</option>
            <option value="5">5か月</option><option value="6">6か月</option>
          </select></div>
      </div>
      <p class="help">データはこのiPhoneの中だけに保存され、外部には送信されません。</p>
      <button class="btn" data-act="onb-start">はじめる</button>
    </div>
  </section>
  <section class="card">
    <h2>以前のデータがある場合</h2>
    <button class="btn secondary" data-act="import">バックアップから復元</button>
    <input type="file" id="import-file" accept="application/json,.json" hidden>
  </section>`;
}

/* ---------- 画面：ホーム ---------- */
function viewHome() {
  const s = state.settings, k = todayKey(), e = getEntry(k);
  const ev = evaluate(k);
  const lv = LEVEL[ev.level];
  const series = weightSeries();
  const cur = ev.a ? ev.a.avg : (latestWeight(series)?.w ?? s.startWeight);
  const totalLoss = s.startWeight - s.targetWeight;
  const lost = s.startWeight - cur;
  const pct = totalLoss > 0 ? clamp(lost / totalLoss, 0, 1) : 0;
  const left = diffDays(k, s.targetDate);
  const milestone = s.startWeight * 0.07;
  const msPct = totalLoss > 0 && milestone < totalLoss ? milestone / totalLoss : null;

  // 状態カードの数字
  let figs = '';
  if (ev.a) {
    figs = `
      <div class="figure"><div class="k">7日間の平均</div><div class="v num">${f1(ev.a.avg)}<small>kg</small></div>
        <div class="d">${ev.a.n}日分の平均</div></div>
      <div class="figure"><div class="k">今日の目標ライン</div><div class="v num">${f1(ev.target)}<small>kg</small></div>
        <div class="d">${isNum(ev.diff) ? `差 ${signed(ev.diff)}kg` : ''}</div></div>`;
  } else {
    figs = `<div class="figure" style="grid-column:1/-1"><div class="k">まだ体重の記録がありません</div>
      <div class="d">明日の朝から記録してみましょう</div></div>`;
  }

  // 今週の記録ドット
  const mon = mondayOf(k);
  let dots = '', recCount = 0;
  for (let i = 0; i < 7; i++) {
    const dk = addDays(mon, i), de = getEntry(dk);
    const hasW = isNum(de.weight), hasR = !!de.report;
    if (hasW || hasR) recCount++;
    const cls = dk > k ? 'future' : (hasW && hasR) ? 'full' : (hasW || hasR) ? 'half' : '';
    dots += `<div><div class="wd">${WD[fromKey(dk).getDay()]}</div>
      <div class="dot ${cls} ${dk === k ? 'today' : ''}" title="${fmtDate(dk)}">${hasW && hasR ? '✓' : ''}</div></div>`;
  }
  const weekMsg = recCount >= 5 ? '今週の目標クリア！' : `あと${5 - recCount}日でクリア`;

  // 今日の予定
  const done = e.exercises || [];
  const plan = planFor(k).map(p => `<span class="plan-chip ${done.includes(p.id) ? 'done' : ''}">${done.includes(p.id) ? '✓ ' : ''}${esc(p.label)} <small>${esc(p.sub)}</small></span>`).join('');

  const tips = suggestions(ev).map(t => `
    <div class="tip ${t.cls}"><div class="ti">${t.icon}</div><div><div class="tt">${esc(t.t)}</div><div class="tb">${esc(t.b)}</div></div></div>`).join('');

  const lastBackup = state.meta.lastBackup;
  const entriesCount = Object.keys(state.entries).length;
  const needBackup = entriesCount >= 7 && (!lastBackup || diffDays(lastBackup, k) >= 30);

  const d = fromKey(k);
  return `
  <header class="page-head">
    <div><p class="eyebrow">${d.getMonth() + 1}月${d.getDate()}日（${WD[d.getDay()]}）</p><h1>${greeting()}</h1></div>
    <div class="meta">目標日まで<br><b class="num" style="font-size:1.3rem;color:var(--ink)">${Math.max(0, left)}</b> 日</div>
  </header>

  <section class="card hero ${ev.level}">
    <div class="status">
      <div class="badge" aria-hidden="true">${lv.icon}</div>
      <div><div class="label">${lv.label}</div><div class="desc">${lv.desc}</div></div>
    </div>
    <div class="figures">${figs}</div>
  </section>

  <section class="card">
    <h2>今日やること</h2>
    <div class="tasks">
      <button class="task ${isNum(e.weight) ? 'done' : ''}" data-nav="weight">
        <span class="t-icon">☀️</span><span class="t-title">体重</span>
        <span class="t-sub">${isNum(e.weight) ? `<b class="num">${f1(e.weight)}</b> kg` : '朝・起床後に'}</span>
        <span class="t-cta">${isNum(e.weight) ? '✓ 記録ずみ' : '記録する →'}</span>
      </button>
      <button class="task ${e.report ? 'done' : ''}" data-nav="report">
        <span class="t-icon">🌙</span><span class="t-title">活動報告</span>
        <span class="t-sub">${e.report ? (e.rest ? 'おやすみモード' : '運動・食事') : '夜に1分で'}</span>
        <span class="t-cta">${e.report ? '✓ 報告ずみ' : '報告する →'}</span>
      </button>
    </div>
    <div class="plan-list">${plan}</div>
  </section>

  <section class="card">
    <h2>目標までの道のり</h2>
    <div class="progress-top">
      <div class="big num">${lost >= 0 ? '−' : '+'}${f1(Math.abs(lost))}<small> / −${f1(totalLoss)} kg</small></div>
      <div class="muted small">${Math.round(pct * 100)}% 達成</div>
    </div>
    <div class="bar" role="img" aria-label="目標まで${Math.round(pct * 100)}%">
      <div class="fill" style="width:${pct * 100}%"></div>
      ${msPct ? `<div class="mark" style="left:${msPct * 100}%"><span>体重−7%ライン</span></div>` : ''}
    </div>
    <div class="progress-foot"><span>スタート ${f1(s.startWeight)}kg</span><span>目標 ${f1(s.targetWeight)}kg</span></div>
  </section>

  <section class="card">
    <h2>今週の記録 <span class="hint">週5日でOK</span></h2>
    <div class="week">${dots}</div>
    <div class="week-note"><span><b>${recCount}</b> / 7日　${weekMsg}</span><span>● 両方　◐ どちらか</span></div>
  </section>

  <section class="card">
    <h2>今週のアドバイス</h2>
    <div class="tips">${tips}</div>
  </section>

  <section class="card">
    <h2>最近4週間 <span class="hint"><a href="#graph" style="color:var(--primary);text-decoration:none">詳しく →</a></span></h2>
    ${chartHTML('month', 180)}
  </section>

  ${needBackup ? `
  <section class="card">
    <div class="tip caution"><div class="ti">💾</div><div><div class="tt">バックアップをとりましょう</div>
      <div class="tb">${lastBackup ? `前回から${diffDays(lastBackup, k)}日たちました。` : 'まだ一度もバックアップしていません。'}iPhoneの「ファイル」に保存できます。</div>
      <button class="btn small" style="margin-top:10px" data-act="export">今すぐ保存</button></div></div>
  </section>` : ''}`;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 10) return 'おはようございます';
  if (h < 17) return 'こんにちは';
  return 'おつかれさまです';
}

/* ---------- 画面：体重 ---------- */
function dateNav(name, k) {
  const t = todayKey();
  const rel = k === t ? '今日' : k === addDays(t, -1) ? '昨日' : `${diffDays(k, t)}日前`;
  return `<div class="date-nav">
    <button data-act="date" data-name="${name}" data-k="${addDays(k, -1)}" aria-label="前の日">◀</button>
    <div class="dn-label">${fmtDate(k)}<small>${rel}</small></div>
    <button data-act="date" data-name="${name}" data-k="${addDays(k, 1)}" aria-label="次の日" ${k >= t ? 'disabled' : ''}>▶</button>
  </div>`;
}

function viewWeight(arg) {
  const k = arg && arg <= todayKey() ? arg : todayKey();
  const e = getEntry(k);
  const series = weightSeries();
  const prev = latestWeight(series.filter(p => p.k < k));
  const init = isNum(e.weight) ? e.weight : prev ? prev.w : state.settings.startWeight;
  return `
  <header class="page-head"><div><p class="eyebrow">朝の記録</p><h1>体重</h1></div></header>
  <section class="card">
    ${dateNav('weight', k)}
    <div class="weight-display">
      <input id="w-input" class="num" type="number" inputmode="decimal" step="0.1" min="30" max="200" value="${f1(init)}" aria-label="体重（kg）">
      <div class="unit">kg</div>
      <div class="ref">${prev ? `前回 ${fmtMD(prev.k)}：${f1(prev.w)}kg` : 'はじめての記録です'}</div>
    </div>
    <div class="stepper">
      <button data-act="step" data-v="-0.5">−0.5</button>
      <button data-act="step" data-v="-0.1">−0.1</button>
      <button data-act="step" data-v="0.1">+0.1</button>
      <button data-act="step" data-v="0.5">+0.5</button>
    </div>
  </section>
  <button class="btn" data-act="save-weight" data-k="${k}">${isNum(e.weight) ? '記録を更新する' : '記録する'}</button>
  ${isNum(e.weight) ? `<button class="btn ghost" data-act="del-weight" data-k="${k}">この日の体重を消す</button>` : ''}
  <p class="muted small center">起床後・トイレのあと・同じ服装で計ると、ブレが少なくなります。<br>日々の±0.5kgは水分の揺れなので気にしなくてOK。</p>`;
}

/* ---------- 画面：活動報告 ---------- */
let awaitingPaste = false;

function segHTML(id, val, yes, no) {
  return `<div class="seg" data-q="${id}">
    <button type="button" class="yes ${val === 1 ? 'on' : ''}" data-v="1">${esc(yes)}</button>
    <button type="button" class="no ${val === 0 ? 'on' : ''}" data-v="0">${esc(no)}</button>
  </div>`;
}

function viewReport(arg) {
  const k = arg && arg <= todayKey() ? arg : todayKey();
  const e = getEntry(k);
  const wd = fromKey(k).getDay();
  const ex = e.exercises || (wd >= 1 && wd <= 5 ? ['commute'] : []);
  const d = e.diet || {};
  const w = e.watch || {};
  const plan = planFor(k).filter(p => EX[p.id]).map(p => p.label).join('・');

  const chips = Object.entries(EX).map(([id, x]) =>
    `<button type="button" class="chip ${ex.includes(id) ? 'on' : ''}" data-ex="${id}"><span class="ck">✓</span>${x.icon} ${x.label}</button>`).join('');

  const dietQs = DIET_Q.map(q => `
    <div class="q"><div class="qt">${esc(q.q)}</div><div class="qs">${esc(q.s)}</div>${segHTML(q.id, d[q.id], q.yes, q.no)}</div>`).join('');

  return `
  <header class="page-head"><div><p class="eyebrow">夜の記録・約1分</p><h1>活動報告</h1></div></header>
  <section class="card">${dateNav('report', k)}</section>

  <section class="card">
    <h2>🏃 今日の運動 <span class="hint">${plan ? `予定：${esc(plan)}` : ''}</span></h2>
    <div class="chips" id="ex-chips">${chips}</div>
    <p class="muted small" style="margin-top:10px">Apple Watchで記録した運動も、ここでタップしてください。</p>
  </section>

  <section class="card">
    <h2>⌚ Apple Watch の数値 <span class="hint">任意</span></h2>
    <div class="watch-box">
      <button class="btn secondary" data-act="run-shortcut">ショートカットで取り込む</button>
      <div class="paste-banner" id="paste-banner" ${awaitingPaste ? '' : 'hidden'}>
        <span>コピーした数値を貼り付け</span><button class="btn small" data-act="paste">📋 貼り付け</button>
      </div>
      <div class="fields">
        <div class="field"><label for="r-steps">歩数</label><input id="r-steps" type="number" inputmode="numeric" value="${w.steps ?? ''}" placeholder="—"></div>
        <div class="field"><label for="r-kcal">消費kcal</label><input id="r-kcal" type="number" inputmode="numeric" value="${w.kcal ?? ''}" placeholder="—"></div>
        <div class="field"><label for="r-exmin">運動（分）</label><input id="r-exmin" type="number" inputmode="numeric" value="${w.exmin ?? ''}" placeholder="—"></div>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>🍽 食事</h2>
    ${dietQs}
    <div class="q"><div class="qt">今日の夕食は外食・コンビニだった</div>
      <div class="seg" data-q="eatout">
        <button type="button" class="neutral ${d.eatout === 1 ? 'on' : ''}" data-v="1">はい</button>
        <button type="button" class="neutral ${d.eatout === 0 ? 'on' : ''}" data-v="0">いいえ</button>
      </div>
      <div class="sub-q" id="oily-q" ${d.eatout === 1 ? '' : 'hidden'}>
        <div class="qt">揚げ物・脂っこいものは控えた？</div>
        ${segHTML('oily', d.oily, '控えた', '食べた')}
        <p class="muted small" style="margin-top:8px">💡 次の外食では「焼き魚・刺身・鍋」系の定食、ラーメンならスープを残す、がおすすめ。</p>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>🩺 体調</h2>
    <div class="q"><div class="qt">膝の痛み</div>
      <div class="seg three" data-q="knee">
        <button type="button" class="yes ${!e.knee || e.knee === 'none' ? 'on' : ''}" data-v="none">なし</button>
        <button type="button" class="no ${e.knee === 'some' ? 'on' : ''}" data-v="some">少し</button>
        <button type="button" class="no ${e.knee === 'pain' ? 'on' : ''}" data-v="pain">痛い</button>
      </div></div>
    <div class="q"><div class="qt">お酒</div>
      <div class="seg" data-q="alcohol">
        <button type="button" class="neutral ${!e.alcohol ? 'on' : ''}" data-v="0">飲んでない</button>
        <button type="button" class="neutral ${e.alcohol ? 'on' : ''}" data-v="1">飲んだ</button>
      </div></div>
    <div class="q"><div class="qt">メモ <span class="muted small">（任意）</span></div>
      <textarea id="r-note" placeholder="例：飲み会、寝不足、雨で歩けなかった など">${esc(e.note || '')}</textarea></div>
  </section>

  <button class="btn" data-act="save-report" data-k="${k}">報告を保存する</button>
  <button class="btn secondary" data-act="rest-report" data-k="${k}">😮‍💨 今日はおやすみモードで記録</button>
  <p class="muted small center">しんどい日は「おやすみモード」でも記録1日としてカウントされます。<br>ゼロの日をつくらないことが一番大切です。</p>`;
}

function readSeg(q) {
  const b = $(`.seg[data-q="${q}"] button.on`);
  return b ? b.dataset.v : null;
}
function numOrNull(id) {
  const v = $(id)?.value;
  if (v === '' || v == null) return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

/* ---------- 画面：グラフ ---------- */
let graphRange = 'month';

function viewGraph() {
  const s = state.settings, k = todayKey();
  // 週ごとのまとめ（開始日から7日区切り）
  const weeks = [];
  const nWeeks = Math.floor(Math.max(0, diffDays(s.startDate, k)) / 7);
  for (let i = nWeeks; i >= 0; i--) {
    const a = addDays(s.startDate, i * 7), b = addDays(a, 6);
    const st = blockStats(a, b > k ? k : b);
    const prev = i > 0 ? blockStats(addDays(a, -7), addDays(a, -1)) : null;
    weeks.push({ i, a, b, st, prev });
  }
  const wkHTML = weeks.map(({ i, a, b, st, prev }) => {
    const delta = st.avg !== null && prev && prev.avg !== null ? st.avg - prev.avg : null;
    const dr = st.dietRate;
    return `<div class="wk">
      <div class="wk-head"><b>第${i + 1}週</b><span>${fmtMD(a)}〜${fmtMD(b)}${i === nWeeks ? '（今週）' : ''}</span></div>
      <div class="wk-grid">
        <div><div class="k">平均体重</div><div class="v num">${st.avg !== null ? f1(st.avg) : '—'}</div>
          <div class="small ${delta === null ? 'muted' : delta <= 0 ? 'delta-down' : 'delta-up'}">${delta === null ? '' : `${delta <= 0 ? '▼' : '▲'} ${f1(Math.abs(delta))}kg`}</div></div>
        <div><div class="k">追加運動</div><div class="v num">${st.extra}<small class="muted"> / ${PLANNED_EXTRA_PER_WEEK}回</small></div>
          <div class="minibar"><i style="width:${clamp(st.extra / PLANNED_EXTRA_PER_WEEK, 0, 1) * 100}%"></i></div></div>
        <div><div class="k">食事◎率</div><div class="v num">${dr === null ? '—' : Math.round(dr * 100) + '%'}</div>
          <div class="minibar"><i style="width:${(dr || 0) * 100}%"></i></div></div>
      </div>
    </div>`;
  }).join('');

  // 最近の記録
  let logHTML = '';
  for (let i = 0; i < 14; i++) {
    const dk = addDays(k, -i);
    if (dk < addDays(s.startDate, -7)) break;
    const e = getEntry(dk);
    const exIcons = (e.exercises || []).map(x => EX[x]?.icon || '').join('');
    const ds = dietScore(e);
    const pips = ds ? Array.from({ length: ds.total }, (_, j) => `<i class="pip ${j < ds.good ? 'on' : 'off'}"></i>`).join('') : '';
    logHTML += `<button class="log-row" data-nav="report" data-k="${dk}">
      <span class="ld">${fmtDate(dk)}</span>
      <span class="lw num">${isNum(e.weight) ? f1(e.weight) : '<span class="muted">—</span>'}</span>
      <span class="le">${e.rest ? '😮‍💨' : exIcons || '<span class="muted small">—</span>'}</span>
      <span class="lf">${pips}</span>
    </button>`;
  }

  return `
  <header class="page-head"><div><p class="eyebrow">ふりかえり</p><h1>グラフ</h1></div></header>
  <section class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
      <h2 style="margin:0">体重の推移</h2>
      <div class="range-tabs">
        <button data-act="range" data-v="month" class="${graphRange === 'month' ? 'on' : ''}">4週間</button>
        <button data-act="range" data-v="all" class="${graphRange === 'all' ? 'on' : ''}">全期間</button>
      </div>
    </div>
    ${chartHTML(graphRange, 240)}
    <p class="muted small" style="margin-top:8px">太い線（7日平均）が点線（目標ライン）の下にあれば順調です。グラフをタップすると数値が見られます。</p>
  </section>
  <section class="card"><h2>週ごとのまとめ</h2><div class="weeks">${wkHTML}</div></section>
  <section class="card"><h2>最近2週間の記録 <span class="hint">タップで修正</span></h2><div class="log">${logHTML}</div></section>`;
}

/* グラフ本体（SVG） */
let chartModel = null;
function chartHTML(range, H) {
  const s = state.settings, today = todayKey();
  const series = weightSeries();
  let start, end;
  if (range === 'all') {
    start = series.length && series[0].k < s.startDate ? series[0].k : s.startDate;
    end = s.targetDate > today ? s.targetDate : today;
  } else {
    end = today; start = addDays(today, -27);
  }
  const span = Math.max(1, diffDays(start, end));
  const pts = series.filter(p => p.k >= start && p.k <= end);
  if (!pts.length) {
    return `<div class="empty"><div class="e-icon">📈</div>体重を記録すると、ここにグラフが表示されます。</div>`;
  }
  const avgPts = [];
  for (let i = 0; i <= span; i++) {
    const dk = addDays(start, i);
    if (dk > today) break;
    const a = avgWindow(series, dk);
    if (a && a.n >= 2) avgPts.push({ k: dk, w: a.avg });
  }
  const tgt = [];
  const step = Math.max(1, Math.round(span / 40));
  for (let i = 0; i < span; i += step) { const dk = addDays(start, i); tgt.push({ k: dk, w: targetAt(dk) }); }
  tgt.push({ k: end, w: targetAt(end) });

  const vals = [...pts.map(p => p.w), ...avgPts.map(p => p.w), ...tgt.map(p => p.w)];
  if (range === 'all') vals.push(s.targetWeight);
  let ymin = Math.floor(Math.min(...vals) - 0.4), ymax = Math.ceil(Math.max(...vals) + 0.4);
  if (ymax - ymin < 3) { const c = (ymax + ymin) / 2; ymin = Math.floor(c - 1.5); ymax = Math.ceil(c + 1.5); }

  const W = 340, L = 30, R = 12, T = 12, B = 24;
  const x = dk => L + diffDays(start, dk) / span * (W - L - R);
  const y = w => T + (ymax - w) / (ymax - ymin) * (H - T - B);

  const gStep = ymax - ymin > 8 ? 2 : 1;
  let grid = '';
  for (let v = ymin; v <= ymax; v += gStep) {
    grid += `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="al" x="${L - 5}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  }
  let xl = '';
  for (let i = 0; i <= 3; i++) {
    const dk = addDays(start, Math.round(span * i / 3));
    xl += `<text class="al" x="${x(dk)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}">${fmtMD(dk)}</text>`;
  }
  const path = arr => arr.map((p, i) => `${i ? 'L' : 'M'}${x(p.k).toFixed(1)},${y(p.w).toFixed(1)}`).join('');
  const goal = s.targetWeight >= ymin && s.targetWeight <= ymax
    ? `<line class="c-goal" x1="${L}" x2="${W - R}" y1="${y(s.targetWeight)}" y2="${y(s.targetWeight)}"/>
       <text class="al" x="${W - R}" y="${y(s.targetWeight) - 4}" text-anchor="end">目標 ${f1(s.targetWeight)}</text>` : '';
  const todayLine = today >= start && today <= end && range === 'all'
    ? `<line class="c-today" x1="${x(today)}" x2="${x(today)}" y1="${T}" y2="${H - B}"/>` : '';
  const dots = pts.map(p => `<circle class="c-dot" cx="${x(p.k).toFixed(1)}" cy="${y(p.w).toFixed(1)}" r="3.6"/>`).join('');
  const last = avgPts[avgPts.length - 1];
  const lastMark = last ? `<circle class="c-last" cx="${x(last.k)}" cy="${y(last.w)}" r="5"/>
    <text class="lbl" x="${Math.min(x(last.k), W - R - 2)}" y="${y(last.w) - 10}" text-anchor="${x(last.k) > W - 60 ? 'end' : 'middle'}">${f1(last.w)}</text>` : '';

  chartModel = { start, end, span, L, R, T, B, W, H, x, y, series, avgPts };
  return `
  <div class="chart-wrap" data-chart>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="体重の推移グラフ">
      ${grid}${goal}${todayLine}
      <path class="c-target" d="${path(tgt)}"/>
      ${dots}
      ${avgPts.length > 1 ? `<path class="c-avg" d="${path(avgPts)}"/>` : ''}
      ${lastMark}
      <line class="xh" id="xh" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
    </svg>
    <div class="chart-tip" id="chart-tip" hidden></div>
  </div>
  <div class="legend"><span><i class="l-avg"></i>7日平均</span><span><i class="l-dot"></i>毎日の体重</span><span><i class="l-target"></i>目標ライン</span></div>`;
}

/* グラフのタップ／ホバーで数値表示 */
function bindChart() {
  const wrap = $('[data-chart]');
  if (!wrap || !chartModel) return;
  const svg = $('svg', wrap), tip = $('#chart-tip', wrap), xh = $('#xh', wrap);
  const m = chartModel;
  const show = ev => {
    const rect = svg.getBoundingClientRect();
    const px = (ev.clientX - rect.left) / rect.width * m.W;
    const t = clamp(Math.round((px - m.L) / (m.W - m.L - m.R) * m.span), 0, m.span);
    const dk = addDays(m.start, t);
    if (dk > todayKey()) { hide(); return; }
    const e = getEntry(dk);
    const a = m.avgPts.find(p => p.k === dk);
    const lines = [`<b>${fmtDate(dk)}</b>`];
    lines.push(isNum(e.weight) ? `体重 ${f1(e.weight)}kg` : '体重 記録なし');
    if (a) lines.push(`7日平均 ${f1(a.w)}kg`);
    lines.push(`目標ライン ${f1(targetAt(dk))}kg`);
    tip.innerHTML = lines.join('<br>');
    const sx = m.x(dk) / m.W * rect.width;
    tip.style.left = clamp(sx, 70, rect.width - 70) + 'px';
    tip.style.top = (m.T / m.H * rect.height + 4) + 'px';
    tip.hidden = false;
    xh.setAttribute('x1', m.x(dk)); xh.setAttribute('x2', m.x(dk)); xh.setAttribute('visibility', 'visible');
  };
  const hide = () => { tip.hidden = true; xh.setAttribute('visibility', 'hidden'); };
  wrap.addEventListener('pointermove', show);
  wrap.addEventListener('pointerdown', show);
  wrap.addEventListener('pointerleave', hide);
}

/* ---------- 画面：設定 ---------- */
function viewSettings() {
  const s = state.settings;
  const bmi = w => w / Math.pow(s.height / 100, 2);
  const cur = latestWeight()?.w ?? s.startWeight;
  const pct = (s.startWeight - s.targetWeight) / s.startWeight * 100;
  return `
  <header class="page-head"><div><p class="eyebrow">目標とデータ</p><h1>設定</h1></div></header>

  <section class="card">
    <h2>📊 からだの指標</h2>
    <div class="kv"><span>今のBMI</span><span class="num"><b>${f1(bmi(cur))}</b>（${f1(cur)}kg）</span></div>
    <div class="kv"><span>目標達成時のBMI</span><span class="num"><b>${f1(bmi(s.targetWeight))}</b></span></div>
    <div class="kv"><span>目標の減量幅</span><span class="num"><b>${f1(s.startWeight - s.targetWeight)}kg</b>（体重の${f1(pct)}%）</span></div>
    <p class="muted small" style="margin-top:8px">BMI 18.5〜25 未満が「普通体重」です。体重の7%前後の減量は、脂肪肝の改善の目安とされています。</p>
  </section>

  <section class="card">
    <h2>🎯 目標</h2>
    <div class="form">
      <div class="row">
        <div><label for="s-h">身長（cm）</label><input id="s-h" type="number" inputmode="decimal" step="0.1" value="${s.height}"></div>
        <div><label for="s-sw">スタート体重（kg）</label><input id="s-sw" type="number" inputmode="decimal" step="0.1" value="${s.startWeight}"></div>
      </div>
      <div class="row">
        <div><label for="s-sd">開始日</label><input id="s-sd" type="date" value="${s.startDate}"></div>
        <div><label for="s-td">目標日</label><input id="s-td" type="date" value="${s.targetDate}"></div>
      </div>
      <div class="row">
        <div><label for="s-tw">目標体重（kg）</label><input id="s-tw" type="number" inputmode="decimal" step="0.1" value="${s.targetWeight}"></div>
        <div><label for="s-sc">ショートカット名</label><input id="s-sc" type="text" value="${esc(s.shortcutName || DEFAULT_SHORTCUT)}"></div>
      </div>
      <button class="btn" data-act="save-settings">目標を保存</button>
    </div>
  </section>

  <section class="card">
    <h2>📱 使い方・iPhoneの設定</h2>
    <button class="list-link" data-nav="guide"><span>通知・Apple Watch・ショートカットの設定方法</span><span>›</span></button>
  </section>

  <section class="card">
    <h2>💾 バックアップ</h2>
    <p class="muted small" style="margin-bottom:12px">データはこの端末の中だけにあります。機種変更や万一に備えて、月1回は「ファイル」アプリなどに保存しておきましょう。
      ${state.meta.lastBackup ? `<br>前回の保存：${fmtDate(state.meta.lastBackup)}` : ''}</p>
    <div class="btn-row">
      <button class="btn" data-act="export">保存する</button>
      <button class="btn secondary" data-act="import">復元する</button>
    </div>
    <input type="file" id="import-file" accept="application/json,.json" hidden>
  </section>

  <section class="card">
    <h2>⚠️ データの削除</h2>
    <button class="btn danger" data-act="reset">すべてのデータを削除</button>
  </section>
  <p class="muted small center">つづけるダイエット ver ${APP_VERSION}</p>`;
}

/* ---------- 画面：使い方ガイド ---------- */
function viewGuide() {
  const name = esc(state.settings.shortcutName || DEFAULT_SHORTCUT);
  return `
  <header class="page-head"><div><p class="eyebrow"><a href="#settings" style="color:var(--primary);text-decoration:none">‹ 設定</a></p><h1>使い方ガイド</h1></div></header>

  <section class="card">
    <h2>① ホーム画面に追加</h2>
    <ol class="steps">
      <li>このページを <b>Safari</b> で開きます。</li>
      <li>画面下の <span class="kbd">共有</span>（□に↑のマーク）をタップ。</li>
      <li><span class="kbd">ホーム画面に追加</span> を選び、<span class="kbd">Webアプリとして開く</span> がオンになっていることを確認して追加。</li>
      <li>以後は <b>ホーム画面のアイコンから</b> 開いてください。Safariで開くと、別のデータとして扱われます。</li>
    </ol>
  </section>

  <section class="card">
    <h2>② 毎日の通知（リマインダー）</h2>
    <ol class="steps">
      <li>標準の <b>リマインダー</b> アプリを開き、新しい項目「☀️ 体重を計る」を作成。</li>
      <li>ⓘ →「日付」「時刻」をオンにして <b>5:40</b>、「繰り返し」を <b>毎日</b> に。</li>
      <li>同じように「🌙 活動報告」を <b>20:00・毎日</b> で作成。</li>
      <li>通知が来たら、ホーム画面の <b>つづける</b> アイコンから記録します。</li>
    </ol>
    <p class="note" style="margin-top:12px">Apple Watchを着けていれば、通知は手首にも届きます。</p>
  </section>

  <section class="card">
    <h2>③ ジョグ&ウォークをWatchで計測</h2>
    <ol class="steps">
      <li>Watchの <b>ワークアウト</b> アプリ →「屋外ランニング」の <span class="kbd">…</span> → <span class="kbd">ワークアウトを作成</span> → <span class="kbd">カスタム</span>。</li>
      <li><b>ウォームアップ</b>：ウォーキング5分（任意）。</li>
      <li><b>ワーク</b>：距離 <b>500m</b>（ジョグ）／<b>リカバリー</b>：距離 <b>1km</b>（歩き）。</li>
      <li>繰り返し回数を <b>3〜4回</b>（慣らし期間は2〜3回）に設定して保存。</li>
      <li>切り替えのタイミングで手首が振動して知らせてくれます。</li>
    </ol>
    <p class="note" style="margin-top:12px">筋トレの日は「伝統的な筋力トレーニング」で開始・終了を押すだけでOKです。</p>
  </section>

  <section class="card">
    <h2>④ Watchの数値を取り込む（任意）</h2>
    <p class="muted small" style="margin-bottom:12px">ショートカットアプリで、今日の歩数などをコピーする仕組みを作ります。作らなくてもアプリは問題なく使えます。</p>
    <ol class="steps">
      <li><b>ショートカット</b> アプリ → 右上の <span class="kbd">＋</span> → 名前を <b>${name}</b> にします。</li>
      <li>アクション <span class="kbd">ヘルスケアサンプルを検索</span> を追加し、種類 <b>歩数</b>・開始日 <b>今日</b> に設定。</li>
      <li>続けて <span class="kbd">統計を計算</span>（<b>合計</b>）を追加し、<span class="kbd">変数を設定</span> で名前を「歩数」に。</li>
      <li><b>同じショートカットの下に続けて</b>、同じ手順で <b>アクティブエネルギー</b> →「消費」、<b>エクササイズ時間</b> →「運動」を追加します（新しいショートカットは作りません）。</li>
      <li><span class="kbd">テキスト</span> を追加し、次のように入力（[ ] は変数を挿入）：
        <span class="code">steps=[歩数];kcal=[消費];exmin=[運動]</span></li>
      <li><span class="kbd">クリップボードにコピー</span> を追加して完成。</li>
      <li>使うとき：活動報告の <b>「ショートカットで取り込む」</b> → 実行後、左上の <span class="kbd">◀ つづける</span> で戻り → <b>「📋 貼り付け」</b>。</li>
    </ol>
    <p class="note" style="margin-top:12px">初回は次の2つの許可が必要です。<br>
      ・ヘルスケアApp → 右上のアイコン → App → ショートカット → 歩数・アクティブエネルギー・エクササイズ時間をオン<br>
      ・設定 → アプリ → ショートカット → 詳細 →「大量のデータの共有を許可」をオン<br>
      iPhoneのバージョンにより、アクション名の表記が少し違う場合があります。</p>
  </section>

  <section class="card">
    <h2>⑤ 判定のしくみ</h2>
    <div class="tips">
      <div class="tip good"><div class="ti">😊</div><div><div class="tt">順調です</div><div class="tb">7日平均が目標ライン＋0.3kg以内</div></div></div>
      <div class="tip caution"><div class="ti">🤔</div><div><div class="tt">少し注意</div><div class="tb">目標ライン＋0.3〜0.8kg</div></div></div>
      <div class="tip adjust"><div class="ti">💡</div><div><div class="tt">調整しよう</div><div class="tb">目標ライン＋0.8kg超 → 運動か食事の追加を提案</div></div></div>
    </div>
    <p class="muted small" style="margin-top:10px">毎日の体重は水分で±1kgほど揺れるため、判定には必ず7日間の平均を使います。</p>
  </section>`;
}

/* ---------- シート・トースト ---------- */
function openSheet(html) {
  $('#toast').hidden = true;
  $('#sheet').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheet-backdrop').hidden = false;
}
function closeSheet(silent) {
  $('#sheet').hidden = true;
  $('#sheet-backdrop').hidden = true;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}
function confetti() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  const colors = ['#2A8F68', '#E2B04F', '#3A73B0', '#C9573F', '#7FC8A9'];
  for (let i = 0; i < 40; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + 'vw';
    p.style.background = colors[i % colors.length];
    p.style.animationDelay = Math.random() * 0.5 + 's';
    p.style.animationDuration = 1.2 + Math.random() * 0.9 + 's';
    box.appendChild(p);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 2600);
}

/* ---------- 操作 ---------- */
function saveWeight(k) {
  const v = Number($('#w-input').value);
  if (!v || v < 30 || v > 200) { toast('体重を正しく入力してください'); return; }
  const before = weightSeries().filter(p => p.k < k);
  const prev = latestWeight(before);
  setEntry(k, { weight: Math.round(v * 10) / 10 });
  const ev = evaluate(todayKey());
  const a = avgWindow(weightSeries(), k);
  const diffPrev = prev ? v - prev.w : null;
  let msg;
  if (diffPrev === null) msg = 'はじめての記録です。ここからスタート！';
  else if (diffPrev <= -0.2) msg = '前回より下がりました。いい調子です！';
  else if (diffPrev < 0.3) msg = 'ほぼ横ばい。7日平均で見ていきましょう。';
  else msg = '少し増えましたが、水分などの揺れの範囲です。気にせず続けましょう。';
  openSheet(`
    <div class="big-icon">☀️</div>
    <h2>記録しました</h2>
    <p class="lead">${msg}</p>
    <div class="figures">
      <div class="figure"><div class="k">${fmtDate(k)}</div><div class="v num">${f1(v)}<small>kg</small></div>
        <div class="d">${diffPrev === null ? '' : `前回比 ${signed(diffPrev)}kg`}</div></div>
      <div class="figure"><div class="k">7日平均</div><div class="v num">${a ? f1(a.avg) : '—'}<small>kg</small></div>
        <div class="d">${LEVEL[ev.level].icon} ${LEVEL[ev.level].label}</div></div>
    </div>
    <button class="btn" data-act="close-go" data-to="home">ホームへ</button>`);
}

function collectReport(k, rest) {
  const e = getEntry(k);
  if (rest) {
    return { report: true, rest: true, exercises: e.exercises || [], diet: e.diet || null };
  }
  const exercises = $$('#ex-chips .chip.on').map(b => b.dataset.ex);
  const v = q => { const r = readSeg(q); return r === null ? null : Number(r); };
  const diet = { snack: v('snack'), staple: v('staple'), eatout: v('eatout'), oily: v('eatout') === 1 ? v('oily') : null };
  const watch = { steps: numOrNull('#r-steps'), kcal: numOrNull('#r-kcal'), exmin: numOrNull('#r-exmin') };
  return {
    report: true, rest: false, exercises, diet, watch,
    knee: readSeg('knee') || 'none',
    alcohol: readSeg('alcohol') === '1',
    note: $('#r-note').value.trim(),
  };
}

function saveReport(k, rest) {
  setEntry(k, collectReport(k, rest));
  const t = todayKey();
  const mon = mondayOf(t);
  let rec = 0;
  for (let i = 0; i < 7; i++) { const e = getEntry(addDays(mon, i)); if (isNum(e.weight) || e.report) rec++; }
  const e = getEntry(k);
  const ds = dietScore(e);
  const extra = (e.exercises || []).filter(x => EX[x]?.extra).length;
  let lead;
  if (rest) lead = '休むのも計画のうち。記録したこと自体がえらいです。';
  else if (extra > 0 && ds && ds.good === ds.total) lead = '運動も食事も完璧な一日でした！';
  else if (extra > 0) lead = '追加の運動、おつかれさまでした！';
  else if (ds && ds.good === ds.total) lead = '食事のチェックが全部できました！';
  else lead = '今日も記録できました。続けることが一番の近道です。';
  if (!rest) confetti();
  openSheet(`
    <div class="big-icon">${rest ? '😮‍💨' : '🎉'}</div>
    <h2>おつかれさまでした</h2>
    <p class="lead">${lead}</p>
    <div class="figures">
      <div class="figure"><div class="k">今週の記録</div><div class="v num">${rec}<small> / 7日</small></div>
        <div class="d">${rec >= 5 ? '今週の目標クリア！' : `あと${5 - rec}日でクリア`}</div></div>
      <div class="figure"><div class="k">今日の食事</div><div class="v num">${ds ? `${ds.good}<small> / ${ds.total}</small>` : '—'}</div>
        <div class="d">${ds ? 'できた項目' : ''}</div></div>
    </div>
    <button class="btn" data-act="close-go" data-to="home">ホームへ</button>`);
}

function parseWatch(txt) {
  // 全角の英数字・記号（ｓｔｅｐｓ＝１２３ など）を半角にそろえる
  const s = String(txt || '').normalize('NFKC').toLowerCase();
  const num = v => Math.round(parseFloat(v.replace(/,/g, '')));
  const get = keys => {
    for (const key of keys) {
      const m = s.match(new RegExp(key + '[^\\d\\n;]{0,6}?([\\d][\\d,]*(?:\\.\\d+)?)'));
      if (m) return num(m[1]);
    }
    return null;
  };
  const w = { steps: get(['steps', '歩数']), kcal: get(['kcal', '消費', 'エネルギー']), exmin: get(['exmin', '運動', 'エクササイズ']) };
  // 名前がなくても、数字が3つ並んでいれば「歩数・消費・運動」の順とみなす
  if (w.steps === null && w.kcal === null && w.exmin === null) {
    const nums = (s.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(num);
    if (nums.length >= 3) { w.steps = nums[0]; w.kcal = nums[1]; w.exmin = nums[2]; }
  }
  return w;
}
function applyWatch(txt) {
  const w = parseWatch(txt);
  if (w.steps === null && w.kcal === null && w.exmin === null) {
    const shown = String(txt || '').trim().slice(0, 120);
    openSheet(`
      <div class="big-icon">🔍</div>
      <h2>数値が見つかりませんでした</h2>
      <p class="lead">貼り付けられた内容は次のとおりです。</p>
      <div class="code" style="margin-bottom:16px">${shown ? esc(shown) : '（空っぽでした）'}</div>
      <p class="muted small" style="margin-bottom:16px">「steps=8123;kcal=412;exmin=46」のような形になっていれば取り込めます。
        空っぽの場合は、ショートカットの最後に「クリップボードにコピー」があるか確認してください。</p>
      <button class="btn" data-act="close-sheet">閉じる</button>`);
    return;
  }
  if (w.steps !== null) $('#r-steps').value = w.steps;
  if (w.kcal !== null) $('#r-kcal').value = w.kcal;
  if (w.exmin !== null) $('#r-exmin').value = w.exmin;
  awaitingPaste = false;
  const b = $('#paste-banner'); if (b) b.hidden = true;
  toast('Watchの数値を取り込みました');
}
async function pasteWatch() {
  try {
    const txt = await navigator.clipboard.readText();
    applyWatch(txt);
  } catch (e) {
    const txt = prompt('コピーした文字をここに貼り付けてください');
    if (txt) applyWatch(txt);
  }
}

async function exportData() {
  const data = JSON.stringify({ app: 'tsuzukeru', version: 1, exportedAt: new Date().toISOString(), state }, null, 1);
  const name = `tsuzukeru-backup-${todayKey()}.json`;
  const file = new File([data], name, { type: 'application/json' });
  const mark = () => { state.meta.lastBackup = todayKey(); saveState(); toast('バックアップを保存しました'); if (route.name === 'home') render(); };
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: name }); mark(); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  mark();
}
function importData(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const obj = JSON.parse(r.result);
      const st = obj.state || obj;
      if (!st || !st.entries || !st.settings) throw new Error('形式');
      const n = Object.keys(st.entries).length;
      if (!confirm(`${n}日分の記録を復元します。いまのデータは置き換えられます。よろしいですか？`)) return;
      state = { settings: st.settings, entries: st.entries, meta: st.meta || {} };
      saveState();
      toast('復元しました');
      go('home'); render();
    } catch (e) { toast('バックアップファイルを読み込めませんでした'); }
  };
  r.readAsText(file);
}

function saveSettings() {
  const h = Number($('#s-h').value), sw = Number($('#s-sw').value), tw = Number($('#s-tw').value);
  const sd = $('#s-sd').value, td = $('#s-td').value;
  if (!h || !sw || !tw || !sd || !td) { toast('すべての項目を入力してください'); return; }
  if (tw >= sw) { toast('目標体重はスタート体重より小さくしてください'); return; }
  if (td <= sd) { toast('目標日は開始日より後にしてください'); return; }
  state.settings = Object.assign({}, state.settings, {
    height: h, startWeight: sw, targetWeight: tw, startDate: sd, targetDate: td,
    shortcutName: $('#s-sc').value.trim() || DEFAULT_SHORTCUT,
  });
  saveState();
  toast('目標を保存しました');
  render();
}

function startOnboarding() {
  const h = Number($('#o-h').value), w = Number($('#o-w').value), t = Number($('#o-t').value);
  const months = Number($('#o-m').value);
  if (!h || h < 100 || h > 230) { toast('身長を入力してください'); return; }
  if (!w || w < 30 || w > 200) { toast('今の体重を入力してください'); return; }
  if (!t || t >= w) { toast('目標体重は今の体重より小さくしてください'); return; }
  const start = todayKey();
  const td = fromKey(start); td.setMonth(td.getMonth() + months);
  state.settings = { height: h, startWeight: w, targetWeight: t, startDate: start, targetDate: toKey(td), shortcutName: DEFAULT_SHORTCUT };
  state.entries[start] = Object.assign({}, state.entries[start], { weight: w });
  saveState();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  go('home'); render();
  toast('スタート！今日の体重を記録しました');
}

/* クリック操作をまとめて処理 */
document.addEventListener('click', ev => {
  const nav = ev.target.closest('[data-nav]');
  if (nav) {
    const k = nav.dataset.k;
    go(nav.dataset.nav, k);
    if (parseHash().name === route.name && route.arg === (k || null)) render();
    return;
  }
  const chip = ev.target.closest('.chip[data-ex]');
  if (chip) { chip.classList.toggle('on'); return; }
  const segBtn = ev.target.closest('.seg button');
  if (segBtn) {
    const seg = segBtn.parentElement;
    $$('button', seg).forEach(b => b.classList.toggle('on', b === segBtn));
    if (seg.dataset.q === 'eatout') $('#oily-q').hidden = segBtn.dataset.v !== '1';
    return;
  }
  const el = ev.target.closest('[data-act]');
  if (!el) {
    if (ev.target.id === 'sheet-backdrop') closeSheet();
    return;
  }
  const act = el.dataset.act;
  switch (act) {
    case 'onb-start': startOnboarding(); break;
    case 'date': go(el.dataset.name, el.dataset.k === todayKey() ? null : el.dataset.k); break;
    case 'step': {
      const inp = $('#w-input');
      const v = (Number(inp.value) || 0) + Number(el.dataset.v);
      inp.value = f1(clamp(v, 30, 200));
      break;
    }
    case 'save-weight': saveWeight(el.dataset.k); break;
    case 'del-weight':
      if (confirm('この日の体重の記録を消しますか？')) {
        const e = Object.assign({}, getEntry(el.dataset.k)); delete e.weight;
        state.entries[el.dataset.k] = e; saveState(); render();
      }
      break;
    case 'save-report': saveReport(el.dataset.k, false); break;
    case 'rest-report': saveReport(el.dataset.k, true); break;
    case 'run-shortcut': {
      awaitingPaste = true;
      $('#paste-banner').hidden = false;
      const name = state.settings.shortcutName || DEFAULT_SHORTCUT;
      location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent(name);
      break;
    }
    case 'paste': pasteWatch(); break;
    case 'range': graphRange = el.dataset.v; render(); break;
    case 'save-settings': saveSettings(); break;
    case 'export': exportData(); break;
    case 'import': $('#import-file').click(); break;
    case 'reset':
      if (confirm('すべての記録と目標を削除します。元に戻せません。よろしいですか？')
        && confirm('本当に削除しますか？（バックアップがない場合は復元できません）')) {
        localStorage.removeItem(STORE_KEY);
        state = loadState();
        go('home'); render();
      }
      break;
    case 'close-go': closeSheet(); go(el.dataset.to); render(); break;
    case 'close-sheet': closeSheet(); break;
  }
});
document.addEventListener('change', ev => {
  if (ev.target.id === 'import-file' && ev.target.files[0]) importData(ev.target.files[0]);
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Enter' && ev.target.id === 'w-input') { ev.preventDefault(); $('[data-act="save-weight"]').click(); }
  if (ev.key === 'Escape') closeSheet();
});
$('#sheet-backdrop').addEventListener('click', () => closeSheet());

/* ショートカットから戻ってきたら貼り付けボタンを目立たせる */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (awaitingPaste && $('#paste-banner')) $('#paste-banner').hidden = false;
    // 日付が変わっていたら画面を更新
    if (state.settings && route.name === 'home') render();
  }
});

/* オフライン対応 */
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

render();
