/**
 * reader.js —— 「阅读台」的纯函数层：解码、解析、渲染成 React 元素。
 *
 * 只支持 .md 与 .txt 两种文章。这里的每个函数都是**纯函数**：
 *   - 不碰 DOM（不 document、不 window）；
 *   - 不读文件、不联网（字节由调用方用 FileReader/arrayBuffer 读好后传进来）；
 *   - 不 import react（`h` 由调用方在运行期传进来，见 renderArticle）。
 * 解析一律不抛：空输入返回空结果，未知语法按普通段落处理。
 *
 * ## 为什么文本要「原样」保留
 *
 * 阅读台的取词/标红是靠「DOM 里的文本节点 + Range.getRects」定位的，
 * 所以渲染出来的每个文本块必须是**一个文本节点**（不拆 span，见下方红线）。
 * 为了让取词能对上原文，每个 block 同时留两份文本：
 *   - `raw`  —— 该块去掉块级标记（#、>、-、围栏行）后的**逐字原文**，行内 ** 与 ` 都原样保留，绝不丢字；
 *   - `text` —— 把行内标记拍平后的**纯文本**（给渲染直接用，读起来干净）。
 * 两者都保存，任何下游要原文还是要纯文本都能拿到，符合「所有文本原样保存、不丢字」。
 *
 * ## 渲染红线（与插件一致）
 *
 *   - 不用 dangerouslySetInnerHTML（会 XSS）；
 *   - 不给文本包 span（会把一个词切成多个文本节点，取词/标红就断了）；
 *     文本直接作为元素的 child（单个字符串），块结构用 p/h/li 这些语义元素承载。
 */

/** 阅读台认的文章后缀（小写）。 */
export const ARTICLE_EXTENSIONS = ['.md', '.txt']

/* ── 小工具 ───────────────────────────────────────────────────────────── */

/** 反引号字符，避免在源码里写裸模板字符串。 */
const BACKTICK = '\u0060'

/** 空行：只含空白（含 tab）的行。 */
function isBlank(line) {
  return line == null || /^[ \t]*$/.test(line)
}

/** 规范化输入：转字符串、统一换行、去掉开头 BOM 字符。 */
function normalizeSource(text) {
  let s = typeof text === 'string' ? text : (text == null ? '' : String(text))
  s = s.replace(/\r\n?/g, '\n')
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  return s
}

/** 判断是不是水平分隔线：3 个及以上同一种连字符、星号或下划线（中间可有空白）。 */
function isHr(line) {
  const t = String(line).trim()
  if (t.length < 3) return false
  return /^([-*_])(?:[ \t]*\1){2,}$/.test(t)
}

/** 围栏代码块的开头。返回 { ch, len, lang } 或 null。只认反引号。 */
function matchFenceOpen(line) {
  const re = new RegExp('^[ \\t]{0,3}(' + BACKTICK + '{3,})[ \\t]*(\\S*)[ \\t]*$')
  const m = re.exec(line)
  if (!m) return null
  return { ch: BACKTICK, len: m[1].length, lang: m[2] || '' }
}

/** 围栏代码块的结束行：同种标记且长度不小于开头。 */
function matchFenceClose(line, ch, len) {
  const re = new RegExp('^[ \\t]{0,3}(' + BACKTICK + '{3,})[ \\t]*$')
  const m = re.exec(line)
  if (!m) return null
  return m[1].length >= len
}

/** 判断一行是不是列表项，返回 { ordered, content } 或 null。 */
function listLineType(line) {
  const u = /^[ \t]*([-*+])[ \t]+(.*)$/.exec(line)
  if (u) return { ordered: false, content: u[2] }
  const o = /^[ \t]*(\d{1,9})[.)][ \t]+(.*)$/.exec(line)
  if (o) return { ordered: true, content: o[2] }
  return null
}

/** 判断一行是否会开启一个新的块（用于终止段落收集）。 */
function startsBlock(line) {
  if (isBlank(line)) return true
  if (matchFenceOpen(line)) return true
  if (/^(#{1,3})[ \t]+/.test(line)) return true
  if (isHr(line)) return true
  if (/^[ \t]*>/.test(line)) return true
  if (listLineType(line)) return true
  return false
}

/* ── 行内解析 ─────────────────────────────────────────────────────────── */

/** 拉丁字母或数字：行内强调碰到它们算「贴着词」，不当作可删的标记。 */
function isWordish(ch) {
  return ch !== '' && /[A-Za-z0-9]/.test(ch)
}

/**
 * 解析一行/一段里的行内语法（反引号代码、**粗体**、*斜体*、_斜体_）。
 *
 * 不生成任何 HTML，只返回三段式纯文本描述：
 *   - text  ：把成对标记去掉后的纯文本；
 *   - spans ：[{ type:'text'|'strong'|'em'|'code', text }]，按顺序拼起来恰好等于 text。
 *
 * 核心原则是**宁可少认，也不误删**：标记没有成对、或贴着拉丁字母/数字
 * （`a*b*c`、`2*3*4`、`snake_case`）时，一律当普通字符原样留下，绝不吞字。
 *
 * @param {string} raw
 * @returns {{ text: string, spans: Array<{type: string, text: string}> }}
 */
function parseInline(raw) {
  const s = typeof raw === 'string' ? raw : (raw == null ? '' : String(raw))
  const spans = []
  let buf = ''

  const flush = () => {
    if (buf !== '') {
      spans.push({ type: 'text', text: buf })
      buf = ''
    }
  }

  let i = 0
  while (i < s.length) {
    const ch = s[i]

    // 1) 反引号代码：成对才认，认了就把内容原样放进 code span
    if (ch === BACKTICK) {
      let n = 0
      while (s[i + n] === BACKTICK) n += 1
      const marker = new Array(n + 1).join(BACKTICK)
      const close = s.indexOf(marker, i + n)
      if (close !== -1) {
        flush()
        spans.push({ type: 'code', text: s.slice(i + n, close) })
        i = close + n
        continue
      }
      buf += s.slice(i, i + n)
      i += n
      continue
    }

    // 2) 粗体 ** / __ （双标记）
    if ((ch === '*' || ch === '_') && s[i + 1] === ch) {
      const prev = i > 0 ? s[i - 1] : ''
      let close = -1
      let j = i + 2
      while (j < s.length) {
        if (s[j] === ch && s[j + 1] === ch) {
          const next = j + 2 < s.length ? s[j + 2] : ''
          if (!isWordish(prev) && !isWordish(next)) { close = j; break }
        }
        j += 1
      }
      const inner = close !== -1 ? s.slice(i + 2, close) : ''
      if (close !== -1 && close > i + 2 && inner.trim() !== '') {
        flush()
        spans.push({ type: 'strong', text: inner })
        i = close + 2
        continue
      }
      buf += ch
      i += 1
      continue
    }

    // 3) 斜体 * / _ （单标记）
    if (ch === '*' || ch === '_') {
      const prev = i > 0 ? s[i - 1] : ''
      let close = -1
      let j = i + 1
      while (j < s.length) {
        if (s[j] === ch && s[j - 1] !== ' ' && s[j + 1] !== ch) {
          const next = j + 1 < s.length ? s[j + 1] : ''
          if (!isWordish(prev) && !isWordish(next)) { close = j; break }
        }
        j += 1
      }
      const inner = close !== -1 ? s.slice(i + 1, close) : ''
      if (close !== -1 && close > i + 1 && inner.trim() !== '') {
        flush()
        spans.push({ type: 'em', text: inner })
        i = close + 1
        continue
      }
      buf += ch
      i += 1
      continue
    }

    buf += ch
    i += 1
  }

  flush()
  const text = spans.map((sp) => sp.text).join('')
  return { text, spans }
}

/* ── 块构造 ───────────────────────────────────────────────────────────── */

/** 构造一个带行内解析结果的文本块（paragraph / quote / list item）。 */
function makeTextBlock(type, raw) {
  const inline = parseInline(raw)
  return { type, text: inline.text, raw, spans: inline.spans }
}

/** 构造标题块。 */
function makeHeading(level, raw) {
  const inline = parseInline(raw)
  return { type: 'heading', level, text: inline.text, raw, spans: inline.spans }
}

/* ── 公开：后缀判断 ───────────────────────────────────────────────────── */

/**
 * 判断文件名是不是阅读台认的文章（大小写不敏感，仅 .md / .txt）。
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isArticleFile(name) {
  if (typeof name !== 'string') return false
  const lower = name.toLowerCase()
  for (let k = 0; k < ARTICLE_EXTENSIONS.length; k += 1) {
    const ext = ARTICLE_EXTENSIONS[k]
    if (lower.length > ext.length && lower.endsWith(ext)) return true
  }
  return false
}

/** 返回命中的文章后缀（小写），没有则返回空串。 */
function articleExt(name) {
  if (typeof name !== 'string') return ''
  const lower = name.toLowerCase()
  for (let k = 0; k < ARTICLE_EXTENSIONS.length; k += 1) {
    const ext = ARTICLE_EXTENSIONS[k]
    if (lower.length > ext.length && lower.endsWith(ext)) return ext
  }
  return ''
}

/* ── 公开：字节解码 ───────────────────────────────────────────────────── */

/** 把 ArrayBuffer / TypedArray / number[] 统一成 Uint8Array。 */
function toBytes(input) {
  if (input == null) return new Uint8Array(0)
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  if (Array.isArray(input)) return new Uint8Array(input)
  if (input && input.buffer instanceof ArrayBuffer) return new Uint8Array(input.buffer)
  return new Uint8Array(0)
}

/** 用指定编码解码；fatal 时严格模式，失败再退非严格，保证不抛。 */
function decodeWith(label, bytes, fatal) {
  if (typeof TextDecoder === 'undefined') return ''
  try {
    return new TextDecoder(label, fatal ? { fatal: true } : undefined).decode(bytes)
  } catch (e) {
    try {
      return new TextDecoder(label).decode(bytes)
    } catch (e2) {
      return ''
    }
  }
}

/**
 * 把文章字节解码成文本。
 *
 * 顺序：BOM 嗅探（UTF-8 / UTF-16LE / UTF-16BE）→ 严格 UTF-8 →
 * 失败回落 GBK。BOM 会被去掉，不混进正文。空输入返回空文本，不抛。
 *
 * @param {ArrayBuffer|Uint8Array|number[]} arrayBuffer
 * @returns {{ text: string, encoding: string }}
 */
export function decodeArticleBytes(arrayBuffer) {
  const bytes = toBytes(arrayBuffer)
  if (!bytes || bytes.length === 0) return { text: '', encoding: 'utf-8' }

  // BOM 嗅探（先做，优先于严格 UTF-8）
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: decodeWith('utf-8', bytes.subarray(3), true), encoding: 'utf-8' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: decodeWith('utf-16le', bytes.subarray(2), true), encoding: 'utf-16le' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: decodeWith('utf-16be', bytes.subarray(2), true), encoding: 'utf-16be' }
  }

  // 严格 UTF-8：能过就是 UTF-8
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { text, encoding: 'utf-8' }
  } catch (e) {
    // 不是合法 UTF-8，落到 GBK
  }

  // 回落 GBK（中文旧文档常见）
  try {
    const text = new TextDecoder('gbk').decode(bytes)
    return { text, encoding: 'gbk' }
  } catch (e) {
    // 有些运行环境没带 GBK，最后用非严格 UTF-8 兜底，保证不抛
  }

  return { text: decodeWith('utf-8', bytes, false), encoding: 'utf-8' }
}

/* ── 公开：Markdown 解析 ──────────────────────────────────────────────── */

/**
 * 解析 Markdown 文本为 blocks 数组。
 *
 * 支持的块：ATX 标题（#/##/###）、段落、无序/有序列表、引用、分隔线、
 * 围栏代码块。空行分段；不是任何已知块语法的行，一律当普通段落。
 *
 * @param {string} text
 * @returns {Array<object>}
 */
export function parseMarkdown(text) {
  const src = normalizeSource(text)
  const lines = src.split('\n')
  const blocks = []
  const n = lines.length
  let i = 0

  while (i < n) {
    const line = lines[i]

    // 空行：跳过分段
    if (isBlank(line)) { i += 1; continue }

    // 围栏代码块
    const fence = matchFenceOpen(line)
    if (fence) {
      const body = []
      i += 1
      while (i < n) {
        if (matchFenceClose(lines[i], fence.ch, fence.len)) { i += 1; break }
        body.push(lines[i])
        i += 1
      }
      blocks.push({ type: 'code', lang: fence.lang || '', text: body.join('\n') })
      continue
    }

    // 标题（1~3 级）
    const hm = /^(#{1,3})[ \t]+(.*)$/.exec(line)
    if (hm) {
      blocks.push(makeHeading(hm[1].length, hm[2]))
      i += 1
      continue
    }

    // 分隔线
    if (isHr(line)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    // 引用（连续 > 行合成一块）
    if (/^[ \t]*>/.test(line)) {
      const parts = []
      while (i < n && /^[ \t]*>/.test(lines[i])) {
        parts.push(lines[i].replace(/^[ \t]*> ?/, ''))
        i += 1
      }
      blocks.push(makeTextBlock('quote', parts.join('\n')))
      continue
    }

    // 列表（连续同类型行合成一个 list）
    const lt = listLineType(line)
    if (lt) {
      const ordered = lt.ordered
      const items = []
      while (i < n) {
        const t = listLineType(lines[i])
        if (!t || t.ordered !== ordered) break
        items.push(makeTextBlock('list-item', t.content))
        i += 1
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }

    // 普通段落：收集到下一个空行或下一个块的起点
    const paraLines = []
    while (i < n && !startsBlock(lines[i])) {
      paraLines.push(lines[i])
      i += 1
    }
    if (paraLines.length === 0) {
      // 兜底：理论上走不到，避免死循环
      paraLines.push(lines[i])
      i += 1
    }
    blocks.push(makeTextBlock('paragraph', paraLines.join('\n')))
  }

  return blocks
}

/* ── 公开：纯文本解析 ─────────────────────────────────────────────────── */

/**
 * 解析纯文本：按空行分段，段内的连续单换行原样保留在段落里。
 *
 * @param {string} text
 * @returns {Array<{type: 'paragraph', text: string, raw: string, spans: Array}>}
 */
export function parsePlainText(text) {
  const src = normalizeSource(text)
  const lines = src.split('\n')
  const blocks = []
  let buf = []

  const flush = () => {
    if (buf.length === 0) return
    const content = buf.join('\n')
    blocks.push({ type: 'paragraph', text: content, raw: content, spans: [{ type: 'text', text: content }] })
    buf = []
  }

  for (let k = 0; k < lines.length; k += 1) {
    if (isBlank(lines[k])) flush()
    else buf.push(lines[k])
  }
  flush()

  return blocks
}

/* ── 公开：按后缀解析 ─────────────────────────────────────────────────── */

/**
 * 按文件后缀选解析器：.md → parseMarkdown，.txt → parsePlainText。
 * 认不出的后缀按纯文本处理（最不容易误伤原文）。
 *
 * @param {string} text
 * @param {string} name
 * @returns {Array<object>}
 */
export function parseArticle(text, name) {
  const ext = articleExt(name)
  if (ext === '.md') return parseMarkdown(text)
  return parsePlainText(text)
}

/* ── 公开：渲染 ───────────────────────────────────────────────────────── */

/** 取一个节点用于渲染的纯文本（兼容对象节点与裸字符串）。 */
function textOf(node) {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  if (typeof node.text === 'string') return node.text
  return ''
}

/**
 * 把 blocks 渲染成 React 元素。
 *
 * 返回一个**数组**，其中只有一个元素：类名 `hdr-article` 的容器 div，
 * 容器内按顺序放着各块元素（hdr-h1/h2/h3、hdr-p、hdr-list、hdr-quote、
 * hdr-code、hdr-hr）。代码块渲染成 <pre><code>。
 *
 * 红线：不用 dangerouslySetInnerHTML；文本直接作为元素 child（不包 span），
 * 让取词/标红在单个文本节点上工作。
 *
 * @param {Array<object>} blocks
 * @param {Function} h React.createElement
 * @returns {Array}
 */
export function renderArticle(blocks, h) {
  if (typeof h !== 'function') return []
  const list = Array.isArray(blocks) ? blocks : []
  const children = []

  for (let k = 0; k < list.length; k += 1) {
    const b = list[k]
    if (!b || typeof b !== 'object') continue
    const key = 'b' + k
    let el = null

    if (b.type === 'heading') {
      const level = Math.min(3, Math.max(1, b.level || 1))
      el = h('h' + level, { className: 'hdr-h' + level, key, id: 'hdr-h-' + k }, textOf(b))
    } else if (b.type === 'paragraph') {
      el = h('p', { className: 'hdr-p', key }, textOf(b))
    } else if (b.type === 'list') {
      const items = Array.isArray(b.items) ? b.items : []
      const lis = []
      for (let j = 0; j < items.length; j += 1) {
        lis.push(h('li', { key: 'i' + j }, textOf(items[j])))
      }
      el = h(b.ordered ? 'ol' : 'ul', { className: 'hdr-list', key }, lis)
    } else if (b.type === 'quote') {
      el = h('blockquote', { className: 'hdr-quote', key }, textOf(b))
    } else if (b.type === 'hr') {
      el = h('hr', { className: 'hdr-hr', key })
    } else if (b.type === 'code') {
      const codeProps = { key: 'c' }
      if (b.lang) codeProps.className = 'language-' + b.lang
      const codeText = typeof b.text === 'string' ? b.text : ''
      el = h('pre', { className: 'hdr-code', key }, h('code', codeProps, codeText))
    } else {
      // 未知块按段落兜底
      el = h('p', { className: 'hdr-p', key }, textOf(b))
    }

    if (el) children.push(el)
  }

  return [h('div', { className: 'hdr-article', key: 'hdr-article' }, children)]
}

/* ── 公开：标题 ───────────────────────────────────────────────────────── */

/** 从文件名推标题：去掉目录与文章后缀。 */
function titleFromName(name) {
  if (typeof name !== 'string' || name === '') return ''
  let base = name.replace(/\\/g, '/')
  const slash = base.lastIndexOf('/')
  if (slash !== -1) base = base.slice(slash + 1)
  const ext = articleExt(base)
  if (ext) base = base.slice(0, base.length - ext.length)
  return base
}

/**
 * 取文章标题：有 heading 就用第一个 heading 的文本，否则退回文件名
 * （去目录、去 .md/.txt 后缀）。
 *
 * @param {string} name
 * @param {Array<object>} blocks
 * @returns {string}
 */
export function articleTitle(name, blocks) {
  const list = Array.isArray(blocks) ? blocks : []
  for (let k = 0; k < list.length; k += 1) {
    const b = list[k]
    if (b && b.type === 'heading') {
      const t = typeof b.text === 'string' ? b.text.trim() : ''
      if (t !== '') return t
    }
  }
  return titleFromName(name)
}
