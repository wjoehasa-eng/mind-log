/* 제미나이 상담 붙여넣기 — 고정 프롬프트와 붙여넣은 답 파싱
   - 프롬프트는 CBT 기준 항목을 JSON 하나로 출력하도록 요청한다.
   - 파서는 JSON 코드블록과 `항목: 내용` 줄글 형식을 모두 받는다. */

import { CATEGORIES, counselorKey } from './store.js';

export const GEMINI_PROMPT = `너는 내 심리상담 기록을 정리하는 도우미야. 아래 상담 대화를 CBT(인지행동) 기준으로 정리해서 JSON 하나만 출력해. 인사말·설명·코드블록 표시 없이 JSON만.

{
  "date": "YYYY-MM-DD (오늘 날짜, 모르면 오늘)",
  "category": "교직·일 | 가정·육아 | 관계 | 나·감정 | 미래·재테크 | 기타 중 하나",
  "moodScore": 1~5 숫자 (1 매우 무거움, 2 무거움, 3 보통, 4 괜찮음, 5 편안함),
  "moodLabel": "감정 키워드 한두 단어 (예: 불안, 서운함, 지침)",
  "title": "한 줄 제목 (40자 이내)",
  "situation": "상황·촉발 요인 — 무슨 일이 있었는지 사실만",
  "autoThought": "그때 스친 생각 — 자동적 사고를 실제 문장 그대로",
  "coping": "내 대처와 결과 — 어떻게 했고 실제로 어떻게 됐는지",
  "patterns": ["반복되는 생각 습관 1~4개 (예: 과도한 책임감, 흑백논리, 최악 상상, 타인 기준, 자기비난)"],
  "aiInsight": "생각의 허점을 짚는 직설적 분석 2~3문장 + 바로 실행할 수 있는 현실적 해결책 1~2가지"
}

[상담 내용]
여기에 제미나이와 나눈 상담 대화를 붙여넣기`;

const ALIAS = {
  date: ['date', '날짜', '일자'],
  category: ['category', '카테고리', '분류', '주제'],
  moodScore: ['moodscore', 'mood', '감정점수', '감정 점수', '점수', '감정온도', '감정 온도', '온도'],
  moodLabel: ['moodlabel', '감정키워드', '감정 키워드', '감정', '키워드'],
  title: ['title', '제목', '한줄제목', '한 줄 제목'],
  situation: ['situation', '상황', '촉발요인', '촉발 요인', '상황·촉발 요인', '상황/촉발 요인'],
  autoThought: ['autothought', '자동적사고', '자동적 사고', '스친생각', '스친 생각', '생각'],
  coping: ['coping', '대처', '대처와결과', '대처와 결과', '대처 및 결과'],
  patterns: ['patterns', 'pattern', '패턴', '생각의허점', '생각의 허점', '생각습관', '생각 습관', '인지왜곡', '인지 왜곡'],
  aiInsight: ['aiinsight', 'insight', '분석', '직설적분석', '직설적 분석', '인사이트', '해결책', '조언'],
  userWords: ['userwords', '메모', '한말', '한 말', '대화원문', '상담내용'],
};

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
  const lines = String(text).replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').split(/\r?\n/);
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

/** 붙여넣은 제미나이 답을 기록 필드로 바꾼다. 못 읽으면 throw. */
export function parseGemini(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) throw new Error('붙여넣은 내용이 없어요');

  const obj = parseJsonBlock(raw);
  const flat = obj ? fromObject(obj) : parseLines(raw);

  const get = (k) => (flat[k] == null ? '' : flat[k]);
  const situation = asText(get('situation'));
  const autoThought = asText(get('autoThought'));
  const coping = asText(get('coping'));
  const insight = asText(get('aiInsight'));
  const userWords = asText(get('userWords'));
  const title = asText(get('title'));
  const patterns = asList(get('patterns'));

  if (!situation && !autoThought && !coping && !insight && !title) {
    throw new Error('읽을 수 있는 항목이 없어요. 프롬프트로 받은 답을 그대로 붙여넣어 주세요.');
  }

  const moodScore = normScore(get('moodScore') || get('moodLabel'));

  return {
    date: normDate(get('date')),
    category: normCategory(get('category')),
    moodScore,
    moodLabel: asText(get('moodLabel')).slice(0, 24),
    title: title.slice(0, 80),
    situation,
    autoThought,
    coping,
    summary: autoThought.slice(0, 120) || situation.slice(0, 120),
    userWords,
    aiInsight: insight,
    patterns: patterns.slice(0, 8),
    source: counselorKey(get('source') || 'gemini'),
  };
}
