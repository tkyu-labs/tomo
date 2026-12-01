// Questions from the engine: approvals (incl. tomo-privacy's one-time personal-data question) and clarify.
import { useState } from 'react'
import type { EngineRequest, PackSummary } from '@shared/ipc'
import { personalSiteName, personalSiteNames } from '@shared/pack/types'
import { yesNoChoices } from '@shared/clarify'
import { unmask } from '@shared/privacy/masker'
import { useCopy } from '../i18n'
import { Icon } from '../ui/Icon'

const PRIVACY = '[tomo-privacy]'

export function RequestDialog({ request, values, pack, onDone }: { request: EngineRequest; values: Record<string, string>; pack?: PackSummary; onDone: () => void }) {
  const c = useCopy()
  const answer = async (result: unknown) => {
    await window.tomo.respond(request.id, result)
    onDone()
  }
  if (request.method === 'clarify') return <ClarifyDialog request={request} onAnswer={answer} />
  const description = String(request.params.description ?? '')
  const privacy = description.includes(PRIVACY)
  const consent = privacy ? parseConsent(description.replace(PRIVACY, '').trim()) : null
  if (consent) return <ConsentDialog consent={consent} pack={pack} onAnswer={answer} />
  const add = privacy ? parsePrivateAdd(description.replace(PRIVACY, '').trim()) : null
  if (add) return <PrivateAddDialog add={add} onAnswer={answer} />
  const text = unmask(description.replace(PRIVACY, '').trim(), values)
  const tool = String(request.params.tool_name ?? '')
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal approval-modal" role="alertdialog" aria-modal="true" aria-labelledby="req-title" data-testid="approval-dialog">
        <div className="action-head">
          <div className="action-icon"><Icon name={privacy ? 'lock' : 'shield'} size={18} /></div>
          <div>
            <span className="eyebrow">{privacy ? c('Personal data', '个人数据', '個人データ') : c('Approval needed', '需要授权', '承認が必要')}</span>
            <h3 id="req-title">{privacy ? text : c('Tomo wants to run an action', 'Tomo 想执行一个操作', 'Tomo が操作を実行しようとしています')}</h3>
          </div>
        </div>
        {!privacy && (
          <div className="action-details">
            <div><span>{c('Action', '操作', '操作')}</span><strong>{tool || String(request.params.command ?? '')}</strong></div>
            <div><span>{c('Details', '详情', '詳細')}</span><strong>{text}</strong></div>
          </div>
        )}
        {request.burst && !privacy && (
          <p className="approval-meta" data-testid="burst-note">
            <Icon name="info" size={13} />
            {c('Tomo has asked you many times in the last 5 minutes.', '5 分钟内 Tomo 已经问了你很多次。', 'この 5 分間に何度も確認しています。')}
          </p>
        )}
        <div className="action-note">
          <Icon name="shield" size={16} />
          {privacy
            ? c('The real value is filled in on this computer only after you approve. The AI model never sees it.', '只有在你批准后，才会在这台电脑上填入真实值。AI 模型始终看不到它。', '承認した後にだけ、この端末で実際の値を入力します。AI モデルには見えません。')
            : c('Tomo will only perform the action shown above.', 'Tomo 只会执行上面显示的操作。', 'Tomo は上に表示された操作だけを行います。')}
        </div>
        <div className="modal-actions approval-actions">
          {request.burst && !privacy && (
            <button className="secondary pause-30" data-testid="approve-pause-30" onClick={() => void window.tomo.pauseApprovals(30).then(() => answer({ choice: 'once' }))}>
              {c("Allow and don't ask for 30 min", '允许，30 分钟内不再询问', '許可して 30 分間確認しない')}
            </button>
          )}
          <button className="secondary" data-testid="approval-deny" onClick={() => void answer({ choice: 'deny' })}>{c('Not now', '暂不', '今はしない')}</button>
          <button className="primary" data-testid="approval-allow" onClick={() => void answer({ choice: 'once' })}>
            <Icon name="check" size={15} />
            {c('Allow once', '允许一次', '今回だけ許可')}
          </button>
        </div>
      </div>
    </div>
  )
}

type PrivateAddRequest = { kind: 'private-add'; label: string; why: string }

function parsePrivateAdd(text: string): PrivateAddRequest | null {
  try {
    const v = JSON.parse(text) as Partial<PrivateAddRequest>
    return v.kind === 'private-add' && v.label ? { kind: 'private-add', label: String(v.label), why: String(v.why ?? '') } : null
  } catch {
    return null
  }
}

/**
 * The agent saw a personal detail that is not hidden yet and offers to save it. The student types the value here;
 * it goes to the encrypted store only (the agent and the model never get it) and is hidden from the next question on.
 */
function PrivateAddDialog({ add, onAnswer }: { add: PrivateAddRequest; onAnswer: (r: unknown) => Promise<void> }) {
  const c = useCopy()
  const [value, setValue] = useState('')
  const [isName, setIsName] = useState(false)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { await window.tomo.addPersonal(add.label, value, isName); await onAnswer({ choice: 'once' }) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal approval-modal" role="dialog" aria-modal="true" aria-labelledby="private-add-title" data-testid="approval-dialog" data-kind="private-add">
        <div className="action-head">
          <div className="action-icon"><Icon name="lock" size={18} /></div>
          <div>
            <span className="eyebrow">{c('Hide it from now on', '以后自动遮盖', '今後は自動で隠す')}</span>
            <h3 id="private-add-title">{c(`Add your ${add.label}?`, `要添加你的${add.label}吗？`, `${add.label}を追加しますか？`)}</h3>
          </div>
        </div>
        {add.why && <p className="modal-intro">{add.why}</p>}
        <p className="modal-intro">{c('Type it here once. It stays encrypted on this computer, the AI never sees it, and Tomo hides it wherever it appears from your next question on.', '在这里输入一次即可。它加密保存在这台电脑上，AI 看不到它；从下一个问题开始，无论它出现在哪里，Tomo 都会替你遮盖。', 'ここに一度入力するだけです。このコンピューターに暗号化して保存され、AI には見えません。次の質問から、どこに出てきても Tomo が隠します。')}</p>
        <input className="catalog-search-input" data-testid="private-add-value" value={value} autoFocus autoComplete="off" spellCheck={false} onChange={(e) => setValue(e.target.value)} />
        <label className="private-add-name"><input type="checkbox" checked={isName} onChange={(e) => setIsName(e.target.checked)} /> {c("It is a person's name", '这是一个人的名字', '人の名前です')}</label>
        <div className="modal-actions approval-actions">
          <button className="secondary" data-testid="approval-deny" onClick={() => void onAnswer({ choice: 'deny' })}>{c('Not now', '暂不', '今はしない')}</button>
          <button className="primary" data-testid="private-add-save" disabled={!value.trim() || busy} onClick={() => void save()}>
            <Icon name="check" size={15} />
            {c('Add', '添加', '追加')}
          </button>
        </div>
      </div>
    </div>
  )
}

type ConsentRequest = { kind: 'consent'; site: string }

function parseConsent(text: string): ConsentRequest | null {
  try {
    const v = JSON.parse(text) as Partial<ConsentRequest>
    return v.kind === 'consent' ? { kind: 'consent', site: String(v.site ?? '') } : null
  } catch {
    return null
  }
}

/**
 * tomo-privacy asks once whether Tomo may read personal data (grades, …) on the school's portal, when the Hatch never
 * asked. The answer is remembered (Settings → Privacy changes it); there is no question per item.
 */
function ConsentDialog({ consent, pack, onAnswer }: { consent: ConsentRequest; pack?: PackSummary; onAnswer: (r: unknown) => Promise<void> }) {
  const c = useCopy()
  // one answer covers every personal-data site of the pack (named here), not just the one being opened
  const names = personalSiteNames(pack?.manifest)
  const sites = names.length ? names : [personalSiteName(pack?.manifest, consent.site)]
  const en = sites.join(', ')
  const cjk = sites.join('、')
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal approval-modal" role="alertdialog" aria-modal="true" aria-labelledby="consent-title" data-testid="approval-dialog" data-kind="consent">
        <div className="action-head">
          <div className="action-icon"><Icon name="lock" size={18} /></div>
          <div>
            <span className="eyebrow">{c('Personal data', '个人数据', '個人データ')}</span>
            <h3 id="consent-title">{c('May Tomo read your personal information in your school\u2019s systems?', 'Tomo 可以读取你在学校系统里的个人信息吗？', '学校のシステムにあるあなたの個人情報を Tomo が読んでもよいですか？')}</h3>
          </div>
        </div>
        <p className="modal-intro">{c(
          `Grades, timetable and other records in ${en}, when a question needs them. Tomo reads them in the browser window you can see, and every answer that used them says so. Tomo asks only this once; you can change it in Settings → Privacy.`,
          `例如 ${cjk} 里的成绩、课表等记录，只在问题需要时读取。Tomo 在你看得见的浏览器窗口里读取，用到它们的回答都会注明。只问这一次，之后可以在设置 → 隐私里修改。`,
          `${cjk} の成績や時間割などの記録を、質問に必要なときに読みます。見えるブラウザで読み、使った回答にはそのことを表示します。確認はこの一度だけで、設定 → プライバシーでいつでも変更できます。`,
        )}</p>
        <div className="action-note">
          <Icon name="shield" size={16} />
          {c('Your name and student number are always replaced by placeholders before anything reaches the AI.', '你的姓名和学号在交给 AI 之前一律会被替换成占位符。', '氏名と学籍番号は、AI に届く前に必ずプレースホルダーに置き換えられます。')}
        </div>
        <div className="modal-actions approval-actions">
          <button className="secondary" data-testid="approval-deny" onClick={() => void onAnswer({ choice: 'deny' })}>{c("Don't allow", '不允许', '許可しない')}</button>
          <button className="primary" data-testid="approval-allow" onClick={() => void onAnswer({ choice: 'once' })}>
            <Icon name="check" size={15} />
            {c('Allow', '允许', '許可する')}
          </button>
        </div>
      </div>
    </div>
  )
}

type ClarifyQuestion = { qid: string; question: string; choices?: string[] | null }

/**
 * ClarifyRequestParams {questions:[{qid, question, choices}]} → ClarifyResult {answers: {qid: text}}; no answers = cancel.
 * Choices become buttons with an "Other…" field; a question without choices gets a text field, plus yes/no buttons
 * when it is clearly a yes/no question (the model is told to send choices, this is the safety net).
 */
function ClarifyDialog({ request, onAnswer }: { request: EngineRequest; onAnswer: (r: unknown) => Promise<void> }) {
  const c = useCopy()
  const questions = ((request.params as { questions?: ClarifyQuestion[] }).questions ?? []).filter((q) => q.qid)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const set = (qid: string, v: string) => setAnswers((a) => ({ ...a, [qid]: v }))
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" data-testid="clarify-dialog">
        <h2>{c('Tomo has a question', 'Tomo 有个问题', 'Tomo からの質問')}</h2>
        {questions.map((q) => {
          const given = q.choices?.filter((x) => x.trim()) ?? []
          const buttons = given.length ? given : yesNoChoices(q.question) ?? []
          const typed = !buttons.includes(answers[q.qid] ?? '')
          return (
            <div key={q.qid} className="hatch-question" data-testid="clarify-question">
              <label>{q.question}</label>
              {buttons.length > 0 && (
                <div className="hatch-options-chips" data-testid="clarify-choices">
                  {buttons.map((ch) => <button key={ch} className={`hatch-chip-btn ${answers[q.qid] === ch ? 'selected' : ''}`} onClick={() => set(q.qid, ch)}>{ch}</button>)}
                </div>
              )}
              <input
                className="catalog-search-input clarify-other"
                data-testid="clarify-text"
                value={typed ? answers[q.qid] ?? '' : ''}
                placeholder={buttons.length ? c('Other…', '其他…', 'その他…') : ''}
                onChange={(e) => set(q.qid, e.target.value)}
              />
            </div>
          )
        })}
        <div className="modal-actions">
          <button className="secondary" onClick={() => void onAnswer({})}>{c('Skip', '跳过', 'スキップ')}</button>
          <button className="primary" disabled={questions.some((q) => !answers[q.qid]?.trim())} onClick={() => void onAnswer({ answers })}>{c('Send', '发送', '送信')}</button>
        </div>
      </div>
    </div>
  )
}
