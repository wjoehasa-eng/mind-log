/* 저장소 — 이 기기 브라우저(localStorage)에만 저장한다.
   - 기록 한 건은 id 로 구분하고, 고치면 updatedAt 이 바뀐다.
   - 지운 기록은 deleted=true 로 남겨 둔다(시트에서 다시 내려와 되살아나지 않게).
   - 받아온 기록은 id 기준으로 합치고, 빈 값으로 기존 내용을 덮지 않는다.
   - 기록 형식(CBT 기반):
       situation 상황·촉발 요인 / autoThought 그때 스친 생각 / moodScore·moodLabel 감정과 강도
       coping 내 대처와 결과 / patterns 반복되는 생각 습관 / aiInsight 직설적 분석과 해결책 */

const KEY = 'mind_log_v1';
const SUM_KEY = 'mind_log_summaries_v1';

export const CATEGORIES = ['교직·일', '가정·육아', '관계', '나·감정', '미래·재테크', '기타'];

/* 상담자 구분 — source 값은 시트에도 그대로 저장된다.
   heehi: 희희파워(CBT) / mobong: 모봉(해결중심) / kkum: 꿈동감동(수용전념)
   gemini: 제미나이 상담 붙여넣기 / app: 앱에서 직접 기록
   예전 값인 pickle(피클)은 heehi 로 읽는다. */
export const COUNSELORS = [
  { key: 'heehi', label: '희희파워', style: 'CBT', color: '#3182F6',
    desc: '생각의 허점을 짚고, 바로 해 볼 수 있는 행동 과제로 바꿉니다.' },
  { key: 'mobong', label: '모봉', style: '해결중심', color: '#0CA678',
    desc: '문제보다 이미 통하는 해결책과 다음 한 걸음에 집중합니다.' },
  { key: 'kkum', label: '꿈동감동', style: '수용전념', color: '#F59F00',
    desc: '불편한 감정을 밀어내지 않고, 가치에 맞는 행동을 골라 봅니다.' },
  { key: 'gemini', label: '제미나이', style: '자유 상담', color: '#7950F2',
    desc: '정해진 틀 없이 제미나이의 시선과 방식으로 정리한 이야기입니다.' },
  { key: 'app', label: '직접기록', style: '내 기록', color: '#8B95A1',
    desc: '내가 직접 남긴 기록입니다.' },
];

export function counselorKey(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (/^(gemini|제미나이|geminai|bard|제미나이상담)$/.test(s)) return 'gemini';
  if (/^(kkum|꿈동감동|꿈동|kkumdonggamdong)$/.test(s)) return 'kkum';
  if (/^(mobong|모봉|모봉이|mb)$/.test(s)) return 'mobong';
  if (/^(heehi|희희파워|희희|pickle|피클|pkl)$/.test(s)) return 'heehi';
  return 'app';
}

export function counselorInfo(v) {
  const k = counselorKey(v);
  return COUNSELORS.find((c) => c.key === k) || COUNSELORS[COUNSELORS.length - 1];
}

export function counselorLabel(v) {
  const k = counselorKey(v);
  const hit = COUNSELORS.find((c) => c.key === k);
  return hit ? hit.label : '직접기록';
}

export const MOODS = [
  { score: 1, label: '매우 무거움' },
  { score: 2, label: '무거움' },
  { score: 3, label: '보통' },
  { score: 4, label: '괜찮음' },
  { score: 5, label: '편안함' },
];

/* 반복되는 생각 습관(인지 왜곡) 기본 태그 */
export const DEFAULT_PATTERNS = [
  '과도한 책임감', '흑백논리', '최악 상상', '타인 기준', '자기비난',
  '확증편향', '당연시하기', '감정을 사실로', '일반화',
];

export function uid(prefix = 'r') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function nowIso() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function str(v, max) {
  return String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max);
}

export function parsePatterns(v) {
  let arr;
  if (Array.isArray(v)) arr = v;
  else {
    const s = String(v == null ? '' : v).trim();
    if (!s) return [];
    if (/^\s*\[/.test(s)) {
      try {
        const p = JSON.parse(s);
        arr = Array.isArray(p) ? p : s.split(',');
      } catch (e) { arr = s.split(','); }
    } else {
      arr = s.split(/[,\n]/);
    }
  }
  const out = [];
  for (const t of arr) {
    const v = String(t == null ? '' : t).replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (v && out.indexOf(v) < 0) out.push(v);
    if (out.length >= 8) break;
  }
  return out;
}

export function normalize(r) {
  if (!r || typeof r !== 'object') return null;
  const id = str(r.id, 60) || uid();
  const title = str(r.title, 80);
  const situation = str(r.situation, 1200);
  const autoThought = str(r.autoThought, 1200);
  const coping = str(r.coping, 1200);
  const summary = str(r.summary, 240);
  const userWords = str(r.userWords, 4000);
  const aiInsight = str(r.aiInsight, 3000);
  if (!title && !situation && !autoThought && !coping && !summary && !userWords && !aiInsight) return null;

  const createdAt = str(r.createdAt, 25) || nowIso();
  let date = str(r.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = createdAt.slice(0, 10);

  return {
    id,
    createdAt,
    updatedAt: str(r.updatedAt, 25) || createdAt,
    date,
    category: CATEGORIES.indexOf(r.category) >= 0 ? r.category : '기타',
    moodScore: Math.max(1, Math.min(5, Math.round(Number(r.moodScore) || 3))),
    moodLabel: str(r.moodLabel, 24),
    title: title || (situation ? situation.slice(0, 40) : (autoThought ? autoThought.slice(0, 40) : '기록')),
    situation,
    autoThought,
    coping,
    summary: summary || autoThought.slice(0, 120) || situation.slice(0, 120),
    userWords,
    aiInsight,
    patterns: parsePatterns(r.patterns),
    source: counselorKey(r.source || 'app'),
    deleted: r.deleted === true || String(r.deleted).toLowerCase() === 'true',
  };
}

function readList(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) { return []; }
}

export function load() {
  const out = [];
  for (const r of readList(KEY)) {
    const clean = normalize(r);
    if (clean) out.push(clean);
  }
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt < b.createdAt ? 1 : -1)));
  return out;
}

export function saveAll(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify((list || []).filter(Boolean)));
    return true;
  } catch (e) { return false; }
}

export function upsert(list, record) {
  const clean = normalize(record);
  if (!clean) return list;
  clean.updatedAt = nowIso();
  const out = list.slice();
  const i = out.findIndex((r) => r.id === clean.id);
  if (i >= 0) out[i] = clean; else out.push(clean);
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt < b.createdAt ? 1 : -1)));
  saveAll(out);
  return out;
}

export function softRemove(list, id) {
  const out = list.map((r) => (r.id === id ? Object.assign({}, r, { deleted: true, updatedAt: nowIso() }) : r));
  saveAll(out);
  return out;
}

/** 들어온 값을 비어 있지 않을 때만 채운다(빈 값 덮어쓰기 방지). */
function fillEmpty(base, extra) {
  const out = Object.assign({}, base);
  for (const k of ['title', 'situation', 'autoThought', 'coping', 'summary', 'userWords', 'aiInsight', 'moodLabel']) {
    if (!out[k] && extra[k]) out[k] = extra[k];
  }
  if (!out.patterns || !out.patterns.length) out.patterns = extra.patterns || [];
  return out;
}

function newer(a, b) {
  return String(a.updatedAt || '') >= String(b.updatedAt || '') ? a : b;
}

/** 두 목록을 id 로 합친다. 지움 표시는 어느 쪽에 있든 유지된다. */
export function mergeRecords(current, incoming) {
  const map = new Map();
  for (const r of current || []) {
    const c = normalize(r);
    if (c) map.set(c.id, c);
  }
  for (const r of incoming || []) {
    const c = normalize(r);
    if (!c) continue;
    const old = map.get(c.id);
    if (!old) { map.set(c.id, c); continue; }
    const pick = newer(old, c);
    const other = pick === old ? c : old;
    const merged = fillEmpty(pick, other);
    merged.createdAt = [old.createdAt, c.createdAt].filter(Boolean).sort()[0] || merged.createdAt;
    merged.deleted = !!old.deleted || !!c.deleted;
    merged.updatedAt = newer(old, c).updatedAt;
    map.set(c.id, merged);
  }
  const out = Array.from(map.values());
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt < b.createdAt ? 1 : -1)));
  return out;
}

/* ── 분석 요약 ─────────────────────────────── */

/** 요약이 어느 상담가(또는 종합)의 것인지. 예전 요약은 종합으로 본다. */
export function summaryCounselor(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || /^(종합|전체|all|total)$/i.test(s)) return '전체';
  return counselorKey(s);
}

/** 합동 회의 메모 — 세 상담가 소견과 공동 실행 전략. */
export function normalizeMeeting(v) {
  let m = v;
  if (typeof m === 'string') {
    const t = m.trim();
    if (!t) return null;
    try { m = JSON.parse(t); } catch (e) { return null; }
  }
  if (!m || typeof m !== 'object') return null;
  const headline = str(m.headline || m.summary || m.conclusion, 600);
  const members = [];
  for (const item of (Array.isArray(m.members) ? m.members : [])) {
    if (!item || typeof item !== 'object') continue;
    const point = str(item.point || item.note || item.text || item.summary, 600);
    if (!point) continue;
    members.push({ key: counselorKey(item.key || item.counselor || item.label), point });
  }
  const strategy = [];
  const raw = m.strategy || m.strategies || m.actions || [];
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/\r?\n+/);
  for (const x of list) {
    const t = str(x, 240);
    if (t) strategy.push(t);
    if (strategy.length >= 6) break;
  }
  if (!headline && !members.length && !strategy.length) return null;
  return { headline, members, strategy };
}

export function normalizeSummary(s) {
  if (!s || typeof s !== 'object') return null;
  const id = str(s.id, 60) || uid('s');
  const overallSummary = str(s.overallSummary, 4000);
  const topPatterns = parsePatterns(s.topPatterns);
  const encouragement = str(s.encouragement, 1200);
  const periodLabel = str(s.periodLabel, 40);
  const counselor = summaryCounselor(s.counselor || s.who);
  const meeting = normalizeMeeting(s.meeting != null ? s.meeting : s.meetingJson);
  if (!overallSummary && !encouragement && !topPatterns.length && !meeting) return null;
  return {
    id,
    updatedAt: str(s.updatedAt, 25) || nowIso(),
    periodLabel,
    overallSummary,
    topPatterns,
    encouragement,
    counselor,
    meeting,
  };
}

export function loadSummaries() {
  const out = [];
  for (const s of readList(SUM_KEY)) {
    const c = normalizeSummary(s);
    if (c) out.push(c);
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out;
}

export function saveSummaries(list) {
  try { localStorage.setItem(SUM_KEY, JSON.stringify((list || []).filter(Boolean))); return true; }
  catch (e) { return false; }
}

export function upsertSummary(list, summary) {
  const c = normalizeSummary(summary);
  if (!c) return list;
  const out = list.slice();
  const i = out.findIndex((s) => s.id === c.id);
  if (i >= 0) out[i] = c; else out.push(c);
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  saveSummaries(out);
  return out;
}

export function mergeSummaries(current, incoming) {
  const map = new Map();
  for (const s of current || []) { const c = normalizeSummary(s); if (c) map.set(c.id, c); }
  for (const s of incoming || []) {
    const c = normalizeSummary(s);
    if (!c) continue;
    const old = map.get(c.id);
    if (!old) { map.set(c.id, c); continue; }
    const pick = newer(old, c);
    const other = pick === old ? c : old;
    map.set(c.id, {
      ...pick,
      periodLabel: pick.periodLabel || other.periodLabel,
      overallSummary: pick.overallSummary || other.overallSummary,
      encouragement: pick.encouragement || other.encouragement,
      topPatterns: (pick.topPatterns && pick.topPatterns.length) ? pick.topPatterns : (other.topPatterns || []),
      counselor: pick.counselor || other.counselor,
      meeting: pick.meeting || other.meeting,
    });
  }
  const out = Array.from(map.values());
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out;
}

/* ── 백업 ─────────────────────────────────── */

export function exportPayload(records, summaries) {
  return {
    app: 'mind-log',
    version: 1,
    exportedAt: nowIso(),
    count: (records || []).length,
    records: (records || []).filter((r) => !r.deleted),
    summaries: summaries || [],
  };
}

/** 백업 JSON(문자열/객체)을 읽어 { records, summaries } 로 돌려준다. 실패는 throw. */
export function parseBackup(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch (e) { throw new Error('JSON 형식이 아니에요'); }
  }
  if (!data || typeof data !== 'object') throw new Error('백업 파일을 읽지 못했어요');
  const list = Array.isArray(data) ? data : (Array.isArray(data.records) ? data.records : null);
  if (!list) throw new Error('기록 목록이 없어요');
  const records = [];
  for (const r of list) { const c = normalize(r); if (c) records.push(c); }
  const summaries = [];
  for (const s of (Array.isArray(data.summaries) ? data.summaries : [])) {
    const c = normalizeSummary(s); if (c) summaries.push(c);
  }
  if (!records.length && !summaries.length) throw new Error('가져올 기록이 없어요');
  return { records, summaries };
}
