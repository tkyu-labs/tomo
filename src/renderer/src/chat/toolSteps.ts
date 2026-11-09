// The steps under an answer ("Skill · Browser · 5 steps"), in plain words for students: Tomo's own sentence per tool
// plus the call's main argument (a URL's host and path, a search query, a skill's title from the pack), never the tool
// name. Only the display changes: nothing here reaches the model. Arguments arrive masked ({{STUDENT_NUMBER}}); the
// caller unmasks them for the student's own screen.
import type { I18n } from '@shared/pack/types'

export interface ToolStep { id: string; name: string; done: boolean; seconds?: number | null; args?: Record<string, unknown> | null }

type T = (en: string, zh: string, ja: string) => I18n
const t: T = (en, zh, ja) => ({ en, zh, ja })

const str = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '')
const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** host + path, without scheme, query or session keys (portal.example-u.ac.jp/campusweb/campussquare.do). */
export function pageName(url: string): string {
  try {
    const u = new URL(url)
    const path = u.pathname === '/' ? '' : u.pathname
    return short(`${u.host}${path}`)
  } catch {
    return short(url)
  }
}

const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

/** The skill's title from the pack (metadata.tomo.title), else its folder name. */
function skillName(args: Record<string, unknown>, titles: Record<string, I18n>): I18n {
  const id = str(args.name).split('/')[0] ?? ''
  const title = titles[id]
  return title ?? { en: id, zh: id, ja: id }
}

/** One sentence for one step, in all three languages. */
export function stepText(step: Pick<ToolStep, 'name' | 'args'>, titles: Record<string, I18n> = {}): I18n {
  const a = step.args ?? {}
  switch (step.name) {
    case 'skills_list': return t('Looked at the skills Tomo can use', '查看 Tomo 会用的技能', 'Tomo が使えるスキルを確認しました')
    case 'skill_view': {
      const n = skillName(a, titles)
      return str(a.file_path)
        ? t(`Read the notes of the skill “${n.en}”`, `阅读技能「${n.zh}」的参考资料`, `スキル「${n.ja}」の資料を読みました`)
        : t(`Opened the skill “${n.en}”`, `打开技能「${n.zh}」`, `スキル「${n.ja}」を開きました`)
    }
    case 'browser_navigate': {
      const p = pageName(str(a.url))
      return t(`Opened ${p}`, `打开页面 ${p}`, `${p} を開きました`)
    }
    case 'browser_click': return t('Pressed a button on the page', '点击了页面上的按钮', 'ページのボタンを押しました')
    case 'browser_type': {
      const v = short(str(a.text), 32)
      return v ? t(`Typed “${v}” on the page`, `在页面上输入「${v}」`, `ページに「${v}」を入力しました`) : t('Typed on the page', '在页面上输入', 'ページに入力しました')
    }
    case 'browser_press': return t(`Pressed the ${str(a.key)} key`, `按下 ${str(a.key)} 键`, `${str(a.key)} キーを押しました`)
    case 'browser_scroll': return t('Scrolled the page', '滚动页面', 'ページをスクロールしました')
    case 'browser_back': return t('Went back one page', '返回上一页', '前のページに戻りました')
    case 'browser_snapshot': return t('Looked at the page layout', '查看页面结构', 'ページの構成を確認しました')
    case 'browser_console': return t('Read the page', '读取页面内容', 'ページの内容を読みました')
    case 'browser_get_images': return t('Looked at the images on the page', '查看页面上的图片', 'ページの画像を確認しました')
    case 'browser_vision': return t('Looked at the page', '看了一下页面', 'ページを見ました')
    case 'browser_dialog': return t('Answered a pop-up on the page', '处理页面上的弹窗', 'ページのダイアログに応答しました')
    case 'tomo_browser_close': return t('Closed the browser window', '关闭浏览器窗口', 'ブラウザウィンドウを閉じました')
    case 'web_search': {
      const q = short(str(a.query), 40)
      return t(`Searched the web for “${q}”`, `搜索「${q}」`, `「${q}」を検索しました`)
    }
    case 'web_extract': {
      const p = pageName(str(a.urls ?? a.url))
      return t(`Read ${p}`, `阅读网页 ${p}`, `${p} を読みました`)
    }
    case 'read_file': {
      const f = fileName(str(a.path))
      return t(`Read the file ${f}`, `阅读文件 ${f}`, `ファイル ${f} を読みました`)
    }
    case 'write_file': case 'patch': {
      const f = fileName(str(a.path))
      return t(`Saved the file ${f}`, `保存文件 ${f}`, `ファイル ${f} を保存しました`)
    }
    case 'search_files': return t('Searched in files', '在文件中查找', 'ファイルを検索しました')
    case 'terminal': return t('Ran a step on this computer', '在这台电脑上执行了一个操作', 'このコンピューターで処理を実行しました')
    case 'memory': {
      const act = str(a.action)
      return act === 'remove'
        ? t('Deleted a memory', '删除了一条记忆', '記憶を 1 件削除しました')
        : act === 'replace'
          ? t('Updated a memory', '更新了一条记忆', '記憶を 1 件更新しました')
          : t('Remembered something', '记下了一条信息', '情報を 1 件覚えました')
    }
    case 'clarify': return t('Asked you', '向你确认', 'あなたに確認しました')
    case 'todo': return t('Planned the steps', '整理了步骤', '手順を整理しました')
    case 'session_search': return t('Looked through earlier chats', '查找以前的对话', '以前のチャットを探しました')
    case 'vision_analyze': return t('Looked at an image', '查看图片', '画像を確認しました')
    case 'tomo_records_get': return t('Looked at information saved from a school system', '查看了从学校系统保存的资料', '学校のシステムから保存した情報を確認しました')
    case 'tomo_records_put': return t('Saved this page’s information for later', '保存了这个页面的资料，供之后使用', 'このページの情報を後で使えるよう保存しました')
    case 'tomo_records_list': return t('Checked what is saved from school systems', '查看了已保存的学校系统资料', '学校のシステムから保存した情報を確かめました')
    case 'tomo_private_add': {
      const l = str(a.label)
      return t(`Offered to hide your ${l}`, `建议遮盖你的${l}`, `${l}を隠すよう提案しました`)
    }
    default: return { en: step.name, zh: step.name, ja: step.name }
  }
}

/** The category in the folded line ("Skill · Browser"). */
export function stepGroup(name: string): I18n {
  if (name.startsWith('browser_') || name === 'tomo_browser_close') return t('Browser', '浏览器', 'ブラウザ')
  if (name === 'skill_view' || name === 'skills_list') return t('Skill', '技能', 'スキル')
  if (name.startsWith('web_')) return t('Web search', '网页搜索', 'Web 検索')
  if (name === 'memory' || name === 'session_search' || name.startsWith('tomo_records_')) return t('Memory', '记忆', 'メモリー')
  if (['read_file', 'write_file', 'patch', 'search_files', 'terminal'].includes(name)) return t('Files', '文件', 'ファイル')
  if (name === 'clarify') return t('Question', '询问', '確認')
  return t('Step', '步骤', 'ステップ')
}

/** Steps worth listing: an identical step right after itself is shown once (seconds added up). */
export function mergeSteps(steps: ToolStep[], key: (s: ToolStep) => string): ToolStep[] {
  const out: ToolStep[] = []
  for (const s of steps) {
    const prev = out.at(-1)
    if (prev && key(prev) === key(s)) {
      out[out.length - 1] = { ...prev, done: prev.done && s.done, seconds: (prev.seconds ?? 0) + (s.seconds ?? 0) }
    } else out.push(s)
  }
  return out
}

/** Only slow steps show their time; 0.0 s tells a student nothing. */
export const SLOW_STEP_S = 2
