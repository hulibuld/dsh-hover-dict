#!/usr/bin/env node
/**
 * 生成下一版词库 data/dict.next.dat（目标 6.5–7.5MB）
 *
 * 底座：data/dict.dat（现有 20,499 条，已带英英释义与双语例句），原样全部保留。
 * 补充：
 *   - ECDICT（MIT）：技术词与新词。选取 translation 含 [计]/[网络]/[数]/[电子]/[通信]，
 *     或 1<=frq<=60000；只收无空格、字母开头、长度<=32 的单词；已有词头跳过。
 *   - 机器之心 AI 术语库（CC BY-NC-SA 4.0）：单词与多词短语都收（短语最多 6 词），中文译名进 senses。
 * 体积控制：
 *   序列化后 >7.5MB 时，按「新词 frq 从大到小、释义长度从长到短」逐步丢弃新词
 *   （底座词条永不丢弃）；<6.5MB 时继续收 frq<=100000 的技术词/单词补足。
 *
 * 输出：
 *   data/dict.next.dat   紧凑 JSON（不 gzip）
 *   data/meta.next.json  元信息
 *
 * 零第三方依赖。curl 可用时用于下载源文件。
 * 用法：node scripts/build-dict-7mb.mjs
 */

import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DATA_DIR = join(ROOT, 'data');
const BASE_DICT = join(DATA_DIR, 'dict.dat');
const OUT_DICT = join(DATA_DIR, 'dict.next.dat');
const OUT_META = join(DATA_DIR, 'meta.next.json');

const ECDICT_URL = 'https://github.com/skywind3000/ECDICT/raw/master/ecdict.csv';
const ECDICT_LOCAL = '/tmp/ecdict_full.csv';
const AITD_URL =
  'https://github.com/jiqizhixin/Artificial-Intelligence-Terminology-Database/raw/master/data/All.md';
const AITD_LOCAL = '/tmp/aitd.md';

const MB = 1024 * 1024;
// 目标 6.5–7.5MB。取两种 MB 口径（1024² 与 10⁶）的交集作为硬边界，
// 这样无论按哪种口径检查都落在区间内：
//   下限取二进制 6.5MiB（=6,815,744 字节，同时 >6.5×10⁶）
//   上限取十进制 7.5×10⁶ 字节（同时 <7.5MiB=7,864,320）
const MIN_BYTES = Math.ceil(6.5 * MB); // 6,815,744
const MAX_BYTES = Math.floor(7.5 * MB); // 7.5 MiB

// 首轮选词的 frq 上限；不足 6.5MB 时放宽到此值继续补
const FRQ_PRIMARY = 60000;
const FRQ_FILL = 100000;

// ---------------------------------------------------------------- 常量

const KEEP_TAGS = ['zk', 'gk', 'cet4', 'cet6', 'ky', 'toefl', 'ielts', 'gre'];
const KEEP_TAG_SET = new Set(KEEP_TAGS);

// ECDICT 词性前缀 -> 规范词性。与 build-data.mjs 保持同一口径。
const POS_MAP = new Map([
  ['n.', 'n.'], ['v.', 'v.'], ['vt.', 'v.'], ['vi.', 'v.'],
  ['a.', 'adj.'], ['adj.', 'adj.'],
  ['ad.', 'adv.'], ['adv.', 'adv.'],
  ['prep.', 'prep.'], ['conj.', 'conj.'], ['pron.', 'pron.'],
  ['num.', 'num.'], ['art.', 'art.'],
  ['int.', 'int.'], ['interj.', 'int.'],
  ['aux.', 'aux.'], ['pl.', 'n.'], ['un.', 'n.'],
]);

const FORM_KEYS = ['p', 'd', 'i', '3', 's', 'r', 't'];
const FORM_LABEL_TEXT = {
  p: '过去式', d: '过去分词', i: '现在分词', '3': '第三人称单数',
  s: '复数', r: '比较级', t: '最高级',
};
const FORM_KEY_BY_LABEL = new Map(
  Object.entries(FORM_LABEL_TEXT).map(([k, v]) => [v, k]),
);

// translation / definition 的行分隔符：字面量反斜杠-n（ECDICT 原生）或真实换行
const LINE_SPLIT = /\\r\\n|\\n|\r?\n/;
const XREF_NOISE = /的(过去式|过去分词|现在分词|第三人称单数|复数|比较级|最高级|第三人称)/;
const DOMAIN_HIT = /\[(计|网络|数|电子|通信)\]/;
const POS_PREFIX = /^([A-Za-z]{1,7})\.\s*(.*)$/;
const SENSE_SPLIT = /[,，;；]\s*/;

// ---------------------------------------------------------------- 工具

function fail(msg) {
  throw new Error(msg);
}

const byteLen = (s) => Buffer.byteLength(s);
const posOf = (pfx) => POS_MAP.get(pfx) ?? '';

/** RFC4180 CSV 解析，逐行回调（与 build-data.mjs 同源）。 */
function parseCsv(text, onRow) {
  let i = 0;
  const n = text.length;
  let row = [], field = '', q = false;
  const push = () => { row.push(field); field = ''; };
  while (i < n) {
    const c = text.charCodeAt(i);
    if (q) {
      if (c === 34) {
        if (text.charCodeAt(i + 1) === 34) { field += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      field += text[i]; i++; continue;
    }
    if (c === 34) { q = true; i++; continue; }
    if (c === 44) { push(); i++; continue; }
    if (c === 10) { push(); onRow(row); row = []; i++; continue; }
    if (c === 13) { i++; continue; }
    field += text[i]; i++;
  }
  if (field.length || row.length) { push(); onRow(row); }
}

/** 若本地文件不存在则用 curl 下载；失败抛中文错误。 */
function ensureLocal(localPath, url, label) {
  if (existsSync(localPath) && statSync(localPath).size > 0) return localPath;
  const r = spawnSync(
    'curl',
    ['-sSL', '--max-time', '600', '-o', localPath, url],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (r.error) fail(`下载 ${label} 失败：${r.error.message}`);
  if (r.status !== 0) fail(`下载 ${label} 失败：curl 退出码 ${r.status}`);
  if (!existsSync(localPath) || statSync(localPath).size === 0) {
    fail(`下载 ${label} 后文件为空：${localPath}`);
  }
  return localPath;
}

/** 把 translation / definition 拆成 [词性前缀, 正文]。 */
function splitLines(field) {
  const out = [];
  if (!field) return out;
  for (const raw of field.split(LINE_SPLIT)) {
    const line = raw.trim();
    if (!line) continue;
    const m = POS_PREFIX.exec(line);
    if (m) out.push([m[1].toLowerCase() + '.', m[2]]);
    else out.push(['', line]);
  }
  return out;
}

/**
 * 用 ECDICT 的 translation / definition 组装 senses。
 * 领域前缀（[计]/[网络]…）保留在中文义项里，读得出来。
 * @returns {Array|null} [[pos, [中文...], [英英...]?], ...]
 */
function buildSenses(translation, definition) {
  const groups = new Map();
  const order = [];
  const ensure = (p) => {
    let g = groups.get(p);
    if (!g) { g = { p, zh: [], en: [] }; groups.set(p, g); order.push(p); }
    return g;
  };

  const seenZh = new Set();
  for (const [pfx, body] of splitLines(translation)) {
    if (XREF_NOISE.test(body)) continue;
    const p = posOf(pfx);
    const text = body.replace(/\s{2,}/g, ' ').trim();
    if (!text) continue;
    for (const piece of text.split(SENSE_SPLIT)) {
      let s = piece.trim();
      s = s.replace(/^[,;，；\s]+|[,;，；\s]+$/g, '').replace(/\s{2,}/g, ' ');
      if (!s) continue;
      const key = `${p}\u0000${s}`;
      if (seenZh.has(key)) continue;
      seenZh.add(key);
      ensure(p).zh.push(s);
    }
  }

  const seenEn = new Set();
  for (const [pfx, body] of splitLines(definition)) {
    const p = posOf(pfx);
    const text = body.replace(/\s{2,}/g, ' ').trim();
    if (!text || seenEn.has(text)) continue;
    seenEn.add(text);
    ensure(p).en.push(text);
  }

  // 只保留有中文义项的词性组；按义项数从多到少排（与底座风格一致）
  let arr = order.map((p) => groups.get(p)).filter((g) => g.zh.length);
  // 有英文但落在无中文的组里：并进第一个（义项最多的）组，避免丢释义
  for (const p of order) {
    const g = groups.get(p);
    if (g.zh.length || !g.en.length) continue;
    if (!arr.length) { g.zh.push(''); arr.push(g); continue; }
    const t = arr[0];
    for (const x of g.en) if (!t.en.includes(x)) t.en.push(x);
  }
  arr = arr.filter((g) => g.zh.length && !(g.zh.length === 1 && g.zh[0] === ''));
  if (!arr.length) return null;

  arr.sort((a, b) => (b.zh.length - a.zh.length) || ((b.p ? 1 : 0) - (a.p ? 1 : 0)));
  return arr.map((g) => {
    const row = [g.p, g.zh];
    if (g.en.length) row.push(g.en);
    return row;
  });
}

/** exchange -> 紧凑变位串（p:ran/i:running/3:runs）；无变位返回 null。 */
function formsFromExchange(exchange, lw) {
  const forms = [];
  const labels = new Map();
  const seen = new Set();
  for (const part of (exchange || '').split('/')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const k = part.slice(0, idx);
    if (!FORM_KEYS.includes(k)) continue;
    const v = part.slice(idx + 1).trim().toLowerCase();
    if (!v || v === lw || seen.has(v)) continue;
    seen.add(v);
    forms.push(v);
    labels.set(v, FORM_LABEL_TEXT[k] || '');
  }
  const parts = [];
  for (const f of forms) {
    const key = FORM_KEY_BY_LABEL.get(labels.get(f));
    if (key) parts.push(`${key}:${f}`);
  }
  return parts.length ? parts.join('/') : null;
}

/** 组装 ECDICT 新词条 value：[senses, tags, frq, collins, oxford, forms?] */
function buildEcdictValue(c) {
  const senses = buildSenses(c.translation, c.definition);
  if (!senses) return null;
  const tags = [...new Set(c.tags)].sort(
    (a, b) => KEEP_TAGS.indexOf(a) - KEEP_TAGS.indexOf(b),
  );
  const val = [senses, tags.length ? tags.join(' ') : null, c.frq || 0, c.collins || 0, c.oxford ? 1 : 0];
  const fw = formsFromExchange(c.exchange, c.lw);
  if (fw) val.push(fw);
  return val;
}

/** 组装 AI 术语库词条 value：中文译名进 senses，无 frq / collins / oxford。 */
function buildAitdValue(chinese) {
  const zh = chinese.split('/').map((s) => s.trim()).filter(Boolean);
  if (!zh.length) return null;
  return [[['', zh]], null, 0, 0, 0];
}

// ---------------------------------------------------------------- 主流程

function main() {
  if (!existsSync(BASE_DICT)) fail(`找不到底座词库：${BASE_DICT}`);
  const base = JSON.parse(readFileSync(BASE_DICT, 'utf8'));
  const baseEntries = Object.entries(base);
  const baseKeys = new Set(Object.keys(base));
  const baseCount = baseKeys.size;

  const log = (...a) => console.log(...a);
  const t0 = Date.now();

  // ---- 1. 读 ECDICT
  log('[1/6] 读取 ECDICT ...');
  const csvPath = ensureLocal(ECDICT_LOCAL, ECDICT_URL, 'ECDICT（ecdict.csv）');
  const csvText = readFileSync(csvPath, 'utf8');

  const HEADER = ['word', 'phonetic', 'definition', 'translation', 'pos', 'collins',
    'oxford', 'tag', 'bnc', 'frq', 'exchange', 'detail', 'audio'];
  const IX = Object.fromEntries(HEADER.map((h, i) => [h, i]));

  // 收集所有合格的单词候选（去重：同小写词头保留首条）
  const candByKey = new Map();
  let totalRows = 0;
  const skip = { space: 0, lead: 0, tooLong: 0, noTrans: 0, existing: 0 };

  parseCsv(csvText, (cols) => {
    if (cols.length < 3) return;
    const word = cols[IX.word];
    if (word === 'word' && cols[IX.phonetic] === 'phonetic') return; // 表头
    totalRows++;

    const lw = word.toLowerCase();
    if (baseKeys.has(lw)) { skip.existing++; return; }
    if (word.includes(' ')) { skip.space++; return; }
    if (!/^[A-Za-z]/.test(word)) { skip.lead++; return; }
    if (word.length > 32) { skip.tooLong++; return; }
    const translation = cols[IX.translation] || '';
    if (!translation.trim()) { skip.noTrans++; return; }
    if (candByKey.has(lw)) return; // 去重

    const frq = Number.parseInt(cols[IX.frq] || '0', 10) || 0;
    const domainHit = DOMAIN_HIT.test(translation);
    const isPrimary = domainHit || (frq >= 1 && frq <= FRQ_PRIMARY);
    const isFill = (frq >= 1 && frq <= FRQ_FILL);
    if (!isPrimary && !isFill) return; // 既非技术词、frq 也超填充分支，丢弃

    const tags = (cols[IX.tag] || '').replace(/,/g, ' ').split(/\s+/).filter((t) => KEEP_TAG_SET.has(t));
    candByKey.set(lw, {
      word, lw, translation,
      definition: cols[IX.definition] || '',
      exchange: cols[IX.exchange] || '',
      tags, frq,
      collins: Number.parseInt(cols[IX.collins] || '0', 10) || 0,
      oxford: (cols[IX.oxford] || '').trim() === '1',
      isPrimary,
    });
  });

  const candidates = [...candByKey.values()];
  const primaryCands = candidates.filter((c) => c.isPrimary);
  const fillCands = candidates.filter((c) => !c.isPrimary && c.frq >= 1 && c.frq <= FRQ_FILL);
  log(`      数据行 ${totalRows.toLocaleString()}；合格单词候选 ${candidates.length.toLocaleString()}（首轮 ${primaryCands.length.toLocaleString()}）`);
  log(`      跳过：已存在 ${skip.existing}，含空格 ${skip.space}，非字母开头 ${skip.lead}，过长 ${skip.tooLong}，无释义 ${skip.noTrans}`);

  // ---- 2. 读机器之心 AI 术语库
  log('[2/6] 读取机器之心 AI 术语库 ...');
  let aitdTerms = [];
  try {
    const aitdPath = ensureLocal(AITD_LOCAL, AITD_URL, 'AI 术语库（All.md）');
    const md = readFileSync(aitdPath, 'utf8');
    for (const line of md.split('\n')) {
      if (!line.includes('|')) continue;
      const cells = line.split('|');
      if (cells.length < 3) continue;
      const en = (cells[1] || '').trim();
      const zh = (cells[2] || '').trim();
      if (!en || !zh) continue;
      if (!/^[A-Za-z][A-Za-z'’\- ]{0,63}$/.test(en)) continue;
      if (en.split(/\s+/).length > 6) continue;
      aitdTerms.push({ en, zh });
    }
  } catch (e) {
    log(`      ! AI 术语库不可用，跳过：${e.message}`);
    aitdTerms = [];
  }
  log(`      英文词条（含短语） ${aitdTerms.length.toLocaleString()}`);

  // ---- 3. 组装新词条（含成本）
  log('[3/6] 组装新词条 ...');
  const newList = []; // { key, value, cost, frq, defLen, keep, source }
  const usedKeys = new Set(baseKeys);
  const mkCost = (key, value) => byteLen(JSON.stringify(key)) + byteLen(JSON.stringify(value)) + 2;

  for (const c of primaryCands) {
    const value = buildEcdictValue(c);
    if (!value) continue;
    const key = c.lw;
    if (usedKeys.has(key)) continue;
    usedKeys.add(key);
    newList.push({
      key, value, cost: mkCost(key, value), frq: c.frq,
      defLen: byteLen(JSON.stringify(value)), keep: true, source: 'ecdict',
    });
  }
  let ecdictAdded = newList.length;

  // AI 术语：已存在（底座或 ECDICT 新词）跳过
  let aitdAdded = 0;
  for (const t of aitdTerms) {
    const key = t.en.toLowerCase();
    if (usedKeys.has(key)) continue;
    const value = buildAitdValue(t.zh);
    if (!value) continue;
    usedKeys.add(key);
    newList.push({
      key, value, cost: mkCost(key, value), frq: 0,
      defLen: byteLen(JSON.stringify(value)), keep: true, source: 'aitd',
    });
    aitdAdded++;
  }
  log(`      ECDICT 新词条 ${ecdictAdded.toLocaleString()}，AI 术语新词条 ${aitdAdded.toLocaleString()}`);

  // ---- 4. 体积控制
  log('[4/6] 体积控制 ...');
  let baseSum = 0;
  for (const [k, v] of baseEntries) {
    baseSum += byteLen(JSON.stringify(k)) + byteLen(JSON.stringify(v)) + 2;
  }
  const totalOf = () =>
    1 + baseSum + newList.reduce((s, e) => s + (e.keep ? e.cost : 0), 0);

  let total = totalOf();
  log(`      初始合计 ${(total / MB).toFixed(2)} MB（底座 ${(baseSum / MB).toFixed(2)} MB 计）`);

  // 超上限：按 frq 从大到小、释义长度从长到短丢弃新词
  if (total > MAX_BYTES) {
    const dropOrder = [...newList.keys()]
      .filter((idx) => newList[idx].source !== 'aitd')
      .sort((a, b) => {
      const A = newList[a], B = newList[b];
      return (B.frq - A.frq) || (B.defLen - A.defLen) || (a - b);
      });
    let dropped = 0;
    for (const idx of dropOrder) {
      if (total <= MAX_BYTES) break;
      if (!newList[idx].keep) continue;
      newList[idx].keep = false;
      total -= newList[idx].cost;
      dropped++;
    }
    log(`      超限，丢弃新词 ${dropped.toLocaleString()} 条 -> ${(total / MB).toFixed(2)} MB`);
  }

  // 不足下限：继续收 frq<=100000 的单词补足（不超上限）
  if (total < MIN_BYTES) {
    const fillPool = fillCands
      .filter((c) => !usedKeys.has(c.lw))
      .sort((a, b) => (a.frq - b.frq) || (a.word < b.word ? -1 : 1));
    let added = 0;
    for (const c of fillPool) {
      if (total >= MIN_BYTES) break;
      const value = buildEcdictValue(c);
      if (!value) continue;
      const key = c.lw;
      if (usedKeys.has(key)) continue;
      const cost = mkCost(key, value);
      if (total + cost > MAX_BYTES) break;
      usedKeys.add(key);
      newList.push({
        key, value, cost, frq: c.frq,
        defLen: byteLen(JSON.stringify(value)), keep: true, source: 'ecdict-fill',
      });
      total += cost;
      added++;
    }
    log(`      不足下限，补收 frq<=${FRQ_FILL} 单词 ${added.toLocaleString()} 条 -> ${(total / MB).toFixed(2)} MB`);
  }

  // ---- 5. 组装最终对象（底座原样在前，新词按词头排序，结果可复现）
  log('[5/6] 组装并序列化 ...');
  const finalObj = {};
  for (const [k, v] of baseEntries) finalObj[k] = v;

  const keptNew = newList.filter((e) => e.keep);
  keptNew.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const e of keptNew) finalObj[e.key] = e.value;

  const dictJson = JSON.stringify(finalObj);
  const bytes = byteLen(dictJson);

  // 底座完整性校验
  const finalKeys = Object.keys(finalObj);
  const missing = baseEntries.filter(([k]) => !(k in finalObj));
  if (missing.length) fail(`底座词条丢失 ${missing.length} 条，例如 ${missing[0][0]}`);

  // 统计例句覆盖（底座带例句的条目）
  let withExamples = 0;
  for (const k of finalKeys) {
    const v = finalObj[k];
    if (Array.isArray(v[v.length - 1])) withExamples++;
  }

  const addedKept = keptNew.length;

  // ---- 6. 写文件
  log('[6/6] 写出 ...');
  writeFileSync(OUT_DICT, dictJson);

  const inRange = bytes >= MIN_BYTES && bytes <= MAX_BYTES;
  const meta = {
    schema: 1,
    builtAt: new Date().toISOString(),
    entries: finalKeys.length,
    examples: withExamples,
    added: addedKept,
    baseEntries: baseCount,
    basePreserved: missing.length === 0,
    bytes,
    sizeMB: Number((bytes / MB).toFixed(2)),
    sizeMBDecimal: Number((bytes / 1e6).toFixed(2)),
    targetMB: [6.5, 7.5],
    targetBytes: [MIN_BYTES, MAX_BYTES],
    withinTarget: inRange,
    sources: ['ECDICT', 'Tatoeba', 'AITD'],
    licenses: {
      ecdict: 'MIT',
      tatoeba: 'CC-BY-2.0-FR',
      aitd: 'CC BY-NC-SA 4.0',
    },
    addedBySource: {
      ecdict: keptNew.filter((e) => e.source === 'ecdict' || e.source === 'ecdict-fill').length,
      aitd: keptNew.filter((e) => e.source === 'aitd').length,
    },
  };
  writeFileSync(OUT_META, JSON.stringify(meta, null, 2) + '\n');

  log('');
  log('================ 构建结果 ================');
  log(`底座词条          ${baseCount.toLocaleString()}（全部保留：${meta.basePreserved ? '是' : '否'}）`);
  log(`选中新词条        ${addedKept.toLocaleString()}（ECDICT ${meta.addedBySource.ecdict} + AITD ${meta.addedBySource.aitd}）`);
  log(`最终词条总数      ${finalKeys.length.toLocaleString()}`);
  log(`有例句的词条      ${withExamples.toLocaleString()}`);
  log(`dict.next.dat     ${bytes.toLocaleString()} 字节 = ${(bytes / MB).toFixed(2)} MB（目标 6.5–7.5）`);
  log(`是否达标          ${inRange ? '是' : '否'}`);
  log(`耗时              ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  log('==========================================');

  if (!inRange) {
    console.warn(`\n! 体积未落在 6.5–7.5MB 目标区间：当前 ${(bytes / MB).toFixed(2)} MB`);
    process.exitCode = 2;
  }
}

try {
  main();
} catch (e) {
  console.error(`构建失败：${e.message}`);
  process.exitCode = 1;
}
