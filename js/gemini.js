/* 제미나이 상담 붙여넣기 — 자유 정리 프롬프트와 붙여넣은 답 파싱
   - 프롬프트는 제미나이의 시선과 상담 방식 그대로 1·2·3으로 자유롭게 정리해 달라고만 부탁한다.
   - 파서는 1·2·3 번호 목록, `제목: 내용` 줄글, JSON, 일반 줄글을 모두 받는다. */

import { CATEGORIES, DEFAULT_PATTERNS, counselorKey, today } from './store.js';

export const GEMINI_PROMPT = `오늘 나눈 상담 내용을 네 시선과 상담 방식 그대로 자유롭게 정리해 줘.

1. 오늘 다룬 핵심 이야기와 내 감정
2. 네가 본 이 상황의 핵심이나 흐름
3. 네 관점에서 해주고 싶은 조언이나 제안`;

const ALIAS = {
  date: ['date', '날짜', '일자'],
  category: ['category', '카테고리', '분류', '주제'],
  moodScore: ['moodscore', 'mood', '감정점수', '감정 점수', '점수', '감정온도', '감정 온도', '온도'],
  moodLabel: ['moodlabel', '감정키워드', '감정 키워드', '감정', '키워드'],
  title: ['title', '제목', '한줄제목', '한 줄 제목'],
  summary: ['summary', '요약', '한줄요약', '한 줄 요약'],
  situation: ['situation', '상황', '촉발요인', '촉발 요인', '상황·촉발 요인', '상황/촉발 요인'],
  autoThought: ['autothought', '자동적사고', '자동적 사고', '스친생각', '스친 생각', '생각'],
  coping: ['coping', '대처', '대처와결과', '대처와 결과', '대처 및 결과'],
  patterns: ['patterns', 'pattern', '패턴', '생각의허점', '생각의 허점', '생각습관', '생각 습관', '인지왜곡', '인지 왜곡'],
  aiInsight: ['aiinsight', 'insight', '분석', '직설적분석', '직설적 분석', '인사이트', '해결책', '조언', '제안'],
  userWords: ['userwords', '메모', '한말', '한 말', '대화원문', '상담내용'],
};

/* 감정 낱말 → 감정 온도. 앞에 나온 낱말을 그날의 감정으로 본다. */
const MOOD_WORDS = [
  ['무기력', 1, /무기력|무너|절망|포기하고\s*싶/],
  ['불안', 2, /불안|두려|걱정|초조|조마조마/],
  ['우울', 2, /우울|슬퍼|슬펐|울적|눈물/],
  ['분노', 2, /분노|화가|화남|짜증|억울|열받/],
  ['서운함', 2, /서운|섭섭/],
  ['지침', 2, /지침|지쳐|지쳤|피곤|녹초|힘들/],
  ['무거움', 2, /무거|버겁|벅차/],
  ['답답함', 2, /답답/],
  ['속상함', 2, /속상/],
  ['외로움', 2, /외로/],
  ['자책', 2, /자책|죄책|미안|후회/],
  ['부담', 2, /부담|압박/],
  ['혼란', 3, /혼란|복잡|갈피/],
  ['안도', 4, /안도|다행|한숨\s*(이|돌)/],
  ['괜찮음', 4, /괜찮/],
  ['뿌듯함', 4, /뿌듯/],
  ['기대', 4, /기대/],
  ['감사', 4, /감사|고맙/],
  ['후련함', 4, /후련|가벼워|가벼움/],
  ['편안함', 4, /편안|안정|든든/],
  ['평온', 5, /평온|행복|즐거|설렘|충만/],
];

const ADVICE_HINT = /해\s*보|해보|해\s*볼|권해|권합니다|권유|제안|추천|시도|연습|적어\s*보|말해\s*보|물어\s*보|정리해\s*보|하루|먼저/;

function keyFor(name) {
  const n = String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const k of Object.keys(ALIAS)) {
    if (ALIAS[k].some((a) => a.toLowerCase() === n || a.toLowerCase().replace(/\s+/g, ' ') === n)) return k;
  }
  // 부분 일치 (예: "감정 점수(1~5)")
  for (const k of Object.keys(ALIAS)) {
    if (ALIAS[k].some((a) => a.length >= 2 && n.indexOf(a.toLowerCase()) >= 0)) return k;
  }
  return null;
}

function normDate(v) {
  const s = String(v == null ? '' : v).trim();
  let m = /(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  m = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(s);
  if (m) {
    const y = new Date().getFullYear();
    return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  if (/오늘/.test(s)) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  return '';
}

function normCategory(v) {
  const s = String(v == null ? '' : v).trim();
  if (CATEGORIES.indexOf(s) >= 0) return s;
  if (/교직|학교|업무|일$|수업/.test(s)) return '교직·일';
  if (/가정|육아|아이|부부|집안/.test(s)) return '가정·육아';
  if (/관계|친구|동료|사람/.test(s)) return '관계';
  if (/재테크|미래|돈|투자|자산/.test(s)) return '미래·재테크';
  if (/감정|나|자기|마음/.test(s)) return '나·감정';
  return '기타';
}

const SCORE_WORDS = [
  [/매우\s*무거|최악|극심|아주\s*힘/, 1],
  [/무거|힘듦|힘들|우울|불안|지침/, 2],
  [/보통|그럭저럭|중간/, 3],
  [/괜찮|양호|안정/, 4],
  [/편안|좋음|최고|평온/, 5],
];

function normScore(v) {
  const s = String(v == null ? '' : v);
  const m = /([1-5])(?:\s*\/\s*5)?/.exec(s);
  if (m && /[1-5]/.test(s)) return Number(m[1]);
  for (const [re, n] of SCORE_WORDS) if (re.test(s)) return n;
  return 3;
}

function asText(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map((x) => String(x == null ? '' : x).trim()).filter(Boolean).join('\n');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v).replace(/\\n/g, '\n').trim();
}

function asList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  const s = asText(v);
  return s.split(/[,\n·/]/).map((x) => x.replace(/^[-•\s]+/, '').trim()).filter(Boolean);
}

function stripFences(text) {
  return String(text == null ? '' : text)
    .replace(/^[ \t]*```[a-zA-Z0-9_-]*[ \t]*$/gm, '')
    .replace(/```/g, '');
}

function tidy(s) {
  return String(s || '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function oneLine(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length > max ? t.slice(0, max - 1).trim() + '…' : t;
}

/* 줄 머리의 번호·머리글을 찾는다. 1. / 1) / **1. …** / ### 1. … / **제목** 본문 */
function stripMd(s) {
  return String(s)
    .replace(/\*\*|__|`/g, '')
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’:：]+$/g, '')
    .trim();
}

function headingOf(line) {
  let l = String(line).trim();
  if (!l) return null;
  l = l.replace(/[\uFE0F\u20E3]/g, '');          // 1️⃣ → 1
  l = l.replace(/^[-*•·]\s+/, '');

  const hash = /^#{1,6}\s*(.+)$/.exec(l);
  if (hash) {
    const raw = stripMd(hash[1]);
    const num = /^\(?(\d{1,2})\)?\s*[.)\]]?\s+/.exec(raw) || /^\(?(\d{1,2})\)?\s*[.)\]]/.exec(raw);
    const title = num ? stripMd(raw.slice(num[0].length)) : raw;
    if (title && title.length <= 40) return { n: num ? Number(num[1]) : 0, title, rest: '' };
    return null;
  }

  const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(l);
  if (bold) {
    const innerRaw = bold[1].trim();
    const inner = stripMd(innerRaw).replace(/^\(?(\d{1,2})\)?\s*[.)\]]?\s*/, '').trim();
    if (inner && inner.length <= 40 && (roleOfTitle(inner) || /^\d/.test(innerRaw))) {
      const n = /^\(?(\d{1,2})\)?/.exec(innerRaw);
      return { n: n ? Number(n[1]) : 0, title: inner, rest: bold[2].trim() };
    }
    return null;
  }

  const m = /^\(?(\d{1,2})\)?\s*[.)\]]\s*(.*)$/.exec(l) || /^(\d{1,2})\s+(.*)$/.exec(l);
  if (!m) return null;
  const title = stripMd(m[2]);
  if (!title || title.length > 40 || /^\d/.test(title)) return null;
  return { n: Number(m[1]), title, rest: '' };
}

function roleOfTitle(title) {
  const t = String(title || '').replace(/\s+/g, '');
  if (/조언|제안|권유|해주고|실천|해볼|다음에|다음으로|시도/.test(t)) return 'advice';
  if (/이야기|감정|다룬|나눈|오늘/.test(t)) return 'story';
  if (/흐름|핵심|상황|관점|바라|이해|의미/.test(t)) return 'view';
  return null;
}

/* 1·2·3 번호 목록을 섹션으로 나눈다. [상담 내용] 같은 머리말은 pre 로 남긴다. */
function sectionize(raw) {
  const lines = stripFences(raw).split(/\r?\n/);
  const pre = [];
  const secs = [];
  let cur = null;
  for (const line of lines) {
    const h = headingOf(line);
    if (h) {
      cur = { n: h.n, title: h.title, body: h.rest ? [h.rest] : [] };
      secs.push(cur);
    } else if (cur) {
      cur.body.push(line);
    } else {
      pre.push(line);
    }
  }
  return {
    pre: pre.join('\n').trim(),
    secs: secs
      .map((s) => ({ n: s.n, title: s.title, text: tidy(s.body.join('\n')) }))
      .filter((s) => s.text),
  };
}

function assignRoles(secs) {
  const out = { story: '', view: '', advice: '', extra: '' };
  const unknown = [];
  const join = (a, b) => (a ? a + '\n\n' + b : b);
  for (const s of secs) {
    const r = roleOfTitle(s.title);
    if (!r) { unknown.push(s); continue; }
    if (!out[r]) out[r] = s.text;
    else out.extra = join(out.extra, s.text);
  }
  for (const s of unknown) {
    const slot = ['story', 'view', 'advice'].find((k) => !out[k]);
    if (slot) out[slot] = s.text;
    else out.extra = join(out.extra, s.text);
  }
  return out;
}

function pickMood(text) {
  const t = String(text || '');
  let best = null;
  for (const [label, score, re] of MOOD_WORDS) {
    const m = re.exec(t);
    if (m && (!best || m.index < best.index)) best = { label, score, index: m.index };
  }
  return best || { label: '', score: 3 };
}

/* 붙여넣은 글에서 첫 문장을 제목으로 뽑는다. */
function deriveTitle(text) {
  let s = String(text || '').replace(/[\uFE0F\u20E3]/g, '').replace(/<[^>]+>/g, '').trim();
  if (!s) return '';
  s = s.split(/\n+/).map((x) => x.trim()).find(Boolean) || '';
  s = s.replace(/^#{1,6}\s*/, '').replace(/^[-*•·]\s+/, '').replace(/^\(?\d{1,2}\)?[.)\]]\s+/, '');
  s = s.replace(/\*\*|__|`/g, '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  const m = /^(.{2,}?[.!?。？！])(?:\s|$)/.exec(s);
  let first = (m ? m[1] : s).replace(/[.!?。？！]+$/, '').trim();
  if (first.length > 40) {
    const cut = first.slice(0, 40);
    const sp = cut.lastIndexOf(' ');
    first = (sp >= 12 ? cut.slice(0, sp) : cut).trim() + '…';
  }
  return first;
}

/* 번호 목록도 항목 이름도 없는 줄글 — 마지막 문단이 조언 같으면 AI 조언으로 뺀다. */
function proseFlat(text) {
  const paras = String(text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paras.length >= 2) {
    const last = paras[paras.length - 1];
    if (ADVICE_HINT.test(last)) {
      return { situation: paras.slice(0, -1).join('\n\n'), aiInsight: last };
    }
  }
  return { situation: String(text || '').trim(), aiInsight: '' };
}

function fromObject(o) {
  const out = {};
  for (const k of Object.keys(o)) {
    const key = keyFor(k) || keyFor(Object.keys(ALIAS).find((a) => ALIAS[a].indexOf(k) >= 0) || '');
    if (!key) continue;
    if (key === 'aiInsight' && out.aiInsight) out.aiInsight += '\n\n' + asText(o[k]);
    else out[key] = o[k];
  }
  return out;
}

function parseJsonBlock(text) {
  const cleaned = String(text).replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '');
  const tries = [cleaned];
  const i = cleaned.indexOf('{');
  const j = cleaned.lastIndexOf('}');
  if (i >= 0 && j > i) tries.push(cleaned.slice(i, j + 1));
  for (const t of tries) {
    try {
      const v = JSON.parse(t);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch (e) { /* 다음 시도 */ }
  }
  return null;
}

function parseLines(text) {
  const out = {};
  let last = null;
  const lines = stripFences(text).split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^[-•*·]?\s*["']?([^:："']{1,16})["']?\s*[:：]\s*(.*)$/.exec(line);
    const key = m ? keyFor(m[1]) : null;
    if (key && m) {
      const val = m[2].trim();
      if (key === 'aiInsight' && out.aiInsight && val) out.aiInsight += '\n\n' + val;
      else out[key] = val;
      last = key;
    } else if (last && line) {
      // 이어지는 줄은 직전 항목에 붙인다(JSON이 아닌 줄글 형식)
      out[last] = String(out[last] || '') + '\n' + line.replace(/^[-•*]\s*/, '');
    }
  }
  return out;
}

function build(flat, hint) {
  const get = (k) => (flat[k] == null ? '' : flat[k]);
  const situation = asText(get('situation'));
  const autoThought = asText(get('autoThought'));
  const coping = asText(get('coping'));
  const insight = asText(get('aiInsight'));
  const userWords = asText(get('userWords'));
  const look = [situation, hint, insight].filter(Boolean).join('\n');

  const mood = pickMood(situation || String(hint || ''));
  const scoreRaw = String(get('moodScore') == null ? '' : get('moodScore'));
  let moodScore = 3;
  if (/[1-5]/.test(scoreRaw)) moodScore = normScore(scoreRaw);
  else if (asText(get('moodLabel'))) moodScore = normScore(get('moodLabel'));
  else if (mood.label) moodScore = mood.score;

  const title = (asText(get('title')) || deriveTitle(situation || String(hint || '') || insight)).slice(0, 80);
  const summary = asText(get('summary')) || oneLine(situation || insight, 120);

  let patterns = asList(get('patterns'));
  if (!patterns.length) patterns = DEFAULT_PATTERNS.filter((p) => look.indexOf(p) >= 0);

  if (!title && !situation && !autoThought && !coping && !insight && !userWords) {
    throw new Error('읽을 수 있는 항목이 없어요. 제미나이가 정리해 준 글을 그대로 붙여넣어 주세요.');
  }

  return {
    date: normDate(get('date')) || today(),
    category: normCategory(get('category')),
    moodScore,
    moodLabel: (asText(get('moodLabel')) || mood.label).slice(0, 24),
    title,
    situation,
    autoThought,
    coping,
    summary,
    userWords,
    aiInsight: insight,
    patterns: patterns.slice(0, 8),
    source: counselorKey(get('source') || 'gemini'),
  };
}

/** 붙여넣은 제미나이 답을 기록 필드로 바꾼다. 못 읽으면 throw. */
export function parseGemini(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) throw new Error('붙여넣은 내용이 없어요');

  const obj = parseJsonBlock(stripFences(raw));
  if (obj) return build(fromObject(obj), stripFences(raw));

  const { pre, secs } = sectionize(raw);
  const flat = parseLines(pre);

  if (secs.length) {
    const roles = assignRoles(secs);
    const hasRoles = roles.story || roles.view || roles.advice || roles.extra;
    if (hasRoles || Object.keys(flat).length) {
      if (!flat.situation && roles.story) flat.situation = roles.story;
      const extra = [roles.view, roles.advice, roles.extra].filter(Boolean).join('\n\n');
      if (extra) flat.aiInsight = [asText(flat.aiInsight), extra].filter(Boolean).join('\n\n');
      const hint = roles.story || pre || roles.view || roles.advice || stripFences(raw);
      return build(flat, hint);
    }
  }

  if (Object.keys(flat).length) return build(flat, stripFences(raw));
  return build(proseFlat(stripFences(raw)), stripFences(raw));
}
