// Pack format types (tomo-packs schema/pack.schema.json, schema/hatch.schema.json).
export type Lang = 'en' | 'zh' | 'ja'
export type I18n = Record<Lang, string>
export const pick = (t: I18n | undefined, lang: Lang): string => (t ? (t[lang] ?? t.en) : '')

export interface PackManifest {
  schema: number
  id: string
  name: I18n
  /** municipalities: 団体コード near the school (the school's own first), offered first in the Hatch's city question */
  school: { name: I18n; short: string; domain: string; country: string; municipalities?: string[] }
  version: string
  description?: I18n
  license: string
  publisher: { name: string; github: string }
  requires: { tomo: string; hermes: string }
  permissions: {
    network: string[]
    browser_origins: string[]
    personal_data: string[]
    /** Sites whose pages hold the student's personal data: Tomo shows them only headings and controls and asks before
     * sending any value read there. */
    personal_origins?: string[]
    /** What the student calls each personal-data site ({ "portal.example-u.ac.jp": "CampusSquare" }); optional, the
     * host name is shown otherwise. A separate map so `personal_origins` stays a plain list for older Tomo. */
    personal_names?: Record<string, string>
    /** The Hatch question whose answer can refuse reading personal data at all (e.g. grades_consent = never). */
    personal_consent?: { question: string; refuse: string[] }
    /** Pages of a personal-data site that the pack's skills may ask Tomo to keep (encrypted, shown in Memory, deleted
     * when they expire): `id` names the kind, `origin` is one of personal_origins. Older Tomo ignores it. */
    records?: PackRecordKind[]
    // Images that may be looked at on a personal_origins site, by path pattern ("*" = anything), e.g. a quiz's
    // figures: { "moodle{year}.example-u.ac.jp": ["/pluginfile.php/<any>/question/<any>"] }. Page screenshots never.
    content_images?: Record<string, string[]>
    computer_use: boolean
  }
  sources: { official: string[]; refresh?: Record<string, string> }
  skills?: string[]
  ui?: {
    // `record`: a kept-record kind whose latest copy is the topic page's status card (topics with one get a sidebar
    // entry; the others are in the pack overview). `prompts[].skill`: the skill that answers it, if not the topic's.
    quick_topics?: { id: string; icon: string; skill: string; record?: string; label: I18n; description: I18n; prompts: (I18n & { skill?: string })[] }[]
    quick_ask_suggestions?: { skill: string; text: I18n }[]
  }
}

export interface PackRecordKind {
  id: string
  origin: string
  label?: I18n
}

export type QuestionType = 'text' | 'longtext' | 'choice' | 'multi' | 'scale' | 'number' | 'municipality' | 'identifier' | 'login'

export interface HatchOption {
  value: string | number
  label: I18n
  when?: string
  examples?: string[]
}

export interface HatchQuestion {
  id: string
  section: string
  ask: 'setup' | 'later'
  type: QuestionType
  label: I18n
  why: I18n
  placeholder?: I18n
  options?: HatchOption[]
  allow_other?: boolean
  max_select?: number
  max_length?: number
  range?: [number, number]
  when?: string
  prefill_from?: { question: string; regex: string; group: number; prefix?: string; map?: Record<string, string> }
  variable?: string
  validate?: string
  aliases?: ('name' | 'furigana')[]
  origin?: string
  remember?: string
}

export interface Hatch {
  schema: number
  version: number
  sections: { id: string; title: I18n; intro?: I18n }[]
  questions: HatchQuestion[]
}

export type MultiAnswer = { values: (string | number)[]; other?: string }
export type IdentifierAnswer = Partial<Record<'name' | 'furigana', string>>
export type Answer = string | number | MultiAnswer | IdentifierAnswer
export type Answers = Record<string, Answer | undefined>

/**
 * Whether a host is a pack's site: the site itself or a subdomain of it. A site may stand for one site per year,
 * `moodle{year}.example-u.ac.jp` (a school that opens a new one every April): `{year}` matches four digits.
 * Twin of `_host_in` in plugins/tomo-privacy.
 */
export function hostMatches(host: string, origin: string): boolean {
  const h = host.toLowerCase(), o = origin.toLowerCase()
  if (!o.includes('{year}')) return h === o || h.endsWith('.' + o)
  const re = new RegExp(`(^|\\.)${o.split('{year}').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\d{4}')}$`)
  return re.test(h)
}

/** The name to show for a personal-data site (its pack name, else the host). */
export function personalSiteName(manifest: PackManifest | undefined, host: string): string {
  const names = manifest?.permissions.personal_names ?? {}
  // the site as written in the pack (moodle{year}.…) or a real host on it (moodle2026.…)
  const key = Object.keys(names).find((o) => o.toLowerCase() === host.toLowerCase() || hostMatches(host, o))
  return key ? names[key]! : host
}

/** Every personal-data site of a pack by its shown name (the one-time question and Settings list them). */
export function personalSiteNames(manifest: PackManifest | undefined): string[] {
  return [...new Set((manifest?.permissions.personal_origins ?? []).map((o) => personalSiteName(manifest, o)))]
}

/**
 * A pack's "What's new" lines in the student's language. A CHANGELOG line may start with `EN:` / `ZH:` / `JA:`
 * (one line per language, as the packs write it); lines without a prefix are shown in every language.
 */
export function notesFor(notes: string[], lang: Lang): string[] {
  const prefix = /^(EN|ZH|JA):\s*/
  const mine = notes.filter((n) => { const m = prefix.exec(n); return !m || m[1]!.toLowerCase() === lang })
  return mine.map((n) => n.replace(prefix, ''))
}
