// The school pack's own pages: a quick topic's status page (its kept record as a card, and questions to ask) and the
// pack overview (every skill with its example questions). A question opens a new chat with it in the message box.
import { useEffect, useState } from 'react'
import type { KeptRecordView, PackSummary } from '@shared/ipc'
import { pick } from '@shared/pack/types'
import { useCopy, useLocale } from './i18n'
import { Icon } from './ui/Icon'
import { RecordBlocks } from './ui/RecordBlocks'

type Ask = (text: string, topicId?: string) => void

const DATE_LOCALE = { en: 'en-US', zh: 'zh-CN', ja: 'ja-JP' } as const

function AskList({ questions, onAsk, topicId }: { questions: string[]; onAsk: Ask; topicId?: string }) {
  const c = useCopy()
  if (!questions.length) return null
  return (
    <section className="topic-ask">
      <h2>{c('Ask Tomo', '问 Tomo', 'Tomo に聞く')}</h2>
      <div className="topic-ask-list">
        {questions.map((q) => (
          <button key={q} data-testid="ask-question" onClick={() => onAsk(q, topicId)}>
            <Icon name="chat" size={14} />
            <span>{q}</span>
            <Icon name="chevron" size={13} />
          </button>
        ))}
      </div>
    </section>
  )
}

/** A quick topic as a status page: header, the latest kept record of its kind as a card (or an empty state), questions. */
export function TopicPage({ pack, topicId, values, onAsk }: { pack?: PackSummary; topicId: string; values: Record<string, string>; onAsk: Ask }) {
  const c = useCopy()
  const { locale } = useLocale()
  const topic = pack?.manifest.ui?.quick_topics?.find((t) => t.id === topicId)
  const [records, setRecords] = useState<KeptRecordView[] | null>(null)
  useEffect(() => { if (topic?.record) void window.tomo.keptRecords().then(setRecords) }, [topic?.record])
  if (!pack || !topic) return null
  const questions = topic.prompts.map((p) => pick(p, locale))
  // newest copy of this topic's record kind (Tomo keeps one per period; the latest read is the one to show)
  const record = records?.filter((r) => r.kind === topic.record).sort((a, b) => b.readAt.localeCompare(a.readAt))[0]
  const day = (iso: string) => new Date(iso).toLocaleDateString(DATE_LOCALE[locale], { month: 'short', day: 'numeric' })
  return (
    <main className="standalone-page product-page" data-testid="topic-page">
      <header className="page-header">
        <div>
          <span>{pick(pack.manifest.name, locale)}</span>
          <h1>{pick(topic.label, locale)}</h1>
          <p>{pick(topic.description, locale)}</p>
        </div>
      </header>
      <div className="page-body topic-page-body">
        {topic.record && records !== null && (
          <section className="topic-record-card" data-testid="topic-card">
            {record ? (
              <>
                <div className="topic-record-head">
                  <strong lang="ja">{record.label ? pick(record.label, locale) : record.kind}</strong>
                  <span className="local-only"><Icon name="lock" size={12} />{c('On this computer', '本地', '端末内')}</span>
                </div>
                <div className="topic-record-body" lang="ja"><RecordBlocks blocks={record.blocks} values={values} /></div>
                <div className="topic-card-foot" data-testid="topic-card-source">
                  <span>{c(`From ${record.system} · `, `来自 ${record.system} · `, `${record.system} より · `)}<span lang="ja">{record.period}</span>{c(` · read ${day(record.readAt)}`, ` · ${day(record.readAt)}读取`, ` · ${day(record.readAt)}に読み取り`)}</span>
                  <button className="secondary" data-testid="topic-card-again" onClick={() => void window.tomo.readRecordAgain(record.id).then(() => onAsk(questions[0] ?? '', topicId))}>
                    <Icon name="refresh" size={13} />{c('Read again', '重新读取', '読み直す')}
                  </button>
                </div>
              </>
            ) : (
              <div className="topic-card-empty" data-testid="topic-card-empty">
                <p>{c('Tomo has not read this yet. Ask, and it reads it in a browser window you can see.', '还没有读取过。问一下，Tomo 会在你看得见的浏览器窗口里读取。', 'まだ読み取っていません。質問すると、見えるブラウザで読み取ります。')}</p>
                <button className="primary" onClick={() => onAsk(questions[0] ?? '', topicId)}>{c('Read it now', '现在读取', '今すぐ読み取る')}</button>
              </div>
            )}
          </section>
        )}
        <AskList questions={questions} onAsk={onAsk} topicId={topicId} />
      </div>
    </main>
  )
}

/** Everything the pack can do: each skill (title, summary) with the pack's example questions it answers. */
export function PackOverview({ pack, onAsk }: { pack?: PackSummary; onAsk: Ask }) {
  const c = useCopy()
  const { locale } = useLocale()
  if (!pack) return null
  const ui = pack.manifest.ui
  const questions = (skill: string) => [...new Set([
    ...(ui?.quick_topics ?? []).flatMap((t) => t.prompts.filter((p) => (p.skill ?? t.skill) === skill).map((p) => pick(p, locale))),
    ...(ui?.quick_ask_suggestions ?? []).filter((q) => q.skill === skill).map((q) => pick(q.text, locale)),
  ])]
  const skills = pack.manifest.skills ?? Object.keys(pack.skillTitles ?? {})
  return (
    <main className="standalone-page product-page" data-testid="pack-overview">
      <header className="page-header">
        <div>
          <span>{pick(pack.manifest.name, locale)}</span>
          <h1>{c('What this pack can do', '这个能力包能做什么', 'このパックでできること')}</h1>
          <p>{c('Pick a question to start a new chat with it; you can change it before sending.', '点一个问题，就会带着它开始新对话；发送前可以修改。', '質問を選ぶと、その質問を入れて新しい会話を始めます。送信前に変更できます。')}</p>
        </div>
      </header>
      <div className="page-body pack-overview-body">
        {skills.map((id) => (
          <section className="pack-overview-skill" key={id} data-testid="overview-skill">
            <h2>{pack.skillTitles?.[id] ? pick(pack.skillTitles[id], locale) : id}</h2>
            {pack.skillSummaries?.[id] && <p>{pick(pack.skillSummaries[id], locale)}</p>}
            {questions(id).length > 0 && (
              <div className="prompt-chips">
                {questions(id).map((q) => (
                  <button key={q} data-testid="ask-question" onClick={() => onAsk(q)}>
                    <Icon name="chat" size={14} />
                    <span>{q}</span>
                    <Icon name="chevron" size={13} />
                  </button>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </main>
  )
}
