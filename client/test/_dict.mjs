import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildIndex, lookup, describeEntry, briefOf, buildLevelSet, knownTagsFor } from '../src/dict.js'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const entries = JSON.parse(readFileSync(join(ROOT, 'data/dict.dat'), 'utf8'))
const meta = JSON.parse(readFileSync(join(ROOT, 'data/meta.json'), 'utf8'))
const t0 = performance.now()
const dict = buildIndex(entries, meta)
const t1 = performance.now()
console.log(`buildIndex: ${Object.keys(entries).length} entries, ${dict.formIndex.size} form keys, ${(t1 - t0).toFixed(1)}ms`)

let pass = 0
let fail = 0
const t = (name, ok, detail) => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  —— ${detail}` : ''}`)
}

const checks = [
  ['hello', 'head'], ['ran', 'form'], ['running', 'form'], ['comprehensive', 'head'],
  ['algorithm', 'head'], ['zzzznotaword', null], ['Hello', 'head'],
]
for (const [w, want] of checks) {
  const r = lookup(dict, w)
  const ok = want === null ? r === null : (r !== null)
  t(`lookup(${w})`, ok, r ? `${r.head} (${r.matchedBy})` : 'null')
}

console.log('\nbriefOf(hello):', JSON.stringify(briefOf(entries.hello)))
const d = describeEntry(entries.run)
console.log('describeEntry(run): senses=', d.senses.length, 'forms=', d.forms.length, 'examples=', d.examples.length, 'tags=', d.tagsLabel)
console.log('  first sense:', JSON.stringify(d.senses[0]).slice(0, 140))

// ── 分级词表（模仿 Soak 的「生词判定词表」）───────────────────────────
console.log('\n[分级词表 buildLevelSet]')
const cet4Tags = knownTagsFor('cet4')
t('knownTagsFor(cet4) 含 zk/gk/cet4', cet4Tags.has('zk') && cet4Tags.has('gk') && cet4Tags.has('cet4'))
t('knownTagsFor(cet4) 不含 cet6', !cet4Tags.has('cet6'))
t('knownTagsFor(未知) 为空', knownTagsFor('nonsense').size === 0)

const cet4Set = buildLevelSet(dict, 'cet4')
const greSet = buildLevelSet(dict, 'gre')
t('cet4 词集非空', cet4Set.size > 0, `${cet4Set.size} 词`)
// abash：只有 gre 标签、词频 41079 → 四级档下算生词
t('abash 在四级生词表里（超纲）', cet4Set.has('abash') === true)
// about：高频 46，任何档位都算认识
t('about 不在四级生词表里（高频认识）', cet4Set.has('about') === false)
// ability：带 cet4 标签 → 四级档下算认识
t('ability 不在四级生词表里（tag 命中）', cet4Set.has('ability') === false)
// abdomen：只有 ky 标签、词频 9711 → 四级档下算生词
t('abdomen 在四级生词表里（超纲）', cet4Set.has('abdomen') === true)
// 变位也收：abscond(p:absconded) 是 gre 词，四级档下 absconded 也要标
t('absconded 作为 abscond 的变位被收进四级生词表', cet4Set.has('absconded') === true)
// 档位越高，超纲词越少（GRE 档覆盖最广）
t('GRE 档生词数 ≤ 四级档', greSet.size <= cet4Set.size, `${greSet.size} ≤ ${cet4Set.size}`)
t('cet4 档空档位返回空集', buildLevelSet(dict, '').size === 0)

console.log(`\n${pass}/${pass + fail} passed`)
if (fail > 0) process.exit(1)
