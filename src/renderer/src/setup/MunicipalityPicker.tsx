// "Where do you live": a search over Japan's municipalities (kanji, kana or romaji) with the school pack's nearby
// ones offered first. Stores 都道府県 + 市区町村 (神奈川県藤沢市, or 神奈川県横浜市港北区 — a ward or just the city).
import { useMemo, useState } from 'react'
import { municipalityByCode, municipalityLabel, searchMunicipalities, type Municipality } from '@shared/municipalities'
import type { Lang } from '@shared/pack/types'
import { Icon } from '../ui/Icon'

export function MunicipalityPicker({ id, value, onChange, nearby, lang }: {
  id: string
  value: string | undefined
  onChange: (v: string | undefined) => void
  nearby?: string[]
  lang: Lang
}) {
  const [query, setQuery] = useState('')
  const t = (en: string, zh: string, ja: string) => ({ en, zh, ja })[lang]
  const suggestions = useMemo(() => (nearby ?? []).map(municipalityByCode).filter((m): m is Municipality => !!m), [nearby])
  const results = useMemo(() => searchMunicipalities(query), [query])
  const list = query.trim() ? results : suggestions

  if (value) {
    return (
      <div className="municipality-chosen" data-testid="municipality-chosen">
        <Icon name="check" size={13} />
        <strong lang="ja">{value}</strong>
        <button className="link-button inline" data-testid="municipality-change" onClick={() => { onChange(undefined); setQuery('') }}>{t('Change', '更改', '変更')}</button>
      </div>
    )
  }
  return (
    <div className="municipality-picker">
      <input id={id} className="catalog-search-input" data-testid="municipality-search" value={query} autoComplete="off" spellCheck={false}
        placeholder={t('Search: Fujisawa, ふじさわ, 藤沢…', '搜索：藤沢、ふじさわ、fujisawa…', '検索：藤沢、ふじさわ、fujisawa…')} onChange={(e) => setQuery(e.target.value)} />
      {/* fixed-height note and list: typing changes what they hold, never the height of the page (no jumping) */}
      <span className="hatch-note municipality-note">
        {query.trim()
          ? results.length === 0 ? t('No municipality with that name. Try kana or romaji.', '没有找到这个名称，试试用假名或罗马字搜索。', '該当する市区町村がありません。かなやローマ字でも検索できます。') : ' '
          : suggestions.length > 0 ? t('Near your school', '学校附近', '学校の近く') : ' '}
      </span>
      <div className="municipality-results" role="listbox" data-testid="municipality-results">
        {list.map((m) => (
          <button key={m.code} role="option" aria-selected={false} className="hatch-chip-btn" data-code={m.code} onClick={() => onChange(municipalityLabel(m))}>
            <span lang="ja">{m.name}</span><small lang="ja">{m.prefecture}</small>
          </button>
        ))}
      </div>
    </div>
  )
}
