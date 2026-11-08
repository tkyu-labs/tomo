import { describe, expect, it } from 'vitest'
import { MUNICIPALITIES, municipalityByCode, municipalityLabel, searchMunicipalities } from './municipalities'

const names = (q: string) => searchMunicipalities(q).map(municipalityLabel)

describe('municipalities', () => {
  it('holds the official list: municipalities, Tokyo wards and designated-city wards', () => {
    expect(MUNICIPALITIES.length).toBeGreaterThan(1800)
    expect(municipalityLabel(municipalityByCode('142051')!)).toBe('神奈川県藤沢市')
    expect(municipalityByCode('141003')?.name).toBe('横浜市') // the city itself
    expect(municipalityByCode('141101')?.name).toBe('横浜市戸塚区') // and its wards
    expect(municipalityByCode('131016')?.name).toBe('千代田区')
  })
  it('finds a city by kanji, kana, romaji, or prefecture and city', () => {
    for (const q of ['藤沢', 'ふじさわ', 'フジサワ', 'fujisawa', 'Fujisawa-shi', '神奈川 藤沢', '神奈川県藤沢市']) expect(names(q)[0], q).toBe('神奈川県藤沢市')
    expect(names('tokyo').length).toBeGreaterThan(0)
  })
  it('keeps same-named cities apart by prefecture, and offers a designated city and its wards', () => {
    expect(names('府中')).toEqual(expect.arrayContaining(['東京都府中市', '広島県府中市']))
    expect(names('横浜')[0]).toBe('神奈川県横浜市')
    expect(names('横浜 鶴見')[0]).toBe('神奈川県横浜市鶴見区')
    expect(names('chigasaki')[0]).toBe('神奈川県茅ヶ崎市')
  })
  it('finds nothing for nonsense and nothing for an empty query', () => {
    expect(names('zzzz')).toEqual([])
    expect(names('  ')).toEqual([])
  })
})
