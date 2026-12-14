/**
 * reader-panel.js —— 阅读台整页面板。
 *
 * 左栏：文件夹、搜索、文件列表（名称 / 大小 / 修改时间）。
 * 右栏：工具条（标题、字数、预计时长、字号、栏宽、大纲）+ 正文 + 进度条。
 * 文章不复制、不落库，宿主按原始路径读取；也支持把 .md/.txt 直接拖进来。
 *
 * 根节点带 `data-hover-dict-reader`，取词与标红的放行根靠它识别。
 */

import { API_PREFIX } from './net.js'
import { decodeArticleBytes, isArticleFile, parseArticle, renderArticle, articleTitle } from './reader.js'

const FONT_KEY = 'dsh-hover-dict:readerFont'
const WIDE_KEY = 'dsh-hover-dict:readerWide'

const READER_CSS = `
.hdr-root{display:flex;height:100%;min-height:0;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,inherit);font-family:var(--dsh-content-font-family,system-ui,-apple-system,"Segoe UI",sans-serif)}
.hdr-side{flex:0 0 264px;min-width:0;border-right:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.03));display:flex;flex-direction:column;min-height:0}
.hdr-side-head{padding:14px 14px 10px;display:flex;flex-direction:column;gap:9px}
.hdr-brand{display:flex;align-items:baseline;justify-content:space-between}
.hdr-title{font-size:15px;font-weight:680;letter-spacing:.2px}
.hdr-sub{font-size:10.5px;color:var(--dsw-alias-label-secondary,#777)}
.hdr-dir{font-size:11px;color:var(--dsw-alias-label-secondary,#777);word-break:break-all;line-height:1.45}
.hdr-input{width:100%;box-sizing:border-box;padding:6px 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;font-size:12px;outline:none}
.hdr-input:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
.hdr-row{display:flex;gap:6px;align-items:center}
.hdr-btn{padding:5px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:transparent;color:var(--dsw-alias-brand-primary,#4d6bfe);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.hdr-btn:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}
.hdr-btn:disabled{opacity:.5;cursor:default}
.hdr-btn.ghost{color:var(--dsw-alias-label-secondary,#666)}
.hdr-files{flex:1;min-height:0;overflow:auto;padding:4px 8px 14px}
.hdr-file{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;padding:7px 9px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.hdr-file:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.09))}
.hdr-file.on{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.14))}
.hdr-file-name{font-size:12.5px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hdr-file.on .hdr-file-name{font-weight:650}
.hdr-file-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary,#888);font-variant-numeric:tabular-nums}
.hdr-main{flex:1;min-width:0;min-height:0;overflow:auto;position:relative;scroll-behavior:smooth}
.hdr-toolbar{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:12px;padding:10px 22px;border-bottom:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.16));background:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 88%,transparent);backdrop-filter:blur(10px)}
.hdr-toolbar .grow{flex:1;min-width:0}
.hdr-doc-title{font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hdr-doc-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary,#888);margin-top:2px;font-variant-numeric:tabular-nums}
.hdr-tools{display:flex;align-items:center;gap:4px}
.hdr-progress{position:sticky;top:0;height:2px;background:transparent;z-index:3}
.hdr-progress i{display:block;height:2px;width:0;background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.7}
.hdr-body{max-width:76ch;margin:0 auto;padding:30px 34px 96px;font-size:17px;line-height:1.78;overflow-wrap:break-word}
.hdr-body.wide{max-width:96ch}
.hdr-article{min-width:0}
.hdr-h1{font-size:1.55em;line-height:1.35;margin:1.3em 0 .55em;font-weight:700;letter-spacing:-.2px}
.hdr-h2{font-size:1.28em;line-height:1.4;margin:1.15em 0 .5em;font-weight:680}
.hdr-h3{font-size:1.08em;line-height:1.5;margin:1em 0 .4em;font-weight:650}
.hdr-p{margin:0 0 1em;text-wrap:pretty}
.hdr-list{margin:0 0 1em;padding-left:1.6em}
.hdr-list li{margin:.25em 0}
.hdr-quote{margin:0 0 1em;padding:2px 0 2px 14px;border-left:3px solid var(--dsw-alias-border-l2,rgba(127,127,127,.35));color:var(--dsw-alias-label-secondary,#666);font-style:italic}
.hdr-code{margin:0 0 1.1em;padding:13px 15px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));overflow:auto;font-size:.82em;line-height:1.6;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.hdr-hr{border:0;border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25));margin:1.6em 0}
.hdr-empty{padding:72px 24px;text-align:center;color:var(--dsw-alias-label-secondary,#777);font-size:13px;line-height:1.8}
.hdr-empty .kbd{display:inline-block;padding:1px 5px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));font-size:11px}
.hdr-drop{position:absolute;inset:12px;display:flex;align-items:center;justify-content:center;border:2px dashed var(--dsw-alias-brand-primary,#4d6bfe);border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 86%,transparent);font-size:14px;color:var(--dsw-alias-brand-primary,#4d6bfe);pointer-events:none;z-index:5}
.hdr-err{padding:9px 13px;margin:10px 22px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));color:var(--dsw-alias-state-error-primary,#e5484d);font-size:12px}
.hdr-toc{position:absolute;right:18px;top:58px;width:228px;max-height:calc(100% - 80px);overflow:auto;z-index:4;padding:10px;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25));background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-base,#fff));box-shadow:0 10px 30px rgba(0,0,0,.12)}
.hdr-toc-item{display:block;width:100%;text-align:left;border:0;background:transparent;color:inherit;font:inherit;font-size:11.5px;line-height:1.45;padding:4px 6px;border-radius:6px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hdr-toc-item:hover{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.09))}
.hdr-toc-item.lv2{padding-left:16px;color:var(--dsw-alias-label-secondary,#666)}
.hdr-toc-item.lv3{padding-left:28px;color:var(--dsw-alias-label-secondary,#777)}
.hdr-editor{width:100%;box-sizing:border-box;min-height:64vh;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:10px;padding:18px 20px;background:var(--dsw-alias-bg-base,transparent);color:inherit;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;line-height:1.7;resize:vertical;outline:none;white-space:pre-wrap;tab-size:2}
.hdr-editor:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
.hdr-dirty{color:var(--dsw-alias-state-warn-primary,#c98a00);font-weight:650}
`

function bytesFromBase64(text) {
  const binary = atob(String(text ?? ''))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

async function readJson(response) {
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload?.ok !== true) {
    throw new Error(payload?.error?.message ?? `请求失败（HTTP ${response.status}）`)
  }
  return payload
}

function formatSize(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '空文件'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1048576).toFixed(1)} MB`
}

function formatDate(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function wordStats(blocks) {
  let text = ''
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (typeof block?.text === 'string') text += ' ' + block.text
    if (Array.isArray(block?.items)) text += ' ' + block.items.map((item) => item?.text ?? '').join(' ')
  }
  const words = (text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length
  const chars = text.replace(/\s+/g, '').length
  return { words, chars, minutes: Math.max(1, Math.round(words / 220)) }
}

export function ReaderIcon(props) {
  const size = Number.isFinite(props?.size) ? props.size : 20
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }, [
    h('path', { key: 'a', d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5z' }),
    h('path', { key: 'b', d: 'M8 8h7M8 11h5' }),
  ])
}

export function ReaderPanel() {
  const [dir, setDir] = useState('')
  const [dirDraft, setDirDraft] = useState('')
  const [files, setFiles] = useState([])
  const [current, setCurrent] = useState('')
  const [blocks, setBlocks] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [query, setQuery] = useState('')
  const [fontSize, setFontSize] = useState(() => {
    try { return Number(window?.localStorage?.getItem(FONT_KEY)) || 17 } catch { return 17 }
  })
  const [wide, setWide] = useState(() => {
    try { return window?.localStorage?.getItem(WIDE_KEY) === '1' } catch { return false }
  })
  const [tocOpen, setTocOpen] = useState(false)
  const [progress, setProgress] = useState(0)
  const [mode, setMode] = useState('read')
  const [sourceText, setSourceText] = useState('')
  const [draft, setDraft] = useState('')
  const [dirty, setDirty] = useState(false)
  const [editable, setEditable] = useState(false)
  const [mtime, setMtime] = useState(0)
  const [saving, setSaving] = useState(false)
  const mainRef = useRef(null)

  const refresh = useCallback(async (nextDir) => {
    setError('')
    setLoading(true)
    try {
      if (typeof nextDir === 'string' && nextDir !== dir) {
        await readJson(await fetch(API_PREFIX + '/reader/dir', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: nextDir }),
        }))
        setDir(nextDir)
      }
      const payload = await readJson(await fetch(API_PREFIX + '/reader/list'))
      setDir(payload.dir ?? '')
      setDirDraft(payload.dir ?? '')
      setFiles(Array.isArray(payload.files) ? payload.files : [])
    } catch (err) {
      setError(err?.message ?? String(err))
    } finally {
      setLoading(false)
    }
  }, [dir])

  useEffect(() => { void refresh() }, [])

  useEffect(() => {
    try { window?.localStorage?.setItem(FONT_KEY, String(fontSize)) } catch { /* ignore */ }
  }, [fontSize])
  useEffect(() => {
    try { window?.localStorage?.setItem(WIDE_KEY, wide ? '1' : '0') } catch { /* ignore */ }
  }, [wide])

  useEffect(() => {
    if (!dirty) return undefined
    const onBeforeUnload = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const openFile = useCallback(async (name) => {
    setError('')
    setLoading(true)
    try {
      const payload = await readJson(await fetch(API_PREFIX + '/reader/file?name=' + encodeURIComponent(name)))
      const decoded = decodeArticleBytes(bytesFromBase64(payload.bytes))
      setCurrent(payload.name ?? name)
      setBlocks(parseArticle(decoded.text, payload.name ?? name))
      setSourceText(decoded.text)
      setDraft('')
      setDirty(false)
      setEditable(true)
      setMtime(Number(payload.mtime) || 0)
      setMode('read')
      setNonce((value) => value + 1)
      setProgress(0)
      mainRef.current?.scrollTo?.({ top: 0 })
    } catch (err) {
      setError(err?.message ?? String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  const openDropped = useCallback(async (file) => {
    if (!file || !isArticleFile(file.name)) {
      setError('只支持 .md 与 .txt 文件')
      return
    }
    setError('')
    setLoading(true)
    try {
      const buffer = await file.arrayBuffer()
      const decoded = decodeArticleBytes(buffer)
      setCurrent(file.name)
      setBlocks(parseArticle(decoded.text, file.name))
      setSourceText(decoded.text)
      setDraft('')
      setDirty(false)
      setEditable(false)
      setMtime(0)
      setMode('read')
      setNonce((value) => value + 1)
      setProgress(0)
      mainRef.current?.scrollTo?.({ top: 0 })
    } catch (err) {
      setError(err?.message ?? String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  const requestOpen = useCallback((name) => {
    if (dirty && !window.confirm('当前改动还没保存，确定切换文件吗？')) return
    void openFile(name)
  }, [dirty, openFile])

  const enterEdit = useCallback(() => {
    if (!editable) {
      setError('这个文件是拖进来的，没有磁盘路径，无法原地保存；请放进左侧文件夹后再打开编辑')
      return
    }
    setDraft(sourceText)
    setDirty(false)
    setMode('edit')
  }, [editable, sourceText])

  const cancelEdit = useCallback(() => {
    setDraft(sourceText)
    setDirty(false)
    setMode('read')
  }, [sourceText])

  const save = useCallback(async () => {
    if (!editable) {
      setError('这个文件没有磁盘路径，无法保存')
      return
    }
    setError('')
    setSaving(true)
    try {
      const payload = await readJson(await fetch(API_PREFIX + '/reader/file', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: current, content: draft, mtime }),
      }))
      setSourceText(draft)
      setBlocks(parseArticle(draft, current))
      setMtime(Number(payload.mtime) || 0)
      setDirty(false)
      setMode('read')
      setNonce((value) => value + 1)
    } catch (err) {
      setError(err?.message ?? String(err))
    } finally {
      setSaving(false)
    }
  }, [editable, current, draft, mtime])

  const filtered = query.trim() === ''
    ? files
    : files.filter((file) => file.name.toLowerCase().includes(query.trim().toLowerCase()))

  const headings = []
  blocks.forEach((block, index) => {
    if (block?.type === 'heading') headings.push({ index, level: block.level || 1, text: block.text || '' })
  })
  const stats = wordStats(blocks)

  const onScroll = () => {
    const node = mainRef.current
    if (!node) return
    const max = Math.max(1, node.scrollHeight - node.clientHeight)
    setProgress(Math.min(1, Math.max(0, node.scrollTop / max)))
  }

  const jump = (index) => {
    const node = mainRef.current?.querySelector?.('#hdr-h-' + index)
    if (node?.scrollIntoView) node.scrollIntoView({ block: 'start', behavior: 'smooth' })
    setTocOpen(false)
  }

  const children = [
    h('style', { key: 'css' }, READER_CSS),
    h('aside', { key: 'side', className: 'hdr-side' }, [
      h('div', { key: 'head', className: 'hdr-side-head' }, [
        h('div', { key: 'brand', className: 'hdr-brand' }, [
          h('span', { key: 't', className: 'hdr-title' }, '阅读台'),
          h('span', { key: 's', className: 'hdr-sub' }, loading ? '读取中…' : `${files.length} 篇`),
        ]),
        h('div', { key: 'dir', className: 'hdr-dir' }, dir || '还没指定文件夹'),
        h('div', { key: 'row', className: 'hdr-row' }, [
          h('input', {
            key: 'input',
            className: 'hdr-input',
            placeholder: '文件夹绝对路径',
            value: dirDraft,
            spellCheck: false,
            onChange: (event) => setDirDraft(event.target.value),
          }),
          h('button', {
            key: 'save',
            type: 'button',
            className: 'hdr-btn',
            disabled: loading,
            onClick: () => { void refresh(dirDraft.trim()) },
          }, '保存'),
        ]),
        h('div', { key: 'row2', className: 'hdr-row' }, [
          h('input', {
            key: 'q',
            className: 'hdr-input',
            placeholder: '搜索文件名',
            value: query,
            spellCheck: false,
            onChange: (event) => setQuery(event.target.value),
          }),
          h('button', {
            key: 'reload',
            type: 'button',
            className: 'hdr-btn ghost',
            disabled: loading,
            onClick: () => { void refresh() },
            title: '重新列出文件夹',
          }, '刷新'),
        ]),
      ]),
      h('div', { key: 'files', className: 'hdr-files' },
        filtered.length === 0
          ? h('div', { className: 'hdr-dir', style: { padding: '8px 9px' } },
            files.length === 0 ? '这个文件夹里没有 .md / .txt' : '没有匹配的文件')
          : filtered.map((file) => h('button', {
            key: file.name,
            type: 'button',
            className: 'hdr-file' + (file.name === current ? ' on' : ''),
            title: file.name,
            onClick: () => { requestOpen(file.name) },
          }, [
            h('span', { key: 'n', className: 'hdr-file-name' }, file.name),
            h('span', { key: 'm', className: 'hdr-file-meta' }, `${formatSize(file.size)} · ${formatDate(file.mtime)}`),
          ]))),
    ]),
    h('div', {
      key: 'main',
      className: 'hdr-main',
      ref: mainRef,
      onScroll,
      onDragOver: (event) => { event.preventDefault(); setDragging(true) },
      onDragLeave: () => setDragging(false),
      onDrop: (event) => {
        event.preventDefault()
        setDragging(false)
        const file = event.dataTransfer?.files?.[0]
        if (file) void openDropped(file)
      },
    }, [
      h('div', { key: 'progress', className: 'hdr-progress' }, h('i', { style: { width: `${Math.round(progress * 100)}%` } })),
      error ? h('div', { key: 'err', className: 'hdr-err' }, error) : null,
      blocks.length === 0
        ? h('div', { key: 'empty', className: 'hdr-empty' }, [
          h('div', { key: 't', style: { fontSize: 15, fontWeight: 650, color: 'var(--dsw-alias-label-primary,inherit)' } }, '把文章放进阅读台'),
          h('div', { key: 'd', style: { marginTop: 8 } }, '在左侧填一个文件夹，或直接拖 .md / .txt 进来。'),
          h('div', { key: 'k', style: { marginTop: 8, fontSize: 11.5 } }, '支持 UTF-8 / GBK；直接读写原文件（阅读时不改动，编辑后保存回原文件）。'),
        ])
        : [
          h('div', { key: 'toolbar', className: 'hdr-toolbar' }, [
            h('div', { key: 'grow', className: 'grow' }, [
              h('div', { key: 't', className: 'hdr-doc-title' }, articleTitle(current, blocks)),
              h('div', { key: 'm', className: 'hdr-doc-meta' },
                mode === 'edit'
                  ? (dirty ? '编辑中 · 未保存' : '编辑中')
                  : `${stats.words.toLocaleString()} 词 · 约 ${stats.minutes} 分钟 · ${stats.chars.toLocaleString()} 字符`),
            ]),
            h('div', { key: 'tools', className: 'hdr-tools' },
              mode === 'edit'
                ? [
                  h('button', { key: 'save', type: 'button', className: 'hdr-btn', title: '保存到原文件（⌘/Ctrl+S）', disabled: saving || !dirty, onClick: () => { void save() } }, saving ? '保存中…' : '保存'),
                  h('button', { key: 'cancel', type: 'button', className: 'hdr-btn ghost', title: '放弃改动，回到阅读', disabled: saving, onClick: cancelEdit }, '取消'),
                ]
                : [
                  h('button', { key: 'edit', type: 'button', className: 'hdr-btn ghost', title: editable ? '编辑这篇' : '拖进来的文件没有保存路径，无法编辑', disabled: !editable, onClick: enterEdit }, '编辑'),
                  h('button', { key: 'minus', type: 'button', className: 'hdr-btn ghost', title: '缩小字号', onClick: () => setFontSize((v) => Math.max(13, v - 1)) }, 'A−'),
                  h('button', { key: 'plus', type: 'button', className: 'hdr-btn ghost', title: '放大字号', onClick: () => setFontSize((v) => Math.min(24, v + 1)) }, 'A＋'),
                  h('button', { key: 'wide', type: 'button', className: 'hdr-btn ghost', title: '切换栏宽', onClick: () => setWide((v) => !v) }, wide ? '窄栏' : '宽栏'),
                  h('button', {
                    key: 'toc',
                    type: 'button',
                    className: 'hdr-btn ghost',
                    title: '章内大纲',
                    disabled: headings.length === 0,
                    onClick: () => setTocOpen((v) => !v),
                  }, '大纲'),
                ]),
          ]),
          mode === 'edit'
            ? h('div', { key: 'body', className: 'hdr-body wide', style: { maxWidth: '96ch' } }, [
              h('textarea', {
                key: 'editor',
                className: 'hdr-editor',
                value: draft,
                spellCheck: false,
                wrap: 'soft',
                onChange: (event) => { setDraft(event.target.value); setDirty(true) },
                onKeyDown: (event) => {
                  if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 's') {
                    event.preventDefault()
                    void save()
                  }
                },
              }),
            ])
            : h('article', {
              key: 'body',
              className: 'hdr-body' + (wide ? ' wide' : ''),
              'data-article': current,
              'data-nonce': nonce,
              style: { fontSize: `${fontSize}px` },
            }, [
              ...renderArticle(blocks, h),
            ]),
          (mode === 'read' && tocOpen && headings.length > 0)
            ? h('nav', { key: 'toc', className: 'hdr-toc' }, headings.map((item) => h('button', {
              key: item.index,
              type: 'button',
              className: 'hdr-toc-item' + (item.level === 2 ? ' lv2' : item.level >= 3 ? ' lv3' : ''),
              title: item.text,
              onClick: () => jump(item.index),
            }, item.text || '（空标题）')))
            : null,
        ],
      dragging ? h('div', { key: 'drop', className: 'hdr-drop' }, '松手打开') : null,
    ]),
  ]

  return h('div', { className: 'hdr-root', 'data-hover-dict-reader': '' }, children)
}
