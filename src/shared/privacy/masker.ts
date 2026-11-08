// Identifier masking, TypeScript twin of plugins/tomo-privacy/masking.py (same rules, same shared test cases in
// test/fixtures/masking-cases.json). Used by the main process before `prompt.submit` and on every gateway event
// before logging; the renderer only unmasks for display.

export interface IdentifierEntry {
  /** Placeholder variable, e.g. STUDENT_NUMBER. */
  name: string
  values: string[]
  kind?: 'id' | 'name'
  label?: string
  /** names: each spelling by its field (name / furigana), so an empty field never shifts the others */
  parts?: Record<string, string>
  /** added by the student in "About you" (not a Hatch question): what it is, in the student's words */
  custom?: { label: string }
}

export const PLACEHOLDER_RE = /\{\{([A-Z][A-Z0-9_]*)\}\}/g
const SPACE = '[\\s\\u3000]*'
const LATIN_SEP = '[\\s\\u3000]*[,\\uFF0C]?[\\s\\u3000]*'
const ALNUM_EDGE = '0-9A-Za-z\\uFF10-\\uFF19\\uFF21-\\uFF3A\\uFF41-\\uFF5A'
const HAN = '\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\u3005'
// A name part on its own that is short (one kanji, up to two letters) or in kana only counts with a form of address.
const HONORIFIC = '(?=[\\s\\u3000]*(?:さん|さま|様|くん|君|ちゃん|先生|せんせい|氏|殿|同学|同學|老师|老師)|[\\s\\u3000-]*(?:san|sama|kun|chan|sensei)(?![A-Za-z]))'

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const isLatin = (s: string) => /^[0-9A-Za-z'.-]+$/.test(s)
const isHan = (s: string) => new RegExp(`^[${HAN}]+$`).test(s)

function fullwidth(ch: string): string {
  const code = ch.codePointAt(0)!
  return code >= 0x21 && code <= 0x7e && /[0-9A-Za-z]/.test(ch) ? String.fromCodePoint(code + 0xfee0) : ch
}

/** Hiragana ⇄ katakana (ふりがな and フリガナ are the same name). */
function otherKana(ch: string): string {
  const code = ch.codePointAt(0)!
  if (code >= 0x3041 && code <= 0x3096) return String.fromCodePoint(code + 0x60)
  if (code >= 0x30a1 && code <= 0x30f6) return String.fromCodePoint(code - 0x60)
  return ch
}

function charClass(ch: string): string {
  const variants = new Set([ch, ch.normalize('NFKC'), fullwidth(ch), otherKana(ch)])
  if (variants.size === 1) return escape(ch)
  return '(?:' + [...variants].sort((a, b) => b.length - a.length).map(escape).join('|') + ')'
}

const chars = (s: string) => [...s].map(charClass).join('')

/**
 * Family and given name of one spelling: one space → "family given"; no space and kanji only → the first character is
 * the family name (Chinese names); several spaces (names without a family name) or anything else → not split.
 */
export function nameParts(value: string): { family: string; given: string } | null {
  const tokens = value.normalize('NFKC').trim().split(/[\s\u3000]+/).filter(Boolean)
  if (tokens.length === 2) return { family: tokens[0]!, given: tokens[1]! }
  if (tokens.length === 1 && isHan(tokens[0]!) && [...tokens[0]!].length >= 2) return { family: [...tokens[0]!][0]!, given: [...tokens[0]!].slice(1).join('') }
  return null
}

/** Every placeholder an identifier list can produce: each name also has _FAMILY / _GIVEN when it can be split. */
export function placeholderNames(identifiers: IdentifierEntry[]): string[] {
  return identifiers.flatMap((i) => (i.kind === 'name' && nameParts(i.parts?.name || i.values[0] || '') ? [i.name, `${i.name}_FAMILY`, `${i.name}_GIVEN`] : [i.name]))
}

/** What a placeholder stands for, for the agent: only the details the student added (their own words, never a value). */
export function placeholderLabels(identifiers: IdentifierEntry[]): Record<string, string> {
  return Object.fromEntries(identifiers.filter((i) => i.custom).map((i) => [i.name, i.custom!.label]))
}

/** Real values for display, derived parts included (the renderer unmasks with them). */
export function displayValues(identifiers: IdentifierEntry[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const i of identifiers) {
    const shown = i.parts?.name || i.values[0] || ''
    out[i.name] = shown
    const parts = i.kind === 'name' ? nameParts(shown) : null
    if (parts) { out[`${i.name}_FAMILY`] = parts.family; out[`${i.name}_GIVEN`] = parts.given }
  }
  return out
}

/** The pattern for a name part on its own, guarded so that it does not hit inside other words. */
function partPattern(part: string): string {
  const n = [...part].length
  if (isLatin(part)) return `(?<![${ALNUM_EDGE}])${chars(part)}(?![${ALNUM_EDGE}])` + (n <= 2 ? HONORIFIC : '')
  if (isHan(part) && n >= 2) return `(?<![${HAN}])${chars(part)}(?![${HAN}])`
  return chars(part) + HONORIFIC // one kanji, kana, anything else
}

export class Masker {
  private patterns: [RegExp, string][] = []
  private byName = new Map<string, IdentifierEntry>()
  private derived = new Map<string, string>()

  constructor(readonly identifiers: IdentifierEntry[]) {
    // [length of the text it matches, priority (full names first), pattern, placeholder]
    const rules: [number, number, string, string][] = []
    for (const ident of identifiers) {
      this.byName.set(ident.name, ident)
      const first = ident.kind === 'name' ? nameParts(ident.parts?.name || ident.values[0] || '') : null
      if (first) { this.derived.set(`${ident.name}_FAMILY`, first.family); this.derived.set(`${ident.name}_GIVEN`, first.given) }
      for (const raw of ident.values) {
        const value = (raw ?? '').normalize('NFKC').trim()
        if ([...value.replace(/[\s\u3000]+/g, '')].length < 2) continue // a single character would mask half the conversation
        if (ident.kind !== 'name') {
          rules.push([[...value].length, 0, `(?<![${ALNUM_EDGE}])${chars(value)}(?![${ALNUM_EDGE}])`, `{{${ident.name}}}`])
          continue
        }
        const tokens = value.split(/[\s\u3000]+/).filter(Boolean)
        const latin = tokens.every(isLatin)
        const len = [...tokens.join('')].length
        rules.push([len, 0, tokens.map(chars).join(latin ? LATIN_SEP : SPACE), `{{${ident.name}}}`])
        if (latin && tokens.length === 2) rules.push([len, 0, [...tokens].reverse().map(chars).join(LATIN_SEP), `{{${ident.name}}}`])
        const parts = nameParts(value)
        if (parts) {
          rules.push([[...parts.family].length, 1, partPattern(parts.family), `{{${ident.name}_FAMILY}}`])
          rules.push([[...parts.given].length, 1, partPattern(parts.given), `{{${ident.name}_GIVEN}}`])
        }
      }
    }
    rules.sort((a, b) => b[0] - a[0] || a[1] - b[1])
    for (const [, , pattern, placeholder] of rules) this.patterns.push([new RegExp(pattern, 'giu'), placeholder])
  }

  mask(text: string): string {
    if (!text) return text
    for (const [re, placeholder] of this.patterns) text = text.replace(re, placeholder)
    return text
  }

  /** Masks every string inside arrays / plain objects (keys included). */
  maskAny<T>(value: T): T {
    if (typeof value === 'string') return this.mask(value) as T
    if (Array.isArray(value)) return value.map((v) => this.maskAny(v)) as T
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value)) out[this.mask(k)] = this.maskAny(v)
      return out as T
    }
    return value
  }

  valueOf(name: string): string | undefined {
    return this.byName.get(name)?.values[0] ?? this.derived.get(name)
  }

  names(): string[] {
    return [...this.byName.keys()]
  }
}

/** Replace known placeholders with real values (display only). Unknown or altered placeholders stay visible. */
export function unmask(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER_RE, (m, name: string) => values[name] ?? m)
}

/**
 * Unmasks a token stream whose chunks may split a placeholder ("{{STUD" + "ENT_NUMBER}}"). Holds back a trailing
 * fragment that could still become a placeholder and releases it once it is complete or clearly is not one.
 */
export class StreamUnmasker {
  private pending = ''

  constructor(private readonly values: Record<string, string>) {}

  push(chunk: string): string {
    const text = this.pending + chunk
    const cut = this.holdFrom(text)
    this.pending = text.slice(cut)
    return unmask(text.slice(0, cut), this.values)
  }

  flush(): string {
    const rest = unmask(this.pending, this.values)
    this.pending = ''
    return rest
  }

  private holdFrom(text: string): number {
    const open = text.lastIndexOf('{')
    if (open < 0) return text.length
    const start = open > 0 && text[open - 1] === '{' ? open - 1 : open
    const tail = text.slice(start)
    // A possible placeholder prefix: "{", "{{", "{{NAME", "{{NAME}" — hold it; anything else is released.
    if (/^\{(\{[A-Z0-9_]*\}?)?$/.test(tail) && tail.length <= 64) return start
    return text.length
  }
}
