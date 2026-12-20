import type MarkdownIt from 'markdown-it'
import type Renderer from 'markdown-it/lib/renderer.mjs'
import type { RenderRule } from 'markdown-it/lib/renderer.mjs'
import type Token from 'markdown-it/lib/token.mjs'

/**
 * 自动兼容 Typora 风格的 $$ 多行公式，并包裹美化容器。
 *
 * - 已使用 aligned/align/gather 等布局环境时，保持原内容
 * - 未使用布局环境但存在顶层物理分行时，自动转为 aligned
 * - 命中布局环境或矩阵环境时，包裹推导块样式
 *
 * 分组时同时跟踪 \begin/\end、\left/\right、花括号，避免把
 * `\left[ ... \right]` 这类跨行结构拆进 aligned 的不同行
 * （否则 MathJax 会报 Missing \right，页面上只剩黄色 TeX 原文）。
 */
const LAYOUT_ENV_RE =
  /\\begin\{(?:aligned\*?|align\*?|gather(?:ed)?\*?|cases|split|multline\*?|array)\}/

const DECORATED_ENV_RE =
  /\\begin\{(?:aligned\*?|align\*?|gather(?:ed)?\*?|cases|split|multline\*?|[pbvVB]?matrix\*?|smallmatrix|array)\}/

const GROUP_TOKEN_RE =
  /\\begin\{[^}]+\}|\\end\{[^}]+\}|\\left\s*(?:\\.|\S)|\\right\s*(?:\\.|\S)|\\[{}]|[{}]/g

const TOP_LEVEL_BREAK_RE = /(?:\\\\)+\s*$/

/** 行末未写完：等号、二元运算、左括号等，下一物理行仍属于同一公式 */
const CONTINUATION_END_RE =
  /(?:[=+*,]|\\(?:times|cdot|oplus|otimes|oslash|pm|mp|to|rightarrow|Rightarrow|implies|iff|leq|geq|neq|approx|equiv|in)|[_^]|[({\[])\s*$/

/** 下一行明显是当前分组的续写，而不是 Typora 的新推导行 */
const CONTINUATION_START_RE = /^(?:\\left|\\begin|\\right|\\end|[)\]}])/

function depthDelta(line: string): number {
  let delta = 0
  for (const token of line.matchAll(GROUP_TOKEN_RE)) {
    const t = token[0]
    if (t.startsWith('\\begin') || t.startsWith('\\left') || t === '{') delta += 1
    else if (t.startsWith('\\end') || t.startsWith('\\right') || t === '}') delta -= 1
  }
  return delta
}

function flushRow(current: string[]): string {
  return current.join('\n').replace(TOP_LEVEL_BREAK_RE, '').trim()
}

export function splitTopLevelRows(content: string): string[] {
  const rows: string[] = []
  let depth = 0
  let current: string[] = []
  const lines = content
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    current.push(line)
    depth += depthDelta(line)
    if (depth < 0) depth = 0

    const joined = current.join('\n')
    const explicitBreak = TOP_LEVEL_BREAK_RE.test(line)
    const next = lines[i + 1]
    const shouldContinue =
      depth > 0 ||
      (!explicitBreak && CONTINUATION_END_RE.test(joined)) ||
      (!explicitBreak && !!next && CONTINUATION_START_RE.test(next))

    if (!shouldContinue) {
      rows.push(flushRow(current))
      current = []
    }
  }

  if (current.length) rows.push(flushRow(current))
  return rows.filter(Boolean)
}

export function normalizeMathBlock(content: string): string {
  const trimmed = content.trim()
  if (LAYOUT_ENV_RE.test(trimmed)) return trimmed

  const rows = splitTopLevelRows(trimmed)
  if (rows.length < 2) return rows[0] ?? trimmed

  return `\\begin{aligned}\n${rows.map((row) => `& ${row}`).join(' \\\\\n')}\n\\end{aligned}`
}

function isDeriveBlock(content: string): boolean {
  return DECORATED_ENV_RE.test(content.trim()) || splitTopLevelRows(content).length > 1
}

/**
 * markdown-it-mathjax3 不允许 `$ 公式 $`（$ 后紧跟空格）。
 * VSCode / Typora 常用这种写法，这里在解析前去掉定界符内侧空格。
 */
export function relaxInlineMathSpaces(src: string): string {
  return src.replace(
    /(?<!\$)\$(?!\$)[ \t]+([^$\n]+?)[ \t]+\$(?!\$)/g,
    (_m, content: string) => `$${content.trim()}$`,
  )
}

export function mathDeriveBlockPlugin(md: MarkdownIt): void {
  md.core.ruler.before('normalize', 'relax_inline_math_spaces', (state) => {
    state.src = relaxInlineMathSpaces(state.src)
  })

  const defaultRender = md.renderer.rules.math_block as RenderRule | undefined
  if (!defaultRender) return

  md.renderer.rules.math_block = (
    tokens: Token[],
    idx: number,
    options: MarkdownIt['options'],
    env: unknown,
    self: Renderer,
  ) => {
    const token = tokens[idx]
    const content = token.content ?? ''
    const normalizedContent = normalizeMathBlock(content)

    token.content = normalizedContent
    const html = (() => {
      try {
        return defaultRender(tokens, idx, options, env, self)
      } finally {
        token.content = content
      }
    })()

    if (!isDeriveBlock(normalizedContent)) return html
    return `<div class="math-derive-block"><div class="math-derive-block__inner">${html}</div></div>\n`
  }
}
