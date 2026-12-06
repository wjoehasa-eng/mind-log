/* 마음기록 — 화면과 동작 */
import * as store from './store.js';
import * as sheet from './sheet.js';
import { parseGemini, GEMINI_PROMPT } from './gemini.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const VIEW = $('#view');
const OVERLAY = $('#overlayRoot');
const TOAST = $('#toast');
const SYNCBAR = $('#syncbar');
const FAB = $('#btnAdd');
const FILE_INPUT = $('#jsonInput');

const MOOD_COLOR = ['#d64570', '#c07516', '#98a2b3', '#3fbf8f', '#3182f6'];

/* 실행할 해결책 제안 — 생각 습관별 */
const ACTION_FOR = {
  '과도한 책임감': "다음 기록에서는 '내가 책임질 수 있는 범위'와 '내 몫이 아닌 것'을 한 줄씩 나눠 적어 보세요.",
  '흑백논리': "결론을 내리기 전에 '0도 100도 아닌 중간 지점'을 하나 적어 보세요.",
  '최악 상상': "최악의 경우와 실제로 일어난 일을 나란히 적고, 둘의 차이를 확인하세요.",
  '타인 기준': "그 판단이 '내 기준'인지 '누가 볼 기준'인지에 표시를 해 보세요.",
  '자기비난': "'그때 내가 실제로 할 수 있었던 선택'을 한 가지 적어 보세요.",
  '확증편향': "그 생각을 뒷받침하는 근거와 반대 근거를 한 줄씩 적어 보세요.",
  '당연시하기': "'당연히 그래야 한다'를 '그랬으면 좋겠다'로 바꿔 적어 보세요.",
  '감정을 사실로': "'나는 ~라고 느꼈다'와 '실제로 ~였다'를 구분해 적어 보세요.",
  '일반화': "'항상·절대·많이' 대신 실제로 있었던 일 한 건만 적어 보세요.",
};
const DEFAULT_ACTION = "다음 기록에서는 그 생각이 사실인지 뒷받침하는 근거와 반대 근거를 한 줄씩 적어 보세요.";

const EMOTION_SUGGEST = ['불안', '서운함', '분노', '지침', '죄책감', '무기력', '안도', '뿌듯함'];

const state = {
  records: [],
  summaries: [],
  tab: 'home',
  query: '',
  category: '전체',
  counselor: '전체',
  sheetUrl: null,
  sync: { loading: false, error: '', at: '', save: '' },
  lastUnconfirmed: null,   /* 시트에서 확인하지 못한 마지막 저장 — 「재시도」로 다시 올립니다 */
  pulling: false,
  lastPullAt: 0,
  editingId: null,
};

/* ── 유틸 ─────────────────────────────────── */

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function dateLabel(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
  if (!m) return String(d || '');
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const w = ['일', '월', '화', '수', '목', '금', '토'][dt.getDay()];
  return `${Number(m[2])}월 ${Number(m[3])}일 (${w})`;
}

function dateShort(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
  return m ? `${Number(m[2])}/${Number(m[3])}` : '';
}

function moodName(score) {
  const m = store.MOODS.find((x) => x.score === score);
  return m ? m.label : '';
}

function toast(msg, ms) {
  TOAST.textContent = msg;
  TOAST.classList.add('is-on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => TOAST.classList.remove('is-on'), ms || 2300);
}

function activeRecords() {
  return state.records.filter((r) => !r.deleted);
}

/* 지금 고른 상담가의 기록만. '전체'는 종합. */
function scopedRecords() {
  const all = activeRecords();
  return state.counselor === '전체' ? all : all.filter((r) => r.source === state.counselor);
}

/* 상담가 전환 세그먼트 — 희희파워·모봉·꿈동감동·제미나이 (+직접기록) + 종합 */
function segHtml() {
  const has = (k) => activeRecords().some((r) => r.source === k);
  const items = store.COUNSELORS
    .filter((c) => c.key !== 'app' || has('app'))
    .map((c) => ({ key: c.key, label: c.label }));
  items.push({ key: '전체', label: '종합' });
  return `<div class="seg" role="tablist" aria-label="상담가 선택">${items.map((x) => `
    <button class="seg__btn${state.counselor === x.key ? ' is-on' : ''}" type="button" role="tab" aria-selected="${state.counselor === x.key}" data-action="counselor" data-who="${esc(x.key)}">${esc(x.label)}</button>`).join('')}</div>`;
}

function byId(id) {
  return state.records.find((r) => r.id === id) || null;
}

function countMap(list) {
  const map = new Map();
  for (const k of list) {
    const v = String(k || '').trim();
    if (!v) continue;
    map.set(v, (map.get(v) || 0) + 1);
  }
  return map;
}

function topPatterns(recs, limit) {
  const arr = [];
  for (const r of recs) for (const p of (r.patterns || [])) arr.push(p);
  const map = countMap(arr);
  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
    .slice(0, limit || 6);
}

function categoryShare(recs) {
  const map = countMap(recs.map((r) => r.category));
  const total = recs.length || 1;
  return store.CATEGORIES.map((c) => ({
    name: c,
    count: map.get(c) || 0,
    pct: Math.round(((map.get(c) || 0) / total) * 100),
  })).filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
}

function avgMood(recs) {
  if (!recs.length) return 0;
  return recs.reduce((s, r) => s + (Number(r.moodScore) || 3), 0) / recs.length;
}

function filteredRecords() {
  const q = state.query.trim().toLowerCase();
  return activeRecords().filter((r) => {
    if (state.category !== '전체' && r.category !== state.category) return false;
    if (state.counselor !== '전체' && r.source !== state.counselor) return false;
    if (!q) return true;
    const hay = [
      r.title, r.summary, r.situation, r.autoThought, r.coping,
      r.userWords, r.aiInsight, r.moodLabel, r.category, (r.patterns || []).join(' '),
    ].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  });
}

/* ── 그리기 ───────────────────────────────── */

function render() {
  if (state.tab === 'analysis') VIEW.innerHTML = viewAnalysis();
  else if (state.tab === 'settings') VIEW.innerHTML = viewSettings();
  else VIEW.innerHTML = viewHome();

  FAB.hidden = state.tab !== 'home';
  $$('.tabbar__btn').forEach((b) => b.classList.toggle('is-on', b.dataset.tab === state.tab));
  $('#btnSettings').classList.toggle('is-on', state.tab === 'settings');
  updateSyncbar();
}

function updateSyncbar() {
  if (!state.sheetUrl) { SYNCBAR.hidden = true; return; }
  SYNCBAR.hidden = false;
  SYNCBAR.classList.toggle('is-error', !!state.sync.error || state.sync.save === 'local');
  SYNCBAR.classList.toggle('is-loading', !!state.sync.loading || state.sync.save === 'sending');
  let text;
  if (state.sync.loading) text = '비공개 시트에서 불러오는 중…';
  else if (state.sync.save === 'sending') text = '시트에 저장하는 중…';
  else if (state.sync.error) text = '시트 연결 확인 필요 · ' + state.sync.error;
  else if (state.sync.save === 'confirmed') text = '시트 저장 확인됨 · ' + (state.sync.at || '방금');
  else if (state.sync.save === 'local') text = '기기에만 저장됨 · 시트 저장 확인 안 됨(재시도)';
  else text = '비공개 시트 연결됨 · 마지막 동기화 ' + (state.sync.at || '방금');
  SYNCBAR.innerHTML = `<span class="syncbar__dot"></span><span>${esc(text)}</span>` +
    (state.sync.save === 'local'
      ? '<button type="button" id="syncRetry" style="margin-left:auto;flex:none;border:1px solid currentColor;background:none;border-radius:999px;padding:2px 10px;font:inherit;font-size:11px;font-weight:800;color:inherit;cursor:pointer">재시도</button>'
      : '');
  const rb = $('#syncRetry');
  if (rb) rb.onclick = retrySheetSave;
}

/** 시트에 보낸 기록이 실제로 반영됐는지 확인합니다.
 *  no-cors POST는 성공·실패를 알려 주지 않으므로 action=load로 같은 id의 updatedAt을 대조합니다. */
async function verifyRowSaved(rec) {
  if (!state.sheetUrl || !rec) return false;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await sheet.pullSheet(state.sheetUrl);
      const hit = (res.records || []).find((r) => r.id === rec.id);
      if (hit && !hit.deleted && String(hit.updatedAt || '') >= String(rec.updatedAt || '')) return true;
    } catch (e) { /* 아직 반영 전이거나 일시 오류 — 잠시 뒤 한 번 더 */ }
    await new Promise((r) => setTimeout(r, i ? 1500 : 600));
  }
  return false;
}

function retrySheetSave() {
  const rec = state.lastUnconfirmed;
  if (!rec || !state.sheetUrl) return;
  state.sync.save = 'sending';
  updateSyncbar();
  sheet.pushRows(state.sheetUrl, [rec], 'upsert')
    .then(async () => {
      const ok = await verifyRowSaved(rec);
      if (ok) {
        state.lastUnconfirmed = null;
        sheet.markSynced();
        state.sync.at = sheet.getLastSync();
        state.sync.save = 'confirmed';
        toast('비공개 시트에 저장을 확인했어요');
      } else {
        state.sync.save = 'local';
        toast('아직 시트에서 확인되지 않았어요 · 잠시 뒤 다시 시도해 주세요', 3200);
      }
      updateSyncbar();
    })
    .catch(() => {
      state.sync.save = 'local';
      toast('시트로 보내지 못했어요 · 기기에만 저장됨', 3200);
      updateSyncbar();
    });
}

/* ── 홈 ──────────────────────────────────── */

function viewHome() {
  const recs = scopedRecords();
  const list = filteredRecords();
  const avg = avgMood(recs);
  const emotion = (() => {
    const m = countMap(recs.map((r) => r.moodLabel));
    if (m.size) {
      const [name] = Array.from(m.entries()).sort((a, b) => b[1] - a[1])[0];
      return { value: name, kind: '가장 잦은 감정' };
    }
    const c = countMap(recs.map((r) => r.category));
    if (c.size) {
      const [name] = Array.from(c.entries()).sort((a, b) => b[1] - a[1])[0];
      return { value: name, kind: '가장 잦은 주제' };
    }
    return { value: '—', kind: '가장 잦은 감정' };
  })();

  const cats = ['전체'].concat(store.CATEGORIES);
  const chips = cats.map((c) => (
    `<button class="chip${state.category === c ? ' is-on' : ''}" type="button" data-action="cat-filter" data-cat="${esc(c)}">${esc(c)}</button>`
  )).join('');
  const whoLabel = state.counselor === '전체' ? '' : store.counselorLabel(state.counselor);

  const body = list.length
    ? `<div class="timeline">${list.slice(0, 100).map(entryCard).join('')}</div>`
    : (recs.length
      ? `<div class="card empty">
           <div class="empty__art"><svg viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="6.4" stroke="currentColor" stroke-width="1.9"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg></div>
           <h3>찾는 기록이 없어요</h3>
           <p>검색어나 카테고리를 바꿔 보세요.</p>
         </div>`
      : `<div class="card empty">
           <div class="empty__art"><svg viewBox="0 0 24 24" fill="none"><path d="M12 20.2c-.3 0-.6-.1-.9-.3C6.5 16.5 3.2 13.5 3.2 9.7c0-2.6 2-4.7 4.6-4.7 1.7 0 3.2.9 4.2 2.4 1-1.5 2.5-2.4 4.2-2.4 2.6 0 4.6 2.1 4.6 4.7 0 3.8-3.3 6.8-7.9 10.2-.3.2-.6.3-.9.3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></div>
           <h3>${whoLabel ? esc(whoLabel) + ' 기록이 아직 없어요' : '첫 기록을 남겨 보세요'}</h3>
           <p>${whoLabel ? '이 상담가와의 기록이 쌓이면 여기에 모입니다.<br>상담가를 바꾸거나 직접 한 줄 남겨 보세요.' : '희희파워에게 고민을 이야기하면 자동으로 쌓이고,<br>여기서 직접 한 줄만 남겨도 됩니다.'}</p>
           <button class="btn btn--primary btn--sm" type="button" data-action="add">직접 기록</button>
         </div>`);

  const pin = avg ? `style="left:${Math.max(0, Math.min(100, ((avg - 1) / 4) * 100))}%"` : 'style="left:50%;opacity:.35"';

  return `
  ${segHtml()}

  <section class="hero card">
    <div class="hero__eyebrow">${whoLabel ? esc(whoLabel) + ' 기록' : '지금까지 쌓인 마음'}</div>
    <div class="hero__stats">
      <div class="hero__stat"><b>${recs.length}<small>건</small></b><span>기록</span></div>
      <div class="hero__divider"></div>
      <div class="hero__stat"><b>${avg ? avg.toFixed(1) : '—'}<small>/5</small></b><span>평균 감정 온도</span></div>
      <div class="hero__divider"></div>
      <div class="hero__stat"><em>${esc(emotion.value)}</em><span>${emotion.kind}</span></div>
    </div>
    <div class="tempbar">
      <div class="tempbar__track"></div>
      <div class="tempbar__mask"><span class="tempbar__pin" ${pin}></span></div>
      <div class="tempbar__labels"><span>힘듦</span><span>보통</span><span>편안함</span></div>
    </div>
  </section>

  <div class="search${state.query ? ' has-value' : ''}" id="searchWrap">
    <svg class="search__icon" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="6.4" stroke="currentColor" stroke-width="1.9"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>
    <input type="search" id="qInput" placeholder="상황·생각·패턴 검색" value="${esc(state.query)}" autocomplete="off">
    <button class="search__clear" type="button" data-action="clear-query" aria-label="검색어 지우기"><svg viewBox="0 0 24 24" fill="none"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
  </div>

  <div class="chips">${chips}</div>

  <button class="quickrow" type="button" data-action="gemini-open">
    <span class="quickrow__ico">🤖</span>
    <span class="quickrow__text"><b>제미나이 상담 가져오기</b><i>붙여넣으면 항목이 자동으로 채워집니다</i></span>
    <svg viewBox="0 0 24 24" fill="none"><path d="m9 6 6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>

  ${body}`;
}

function whoBadge(source) {
  const k = store.counselorKey(source);
  return `<span class="who who--${k}">${esc(store.counselorLabel(k))}</span>`;
}

function entryCard(r) {
  const tags = (r.patterns || []).slice(0, 2)
    .map((p) => `<span class="tag tag--warn">${esc(p)}</span>`).join('');
  const hasAI = !!r.aiInsight;
  return `
  <button class="entry" type="button" data-action="open" data-id="${esc(r.id)}">
    <div class="entry__top">
      ${whoBadge(r.source)}
      <span class="entry__date">${dateLabel(r.date)}</span>
      <span class="entry__cat">${esc(r.category)}</span>
    </div>
    <div class="entry__title">${esc(r.title)}</div>
    <div class="entry__sum">${esc(r.summary || r.autoThought || r.situation || r.userWords)}</div>
    <div class="entry__foot">
      <span class="badge m${r.moodScore}"><i class="badge__dot"></i>${esc(r.moodLabel || moodName(r.moodScore))}</span>
      ${tags}
      ${hasAI ? '<span class="tag">분석 완료</span>' : ''}
    </div>
  </button>`;
}

/* ── 분석 ────────────────────────────────── */

function catMoodRows(recs) {
  return store.CATEGORIES.map((c) => {
    const list = recs.filter((r) => r.category === c);
    return { name: c, count: list.length, avg: list.length ? avgMood(list) : 0 };
  });
}

function weekdayRows(recs) {
  const days = ['월', '화', '수', '목', '금', '토', '일'];
  const buckets = days.map(() => []);
  for (const r of recs) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.date || ''));
    if (!m) continue;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    buckets[(dt.getDay() + 6) % 7].push(Number(r.moodScore) || 3);
  }
  return days.map((d, i) => ({
    day: d,
    count: buckets[i].length,
    avg: buckets[i].length ? buckets[i].reduce((a, b) => a + b, 0) / buckets[i].length : 0,
  }));
}

/* 대처를 적은 기록 중 감정이 괜찮았던(3 이상) 기록을 최근 순으로. */
function recoveryTips(recs, limit) {
  const withCoping = recs.filter((r) => String(r.coping || '').trim());
  const strong = withCoping.filter((r) => (Number(r.moodScore) || 3) >= 3);
  return (strong.length ? strong : withCoping)
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (String(a.createdAt || '') < String(b.createdAt || '') ? 1 : -1)))
    .slice(0, limit || 5);
}

function excerpt(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trim() + '…' : t;
}

/* ── 상담가 리포트 · 합동 회의 ────────────── */

function summaryFor(key) {
  return state.summaries.find((s) => s.counselor === key) || null;
}

function meetingCard(summary) {
  const m = (summary && summary.meeting) || null;
  const base = [
    { key: 'heehi', label: '희희파워', style: 'CBT' },
    { key: 'mobong', label: '모봉', style: '해결중심' },
    { key: 'kkum', label: '꿈동감동', style: '수용전념' },
  ];
  const members = base.map((b) => {
    const hit = m && (m.members || []).find((x) => x.key === b.key);
    return { key: b.key, label: b.label, style: b.style, point: hit ? hit.point : '' };
  });
  const headline = m && m.headline ? m.headline : '';
  const strategy = (m && m.strategy) || [];
  return `
  <section class="card meeting">
    <div class="meeting__head">
      <span class="meeting__title">🤝 상담가 합동 회의 결과</span>
      <span class="meeting__period">${summary && summary.periodLabel ? esc(summary.periodLabel) : '세 상담가의 시선'}</span>
    </div>
    <p class="meeting__lead${headline ? '' : ' is-muted'}">${headline ? esc(headline) : '아직 합동 회의 기록이 없습니다. 희희파워(CBT)·모봉(해결중심)·꿈동감동(수용전념) 세 상담가의 소견이 비공개 시트의 분석요약에 쌓이면, 여기에 회의 결론이 정리됩니다.'}</p>
    <div class="meeting__grid">
      ${members.map((x) => `
      <div class="meeting__member mp--${x.key}">
        <div class="meeting__who"><span class="who who--${x.key}">${esc(x.label)}</span><em>${esc(x.style)}</em></div>
        <p class="${x.point ? '' : 'is-muted'}">${x.point ? esc(x.point) : '소견 대기 중'}</p>
      </div>`).join('')}
    </div>
    ${strategy.length
      ? `<div class="report__action"><b>공동 실행 전략</b>${strategy.map((s) => `<p>· ${esc(s)}</p>`).join('')}</div>`
      : '<p class="field__hint" style="margin-top:12px">공동 실행 전략은 세 상담가의 회의가 끝나면 이 자리에 정리됩니다.</p>'}
  </section>`;
}

function counselorCard(c) {
  const list = activeRecords().filter((r) => r.source === c.key);
  return `
  <section class="card counsel">
    <div class="counsel__top">
      <span class="who who--${c.key}">${esc(c.label)}</span>
      <em class="counsel__style">${esc(c.style)}</em>
      <span class="counsel__count">${list.length}건 · 평균 ${list.length ? avgMood(list).toFixed(1) : '—'}</span>
    </div>
    <p class="counsel__desc">${esc(c.desc)}</p>
  </section>`;
}

function viewAnalysis() {
  const all = activeRecords().slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.createdAt < b.createdAt ? -1 : 1)));
  const seg = segHtml();
  const who = state.counselor;
  const totalSummary = summaryFor('전체');

  if (!all.length) {
    return `
    ${seg}
    <div class="card empty" style="margin-top:8px">
      <div class="empty__art"><svg viewBox="0 0 24 24" fill="none"><path d="M4.5 18.5V13m5-2.5V18.5m5-4.5v4.5m5-10v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>
      <h3>분석할 기록이 아직 없어요</h3>
      <p>기록이 쌓이면 감정 온도 추이와<br>요일 흐름, 효과 있었던 대처법이 보입니다.</p>
      <button class="btn btn--primary btn--sm" type="button" data-action="add">첫 기록 남기기</button>
    </div>`;
  }

  const recs = who === '전체' ? all : all.filter((r) => r.source === who);
  const info = who === '전체' ? null : store.COUNSELORS.find((c) => c.key === who);

  if (!recs.length) {
    return `
    ${seg}
    <div class="card empty" style="margin-top:8px">
      <div class="empty__art"><svg viewBox="0 0 24 24" fill="none"><path d="M4.5 18.5V13m5-2.5V18.5m5-4.5v4.5m5-10v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>
      <h3>${esc(info ? info.label : '')} 기록이 아직 없어요</h3>
      <p>이 상담가와의 기록이 쌓이면 감정 온도와 패턴이 보입니다.</p>
      <button class="btn btn--primary btn--sm" type="button" data-action="counselor" data-who="전체">종합으로 보기</button>
    </div>`;
  }

  const avg = avgMood(recs);
  const patterns = topPatterns(recs, 6);
  const share = categoryShare(recs);
  const filterSummary = who === '전체' ? totalSummary : summaryFor(who);

  const byWho = store.COUNSELORS.map((c) => {
    const list = all.filter((r) => r.source === c.key);
    return { key: c.key, label: c.label, count: list.length, avg: avgMood(list) };
  }).filter((x) => x.count > 0);
  const rowsWho = byWho.length ? byWho : store.COUNSELORS.map((c) => ({ key: c.key, label: c.label, count: 0, avg: 0 }));
  const maxWho = Math.max(1, ...rowsWho.map((x) => x.count));
  const whoRows = rowsWho.map((x) => `
    <div class="whorow whorow--${x.key}">
      <span class="who who--${x.key}">${esc(x.label)}</span>
      <span class="whorow__bar"><i style="width:${Math.round((x.count / maxWho) * 100)}%"></i></span>
      <span class="whorow__num">${x.count}건</span>
      <span class="whorow__avg">${x.count ? x.avg.toFixed(1) : '—'}</span>
    </div>`).join('');

  const maxPattern = patterns.length ? patterns[0].count : 1;
  const rankRows = patterns.map((p, i) => `
    <div class="rank__row">
      <div class="rank__name"><span class="rank__idx">${i + 1}</span>${esc(p.name)}</div>
      <div class="rank__count">${p.count}회</div>
      <div class="rank__bar"><i class="${i === 0 ? '' : i === 1 ? 'warm' : 'mint'}" style="width:${Math.round((p.count / maxPattern) * 100)}%"></i></div>
    </div>`).join('');

  const shareRows = share.map((c) => `
    <div class="share__row">
      <span class="share__name">${esc(c.name)}</span>
      <span class="share__bar"><i style="width:${c.pct}%"></i></span>
      <span class="share__pct">${c.pct}%</span>
    </div>`).join('');

  const catRows = catMoodRows(recs);
  const catCounted = catRows.filter((x) => x.count);
  const catLow = catCounted.slice().sort((a, b) => a.avg - b.avg)[0] || null;
  const catHtml = catRows.map((x) => `
    <div class="catmood__row${x.count ? '' : ' is-empty'}${catLow && x.name === catLow.name ? ' is-low' : ''}">
      <span class="catmood__name">${esc(x.name)}</span>
      <span class="catmood__bar"><i class="m${x.count ? Math.max(1, Math.round(x.avg)) : 3}" style="width:${x.count ? Math.max(6, Math.round((x.avg / 5) * 100)) : 0}%"></i></span>
      <span class="catmood__num">${x.count ? x.avg.toFixed(1) : '—'}</span>
      <span class="catmood__cnt">${x.count}건</span>
    </div>`).join('');

  const weekRows = weekdayRows(recs);
  const weekCounted = weekRows.filter((x) => x.count);
  const weekLow = weekCounted.slice().sort((a, b) => a.avg - b.avg)[0] || null;
  const weekHtml = weekRows.map((x) => `
    <div class="week__col${x.count ? '' : ' is-empty'}">
      <span class="week__val">${x.count ? x.avg.toFixed(1) : ''}</span>
      <span class="week__track"><i class="m${x.count ? Math.max(1, Math.round(x.avg)) : 3}" style="height:${x.count ? Math.max(8, Math.round((x.avg / 5) * 100)) : 0}%"></i></span>
      <span class="week__day">${x.day}</span>
      <span class="week__cnt">${x.count || ''}</span>
    </div>`).join('');

  const tips = recoveryTips(recs, 5);
  const tipHtml = tips.map((r) => `
    <button class="tip" type="button" data-action="open" data-id="${esc(r.id)}">
      <div class="tip__top">
        <span class="badge m${r.moodScore}"><i class="badge__dot"></i>${esc(r.moodLabel || moodName(r.moodScore))}</span>
        <span class="tip__date">${dateLabel(r.date)}</span>
      </div>
      <div class="tip__title">${esc(r.title)}</div>
      <div class="tip__body">${esc(excerpt(r.coping, 92))}</div>
    </button>`).join('');

  const statsHtml = `
  <div class="section-title"><h2>감정 온도 추이</h2><span>${'최근 ' + Math.min(recs.length, 14) + '건 · 평균 ' + avg.toFixed(1)}</span></div>
  <section class="card">${moodChart(recs)}</section>

  <div class="section-title"><h2>영역별 감정 온도</h2><span>${catLow ? '가장 낮은 곳 · ' + esc(catLow.name) : '기록 없음'}</span></div>
  <section class="card">
    <div class="catmood">${catHtml}</div>
    <p class="field__hint" style="margin-top:12px">막대는 1~5 평균 감정 온도, 오른쪽은 기록 건수입니다.</p>
  </section>

  <div class="section-title"><h2>요일별 감정 흐름</h2><span>${weekLow ? weekLow.day + '요일이 가장 낮음' : '기록 없음'}</span></div>
  <section class="card">
    <div class="week">${weekHtml}</div>
    <p class="field__hint" style="margin-top:10px">기둥 높이는 그 요일의 평균 감정 온도, 아래 숫자는 기록 건수입니다.</p>
  </section>

  <div class="section-title"><h2>효과 있었던 대처법</h2><span>${tips.length ? '최근 ' + tips.length + '개' : '아직 없음'}</span></div>
  <section class="card">
    ${tips.length ? `<div class="tips">${tipHtml}</div>`
      : '<p class="privacy">대처를 적은 기록이 쌓이면, 실제로 도움이 된 방법을 여기 모아 보여 드립니다.</p>'}
  </section>

  <div class="section-title"><h2>반복되는 생각 습관</h2><span>${patterns.length ? '자주 나온 순서' : '아직 없음'}</span></div>
  <section class="card">
    ${patterns.length ? `<div class="rank">${rankRows}</div>`
      : '<p class="privacy">기록의 ‘반복되는 생각 습관’에 태그를 붙이면<br>여기에 순위로 쌓입니다.</p>'}
  </section>

  <div class="section-title"><h2>상담 주제 비중</h2><span>전체 ${recs.length}건</span></div>
  <section class="card">${shareRows ? `<div class="share">${shareRows}</div>` : '<p class="privacy">아직 분류가 없어요.</p>'}</section>`;

  if (who === '전체') {
    return `
  ${seg}
  ${meetingCard(totalSummary)}

  <div class="section-title"><h2>상담가별 기록</h2><span>전체 ${all.length}건</span></div>
  <section class="card">
    <div class="wholist">${whoRows}</div>
    <p class="field__hint" style="margin-top:12px">막대는 기록 건수, 오른쪽 숫자는 평균 감정 온도입니다. 기록이 없는 상담가는 숨겼습니다.</p>
  </section>

  <div class="section-title"><h2>AI 마음 리포트</h2><span>${totalSummary ? esc(totalSummary.periodLabel || '최근 요약') : '종합 자동 요약'}</span></div>
  ${reportCard(all, totalSummary, true)}
  ${statsHtml}`;
  }

  return `
  ${seg}
  ${counselorCard(info)}

  <div class="section-title"><h2>AI 마음 리포트</h2><span>${filterSummary ? esc(filterSummary.periodLabel || '최근 요약') : esc(info.label) + ' 자동 요약'}</span></div>
  ${reportCard(recs, filterSummary, true)}
  ${statsHtml}`;
}

function moodChart(recs) {
  const pts = recs.slice(-14);
  const W = 320, H = 176, L = 26, R = 12, T = 16, B = 30;
  const innerW = W - L - R, innerH = H - T - B;
  const ys = (s) => T + ((5 - s) / 4) * innerH;
  const n = pts.length;
  const xs = n === 1 ? [L + innerW / 2] : pts.map((_, i) => L + (innerW * i) / (n - 1));

  let grid = '';
  for (let s = 1; s <= 5; s++) {
    const y = ys(s);
    grid += `<line class="chart__grid" x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}"/>`;
    grid += `<text class="chart__ylegend" x="${L - 7}" y="${(y + 3).toFixed(1)}" text-anchor="end">${s}</text>`;
  }

  const line = pts.map((r, i) => `${i ? 'L' : 'M'}${xs[i].toFixed(1)},${ys(r.moodScore).toFixed(1)}`).join(' ');
  const area = n > 1
    ? `${line} L${xs[n - 1].toFixed(1)},${ys(1).toFixed(1)} L${xs[0].toFixed(1)},${ys(1).toFixed(1)} Z`
    : '';
  const dots = pts.map((r, i) => (
    `<circle class="chart__dot" cx="${xs[i].toFixed(1)}" cy="${ys(r.moodScore).toFixed(1)}" r="${n > 10 ? 3.2 : 4}" fill="${MOOD_COLOR[r.moodScore - 1]}"><title>${esc(dateLabel(r.date))} · ${esc(r.moodLabel || moodName(r.moodScore))} (${r.moodScore}/5)</title></circle>`
  )).join('');

  const idx = n === 1 ? [0] : Array.from(new Set([0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i && (n > 3 || v === 0 || v === n - 1))));
  const labels = idx.map((i) => (
    `<text class="chart__label" x="${xs[i].toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${dateShort(pts[i].date)}</text>`
  )).join('');

  return `
  <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="감정 온도 추이 그래프">
    <defs>
      <linearGradient id="moodGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3182f6" stop-opacity=".18"/>
        <stop offset="100%" stop-color="#3182f6" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${grid}
    ${area ? `<path class="chart__area" d="${area}"/>` : ''}
    ${n > 1 ? `<path class="chart__line" d="${line}"/>` : ''}
    ${dots}
    ${labels}
  </svg>`;
}

function reportCard(recs, summary, hero) {
  let overall = '';
  let patterns = [];
  let action = '';
  let period = '';

  const usable = summary && (summary.overallSummary || summary.encouragement || (summary.topPatterns && summary.topPatterns.length))
    ? summary : null;

  if (usable) {
    period = usable.periodLabel || '';
    overall = usable.overallSummary;
    patterns = usable.topPatterns || [];
    action = usable.encouragement;
  } else {
    const avg = avgMood(recs);
    const tops = topPatterns(recs, 3);
    const share = categoryShare(recs);
    const p1 = tops.length ? tops[0].name : '';
    patterns = tops.map((t) => t.name);
    const lines = [];
    lines.push(`최근 ${recs.length}건의 기록을 보면 평균 감정 온도는 ${avg.toFixed(1)}/5입니다. 가장 많이 다룬 주제는 '${share.length ? share[0].name : '미분류'}'입니다.`);
    if (p1) {
      lines.push(`가장 자주 반복된 생각 습관은 '${p1}'입니다. 같은 상황에서 같은 결론으로 빠지는 경로가 있다는 뜻이니, 그 지점을 먼저 의심해 보세요.`);
    } else {
      lines.push('아직 생각 습관 태그가 적습니다. 기록마다 ‘반복되는 생각 습관’을 하나씩 붙이면 패턴이 또렷해집니다.');
    }
    if (avg <= 2) lines.push('감정 온도가 낮은 구간이 이어지고 있습니다. 지금 필요한 건 위로보다 부담을 줄이는 구체적인 조정입니다.');
    else if (avg >= 4) lines.push('감정 온도가 안정적입니다. 지금의 대처 방식을 그대로 유지해도 좋습니다.');
    overall = lines.join('\n\n');
    action = p1 && ACTION_FOR[p1] ? ACTION_FOR[p1] : DEFAULT_ACTION;
  }

  const tagHtml = patterns.length
    ? `<div class="report__tags">${patterns.map((p) => `<span class="tag tag--warn">${esc(p)}</span>`).join('')}</div>`
    : '';

  const paragraphs = String(overall || '').split(/\n{2,}/).filter(Boolean)
    .map((p) => `<p class="report__body">${esc(p)}</p>`).join('');

  return `
  <section class="card${hero ? ' report--hero' : ''}">
    <div class="report__head">
      <span class="report__kind">${usable ? 'AI 분석' : '자동 요약'}</span>
      ${period ? `<span class="report__period">${esc(period)}</span>` : '<span class="report__period">기록에서 계산</span>'}
    </div>
    ${paragraphs || '<p class="report__body">요약이 아직 없습니다.</p>'}
    ${tagHtml}
    ${action ? `<div class="report__action"><b>실행할 것</b><p>${esc(action)}</p></div>` : ''}
  </section>`;
}

/* ── 설정 ────────────────────────────────── */

function viewSettings() {
  const connected = !!state.sheetUrl;
  const urlVal = state.sheetUrl ? esc(state.sheetUrl) : '';
  return `
  <div class="block">
    <div class="block__head">
      <div class="block__title">
        <svg viewBox="0 0 24 24" fill="none"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-9Z" stroke="currentColor" stroke-width="1.7"/><path d="M4 9h16M8 13h4M8 16h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        비공개 시트 연결
      </div>
      <span class="state${connected ? ' is-on' : ''}"><i class="state__dot"></i>${connected ? '연결됨' : '연결 안 됨'}</span>
    </div>
    <p class="block__desc">내 구글 계정의 비공개 시트와 주고받습니다. 주소를 넣으면 다음부터 자동으로 불러옵니다.</p>
    <div class="block__body">
      <label class="field">
        <span class="field__label">웹 앱 주소 (/exec)</span>
        <input class="input input--mono" id="sheetUrlInput" type="url" inputmode="url" autocomplete="off"
          placeholder="https://script.google.com/macros/s/…/exec" value="${urlVal}">
      </label>
      <button class="btn btn--primary" type="button" data-action="connect">연결하고 불러오기</button>
      <div class="btn-row">
        <button class="btn btn--soft" type="button" data-action="copy-link" ${connected ? '' : 'disabled'}>이 페이지 링크 복사</button>
        <button class="btn btn--ghost" type="button" data-action="disconnect" ${connected ? '' : 'disabled'}>연결 해제</button>
      </div>
      <p class="field__hint">웹 앱 주소는 열쇠와 같습니다. 공개 저장소·SNS·채팅방에 올리지 마세요. 앱 코드에는 주소가 들어 있지 않습니다.</p>
    </div>
  </div>

  <div class="block">
    <div class="block__head">
      <div class="block__title">
        <svg viewBox="0 0 24 24" fill="none"><path d="M12 3.8v10.4M8.2 10.6 12 14.4l3.8-3.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4.6 15.4v2.2c0 1.4 1.1 2.4 2.4 2.4h10c1.3 0 2.4-1 2.4-2.4v-2.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        데이터 백업
      </div>
    </div>
    <p class="block__desc">JSON 한 파일로 내려받고, 다시 가져오면 합쳐집니다. 있는 기록을 지우지 않습니다.</p>
    <div class="block__body">
      <div class="btn-row">
        <button class="btn btn--soft" type="button" data-action="export">내보내기</button>
        <button class="btn btn--ghost" type="button" data-action="import-file">가져오기</button>
      </div>
      <button class="btn btn--ghost btn--sm" type="button" data-action="import-paste" style="width:100%">붙여넣기로 복원</button>
    </div>
  </div>

  <div class="block">
    <div class="block__head">
      <div class="block__title">
        <svg viewBox="0 0 24 24" fill="none"><path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        시트 코드 (Apps Script)
      </div>
    </div>
    <p class="block__desc">구글 시트에 붙여 넣을 코드입니다. 설치하면 위 주소로 기록을 주고받을 수 있습니다.</p>
    <div class="block__body">
      <ol class="steps">
        <li>구글 드라이브에서 <b>[비공개] 마음기록</b> 시트를 엽니다.</li>
        <li>메뉴 <b>확장 프로그램 → Apps Script</b> 를 누릅니다.</li>
        <li>왼쪽 위 <b>‘제목 없는 프로젝트’</b> 를 눌러 이름을 <b>‘마음기록’</b> 으로 <b>먼저</b> 바꿉니다.</li>
        <li>아래 코드를 통째로 붙여 넣고 저장합니다.</li>
        <li>편집기에서 <b>setup</b> 함수를 한 번 실행합니다.</li>
        <li><b>배포 → 새 배포 → 유형 ‘웹 앱’</b> · 다음 사용자로 실행 <b>나</b> · 액세스 권한 <b>모든 사용자</b></li>
        <li>나온 <b>…/exec</b> 주소를 위 칸에 붙여 넣고 <b>연결하고 불러오기</b>.</li>
      </ol>
      <details class="code">
        <summary>코드 보기 · 복사
          <svg viewBox="0 0 24 24" fill="none"><path d="m6 9.5 6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </summary>
        <pre class="code" id="codeBox">불러오는 중…</pre>
        <button class="btn btn--soft btn--sm" type="button" data-action="copy-code" style="width:100%;margin-top:8px">코드 전체 복사</button>
      </details>
    </div>
  </div>

  <div class="block">
    <div class="block__title">
      <svg viewBox="0 0 24 24" fill="none"><path d="M12 3.6 5 6.4v5.2c0 4 2.9 7.4 7 8.8 4.1-1.4 7-4.8 7-8.8V6.4L12 3.6Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
      개인정보
    </div>
    <p class="privacy" style="margin-top:10px">
      <b>기록은 이 기기 브라우저에만</b> 저장됩니다. 시트를 연결한 경우에만 내 구글 계정의 비공개 시트로 같은 내용이 백업됩니다.<br>
      이름·연락처·위치 정보는 저장하지 않습니다. 공개된 앱 코드에는 시트 주소도, 상담 내용도 들어 있지 않습니다.
    </p>
  </div>`;
}

/* ── 상세 ────────────────────────────────── */

function openDetail(id) {
  const r = byId(id);
  if (!r) return;

  const sec = (label, body, cls) => body
    ? `<div class="dsec${cls ? ' ' + cls : ''}"><div class="dsec__label"><i></i>${esc(label)}</div><div class="dsec__body">${esc(body)}</div></div>`
    : '';

  const mood = `
    <div class="dsec">
      <div class="dsec__label"><i></i>감정과 강도</div>
      <div class="dsec__body" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;color:inherit">
        <span class="badge m${r.moodScore}"><i class="badge__dot"></i>${esc(r.moodLabel || moodName(r.moodScore))}</span>
        <span style="font-size:13px;color:#6b7684">${r.moodScore}/5 · ${esc(moodName(r.moodScore))}</span>
      </div>
      <div class="moodmeter m${r.moodScore}">${[1, 2, 3, 4, 5].map((s) => `<i class="${s <= r.moodScore ? 'on' : ''}" style="color:${MOOD_COLOR[r.moodScore - 1]}"></i>`).join('')}</div>
    </div>`;

  const patternSec = (r.patterns && r.patterns.length)
    ? `<div class="dsec"><div class="dsec__label"><i></i>반복되는 생각 습관</div><div class="dsec__tags">${r.patterns.map((p) => `<span class="tag tag--warn">${esc(p)}</span>`).join('')}</div></div>`
    : '';

  const ai = r.aiInsight
    ? `<div class="dsec dsec--ai"><div class="dsec__label"><i></i>AI 분석 · 생각의 허점과 해결책</div><div class="dsec__body">${esc(r.aiInsight)}</div></div>`
    : `<div class="dsec dsec--muted"><div class="dsec__label"><i></i>AI 분석</div><div class="dsec__body">아직 분석이 없어요. 희희파워에게 이 기록을 이야기하면 생각의 허점과 해결책이 채워집니다.</div></div>`;

  const html = `
  <div class="overlay">
    <div class="sheet">
      <div class="sheet__grip"><i></i></div>
      <div class="sheet__head">
        <h2>기록</h2>
        <button class="close-btn" type="button" data-action="close-sheet" aria-label="닫기"><svg viewBox="0 0 24 24" fill="none"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      </div>
      <div class="sheet__body">
        <div class="detail__meta">
          <span class="entry__date">${dateLabel(r.date)}</span>
          <span class="entry__cat">${esc(r.category)}</span>
          ${whoBadge(r.source)}
        </div>
        <h1 class="detail__title">${esc(r.title)}</h1>
        <div class="detail__sections">
          ${sec('상황 · 촉발 요인', r.situation)}
          ${sec('그때 스친 생각', r.autoThought)}
          ${mood}
          ${sec('내 대처와 결과', r.coping)}
          ${patternSec}
          ${ai}
          ${sec('그때 한 말 · 메모', r.userWords)}
          ${(!r.situation && !r.autoThought && !r.coping && !r.userWords) ? sec('한 줄 요약', r.summary) : ''}
        </div>
      </div>
      <div class="sheet__foot">
        <div class="btn-row">
          <button class="btn btn--soft" type="button" data-action="edit" data-id="${esc(r.id)}">수정</button>
          <button class="btn btn--danger" type="button" data-action="delete" data-id="${esc(r.id)}">삭제</button>
        </div>
      </div>
    </div>
  </div>`;
  openSheet(html);
}

/* ── 기록 폼 ─────────────────────────────── */

function openForm(id, opts) {
  const editing = id ? byId(id) : null;
  const prefill = (opts && opts.prefill) || null;
  state.editingId = editing ? editing.id : null;
  state.formSource = editing ? editing.source : ((prefill && prefill.source) || 'app');
  const base = {
    date: store.today(), category: '나·감정', moodScore: 3, moodLabel: '',
    title: '', situation: '', autoThought: '', coping: '', userWords: '', patterns: [],
  };
  const r = editing || Object.assign(base, prefill || {});
  r.patterns = r.patterns || [];
  const allPatterns = Array.from(new Set(
    store.DEFAULT_PATTERNS.concat(...activeRecords().map((x) => x.patterns || []), r.patterns)
  ));
  const chosen = new Set(r.patterns || []);

  const html = `
  <div class="overlay">
    <div class="sheet">
      <div class="sheet__grip"><i></i></div>
      <div class="sheet__head">
        <h2 style="display:flex;align-items:center;gap:8px">${editing ? '기록 수정' : (prefill ? '제미나이 기록 검토' : '직접 기록')}${whoBadge(r.source)}</h2>
        <button class="close-btn" type="button" data-action="close-sheet" aria-label="닫기"><svg viewBox="0 0 24 24" fill="none"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      </div>
      <div class="sheet__body">
        ${prefill ? '<div class="notice">제미나이 답에서 자동으로 채웠습니다. 내용을 확인하고 저장하세요.</div>' : ''}
        <label class="field">
          <span class="field__label">날짜</span>
          <input class="input" type="date" id="f-date" value="${esc(r.date)}">
        </label>

        <div class="field">
          <span class="field__label">카테고리</span>
          <div class="form-cat">
            ${store.CATEGORIES.map((c) => `<button class="chip${c === r.category ? ' is-on' : ''}" type="button" data-action="form-cat" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
          </div>
        </div>

        <div class="field">
          <span class="field__label">감정 온도</span>
          <div class="moodpick">
            ${store.MOODS.map((m) => `<button type="button" data-action="form-mood" data-score="${m.score}" class="${m.score === r.moodScore ? 'is-on' : ''}"><b>${m.score}</b><span>${m.label}</span></button>`).join('')}
          </div>
        </div>

        <label class="field">
          <span class="field__label">감정 키워드</span>
          <input class="input" id="f-moodlabel" value="${esc(r.moodLabel)}" placeholder="예: 불안, 서운함, 지침" maxlength="24">
          <div class="patternpick" style="margin-top:8px">
            ${EMOTION_SUGGEST.map((e) => `<button class="chip" type="button" data-action="form-emotion" data-emotion="${esc(e)}">${esc(e)}</button>`).join('')}
          </div>
        </label>

        <label class="field">
          <span class="field__label">한 줄 제목</span>
          <input class="input" id="f-title" value="${esc(r.title)}" placeholder="예: 수업 준비를 혼자 떠안은 날" maxlength="80">
        </label>

        <label class="field">
          <span class="field__label">상황 · 촉발 요인</span>
          <textarea class="textarea" id="f-situation" placeholder="무슨 일이 있었나요? 그때의 장면을 사실만 적어 보세요.">${esc(r.situation)}</textarea>
        </label>

        <label class="field">
          <span class="field__label">그때 스친 생각 (자동적 사고)</span>
          <textarea class="textarea" id="f-autothought" placeholder="머릿속에 바로 떠오른 문장 그대로.">${esc(r.autoThought)}</textarea>
        </label>

        <label class="field">
          <span class="field__label">내 대처와 결과</span>
          <textarea class="textarea" id="f-coping" placeholder="어떻게 했고, 실제로 어떻게 됐나요?">${esc(r.coping)}</textarea>
        </label>

        <div class="field">
          <span class="field__label">반복되는 생각 습관</span>
          <div class="patternpick" id="patternPick">
            ${allPatterns.map((p) => `<button class="chip${chosen.has(p) ? ' is-on' : ''}" type="button" data-action="form-pattern" data-pat="${esc(p)}">${esc(p)}</button>`).join('')}
          </div>
          <input class="input" id="f-pattern-custom" placeholder="직접 입력 후 Enter (예: 비교하기)" maxlength="20" style="margin-top:8px">
        </div>

        <label class="field">
          <span class="field__label">AI 분석 · 생각의 허점과 해결책</span>
          <textarea class="textarea" id="f-aiinsight" placeholder="비워 두면 희희파워가 나중에 채웁니다.">${esc(r.aiInsight)}</textarea>
        </label>

        <label class="field">
          <span class="field__label">그때 한 말 · 메모</span>
          <textarea class="textarea" id="f-userwords" placeholder="희희파워에게 했던 이야기나 남기고 싶은 말.">${esc(r.userWords)}</textarea>
        </label>
      </div>
      <div class="sheet__foot">
        <button class="btn btn--primary" type="button" data-action="save-record">${editing ? '수정 저장' : '기록 저장'}</button>
      </div>
    </div>
  </div>`;
  openSheet(html);
  state.formPatterns = Array.from(chosen);
  setTimeout(() => { const t = $('#f-title'); if (t && !editing) t.focus({ preventScroll: true }); }, 280);
}

function formPatterns() {
  return state.formPatterns || [];
}

/* ── 제미나이 가져오기 ───────────────────── */

function openGemini() {
  openSheet(`
  <div class="overlay">
    <div class="sheet">
      <div class="sheet__grip"><i></i></div>
      <div class="sheet__head">
        <h2>제미나이 상담 가져오기</h2>
        <button class="close-btn" type="button" data-action="close-sheet" aria-label="닫기"><svg viewBox="0 0 24 24" fill="none"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      </div>
      <div class="sheet__body">
        <div class="notice">① 프롬프트를 복사해 제미나이에게 오늘 나눈 상담 내용과 함께 보내고,<br>② 받은 답을 그대로 붙여넣으면 항목이 자동으로 채워집니다.</div>
        <button class="btn btn--soft" type="button" data-action="gemini-copy" style="margin-top:10px">프롬프트 복사</button>
        <details class="code">
          <summary>프롬프트 보기
            <svg viewBox="0 0 24 24" fill="none"><path d="m6 9.5 6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </summary>
          <pre class="code" id="promptBox">${esc(GEMINI_PROMPT)}</pre>
        </details>
        <label class="field" style="margin-top:14px">
          <span class="field__label">제미나이 답 붙여넣기</span>
          <textarea class="textarea" id="geminiBox" style="min-height:170px" placeholder="제미나이가 정리해 준 답이나 상담 대화 전문을 그대로 붙여넣으세요"></textarea>
          <span class="field__hint" style="margin-top:8px">제미나이가 답해 준 글이나 대화 전문을 그대로 붙여넣으셔도 되고, 희희파워 채팅에 그대로 넘겨주시면 희희파워가 시트에 정리해 드립니다.</span>
        </label>
      </div>
      <div class="sheet__foot">
        <button class="btn btn--primary" type="button" data-action="gemini-fill">자동 채우기</button>
      </div>
    </div>
  </div>`);
}

function fillFromGemini() {
  const box = $('#geminiBox');
  const text = box ? box.value.trim() : '';
  if (!text) { toast('붙여넣은 답이 없어요'); return; }
  let parsed;
  try { parsed = parseGemini(text); }
  catch (e) { toast(e.message || '읽지 못했어요', 3200); return; }
  openForm(null, { prefill: parsed });
  toast('항목을 채웠어요 · 확인하고 저장하세요', 2600);
}

/* ── 시트 ────────────────────────────────── */

async function syncNow(opts) {
  const silent = opts && opts.silent;
  if (!state.sheetUrl || state.pulling) return;
  state.pulling = true;
  state.sync.loading = true;
  state.sync.error = '';
  updateSyncbar();
  try {
    const res = await sheet.pullSheet(state.sheetUrl);
    const merged = store.mergeRecords(state.records, res.records);
    const sums = store.mergeSummaries(state.summaries, res.summaries);

    const sheetMap = new Map(res.records.map((r) => [r.id, r]));
    const toPush = merged.filter((r) => {
      const s = sheetMap.get(r.id);
      return !s || String(r.updatedAt || '') > String(s.updatedAt || '');
    });

    state.records = merged;
    store.saveAll(merged);
    state.summaries = sums;
    store.saveSummaries(sums);

    if (toPush.length) {
      try { await sheet.pushRows(state.sheetUrl, toPush, 'merge'); }
      catch (e) { /* 올리기는 다음 기회에 */ }
    }

    sheet.markSynced();
    state.sync.at = sheet.getLastSync();
    state.lastPullAt = Date.now();
    if (!silent) toast('시트에서 ' + res.records.length + '건을 확인했어요');
    render();
  } catch (e) {
    state.sync.error = e.message || '불러오지 못했어요';
    if (!silent) toast(state.sync.error);
    updateSyncbar();
  } finally {
    state.pulling = false;
    state.sync.loading = false;
    updateSyncbar();
  }
}

async function connectSheet() {
  const input = $('#sheetUrlInput');
  const raw = input ? input.value.trim() : '';
  const url = sheet.normalizeSheetUrl(raw);
  if (!url) { toast('https://…/exec 주소를 확인해 주세요'); return; }
  sheet.setSheetUrl(url);
  state.sheetUrl = url;
  state.sync.error = '';
  state.sync.loading = true;
  updateSyncbar();
  await syncNow({ silent: true });
  if (state.sync.error) toast('저장했지만 불러오지 못했어요 · ' + state.sync.error, 3200);
  else toast('연결했어요 · 기록을 불러왔습니다');
  render();
}

/* ── 오버레이 ─────────────────────────────── */

function openSheet(html) {
  OVERLAY.innerHTML = html;
  const ov = OVERLAY.querySelector('.overlay');
  if (ov) {
    ov.addEventListener('click', (e) => {
      if (!e.target.closest('.sheet')) closeSheet();
    });
  }
  document.body.style.overflow = 'hidden';
}

function closeSheet() {
  OVERLAY.innerHTML = '';
  document.body.style.overflow = '';
  state.editingId = null;
  state.formPatterns = null;
}

function confirmDialog(title, text, okLabel, onOk) {
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  wrap.id = 'confirmOverlay';
  wrap.style.zIndex = '80';
  wrap.style.alignItems = 'center';
  wrap.innerHTML = `
    <div class="sheet" style="max-width:420px;border-radius:20px;background:#fff">
      <div style="padding:22px 20px 8px">
        <h2 style="font-size:17px;font-weight:800">${esc(title)}</h2>
        <p style="margin-top:8px;font-size:13.5px;color:#6b7684;line-height:1.6">${esc(text)}</p>
      </div>
      <div style="padding:12px 20px 20px">
        <div class="btn-row">
          <button class="btn btn--ghost" type="button">취소</button>
          <button class="btn btn--danger" type="button">${esc(okLabel)}</button>
        </div>
      </div>
    </div>`;
  wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
  const [cancelBtn, okBtn] = wrap.querySelectorAll('button');
  cancelBtn.addEventListener('click', () => wrap.remove());
  okBtn.addEventListener('click', () => { wrap.remove(); onOk(); });
  OVERLAY.appendChild(wrap);
}

/* ── 동작 ────────────────────────────────── */

function saveRecord() {
  const val = (sel) => { const el = $(sel); return el ? el.value : ''; };
  const date = val('#f-date') || store.today();
  const title = val('#f-title').trim();
  const situation = val('#f-situation').trim();
  const autoThought = val('#f-autothought').trim();
  const coping = val('#f-coping').trim();
  const userWords = val('#f-userwords').trim();
  const moodLabel = val('#f-moodlabel').trim();
  const aiText = val('#f-aiinsight').trim();
  const catEl = $('.form-cat .chip.is-on');
  const moodEl = $('.moodpick button.is-on');

  if (!title && !situation && !autoThought && !coping && !userWords) {
    toast('제목이나 상황을 한 줄이라도 적어 주세요');
    return;
  }

  const existing = state.editingId ? byId(state.editingId) : null;
  const rec = {
    id: existing ? existing.id : store.uid(),
    createdAt: existing ? existing.createdAt : store.nowIso(),
    updatedAt: store.nowIso(),
    date,
    category: catEl ? catEl.dataset.cat : '기타',
    moodScore: moodEl ? Number(moodEl.dataset.score) : 3,
    moodLabel,
    title: title || (situation ? situation.slice(0, 40) : autoThought.slice(0, 40)),
    situation, autoThought, coping,
    summary: autoThought.slice(0, 120) || situation.slice(0, 120) || userWords.slice(0, 120),
    userWords,
    aiInsight: aiText || (existing ? existing.aiInsight : ''),
    patterns: formPatterns(),
    source: existing ? existing.source : (state.formSource || 'app'),
    deleted: false,
  };

  state.records = store.upsert(state.records, rec);
  const saved = byId(rec.id);
  closeSheet();
  toast(existing ? '수정했어요' : '기록했어요');
  render();

  if (state.sheetUrl && saved) {
    state.sync.save = 'sending';
    updateSyncbar();
    sheet.pushRows(state.sheetUrl, [saved], 'upsert')
      .then(async () => {
        const ok = await verifyRowSaved(saved);
        if (ok) {
          state.lastUnconfirmed = null;
          sheet.markSynced();
          state.sync.at = sheet.getLastSync();
          state.sync.save = 'confirmed';
          toast('비공개 시트에 저장을 확인했어요');
        } else {
          state.lastUnconfirmed = saved;
          state.sync.save = 'local';
          toast('기기에만 저장됐어요 · 시트 저장을 확인하지 못했어요', 3200);
        }
        updateSyncbar();
      })
      .catch(() => {
        state.lastUnconfirmed = saved;
        state.sync.save = 'local';
        toast('기기에만 저장됐어요 · 시트로 보내지 못했어요', 3200);
        updateSyncbar();
      });
  }
}

function deleteRecord(id) {
  state.records = store.softRemove(state.records, id);
  closeSheet();
  toast('삭제했어요');
  render();
  if (state.sheetUrl) {
    sheet.pushDelete(state.sheetUrl, id).catch(() => {});
  }
}

function exportJson() {
  const payload = store.exportPayload(state.records, state.summaries);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = `마음기록-백업-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1200);
  toast('백업 파일을 내려받았어요');
}

function applyImport(raw) {
  let parsed;
  try { parsed = store.parseBackup(raw); }
  catch (e) { toast(e.message || '가져오지 못했어요'); return false; }
  state.records = store.mergeRecords(state.records, parsed.records);
  state.summaries = store.mergeSummaries(state.summaries, parsed.summaries);
  store.saveAll(state.records);
  store.saveSummaries(state.summaries);
  render();
  toast(parsed.records.length + '건을 합쳤어요');
  if (state.sheetUrl) {
    sheet.pushRows(state.sheetUrl, state.records, 'merge')
      .then(() => { sheet.markSynced(); state.sync.at = sheet.getLastSync(); updateSyncbar(); })
      .catch(() => {});
  }
  return true;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e2) { return false; }
  }
}

/* ── 이벤트 ──────────────────────────────── */

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  if (action === 'tab') {
    state.tab = el.dataset.tab || 'home';
    closeSheet();
    window.scrollTo({ top: 0 });
    render();
    return;
  }
  if (action === 'add') { openForm(null); return; }
  if (action === 'open') { openDetail(el.dataset.id); return; }
  if (action === 'close-sheet') { closeSheet(); return; }
  if (action === 'edit') { const id = el.dataset.id; closeSheet(); openForm(id); return; }

  if (action === 'delete') {
    const id = el.dataset.id;
    confirmDialog('이 기록을 지울까요?', '앱과 시트에서 모두 ‘지움’으로 표시됩니다. 되살릴 수 없습니다.', '지우기', () => deleteRecord(id));
    return;
  }

  if (action === 'cat-filter') {
    state.category = el.dataset.cat;
    render();
    return;
  }
  if (action === 'who-filter' || action === 'chart-who' || action === 'counselor') {
    state.counselor = el.dataset.who || '전체';
    render();
    return;
  }
  if (action === 'gemini-open') { openGemini(); return; }
  if (action === 'gemini-copy') {
    copyText(GEMINI_PROMPT).then((ok) => toast(ok ? '프롬프트를 복사했어요' : '복사하지 못했어요'));
    return;
  }
  if (action === 'gemini-fill') { fillFromGemini(); return; }
  if (action === 'clear-query') {
    state.query = '';
    render();
    const q = $('#qInput');
    if (q) q.focus();
    return;
  }

  if (action === 'form-cat') {
    $$('.form-cat .chip').forEach((b) => b.classList.toggle('is-on', b === el));
    return;
  }
  if (action === 'form-mood') {
    $$('.moodpick button').forEach((b) => b.classList.toggle('is-on', b === el));
    return;
  }
  if (action === 'form-emotion') {
    const input = $('#f-moodlabel');
    if (input) { input.value = el.dataset.emotion; }
    return;
  }
  if (action === 'form-pattern') {
    const p = el.dataset.pat;
    const list = formPatterns().slice();
    const i = list.indexOf(p);
    if (i >= 0) list.splice(i, 1); else list.push(p);
    state.formPatterns = list;
    el.classList.toggle('is-on', i < 0);
    return;
  }
  if (action === 'save-record') { saveRecord(); return; }

  if (action === 'connect') { connectSheet(); return; }
  if (action === 'disconnect') {
    confirmDialog('시트 연결을 해제할까요?', '이 기기에 저장된 기록은 그대로 남습니다. 시트의 기록도 지워지지 않습니다.', '해제', () => {
      sheet.clearSheetUrl();
      state.sheetUrl = null;
      state.sync = { loading: false, error: '', at: '', save: '' };
      state.lastUnconfirmed = null;
      render();
      toast('연결을 해제했어요');
    });
    return;
  }
  if (action === 'copy-link') {
    if (!state.sheetUrl) { toast('먼저 시트를 연결해 주세요'); return; }
    copyText(sheet.buildSheetLink(state.sheetUrl)).then((ok) => {
      toast(ok ? '링크를 복사했어요 · 다른 기기에서 열면 자동 연결됩니다' : '복사하지 못했어요', 3000);
    });
    return;
  }
  if (action === 'export') { exportJson(); return; }
  if (action === 'import-file') { FILE_INPUT.click(); return; }
  if (action === 'import-paste') {
    openSheet(`
      <div class="overlay">
        <div class="sheet">
          <div class="sheet__grip"><i></i></div>
          <div class="sheet__head">
            <h2>붙여넣기로 복원</h2>
            <button class="close-btn" type="button" data-action="close-sheet" aria-label="닫기"><svg viewBox="0 0 24 24" fill="none"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
          </div>
          <div class="sheet__body">
            <p class="block__desc">백업 JSON 전체를 붙여 넣으세요. 있는 기록에 더해집니다.</p>
            <textarea class="textarea" id="pasteBox" style="min-height:180px;margin-top:10px" placeholder='{"app":"mind-log","records":[…]}'></textarea>
          </div>
          <div class="sheet__foot">
            <button class="btn btn--primary" type="button" data-action="do-import-paste">복원하기</button>
          </div>
        </div>
      </div>`);
    return;
  }
  if (action === 'do-import-paste') {
    const box = $('#pasteBox');
    const text = box ? box.value.trim() : '';
    if (!text) { toast('붙여 넣은 내용이 없어요'); return; }
    if (applyImport(text)) closeSheet();
    return;
  }
  if (action === 'copy-code') {
    const code = $('#codeBox');
    if (!code || code.dataset.loaded !== '1') { toast('코드를 아직 불러오지 못했어요'); return; }
    copyText(code.textContent).then((ok) => toast(ok ? '코드를 복사했어요' : '복사하지 못했어요'));
    return;
  }
});

/* 검색 입력 */
document.addEventListener('input', (e) => {
  if (e.target && e.target.id === 'qInput') {
    state.query = e.target.value;
    const wrap = $('#searchWrap');
    if (wrap) wrap.classList.toggle('has-value', !!state.query);
    // 목록만 다시 그린다(입력 포커스 유지)
    const box = VIEW.querySelector('.timeline') || VIEW.querySelector('.empty');
    const list = filteredRecords();
    const html = list.length
      ? `<div class="timeline">${list.slice(0, 100).map(entryCard).join('')}</div>`
      : (activeRecords().length
        ? `<div class="card empty"><h3>찾는 기록이 없어요</h3><p>검색어나 카테고리를 바꿔 보세요.</p></div>`
        : '');
    if (box) box.outerHTML = html;
    else VIEW.insertAdjacentHTML('beforeend', html);
  }
});

/* 직접 입력 패턴 추가 (Enter) */
document.addEventListener('keydown', (e) => {
  if (e.target && e.target.id === 'f-pattern-custom' && e.key === 'Enter') {
    e.preventDefault();
    const v = e.target.value.trim().slice(0, 20);
    if (!v) return;
    const list = formPatterns().slice();
    if (list.indexOf(v) < 0) list.push(v);
    state.formPatterns = list;
    const box = $('#patternPick');
    if (box && !Array.from(box.children).some((b) => b.dataset.pat === v)) {
      const b = document.createElement('button');
      b.className = 'chip is-on';
      b.type = 'button';
      b.dataset.action = 'form-pattern';
      b.dataset.pat = v;
      b.textContent = v;
      box.appendChild(b);
    } else if (box) {
      Array.from(box.children).forEach((b) => { if (b.dataset.pat === v) b.classList.add('is-on'); });
    }
    e.target.value = '';
  }
});

/* 파일 가져오기 */
FILE_INPUT.addEventListener('change', () => {
  const f = FILE_INPUT.files && FILE_INPUT.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    try { applyImport(String(reader.result || '')); } catch (e) { toast('파일을 읽지 못했어요'); }
    FILE_INPUT.value = '';
  };
  reader.onerror = () => { toast('파일을 읽지 못했어요'); FILE_INPUT.value = ''; };
  reader.readAsText(f, 'utf-8');
});

/* 분석 탭 코드 보기 */
let codePromise = null;
function ensureCode() {
  if (codePromise) return codePromise;
  codePromise = fetch('./apps-script/Code.gs', { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('코드를 불러오지 못했어요'))))
    .then((text) => {
      const box = $('#codeBox');
      if (box) { box.textContent = text; box.dataset.loaded = '1'; }
      return text;
    })
    .catch(() => {
      const box = $('#codeBox');
      if (box) box.textContent = '코드를 불러오지 못했어요. 저장소의 apps-script/Code.gs 파일을 열어 복사해 주세요.';
      return '';
    });
  return codePromise;
}

const observer = new MutationObserver(() => {
  if (state.tab === 'settings' && $('#codeBox') && $('#codeBox').dataset.loaded !== '1') ensureCode();
});
observer.observe(VIEW, { childList: true, subtree: true });

/* ── 시작 ────────────────────────────────── */

function init() {
  state.sheetUrl = sheet.captureFromLocation() || sheet.getSheetUrl();
  state.sync.at = sheet.getLastSync();
  state.records = store.load();
  state.summaries = store.loadSummaries();
  render();
  if (state.sheetUrl) syncNow({ silent: true });

  // 자동 불러오기: 화면으로 돌아올 때, 그리고 90초마다
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.sheetUrl && Date.now() - state.lastPullAt > 20000) {
      syncNow({ silent: true });
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && state.sheetUrl) syncNow({ silent: true });
  }, 90000);

  SYNCBAR.addEventListener('click', () => { if (state.sheetUrl) syncNow({ silent: false }); });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // 다른 탭에 링크(#s=)를 붙여 넣은 경우에도 바로 연결된다.
  window.addEventListener('hashchange', () => {
    const url = sheet.captureFromLocation();
    if (!url) return;
    state.sheetUrl = url;
    state.sync.error = '';
    syncNow({ silent: true });
  });
}

init();
