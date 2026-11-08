// Japan's municipalities (and the wards of designated cities) for the Hatch's "where do you live" question: picked from
// the official list instead of typed, so the name is exact (藤沢市, not 藤泽) and Tomo finds the right city office.
// Data: src/shared/data/municipalities.json, built by scripts/make-municipalities.mjs from 総務省's code list.
import data from './data/municipalities.json'

export interface Municipality {
  /** 団体コード (6 digits) */
  code: string
  prefecture: string
  /** 藤沢市, 横浜市港北区, 千代田区 … */
  name: string
  kana: string
  /** Hepburn without long vowels (fujisawashi) */
  romaji: string
}

export const MUNICIPALITIES: Municipality[] = (data.entries as string[][]).map(([code, prefecture, name, kana, romaji]) => ({
  code: code!, prefecture: prefecture!, name: name!, kana: kana!, romaji: romaji!,
}))
const byCode = new Map(MUNICIPALITIES.map((m) => [m.code, m]))

/** What the Hatch stores (and USER.md says): prefecture + municipality, e.g. 神奈川県藤沢市. Never more than that. */
export const municipalityLabel = (m: Municipality) => `${m.prefecture}${m.name}`
export const municipalityByCode = (code: string) => byCode.get(code)

const toKatakana = (s: string) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
const romajiKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '').replace(/ou|oo/g, 'o').replace(/uu/g, 'u')

// a city before its wards, wards before towns and villages, when they match equally well
const kindRank = (m: Municipality) => (m.name.endsWith('市') ? 0 : m.name.endsWith('区') ? 1 : 2)

/**
 * Municipalities matching what the student typed, in kanji (藤沢, 神奈川 藤沢), kana (ふじさわ) or romaji (fujisawa,
 * Fujisawa-shi): names that start with it first, then the rest; several words must all match (prefecture and city).
 */
export function searchMunicipalities(query: string, limit = 8): Municipality[] {
  const words = query.normalize('NFKC').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const scored: [number, Municipality][] = []
  for (const m of MUNICIPALITIES) {
    const full = municipalityLabel(m)
    let worst = 0
    for (const q of words) {
      const kana = toKatakana(q)
      const roma = romajiKey(q)
      let score = -1
      if (m.name.startsWith(q) || full.startsWith(q) || m.prefecture.startsWith(q)) score = 0
      else if (m.kana.startsWith(kana) || (roma.length >= 2 && m.romaji.startsWith(roma))) score = 1
      else if (full.includes(q) || (kana.length >= 2 && m.kana.includes(kana)) || (roma.length >= 3 && m.romaji.includes(roma))) score = 2
      if (score < 0) { worst = -1; break }
      worst = Math.max(worst, score)
    }
    if (worst >= 0) scored.push([worst, m])
  }
  return scored.sort((a, b) => a[0] - b[0] || kindRank(a[1]) - kindRank(b[1]) || a[1].code.localeCompare(b[1].code)).slice(0, limit).map(([, m]) => m)
}
