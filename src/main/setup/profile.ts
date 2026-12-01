import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AnswerMode, ApprovalMode } from '@shared/ipc'
import { identifiersFrom, renderUserMd, userMemoryEntries } from '@shared/pack/hatch'
import type { Answers, Lang } from '@shared/pack/types'
import { activeHatch } from '@shared/pack/core-hatch'
import { placeholderNames, type IdentifierEntry } from '@shared/privacy/masker'
import type { LoadedPack } from '../pack/pack'
import { renderHermesConfig } from './config'
import { refreshTomoFiles, writeHermesHome } from './home'
import type { ProviderSelection } from './providers'
import { buildSoul } from './soul'

export const TOMO_PLUGINS = ['tomo-privacy', 'tomo']

export interface ProfileInput {
  hermesHome: string
  pluginsSourceDir: string
  pack?: LoadedPack
  provider: ProviderSelection
  fallback?: ProviderSelection
  answers: Answers
  answerMode?: AnswerMode
  /** App language: USER.md's default reply language when the Hatch did not set one. */
  locale?: Lang
  browserIdleSeconds?: number
  approvalMode?: ApprovalMode
}

export interface ProfileResult {
  identifiers: IdentifierEntry[]
  userMdEntries: string[]
}

/** The "save settings" + "create profile" steps of first-run Finish: everything Hermes reads, placeholders only. */
export function writeProfile(input: ProfileInput): ProfileResult {
  // the school pack's Hatch, or Tomo's general one without a pack
  const hatch = activeHatch(input.pack?.hatch)
  const identifiers = identifiersFrom(hatch, input.answers)
  const userMdEntries = userMemoryEntries(hatch, input.answers, input.locale)
  writeHermesHome(
    input.hermesHome,
    {
      config: renderHermesConfig({ provider: input.provider, fallback: input.fallback, packSkillsDir: input.pack?.skillsDir, plugins: TOMO_PLUGINS, browserIdleSeconds: input.browserIdleSeconds, approvalMode: input.approvalMode }),
      soul: buildSoul({ pack: input.pack, placeholderNames: placeholderNames(identifiers) }),
      userMd: renderUserMd(userMdEntries),
    },
    input.pluginsSourceDir,
    TOMO_PLUGINS,
  )
  writeAnswerMode(input.hermesHome, input.answerMode ?? 'direct')
  return { identifiers, userMdEntries }
}

export interface ConfigSettings {
  provider: ProviderSelection
  fallback?: ProviderSelection
  pack?: LoadedPack
  browserIdleSeconds?: number
  approvalMode?: ApprovalMode
}

/** config.yaml from Tomo's settings (provider in use, fallback, pack, browser idle, approvals); Hermes reads it when the
 * engine starts. Written at setup and whenever one of these settings changes, not at every start. */
export function writeConfig(hermesHome: string, c: ConfigSettings): void {
  mkdirSync(hermesHome, { recursive: true })
  writeFileSync(join(hermesHome, 'config.yaml'), renderHermesConfig({ provider: c.provider, fallback: c.fallback, packSkillsDir: c.pack?.skillsDir, plugins: TOMO_PLUGINS, browserIdleSeconds: c.browserIdleSeconds, approvalMode: c.approvalMode }), { mode: 0o600 })
}

/** Engine start: Tomo's plugins and SOUL.md as this app version ships them (see refreshTomoFiles). */
export function refreshProfile(hermesHome: string, pluginsSourceDir: string, pack: LoadedPack | undefined, placeholderNames: string[], placeholderLabels?: Record<string, string>): void {
  refreshTomoFiles(hermesHome, buildSoul({ pack, placeholderNames, placeholderLabels }), pluginsSourceDir, TOMO_PLUGINS)
}

export type PersonalConsent = 'granted' | 'refused' | 'ask'

/** Personal-data reading, decided once: a later decision (chat, Settings) wins, then the Hatch answer, else ask once. */
export function personalConsent(pack: LoadedPack | undefined, answers: Answers, decided?: 'granted' | 'refused'): PersonalConsent {
  if (decided) return decided
  const consent = pack?.manifest.permissions.personal_consent
  const answer = consent ? answers[consent.question] : undefined
  if (typeof answer !== 'string') return 'ask'
  return consent!.refuse.includes(answer) ? 'refused' : 'granted'
}

/** TOMO_PRIVATE for the privacy plugin: identifier values plus where they may be filled in. */
export function privatePayload(identifiers: IdentifierEntry[], pack?: LoadedPack, answers: Answers = {}, decided?: 'granted' | 'refused',
  records?: { key: string; file: string }): string {
  const perm = pack?.manifest.permissions
  return JSON.stringify({
    version: 1,
    identifiers,
    fill: { tools: ['browser_type'], origins: perm?.browser_origins ?? [] },
    // read by tomo-privacy: personal-data sites and the student's one-time decision about reading them
    personal: { origins: perm?.personal_origins ?? [], consent: personalConsent(pack, answers, decided), images: perm?.content_images ?? {} },
    // kept records (src/main/records): what the pack may keep, and the encrypted copy with this start's key
    ...(records ? { records: { ...records, kinds: (perm?.records ?? []).map((k) => ({ id: k.id, origin: k.origin })) } } : {}),
  })
}

export const pluginsDir = (appRoot: string) => join(appRoot, 'plugins')

/** Read by the `tomo` plugin on every turn (pre_llm_call), so a change applies without restarting the engine. */
export function writeAnswerMode(hermesHome: string, mode: AnswerMode): void {
  mkdirSync(join(hermesHome, 'tomo'), { recursive: true })
  writeFileSync(join(hermesHome, 'tomo', 'answer-mode.json'), JSON.stringify({ mode }))
}
