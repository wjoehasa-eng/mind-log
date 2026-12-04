/* 비공개 구글 시트(Apps Script 웹 앱) 연동
   - 앱 코드에는 어떤 시트 주소도 들어 있지 않다. 링크의 #s= 값이나
     설정에 붙여넣은 주소로만 받아 이 기기 브라우저에만 보관한다.
   - 읽기는 JSONP(action=load), 쓰기는 POST(text/plain, no-cors)로 보낸다.
     쓰기 응답은 브라우저가 가려 주므로, 보낸 뒤 다시 읽어 확인할 수 있다.
   - 받아온 기록은 id 기준으로 합치고, 기기에 있는 기록을 지우거나 덮지 않는다. */

const KEY = 'mind_log_sheet_url_v1';
const SYNC_KEY = 'mind_log_last_sync_v1';
const HASH_KEYS = ['s', 'sync'];

function isUrl(u) {
  return typeof u === 'string' && /^https:\/\/[^\s]+$/i.test(u);
}

export function getSheetUrl() {
  try {
    const v = localStorage.getItem(KEY);
    return isUrl(v) ? v : null;
  } catch (e) { return null; }
}

export function setSheetUrl(url) {
  if (!isUrl(url)) return false;
  try { localStorage.setItem(KEY, String(url).trim()); return true; } catch (e) { return false; }
}

export function clearSheetUrl() {
  try { localStorage.removeItem(KEY); localStorage.removeItem(SYNC_KEY); } catch (e) {}
}

export function getLastSync() {
  try { return localStorage.getItem(SYNC_KEY) || ''; } catch (e) { return ''; }
}

export function markSynced(stamp) {
  try { localStorage.setItem(SYNC_KEY, stamp || fmtNow()); } catch (e) {}
}

export function fmtNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes());
}

function b64decode(s) {
  let t = String(s).replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  while (t.length % 4) t += '=';
  const bin = atob(t);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 링크에 담긴 값 하나를 https 주소로 풀어 본다. 못 풀면 null. */
export function normalizeSheetUrl(raw) {
  if (!raw) return null;
  let v = String(raw).trim();
  if (v.startsWith('#')) v = v.slice(1);
  const eq = v.indexOf('=');
  if (eq > 0 && HASH_KEYS.indexOf(v.slice(0, eq).toLowerCase()) >= 0) v = v.slice(eq + 1);
  if (!v) return null;
  if (isUrl(v)) return v;
  try {
    const dec = decodeURIComponent(v);
    if (isUrl(dec)) return dec;
  } catch (e) {}
  try {
    const dec = b64decode(v);
    if (isUrl(dec)) return dec;
  } catch (e) {}
  return null;
}

/** 지금 주소창의 #s=... (?s=...) 에서 시트 주소를 읽는다.
 *  찾으면 이 기기에 저장하고 주소창에서는 지운다. */
export function captureFromLocation() {
  if (typeof location === 'undefined') return null;
  let found = null;

  const hash = (location.hash || '').replace(/^#/, '');
  if (hash) {
    for (const p of hash.split('&')) {
      const eq = p.indexOf('=');
      if (eq < 0) continue;
      if (HASH_KEYS.indexOf(p.slice(0, eq).toLowerCase()) >= 0) {
        found = normalizeSheetUrl(p.slice(eq + 1));
        if (found) break;
      }
    }
  }
  if (!found && location.search) {
    try {
      const sp = new URLSearchParams(location.search);
      for (const k of HASH_KEYS) {
        if (sp.has(k)) {
          found = normalizeSheetUrl(sp.get(k));
          if (found) break;
        }
      }
    } catch (e) {}
  }
  if (!found) return null;
  setSheetUrl(found);

  try {
    const u = new URL(location.href);
    u.hash = '';
    for (const k of HASH_KEYS) u.searchParams.delete(k);
    history.replaceState(null, '', u.pathname + (u.search || ''));
  } catch (e) {}
  return found;
}

/** 이 기기에서 다시 열 수 있는 연결 링크 */
export function buildSheetLink(url) {
  const base = location.origin + location.pathname;
  return base + '#s=' + b64encode(url);
}

/* ---------- 주고받기 ---------- */

function jsonp(url, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    const cb = 'mindLogCb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const qs = Object.keys(params || {})
      .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
    const s = document.createElement('script');
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; cleanup(); reject(new Error('응답이 없어요 (시간 초과)')); }
    }, timeoutMs || 18000);
    function cleanup() {
      clearTimeout(timer);
      try { delete window[cb]; } catch (e) { window[cb] = undefined; }
      if (s.parentNode) s.parentNode.removeChild(s);
    }
    window[cb] = (data) => { if (done) return; done = true; cleanup(); resolve(data); };
    s.onerror = () => { if (done) return; done = true; cleanup(); reject(new Error('시트에 연결하지 못했어요')); };
    s.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + (qs ? qs + '&' : '') + 'callback=' + cb;
    document.body.appendChild(s);
  });
}

export function toWire(r) {
  return {
    id: String(r.id || ''),
    createdAt: String(r.createdAt || ''),
    updatedAt: String(r.updatedAt || ''),
    date: String(r.date || ''),
    category: String(r.category || ''),
    moodScore: Number(r.moodScore) || 0,
    moodLabel: String(r.moodLabel || ''),
    title: String(r.title || ''),
    situation: String(r.situation || ''),
    autoThought: String(r.autoThought || ''),
    coping: String(r.coping || ''),
    summary: String(r.summary || ''),
    userWords: String(r.userWords || ''),
    aiInsight: String(r.aiInsight || ''),
    patterns: (r.patterns || []).join(','),
    source: String(r.source || 'app'),
    deleted: !!r.deleted,
  };
}

export function fromWire(w) {
  if (!w || !w.id) return null;
  return {
    id: String(w.id),
    createdAt: String(w.createdAt || ''),
    updatedAt: String(w.updatedAt || ''),
    date: String(w.date || ''),
    category: String(w.category || ''),
    moodScore: Number(w.moodScore) || 3,
    moodLabel: String(w.moodLabel || ''),
    title: String(w.title || ''),
    situation: String(w.situation || ''),
    autoThought: String(w.autoThought || ''),
    coping: String(w.coping || ''),
    summary: String(w.summary || ''),
    userWords: String(w.userWords || ''),
    aiInsight: String(w.aiInsight || ''),
    patterns: w.patterns || '',
    source: String(w.source || 'sheet'),
    deleted: w.deleted === true || String(w.deleted).toLowerCase() === 'true',
  };
}

export function summaryToWire(s) {
  return {
    id: String(s.id || ''),
    updatedAt: String(s.updatedAt || ''),
    periodLabel: String(s.periodLabel || ''),
    overallSummary: String(s.overallSummary || ''),
    topPatterns: (s.topPatterns || []).join(','),
    encouragement: String(s.encouragement || ''),
    counselor: String(s.counselor || '전체'),
    meetingJson: s.meeting ? JSON.stringify(s.meeting) : '',
  };
}

/** 시트에서 기록·분석요약을 읽어 온다. 실패는 throw. */
export async function pullSheet(url) {
  if (!isUrl(url)) throw new Error('시트 주소를 확인해 주세요');
  const res = await jsonp(url, { action: 'load' });
  if (!res || res.ok === false) throw new Error((res && res.error) || '시트에서 불러오지 못했어요');
  const recRows = Array.isArray(res.records) ? res.records
    : (Array.isArray(res.rows) ? res.rows : []);
  const records = [];
  for (const w of recRows) { const r = fromWire(w); if (r) records.push(r); }
  const summaries = [];
  for (const s of (Array.isArray(res.summaries) ? res.summaries : [])) {
    if (s && s.id) summaries.push(s);
  }
  return { records, summaries, sheetUpdatedAt: res.updatedAt || '' };
}

/** 기록 한 건(또는 여러 건)을 시트에 올린다(있으면 갱신). 응답은 읽지 않는다. */
export async function pushRows(url, records, mode) {
  if (!isUrl(url)) throw new Error('시트 주소를 확인해 주세요');
  const rows = (records || []).map(toWire).filter(Boolean);
  if (!rows.length) return { sent: 0 };
  await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: mode === 'merge' ? 'merge' : 'upsert', app: 'mind-log', rows }),
  });
  return { sent: rows.length };
}

/** 기록 한 건을 시트에서 지운다(지움 표시 — 행은 남긴다). */
export async function pushDelete(url, id) {
  if (!isUrl(url)) throw new Error('시트 주소를 확인해 주세요');
  await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'delete', app: 'mind-log', id: String(id || '') }),
  });
  return { deleted: id };
}

/** 분석 요약을 시트 `분석요약` 탭에 올린다. */
export async function pushSummary(url, summary) {
  if (!isUrl(url)) throw new Error('시트 주소를 확인해 주세요');
  await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'saveSummary', app: 'mind-log', summary: summaryToWire(summary) }),
  });
  return { saved: true };
}
