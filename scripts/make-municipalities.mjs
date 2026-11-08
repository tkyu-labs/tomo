// Builds src/shared/data/municipalities.json from the official list of local government codes
// (総務省「都道府県コード及び市区町村コード」, https://www.soumu.go.jp/denshijiti/code.html, Excel file).
// Usage: node scripts/make-municipalities.mjs <codes.xlsx> [output.json]
// Every municipality plus the wards of designated cities (横浜市港北区 …); readings as katakana and Hepburn romaji
// without long-vowel marks (Tokyo, Shonan), so students can search in kanji, kana or romaji. Run again when the list
// changes (mergers are rare); no dependencies (the xlsx is unpacked with the system tar).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [xlsx, out = resolve(import.meta.dirname, '../src/shared/data/municipalities.json')] = process.argv.slice(2)
if (!xlsx) throw new Error('usage: node scripts/make-municipalities.mjs <codes.xlsx> [output.json]')

const dir = mkdtempSync(join(tmpdir(), 'tomo-muni-'))
try {
  execFileSync(process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', resolve(xlsx), '-C', dir])
  const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  const strings = [...readFileSync(join(dir, 'xl/sharedStrings.xml'), 'utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => decode([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('').replace(/<rPh[\s\S]*?<\/rPh>/g, '')))
  const sheet = (n) => [...readFileSync(join(dir, `xl/worksheets/sheet${n}.xml`), 'utf8').matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
    [...r[1].matchAll(/<c r="[A-Z]+\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[2] ?? '')?.[1] ?? ''
      return /t="s"/.test(c[1]) && v ? strings[Number(v)] : v
    }))
  const rows = [...sheet(1).slice(1), ...sheet(2).slice(1)]
  const seen = new Set()
  const entries = []
  for (const [code, pref, name, , kana] of rows) {
    if (!/^\d{6}$/.test(code ?? '') || !name || seen.has(code)) continue
    seen.add(code)
    const katakana = (kana ?? '').normalize('NFKC')
    entries.push([code, pref, name, katakana, romaji(katakana)])
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]))
  writeFileSync(out, JSON.stringify({
    source: '総務省「都道府県コード及び市区町村コード」 https://www.soumu.go.jp/denshijiti/code.html (政府標準利用規約 / CC BY 4.0 compatible)',
    fields: ['code', 'prefecture', 'name', 'kana', 'romaji'],
    entries,
  }) + '\n')
  console.log(`${entries.length} municipalities → ${out}`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

/** Katakana → Hepburn romaji without long-vowel marks (ou/uu/oo → o/u), lower case. */
function romaji(kana) {
  const two = { キャ: 'kya', キュ: 'kyu', キョ: 'kyo', シャ: 'sha', シュ: 'shu', ショ: 'sho', チャ: 'cha', チュ: 'chu', チョ: 'cho', ニャ: 'nya', ニュ: 'nyu', ニョ: 'nyo', ヒャ: 'hya', ヒュ: 'hyu', ヒョ: 'hyo', ミャ: 'mya', ミュ: 'myu', ミョ: 'myo', リャ: 'rya', リュ: 'ryu', リョ: 'ryo', ギャ: 'gya', ギュ: 'gyu', ギョ: 'gyo', ジャ: 'ja', ジュ: 'ju', ジョ: 'jo', ビャ: 'bya', ビュ: 'byu', ビョ: 'byo', ピャ: 'pya', ピュ: 'pyu', ピョ: 'pyo' }
  const one = { ア: 'a', イ: 'i', ウ: 'u', エ: 'e', オ: 'o', カ: 'ka', キ: 'ki', ク: 'ku', ケ: 'ke', コ: 'ko', サ: 'sa', シ: 'shi', ス: 'su', セ: 'se', ソ: 'so', タ: 'ta', チ: 'chi', ツ: 'tsu', テ: 'te', ト: 'to', ナ: 'na', ニ: 'ni', ヌ: 'nu', ネ: 'ne', ノ: 'no', ハ: 'ha', ヒ: 'hi', フ: 'fu', ヘ: 'he', ホ: 'ho', マ: 'ma', ミ: 'mi', ム: 'mu', メ: 'me', モ: 'mo', ヤ: 'ya', ユ: 'yu', ヨ: 'yo', ラ: 'ra', リ: 'ri', ル: 'ru', レ: 're', ロ: 'ro', ワ: 'wa', ヲ: 'o', ン: 'n', ガ: 'ga', ギ: 'gi', グ: 'gu', ゲ: 'ge', ゴ: 'go', ザ: 'za', ジ: 'ji', ズ: 'zu', ゼ: 'ze', ゾ: 'zo', ダ: 'da', ヂ: 'ji', ヅ: 'zu', デ: 'de', ド: 'do', バ: 'ba', ビ: 'bi', ブ: 'bu', ベ: 'be', ボ: 'bo', パ: 'pa', ピ: 'pi', プ: 'pu', ペ: 'pe', ポ: 'po', ヴ: 'vu' }
  let out = ''
  for (let i = 0; i < kana.length; i++) {
    const pair = kana.slice(i, i + 2)
    if (two[pair]) { out += two[pair]; i++; continue }
    const ch = kana[i]
    if (ch === 'ッ') { const next = two[kana.slice(i + 1, i + 3)] ?? one[kana[i + 1]] ?? ''; out += next.startsWith('ch') ? 't' : next[0] ?? ''; continue }
    if (ch === 'ー') continue
    out += one[ch] ?? ''
  }
  return out.replace(/ou|oo/g, 'o').replace(/uu/g, 'u')
}
