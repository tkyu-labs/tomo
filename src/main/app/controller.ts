import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { attachmentKind, withAttachments, type Attachment } from '@shared/attachments'
import type {
  AppState, AnswerMode, ChatEvent, KeptRecordView, Connection, EngineProgress, EngineRequest, FallbackChoice, FinishTask, HistoryMessage, IdentityField, MemoryTarget, PackList, Prefs,
  MigrationState, MigrationTask, PackUpdateMode, PackUpdateState, ProviderChoice, ProviderId,
  Reasoning, SessionRow, TaskUpdate, ApprovalMode, ApprovalPause,
} from '@shared/ipc'
import { APPROVAL_PAUSE_CHOICES } from '@shared/ipc'
import { USER_MD_SEPARATOR, identifiersFrom, renderUserMd, userMemoryEntries } from '@shared/pack/hatch'
import { activeHatch } from '@shared/pack/core-hatch'
import type { Answers, Lang } from '@shared/pack/types'
import { Masker, displayValues, placeholderLabels, placeholderNames, type IdentifierEntry } from '@shared/privacy/masker'
import { HermesClient, privacyMarks, toTurnEvent } from '../hermes/client'
import { buildHermesEnv } from '../hermes/env'
import { HermesProcess, type HermesRuntime } from '../hermes/process'
import type { GatewayEvent } from '../hermes/rpc'
import { installPack, loadPack, type LoadedPack } from '../pack/pack'
import { PackUpdater, type PackUpdaterOptions } from '../pack/updater'
import type { TomoPaths } from '../paths'
import { SecretStore, type Encryptor } from '../secrets/store'
import { checkPut, prune, removeMirror, upsert, usable, writeMirror } from '../records/records'
import { displayBlocks, type KeptRecord } from '@shared/records'
import { personalSiteName } from '@shared/pack/types'
import { createHash, randomBytes } from 'node:crypto'
import type { PortableKey } from '../secrets/portable'
import { evacuateDotenv } from '../setup/home'
import { listModels, setModel, setReasoning } from '../setup/model'
import { personalConsent, privatePayload, refreshProfile, writeAnswerMode, writeConfig, writeProfile, type ConfigSettings } from '../setup/profile'
import { PROVIDER_KEY_ENV, providerConfig } from '../setup/providers'
import { agentBrowserDir, installAgentBrowser } from '../engine/agent-browser'
import { HERMES_PIN } from '../engine/pin'
import { SettingsFile, type Settings } from './settings'
import { moveDownloadsIntoWorkshop } from './workshop'
import { ChatFiles, changedFiles, inside, snapshotWorkshop, type Snapshot } from './files-out'
import { browserCacheParts, removeAll, runtimeCacheParts, storageInfo, workshopParts, type StorageInfo } from './storage'
import { withRetry } from '../net/sources'
import { UsageMeter, type UsageSummary } from './usage'
import { StudyLog } from './study-log'
import type { EngineInstaller } from '../engine/installer'
import { ChatGptLogin, type LoginEvent } from './chatgpt-login'
import { listProviderModels } from './provider-check'

/** The pinned engine's version, shown in Settings (from the pin, so it never goes stale). */
export const HERMES_VERSION = HERMES_PIN.tag.replace(/^v/, '')

export interface ControllerOptions {
  paths: TomoPaths
  /** A fixed engine (tests). Without it, `engine` installs Hermes (app: Tomo's folder; development: .dev/tomo-data/engine). */
  runtime?: HermesRuntime
  engine?: EngineInstaller
  encryptor: Encryptor
  /** The packs tomo-packs main has now (returns a folder of `<id>` dirs). Tomo never reads packs from anywhere else. */
  remotePacks?: () => Promise<string>
  /** Folder holding Tomo's Hermes plugins (`plugins/tomo-privacy`, …). */
  pluginsDir: string
  /** Hermes tool runtime (agent-browser, …); default `<hermesHome>/tools` (tests share development's). */
  runtimeDir?: string
  /** engine-helpers folder (ChatGPT sign-in). */
  helpersDir?: string
  /** Base environment for the gateway (the app's own environment). */
  baseEnv: Record<string, string | undefined>
  /** GakuenAI relay URL (index.ts: GAKUEN_URL or the default) */
  gakuenUrl?: string
  /** Recorded in the study log. */
  appVersion?: string
  /** The OS language: the UI language until the student picks one. */
  systemLocale?: () => Lang
  /** UI sinks */
  emit: {
    chat(sessionId: string, e: ChatEvent): void
    request(r: EngineRequest): void
    chatgptLogin?(e: LoginEvent): void
    setupTask(u: TaskUpdate): void
    engineState(state: AppState['engine']['state']): void
    engineProgress?(p: EngineProgress): void
    packUpdate?(s: PackUpdateState): void
    migration?(m: MigrationState): void
  }
  /** Windows portable build: the password-based key that is also `encryptor`. */
  portableKey?: PortableKey
  /** Test seams for the pack updater (default: tomo-packs releases on GitHub). */
  packUpdates?: Pick<PackUpdaterOptions, 'remote' | 'stage'>
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; consent?: boolean }

/** Chat commands the slash menu offers besides the pack's skills (all handled by command.dispatch built-ins). */
export const CHAT_COMMANDS = ['retry', 'undo', 'compress', 'steer']

/** Hermes reads documents up to 50 MB (tools/read_extract.py); pictures go to the model as they are. */
const MAX_FILE_BYTES = 50 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/** Files from the window: only absolute paths of existing files within the size limits, and only with files on. */
export function checkAttachments(list: Attachment[], allowed: boolean): Attachment[] {
  if (!list.length) return []
  if (!allowed) throw new Error('Files and images are turned off (Settings → Privacy).')
  return list.map((a) => {
    if (!isAbsolute(a.path) || !existsSync(a.path) || !statSync(a.path).isFile()) throw new Error(`not a file: ${a.name}`)
    const size = statSync(a.path).size
    const kind = attachmentKind(a.path)
    if (size > (kind === 'image' ? MAX_IMAGE_BYTES : MAX_FILE_BYTES)) throw new Error(`${a.name} is too large`)
    return { path: a.path, name: basename(a.path), kind, size }
  })
}

/** tomo-privacy marks every approval it asks for (consent, private-add, records-put, page images). */
const PRIVACY_MARK = '[tomo-privacy]'

/** The pause in effect, or null (an expired time counts as not paused). */
export function activePause(p: ApprovalPause | undefined, now = Date.now()): ApprovalPause {
  if (p === 'forever') return 'forever'
  return typeof p === 'number' && p > now ? p : null
}

/** Counts flagged approval requests per chat: the 6th within 5 minutes (5 before it) is a burst. */
export class ApprovalBurst {
  private readonly seen = new Map<string, number[]>()
  constructor(private readonly windowMs = 5 * 60_000, private readonly before = 5) {}
  add(chat: string, now = Date.now()): boolean {
    const recent = (this.seen.get(chat) ?? []).filter((t) => now - t < this.windowMs)
    const burst = recent.length >= this.before
    recent.push(now)
    this.seen.set(chat, recent)
    return burst
  }
}

/**
 * Everything the window needs, independent of Electron (so it is testable): settings, secrets, the pack, the
 * Hermes process and the privacy border. `src/main/index.ts` wires it to IPC.
 */
/** A name identifier's spellings by field (older entries had no `parts`: their values follow the aliases' order). */
function namePartsOf(e: IdentifierEntry | undefined, aliases: string[] = ['name', 'furigana']): Record<string, string> {
  if (e?.parts) return Object.fromEntries(aliases.map((a) => [a, e.parts![a] ?? '']))
  return Object.fromEntries(aliases.map((a, i) => [a, e?.values[i] ?? '']))
}

/** Minutes the student can pick for Tomo's browser window (Settings → Browser). */
export const BROWSER_IDLE_CHOICES = [1, 2, 5, 10, 30]
const browserIdleSeconds = (s: Settings) => (s.browserIdleMinutes ?? 2) * 60

export class AppController {
  readonly settings: SettingsFile
  readonly secrets: SecretStore
  private hermes?: HermesProcess
  private client?: HermesClient
  private masker = new Masker([])
  private pendingRequests = new Map<string, Pending>()
  private readonly approvalBurst = new ApprovalBurst()
  /** Files made per chat and turn, and the files students added (0.4.0). */
  private get chatFiles(): ChatFiles { return new ChatFiles(join(this.opts.paths.data, 'chat-files.json')) }
  /** Questions asked so far per chat (counted from the history the first time), and the running turn's workshop. */
  private readonly turnCounts = new Map<string, number>()
  private readonly turnWorkshop = new Map<string, { turn: number; before: Snapshot }>()
  private requestSeq = 0
  readonly study: StudyLog
  /** GakuenAI spend estimate (usage.json + a daily OpenRouter price cache in Tomo's folder) */
  readonly usage: UsageMeter
  readonly packUpdater: PackUpdater
  /** A pack update was installed while a question was running: restart the engine when it ends. */
  private reloadPending = false

  constructor(private readonly opts: ControllerOptions) {
    mkdirSync(opts.paths.data, { recursive: true })
    this.settings = new SettingsFile(join(opts.paths.data, 'settings.json'), opts.systemLocale)
    this.secrets = new SecretStore(opts.paths.secretStore, opts.encryptor)
    let participant = this.settings.read().participantId
    if (!participant) {
      participant = StudyLog.newParticipantId()
      const id = participant
      this.settings.update((s) => { s.participantId = id })
    }
    // the engine is prepared in the background from the first screen on
    if (opts.engine && !opts.engine.installed()) void this.prepareEngine().catch(() => undefined)
    this.packUpdater = new PackUpdater({
      dataDir: opts.paths.data,
      installed: () => (this.settings.read().setupDone ? this.installedPack() : undefined),
      mode: () => this.settings.read().packUpdateMode ?? 'auto',
      onState: (s) => this.opts.emit.packUpdate?.(s),
      onInstalled: () => this.reloadEngineWhenIdle(),
      tomoVersion: opts.appVersion ?? '0.0.0',
      ...opts.packUpdates,
    })
    this.usage = new UsageMeter(opts.paths.data)
    this.study = new StudyLog(join(opts.paths.data, 'study', 'log.jsonl'), participant, () => {
      const s = this.settings.read()
      return { mode: s.answerMode, pack: s.packId ?? null, appVersion: opts.appVersion, model: s.provider ? `${s.provider.id}/${s.provider.model}` : null }
    })
  }

  // ------------------------------------------------------------------ state
  /** GakuenAI's URL: GAKUEN_URL in the environment, else the default (src/main/setup/providers.ts). */
  private gakuenUrl(_s?: Settings): string | undefined {
    return this.opts.gakuenUrl || undefined
  }

  private installedPack(s: Settings = this.settings.read()): LoadedPack | undefined {
    if (!s.packId) return undefined
    const dir = join(this.opts.paths.data, 'packs', s.packId)
    return existsSync(join(dir, 'pack.yaml')) ? loadPack(dir) : undefined
  }

  getState(): AppState {
    const s = this.settings.read()
    const pack = this.installedPack(s)
    // portable and still locked: the store cannot be read yet (no key hints until the student unlocks)
    const locked = !!this.opts.portableKey && !this.opts.portableKey.unlocked()
    const keys = locked ? {} : this.secrets.read().keys
    const hint = (id: ProviderId) => {
      const env = PROVIDER_KEY_ENV[id]
      const key = env ? keys[env] : undefined
      return key ? `${key.slice(0, 3)}…${key.slice(-4)}` : undefined
    }
    return {
      setupDone: s.setupDone,
      prefs: s.prefs,
      provider: s.provider,
      keyHint: s.provider ? hint(s.provider.id) : undefined,
      connections: connectionsOf(s).map((c) => ({ ...c, keyHint: hint(c.id) })),
      fallback: fallbackOf(s),
      gakuenAvailable: !!this.gakuenUrl(s),
      pack: pack ? { id: pack.manifest.id, manifest: pack.manifest, hatch: pack.hatch, skillTitles: pack.skillTitles, skillSummaries: pack.skillSummaries } : undefined,
      engine: { state: this.hermes?.state ?? 'stopped', version: HERMES_VERSION, installed: this.engineInstalled(), progress: this.opts.engine?.last, error: this.engineError },
      answerMode: s.answerMode,
      packUpdate: { ...this.packUpdater.state, mode: s.packUpdateMode ?? 'auto' },
      hatchPending: !!s.hatchPending,
      browserIdleMinutes: s.browserIdleMinutes ?? 2,
      approvals: { mode: s.approvalMode ?? 'manual', pausedUntil: activePause(s.approvalPausedUntil) },
      files: { allowed: s.filesAllowed !== false, noticeSeen: !!s.filesNoticeSeen },
      personalConsent: pack?.manifest.permissions.personal_origins?.length ? personalConsent(pack, s.answers, s.personalConsent) : null,
      migration: this.migration,
      portable: this.opts.portableKey ? { enabled: true, hasPassword: this.opts.portableKey.hasPassword(), unlocked: this.opts.portableKey.unlocked() } : { enabled: false, hasPassword: false, unlocked: true },
    }
  }

  /** Settings → Browser: how long Tomo's browser window stays open when nothing happens in it (Hermes' idle janitor). */
  async setBrowserIdle(minutes: number): Promise<void> {
    if (!BROWSER_IDLE_CHOICES.includes(minutes)) throw new Error(`not a choice: ${minutes}`)
    this.settings.update((s) => { s.browserIdleMinutes = minutes })
    const s = this.settings.read()
    if (!s.setupDone || !s.provider) return
    writeConfig(this.opts.paths.hermesHome, this.configSettings(s))
    await this.reloadEngineWhenIdle() // read once when the engine starts
  }

  /** config.yaml input from the settings: the one place every config write goes through. */
  private configSettings(s: Settings): ConfigSettings {
    return { provider: s.provider!, fallback: fallbackSelection(s), pack: this.installedPack(s), browserIdleSeconds: browserIdleSeconds(s), approvalMode: s.approvalMode }
  }

  /** Settings → Approvals: stored, written into config.yaml and applied at once to a running engine (config.set). */
  async setApprovalMode(mode: ApprovalMode): Promise<void> {
    if (mode !== 'manual' && mode !== 'smart') throw new Error(`not an approval mode: ${String(mode)}`)
    this.settings.update((s) => { s.approvalMode = mode })
    const s = this.settings.read()
    if (!s.setupDone || !s.provider) return
    writeConfig(this.opts.paths.hermesHome, this.configSettings(s))
    if (this.hermes?.state === 'ready') await this.hermes.rpc.request('config.set', { key: 'approvals.mode', value: mode })
  }

  /** Pause approvals (Tomo answers Hermes' approval requests itself until then), or turn them on again (null). */
  pauseApprovals(minutes: number | 'forever' | null, now = Date.now()): void {
    if (minutes !== null && !APPROVAL_PAUSE_CHOICES.includes(minutes)) throw new Error(`not a pause choice: ${String(minutes)}`)
    this.settings.update((s) => { s.approvalPausedUntil = minutes === null ? null : minutes === 'forever' ? 'forever' : now + minutes * 60_000 })
  }

  /** Settings → Privacy: files and images on / off; the one-time notice accepted. */
  setFiles(change: { allowed?: boolean; noticeSeen?: boolean }): void {
    this.settings.update((s) => {
      if (typeof change.allowed === 'boolean') s.filesAllowed = change.allowed
      if (change.noticeSeen === true) s.filesNoticeSeen = true
    })
  }

  // ------------------------------------------------------------------ slash commands
  /**
   * A command from the slash menu, through Hermes' command.dispatch only (handled in the gateway; never slash.exec,
   * whose worker runs ~80 CLI commands, some of which bypass Tomo). Allowlist: the installed pack's skills and four
   * chat commands. The argument is masked like a message; a {type: send | skill} result is submitted as the turn.
   */
  async command(sessionId: string, name: string, arg = ''): Promise<{ kind: 'sent' | 'prefill' | 'note'; text?: string }> {
    const pack = this.installedPack(this.settings.read())
    const skills = pack?.manifest.skills ?? []
    if (!CHAT_COMMANDS.includes(name) && !skills.includes(name)) throw new Error(`not a command Tomo offers: /${name}`)
    if (skills.includes(name) && !arg.trim()) throw new Error('Type the question for this skill after its name.')
    const res = await this.withSession(sessionId, (id) => this.readyRpc.request('command.dispatch', { session_id: id, name, arg: this.masker.mask(arg) }))
    if ((res.type === 'send' || res.type === 'skill') && res.message) {
      await this.send(sessionId, res.message) // already masked; masking again keeps the placeholders
      return { kind: 'sent' }
    }
    if (res.type === 'prefill') return { kind: 'prefill', text: this.masker.mask(res.message ?? '') }
    return { kind: 'note', text: this.masker.mask(res.output ?? res.notice ?? '') }
  }

  // ------------------------------------------------------------------ Settings → Storage
  storage(): StorageInfo {
    return storageInfo(this.opts.paths.data, this.opts.paths.workshop, this.opts.paths.browserProfile)
  }

  /** Empty the workshop: only the downloaded school files (fetched again when needed), or everything in it. */
  emptyWorkshop(scope: 'downloads' | 'all'): StorageInfo {
    if (this.runningTurns.size) throw new Error('Tomo is answering a question; empty the workshop when it is done.')
    const w = workshopParts(this.opts.paths.workshop)
    const downloads = existsSync(w.downloads) ? readdirSync(w.downloads).map((n) => join(w.downloads, n)) : []
    removeAll(scope === 'all' ? [...downloads, ...w.made] : downloads)
    return this.storage()
  }

  /**
   * Clear the caches: the engine (and with it Tomo's browser) stops first, so no file is open (Windows locks open
   * files); what is listed is deleted and measured again before the engine starts again. Anything left is named and
   * deleted at the next start.
   */
  async clearCache(): Promise<{ storage: StorageInfo; left: string[] }> {
    if (this.runningTurns.size) throw new Error('Tomo is answering a question; clear the cache when it is done.')
    const wasRunning = !!this.hermes && this.hermes.state !== 'stopped'
    await this.stopEngine()
    const left = removeAll([...runtimeCacheParts(this.opts.paths.data), ...browserCacheParts(this.opts.paths.browserProfile)])
    this.settings.update((s) => { s.pendingClear = left.length ? left : undefined })
    const storage = this.storage()
    if (wasRunning) void this.startEngine(true).catch(() => undefined)
    return { storage, left }
  }

  /** A picture under a name that says nothing about the student: pasted screenshots already are; others are copied
   * into the workshop (pasted/image-<hash>.<ext>, the same picture once). */
  private neutralImage(path: string): string {
    const dir = join(this.opts.paths.workshop, 'pasted')
    if (inside(path, dir) && /^(screenshot|image)-[\w-]+\.\w+$/.test(basename(path))) return path
    const ext = (extname(path) || '.png').toLowerCase()
    const name = `image-${createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12)}${ext}`
    mkdirSync(dir, { recursive: true })
    if (!existsSync(join(dir, name))) copyFileSync(path, join(dir, name))
    return join(dir, name)
  }

  /** A pasted screenshot has no file: it is kept in the workshop (pasted/) so the agent can look at it. */
  savePasted(bytes: Uint8Array, mime: string): Attachment {
    const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[mime]
    if (!ext) throw new Error(`not a picture: ${mime}`)
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('the picture is too large')
    const dir = join(this.opts.paths.workshop, 'pasted')
    mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    let name = `screenshot-${stamp}${ext}`
    for (let i = 2; existsSync(join(dir, name)); i++) name = `screenshot-${stamp}-${i}${ext}`
    writeFileSync(join(dir, name), bytes)
    return { path: join(dir, name), name, kind: 'image', size: bytes.byteLength }
  }

  setPrefs(prefs: Partial<Prefs>): void {
    this.settings.update((s) => { s.prefs = { ...s.prefs, ...prefs } })
  }

  /** The student's choice (Settings); the tomo plugin reads it on every turn. */
  setAnswerMode(mode: AnswerMode): void {
    this.settings.update((s) => { s.answerMode = mode })
    writeAnswerMode(this.opts.paths.hermesHome, mode)
  }

  exportStudyLog(target: string): number {
    return this.study.export(target)
  }

  // ------------------------------------------------------------------ first run
  /** Where each pack offered by the last listPacks() was downloaded to. */
  private packSources = new Map<string, string>()

  /**
   * The packs a student can choose: what tomo-packs main has now, always from the network (Tomo, in development too,
   * never reads packs from a local folder, so a new school needs no Tomo update). `offline`: main could not be read (no
   * network after the retries, or nothing after 40 s); the student can try again or continue without a pack.
   */
  async listPacks(): Promise<PackList> {
    const packs: LoadedPack[] = []
    let offline = false
    try {
      if (!this.opts.remotePacks) throw new Error('no pack source')
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 40_000).unref?.())
      const dir = await Promise.race([this.opts.remotePacks(), timeout])
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || !existsSync(join(dir, d.name, 'pack.yaml'))) continue
        try { packs.push(loadPack(join(dir, d.name))) } catch { /* a pack this Tomo cannot read is not offered */ }
      }
    } catch { offline = true }
    this.packSources = new Map(packs.map((p) => [p.manifest.id, p.dir]))
    return { packs: packs.map((p) => ({ id: p.manifest.id, manifest: p.manifest, hatch: p.hatch })), ...(offline ? { offline } : {}) }
  }

  selectPack(id: string | null): void {
    if (id) {
      const source = this.packSources.get(id)
      if (!source || !existsSync(join(source, 'pack.yaml'))) throw new Error(`The school pack ${id} is not available. Check the network and try again.`)
      installPack(source, this.opts.paths.data)
    }
    this.settings.update((s) => { s.packId = id ?? undefined; s.answers = {} })
  }

  async listProviderModels(choice: ProviderChoice, key: string) {
    const sel = choice.id === 'gakuen' ? { ...choice, baseUrl: this.gakuenUrl() } : choice
    // a provider that cannot be reached is tried again (a passing network hiccup); a clear answer (wrong key, no
    // balance, no models) is reported at once
    const res = await withRetry(async () => {
      const r = await listProviderModels(sel, key)
      if (r.error === 'unreachable') throw Object.assign(new Error('unreachable'), { result: r })
      return r
    }).catch((e: { result?: Awaited<ReturnType<typeof listProviderModels>> }) => e.result ?? { ok: false, error: 'unreachable' as const })
    // GakuenAI: OpenAI models only, and only those with an OpenRouter price (the spend estimate needs it)
    if (choice.id === 'gakuen' && res.ok && res.models) {
      const priced = (await Promise.all(res.models.map(async (m) => ((await this.usage.price(m)) ? m : null)))).filter((m): m is string => !!m)
      return priced.length ? { ...res, models: priced } : res
    }
    return res
  }

  private login = new ChatGptLogin()

  /** ChatGPT sign-in; Hermes stores the tokens in HERMES_HOME/auth.json (never in Tomo's files). */
  async startChatGptLogin(): Promise<void> {
    await this.prepareEngine() // the sign-in runs Hermes' own code
    mkdirSync(this.opts.paths.hermesHome, { recursive: true })
    const env = buildHermesEnv({ base: this.opts.baseEnv, hermesHome: this.opts.paths.hermesHome, runtimeDir: this.runtimeDir(), cacheDir: join(this.opts.paths.data, 'cache') })
    const helper = join(this.helpersDir(), 'codex_login.py')
    this.login.start(this.runtime(), helper, env, (e) => this.opts.emit.chatgptLogin?.(e))
  }

  cancelChatGptLogin(): void {
    this.login.cancel()
  }

  /** The connected provider becomes the one in use. In first-run setup it is the only connection. */
  connectProvider(choice: ProviderChoice, key?: string, models?: string[]): void {
    const sel = { ...choice }
    if (sel.id === 'gakuen') sel.baseUrl = this.gakuenUrl()
    providerConfig(sel) // throws early on a missing base URL
    const keyEnv = PROVIDER_KEY_ENV[sel.id]
    if (keyEnv && key) this.secrets.setKey(keyEnv, key.trim())
    this.settings.update((s) => {
      const conn = { ...sel, ...(models?.length ? { models } : {}) }
      s.connections = s.setupDone ? [...connectionsOf(s).filter((c) => c.id !== sel.id), conn] : [conn]
      s.provider = sel
    })
  }

  // ------------------------------------------------------------------ Settings → Model & usage
  async addProvider(choice: ProviderChoice, key?: string, models?: string[]): Promise<void> {
    this.connectProvider(choice, key, models)
    await this.applyProviders()
  }

  async useProvider(id: ProviderId): Promise<void> {
    this.settings.update((s) => {
      const conn = connectionsOf(s).find((c) => c.id === id)
      if (!conn) throw new Error('This provider is not connected.')
      const { models: _models, ...choice } = conn
      s.provider = choice
    })
    await this.applyProviders()
  }

  async removeProvider(id: ProviderId): Promise<void> {
    const s = this.settings.read()
    if (s.provider?.id === id) throw new Error('The provider in use cannot be removed; use another one first.')
    this.settings.update((st) => {
      st.connections = connectionsOf(st).filter((c) => c.id !== id)
      if (st.fallbackPick && st.fallbackPick !== 'off' && st.fallbackPick.id === id) delete st.fallbackPick
    })
    const keyEnv = PROVIDER_KEY_ENV[id]
    if (keyEnv) this.secrets.setKey(keyEnv, undefined)
    await this.applyProviders()
  }

  async setFallback(choice: FallbackChoice | null): Promise<void> {
    this.settings.update((s) => { s.fallbackPick = choice ?? 'off' })
    await this.applyProviders()
  }

  // ------------------------------------------------------------------ migration after an update
  private migration: MigrationState = { active: false, tasks: { engine: 'pending', tools: 'pending', data: 'pending', start: 'pending' }, percent: 0 }
  private migrating?: Promise<void>

  /** Something to do on this start after an update: another engine, extras or tools (first installs are not this). */
  migrationNeeded(): boolean {
    return this.settings.read().setupDone && !!this.opts.engine?.needsMigration()
  }

  private setMigration(patch: Partial<MigrationState>, task?: [MigrationTask, MigrationState['tasks'][MigrationTask]]): void {
    this.migration = { ...this.migration, ...patch, tasks: task ? { ...this.migration.tasks, [task[0]]: task[1] } : { ...this.migration.tasks, ...patch.tasks } }
    this.opts.emit.migration?.(this.migration)
  }

  private onMigrationProgress(p: EngineProgress): void {
    if (!this.migration.active || this.migration.error) return
    if (p.stage === 'browser') this.setMigration({ percent: 100, tasks: { ...this.migration.tasks, engine: 'done', tools: 'running' } })
    else if (p.stage !== 'done' && p.stage !== 'error') this.setMigration({ percent: p.percent }, ['engine', 'running'])
  }

  /** New engine (next to the old one), new tools, data format, start; the old engine is deleted only after the start. */
  migrate(): Promise<void> {
    this.migrating ??= this.doMigrate().finally(() => { this.migrating = undefined })
    return this.migrating
  }

  private async doMigrate(): Promise<void> {
    const engine = this.opts.engine!
    const s = this.settings.read()
    const app = this.opts.appVersion ? { from: s.lastAppVersion && s.lastAppVersion !== this.opts.appVersion ? s.lastAppVersion : undefined, to: this.opts.appVersion } : undefined
    this.setMigration({ active: true, error: undefined, rolledBack: false, percent: 0, engine: engine.versions(), app, tasks: { engine: 'running', tools: 'pending', data: 'pending', start: 'pending' } })
    let task: MigrationTask = 'engine'
    try {
      await this.prepareEngine()
      this.setMigration({ percent: 100, tasks: { engine: 'done', tools: 'done', data: 'running', start: 'pending' } })
      task = 'data'
      // data format changes go here (none yet); settings are read with defaults, so older files keep working
      this.setMigration({}, ['data', 'done'])
      task = 'start'
      this.setMigration({}, ['start', 'running'])
      await this.startEngine(true)
      engine.commit()
      this.settings.update((st) => { st.lastAppVersion = this.opts.appVersion })
      this.setMigration({ active: false }, ['start', 'done'])
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      // the new engine did not work: back to the previous one, so Tomo stays usable while the student retries
      const rolledBack = engine.rollback()
      if (rolledBack) await this.startEngine(true).catch(() => undefined)
      this.setMigration({ error: message, rolledBack }, [task, 'error'])
    }
  }

  /** "Use Tomo anyway" after a rollback: close the screen (the next start offers the migration again). */
  dismissMigration(): void {
    if (this.migration.rolledBack) this.setMigration({ active: false })
  }

  // ------------------------------------------------------------------ Windows portable (password instead of DPAPI)
  private get portableKey(): PortableKey {
    if (!this.opts.portableKey) throw new Error('Not the portable build.')
    return this.opts.portableKey
  }

  /** First run: the password that protects the secret store from now on. */
  setPortablePassword(password: string): void {
    this.portableKey.create(password)
  }

  /** Every start: unlock, then start the engine (it needs the keys). */
  async unlockPortable(password: string): Promise<boolean> {
    if (!this.portableKey.unlock(password)) return false
    if (this.migrationNeeded()) void this.migrate()
    else if (this.settings.read().setupDone) await this.startEngine().catch(() => undefined)
    return true
  }

  changePortablePassword(current: string, next: string): boolean {
    return this.portableKey.change(current, next, () => JSON.stringify(this.secrets.read()), (plain) => this.secrets.write(JSON.parse(plain)))
  }

  /** Forgotten password: chats and memory stay; keys and identifiers go, and the first-run setup asks for them again. */
  async resetPortable(): Promise<void> {
    await this.stopEngine()
    rmSync(this.opts.paths.secretStore, { force: true })
    this.portableKey.reset()
    this.settings.update((s) => { s.setupDone = false; s.provider = undefined; s.connections = undefined })
  }

  // ------------------------------------------------------------------ school pack updates
  setPackUpdateMode(mode: PackUpdateMode): void {
    this.settings.update((s) => { s.packUpdateMode = mode })
  }

  /** A new pack is in place: SOUL.md and plugins are rebuilt at engine start, so restart it between questions. */
  async reloadEngineWhenIdle(): Promise<void> {
    if (!this.hermes || this.hermes.state === 'stopped') return
    if (this.runningTurns.size > 0) { this.reloadPending = true; return }
    this.reloadPending = false
    await this.startEngine(true)
  }

  /** Rewrites config.yaml for the provider in use and the fallback, and restarts a running engine (keys are env). */
  private async applyProviders(): Promise<void> {
    const s = this.settings.read()
    if (!s.setupDone || !s.provider) return
    writeConfig(this.opts.paths.hermesHome, this.configSettings(s))
    if (this.hermes && this.hermes.state !== 'stopped') await this.startEngine(true)
  }

  /** The five Finish tasks. Each reports progress; the first failure stops the run. */
  async finishSetup(answers: Answers): Promise<{ ok: boolean; failed?: FinishTask; message?: string }> {
    const step = async (task: FinishTask, fn: () => Promise<string | void> | string | void) => {
      this.opts.emit.setupTask({ task, state: 'running' })
      try {
        const detail = (await fn()) ?? undefined
        this.opts.emit.setupTask({ task, state: 'done', detail })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.opts.emit.setupTask({ task, state: 'error', detail: message })
        throw Object.assign(new Error(message), { task })
      }
    }
    try {
      await step('engine', async () => {
        await this.prepareEngine()
        if (!this.engineInstalled()) throw new Error('The AI engine could not be prepared.')
        const browser = this.opts.engine ? true : await this.ensureBrowserRuntime()
        return `Hermes ${HERMES_VERSION}${browser ? ' · browser tools ready' : ''}`
      })
      const pack = this.installedPack()
      await step('settings', () => {
        const s = this.settings.read()
        if (!s.provider) throw new Error('No AI provider connected.')
        const keyEnv = PROVIDER_KEY_ENV[s.provider.id]
        if (keyEnv && !this.secrets.read().keys[keyEnv]) throw new Error('No key saved for the AI provider.')
        if (s.provider.id === 'openai' && !existsSync(join(this.opts.paths.hermesHome, 'auth.json'))) throw new Error('Not signed in to ChatGPT.')
        // identifiers go to the encrypted store, everything else to settings.json
        const hatch = activeHatch(pack?.hatch)
        const identifiers = identifiersFrom(hatch, answers)
        const idQuestions = new Set(hatch.questions.filter((q) => q.type === 'identifier').map((q) => q.id))
        // the Hatch's identifiers are replaced; details the student added in "About you" stay
        this.secrets.update((d) => { d.identifiers = [...identifiers, ...d.identifiers.filter((i) => i.custom)] })
        this.settings.update((st) => { st.answers = Object.fromEntries(Object.entries(answers).filter(([k]) => !idQuestions.has(k))) })
      })
      await step('profile', () => this.writeProfile(answers))
      await step('start', async () => { await this.startEngine(true) })
      await step('test', async () => this.testProvider())
      return { ok: true }
    } catch (err) {
      const e = err as Error & { task?: FinishTask }
      return { ok: false, failed: e.task, message: e.message }
    }
  }

  completeSetup(): void {
    this.settings.update((s) => { s.setupDone = true; delete s.hatchPending })
  }

  /**
   * One school pack at a time. Removing it deletes the pack and everything that came from it: its files (skills,
   * SOUL fragment), the answers to its Hatch and the identifiers it defined. Chats and Hermes' own memory of the
   * conversations stay. The general Hatch runs next (hatchPending); its Finish rewrites SOUL, USER.md and the config.
   */
  async removePack(): Promise<void> {
    const s = this.settings.read()
    if (!s.packId) return
    rmSync(join(this.opts.paths.data, 'packs', s.packId), { recursive: true, force: true })
    this.settings.update((st) => { st.packId = undefined; st.answers = {}; st.hatchPending = true; st.personalConsent = undefined })
    // the pack's identifiers go with it; details the student added themselves stay
    this.secrets.update((d) => { d.identifiers = d.identifiers.filter((i) => i.custom); d.records = [] })
    this.masker = new Masker(this.secrets.read().identifiers)
    this.syncRecords()
    this.packUpdater.state = { checking: false }
  }

  /**
   * The USER.md entries the first-run questions write (with today's answers): Memory marks these "From first-run
   * setup", so the student sees where a line came from. Lines added in chats or edited since then carry no mark.
   */
  setupMemory(): string[] {
    const s = this.settings.read()
    return userMemoryEntries(activeHatch(this.installedPack(s)?.hatch), this.profileAnswers(), s.prefs.locale)
  }

  /** The Hatch answers, with identifier answers taken from the secret store (settings keep none). */
  private profileAnswers(answers?: Answers): Answers {
    const s = this.settings.read()
    const pack = this.installedPack(s)
    const full = { ...s.answers, ...(answers ?? {}) }
    // identifier answers come back from the secret store when not given (e.g. on a later config rewrite)
    if (!answers) {
      for (const q of activeHatch(pack?.hatch).questions.filter((x) => x.type === 'identifier')) {
        const entry = this.secrets.read().identifiers.find((i) => i.name === q.variable)
        if (entry) full[q.id] = entry.kind === 'name' ? namePartsOf(entry, q.aliases) : entry.values[0]
      }
    }
    return full
  }

  private writeProfile(answers?: Answers): string {
    const s = this.settings.read()
    const pack = this.installedPack(s)
    const full = this.profileAnswers(answers)
    const res = writeProfile({ hermesHome: this.opts.paths.hermesHome, pluginsSourceDir: this.opts.pluginsDir, pack, provider: s.provider!, fallback: fallbackSelection(s), answers: full, answerMode: s.answerMode, locale: s.prefs.locale, browserIdleSeconds: browserIdleSeconds(s), approvalMode: s.approvalMode })
    return `${res.userMdEntries.length} entries · ${res.identifiers.map((i) => `{{${i.name}}}`).join(', ') || 'no identifiers'}`
  }

  private async testProvider(): Promise<string> {
    const client = this.client!
    const { session_id } = await client.createSession({ hidden: true, title: 'Tomo provider check' })
    const events = await client.runTurn(session_id, 'Reply with the single word: ready', undefined, 90_000)
    const done = events.at(-1)
    if (!done || done.kind !== 'complete' || done.status === 'error' || done.error) {
      throw new Error(done && done.kind === 'complete' && done.error ? done.error : 'The provider did not answer.')
    }
    await client.close(session_id).catch(() => undefined)
    return 'ok'
  }

  // ------------------------------------------------------------------ engine
  /** The engine to run: the fixed development one, or the one installed into Tomo's folder. */
  runtime(): HermesRuntime {
    if (this.opts.runtime) return this.opts.runtime
    return this.opts.engine!.runtime()
  }

  engineInstalled(): boolean {
    if (this.opts.engine) return this.opts.engine.installed()
    const rt = this.opts.runtime!
    return existsSync(rt.python) && existsSync(join(rt.root, 'tui_gateway'))
  }

  /** Downloads and installs Hermes on first start (no-op when installed or when a fixed engine is used). */
  async prepareEngine(): Promise<HermesRuntime> {
    if (!this.opts.engine) return this.runtime()
    return this.opts.engine.prepare((p) => { this.opts.emit.engineProgress?.(p); this.onMigrationProgress(p) })
  }

  private runtimeDir(): string {
    return this.opts.runtimeDir ?? join(this.opts.paths.hermesHome, 'tools')
  }

  /** agent-browser lives in Hermes' tool runtime; Tomo installs it itself (./engine/agent-browser.ts) when missing. */
  async ensureBrowserRuntime(): Promise<boolean> {
    try {
      await installAgentBrowser({ toolsDir: this.runtimeDir() })
      return true
    } catch {
      return false // without it Tomo still works; only web tasks are off
    }
  }

  async startEngine(restart = false): Promise<void> {
    // an engine that is still being installed (first start after setup, or after a failed install): finish that
    // first, with its progress in the chat, instead of starting a Python that is not there yet
    if (this.opts.engine && !this.opts.engine.installed()) {
      this.engineError = undefined
      try {
        await this.prepareEngine()
      } catch (e) {
        this.engineError = e instanceof Error ? e.message : String(e)
        this.opts.emit.engineState(this.hermes?.state ?? 'stopped')
        throw e
      }
    }
    this.opts.engine?.cleanupStale() // old engine folders a previous switch could not delete
    moveDownloadsIntoWorkshop(this.opts.paths.data) // 0.4.0: <data>/downloads → workshop/downloads (once)
    // cache folders the last clear could not delete (a file was still open), before anything opens them again
    const pending = this.settings.read().pendingClear
    if (pending?.length) {
      const left = removeAll(pending)
      this.settings.update((s) => { s.pendingClear = left.length ? left : undefined })
    }
    const moved = evacuateDotenv(this.opts.paths.hermesHome)
    if (Object.keys(moved).length) this.secrets.update((d) => { Object.assign(d.keys, moved) })
    const secrets = this.secrets.read()
    this.masker = new Masker(secrets.identifiers)
    const pack = this.installedPack()
    // a fresh key for the plugin's copy of the kept records on every start
    this.recordsKey = randomBytes(32)
    this.syncRecords()
    if (this.settings.read().setupDone) refreshProfile(this.opts.paths.hermesHome, this.opts.pluginsDir, pack, placeholderNames(secrets.identifiers), placeholderLabels(secrets.identifiers))
    const browsers = (await import('./browsers')).findBrowsers(process.platform, this.opts.baseEnv.HOME ?? '', this.opts.baseEnv)
    const env = buildHermesEnv({
      base: this.opts.baseEnv,
      hermesHome: this.opts.paths.hermesHome,
      runtimeDir: this.runtimeDir(),
      cacheDir: join(this.opts.paths.data, 'cache'),
      keys: secrets.keys,
      privatePayload: privatePayload(secrets.identifiers, pack, this.settings.read().answers, this.settings.read().personalConsent,
        { key: this.recordsKey.toString('base64'), file: this.recordsFile() }),
      browser: { executablePath: browsers[0]?.path, profileDir: this.opts.paths.browserProfile },
      pathPrefix: [agentBrowserDir(this.runtimeDir())],
      folders: { workshop: this.opts.paths.workshop, downloads: join(this.opts.paths.workshop, 'downloads') },
      pythonInstallDir: join(this.opts.paths.data, 'python'),
      python: this.runtime().python,
    })
    if (this.hermes && restart) await this.hermes.stopAndWait()
    if (!this.hermes || restart) {
      this.hermes = new HermesProcess({
        runtime: this.runtime(),
        env,
        // Windows: ties the browser and terminal commands to the engine's lifetime (see the script)
        launcher: join(this.helpersDir(), 'tomo_gateway.py'),
        autoRestart: true,
        onServerRequest: (method, params) => this.onServerRequest(method, params),
      })
      this.hermes.on('state', (st) => { if (st !== 'ready') this.runningTurns.clear(); this.opts.emit.engineState(st) })
      this.client = new HermesClient(this.hermes, this.masker)
      // a new engine process knows none of the old runtime ids
      this.runtimeIds.clear()
      this.storedIds.clear()
      this.hermes.on('event', (raw) => this.forwardEvent(raw))
    }
    // the last failure stays in the state until a start succeeds: the chat says so and offers Try again
    this.engineError = undefined
    try {
      await this.hermes.start()
    } catch (e) {
      this.engineError = this.masker.mask(e instanceof Error ? e.message : String(e))
      this.opts.emit.engineState(this.hermes.state)
      throw e
    }
  }

  /** Why the last engine start failed (cleared by the next start). */
  private engineError?: string

  private helpersDir(): string {
    return this.opts.helpersDir ?? join(this.opts.pluginsDir, '..', 'engine-helpers')
  }

  async stopEngine(): Promise<void> {
    await this.hermes?.stopAndWait()
  }

  diagnostics(): string {
    // stderr can echo tool output; mask it like everything else that leaves the engine
    return this.masker.mask(this.hermes?.diagnostics() ?? 'engine not started')
  }

  private forwardEvent(gatewayEvent: GatewayEvent): void {
    if (!gatewayEvent.session_id) return
    const raw = { ...gatewayEvent, session_id: this.storedId(gatewayEvent.session_id) }
    const e = this.masker.maskAny(raw)
    if (e.type === 'session.info' || e.type === 'session.title') {
      const title = (e.payload as { title?: string })?.title
      if (title) this.opts.emit.chat(raw.session_id, { kind: 'title', title })
      return
    }
    if (e.type === 'status.update') {
      // Hermes: "⚠️ Model fallback: <model> via <provider> unavailable (…); using <model> via <provider>." on the
      // first reply from the fallback (agent/chat_completion_helpers.py). Tomo has one fallback, so this is it.
      const text = String((e.payload as { text?: string })?.text ?? '')
      const s = this.settings.read()
      const fb = fallbackOf(s)
      if (/Model fallback:/.test(text) && fb && s.provider) {
        const ev: ChatEvent = { kind: 'fallback', provider: fb.id, model: fb.model, from: s.provider.id }
        this.study.event(raw.session_id, ev)
        this.opts.emit.chat(raw.session_id, ev)
      }
      return
    }
    const ev = toTurnEvent(e)
    if (!ev) return
    if (ev.kind === 'complete') this.recordUsage(raw.session_id, ev.usage)
    if (ev.kind === 'complete' || ev.kind === 'error') {
      this.runningTurns.delete(raw.session_id)
      if (this.reloadPending && this.runningTurns.size === 0) setTimeout(() => void this.reloadEngineWhenIdle(), 500)
    }
    this.study.event(raw.session_id, ev)
    this.opts.emit.chat(raw.session_id, ev)
    if (ev.kind === 'complete' || ev.kind === 'error') this.reportMadeFiles(raw.session_id)
  }

  /** After a turn: files new or changed in the workshop are kept for the chat and shown as cards. */
  private reportMadeFiles(sessionId: string): void {
    const t = this.turnWorkshop.get(sessionId)
    if (!t) return
    this.turnWorkshop.delete(sessionId)
    try {
      const made = changedFiles(this.opts.paths.workshop, t.before)
      if (!made.length) return
      this.chatFiles.addMade(sessionId, t.turn, made)
      this.opts.emit.chat(sessionId, { kind: 'files', files: made })
    } catch { /* a card is a convenience: never break the chat */ }
  }

  /** GakuenAI turns only (a fallback answer comes from another provider's model and is not counted). */
  private recordUsage(sessionId: string, usage: Record<string, unknown> | null | undefined): void {
    const s = this.settings.read()
    if (s.provider?.id !== 'gakuen' || !usage) return
    const gakuen = connectionsOf(s).find((c) => c.id === 'gakuen')
    const model = typeof usage.model === 'string' ? usage.model : ''
    if (model !== s.provider.model && !gakuen?.models?.includes(model)) return
    try { this.usage.record(sessionId, usage) } catch { /* the estimate must never break a chat */ }
  }

  /** Settings → Model & usage: this month's GakuenAI spend, estimated with OpenRouter prices. */
  gakuenUsage(): Promise<UsageSummary> {
    return this.usage.summary()
  }

  // ------------------------------------------------------------------ server → client requests
  private onServerRequest(method: string, params: unknown): Promise<unknown> {
    const p = this.masker.maskAny((params ?? {}) as Record<string, unknown>)
    // tomo-privacy keeping a record (tomo_records_put): answered here, no dialog
    if (method === 'approval' && /"kind":\s*"records-put"/.test(String(p.description ?? ''))) return Promise.resolve(this.keepRecord(String(p.description)))
    // a step Hermes flags (a dangerous command, execute_code): while approvals are paused Tomo answers "once" itself;
    // tomo-privacy's questions (marked) and clarify always reach the student
    const flagged = method === 'approval' && !String(p.description ?? '').includes(PRIVACY_MARK)
    if (flagged && activePause(this.settings.read().approvalPausedUntil) !== null) return Promise.resolve({ choice: 'once' })
    const burst = flagged ? this.approvalBurst.add(typeof p.session_id === 'string' ? p.session_id : '') : false
    if (method === 'approval' || method === 'clarify') {
      const id = `req-${++this.requestSeq}`
      // tomo-privacy's one-time question about reading personal data: the answer is remembered (respond)
      const consent = method === 'approval' && /"kind":\s*"consent"/.test(String(p.description ?? ''))
      return new Promise((resolve, reject) => {
        this.pendingRequests.set(id, { resolve, reject, consent })
        this.opts.emit.request({ id, method, sessionId: typeof p.session_id === 'string' ? this.storedId(p.session_id) : undefined, params: p, ...(burst ? { burst } : {}) })
      })
    }
    // `secret` would make Hermes write the value into HERMES_HOME/.env; keys are only set in Tomo's key sheet.
    // sudo, vault and desktop-window bridges do not exist in Tomo.
    return Promise.resolve({ value: '' })
  }

  respond(id: string, result: unknown): void {
    const p = this.pendingRequests.get(id)
    if (!p) return
    this.pendingRequests.delete(id)
    if (p.consent) {
      const allowed = (result as { choice?: string } | null)?.choice !== 'deny'
      this.settings.update((s) => { s.personalConsent = allowed ? 'granted' : 'refused' })
      this.syncRecords()
    }
    p.resolve(result)
  }

  /** Settings: change the one-time decision about reading personal data (the engine restarts to apply it). */
  async setPersonalConsent(allowed: boolean): Promise<void> {
    this.settings.update((s) => { s.personalConsent = allowed ? 'granted' : 'refused' })
    this.syncRecords()
    if (this.hermes) await this.startEngine(true)
  }

  // ------------------------------------------------------------------ kept records
  private recordsKey = randomBytes(32)

  private recordsFile(): string {
    return join(this.opts.paths.hermesHome, 'tomo', 'records.enc')
  }

  private recordConsent(): string {
    const s = this.settings.read()
    return personalConsent(this.installedPack(s), s.answers, s.personalConsent)
  }

  /**
   * Drop expired records (and every record once personal data may not be read), then rewrite the plugin's copy with
   * what the engine may use now. Called whenever records, consent or the pack change.
   */
  private syncRecords(): void {
    const s = this.settings.read()
    const consent = this.recordConsent()
    const all = this.secrets.read().records
    const kept = consent === 'refused' ? [] : prune(all, s.packId)
    if (kept.length !== all.length) this.secrets.update((d) => { d.records = kept })
    try {
      writeMirror(this.recordsFile(), this.recordsKey, usable(kept, s.packId, consent))
    } catch {
      removeMirror(this.recordsFile()) // without a copy the plugin finds nothing and the skill reads the page live
    }
  }

  /** tomo_records_put: the record comes inside the approval text ("[tomo-privacy] {json}"). */
  private keepRecord(description: string): { choice: 'once' | 'deny'; message?: string } {
    const json = description.slice(description.indexOf('{'), description.lastIndexOf('}') + 1)
    let input: unknown
    try { input = (JSON.parse(json) as { record?: unknown }).record } catch { return { choice: 'deny', message: 'unreadable record' } }
    const checked = checkPut(input, this.installedPack()?.manifest, this.recordConsent())
    if ('error' in checked) return { choice: 'deny', message: checked.error }
    this.secrets.update((d) => { d.records = upsert(d.records, checked.record) })
    this.syncRecords()
    return { choice: 'once' }
  }

  /** Memory → Saved from school systems. */
  keptRecords(): KeptRecordView[] {
    this.syncRecords()
    const manifest = this.installedPack()?.manifest
    return this.secrets.read().records.map((r: KeptRecord) => ({
      id: r.id, kind: r.kind, label: manifest?.permissions.records?.find((k) => k.id === r.kind)?.label,
      system: personalSiteName(manifest, r.origin), period: r.period, sourceUrl: r.sourceUrl, asOf: r.asOf,
      readAt: r.readAt, expiresAt: r.expiresAt, again: !!r.again, blocks: displayBlocks(r.blocks),
    }))
  }

  deleteRecord(id: string): void {
    this.secrets.update((d) => { d.records = d.records.filter((r) => r.id !== id) })
    this.syncRecords()
  }

  /** The student wants a fresh read: the record is no longer used; the next keep of that page replaces it. */
  readRecordAgain(id: string): void {
    this.secrets.update((d) => { d.records = d.records.map((r) => (r.id === id ? { ...r, again: true } : r)) })
    this.syncRecords()
  }

  // ------------------------------------------------------------------ chat
  displayValues(): Record<string, string> {
    return displayValues(this.secrets.read().identifiers)
  }

  /** The identifiers the active Hatch asks for, with what the student gave (real values: shown on this screen only). */
  identities(): IdentityField[] {
    const ids = this.secrets.read().identifiers
    return activeHatch(this.installedPack()?.hatch).questions.filter((q) => q.type === 'identifier' && q.variable).map((q) => {
      const e = ids.find((i) => i.name === q.variable)
      return { id: q.id, variable: q.variable!, label: q.label, why: q.why, aliases: q.aliases, value: q.aliases ? namePartsOf(e, q.aliases) : (e?.values[0] ?? '') } as IdentityField
    }).concat(ids.filter((i) => i.custom).map((i) => ({
      id: `custom:${i.name}`, variable: i.name, label: { en: i.custom!.label, zh: i.custom!.label, ja: i.custom!.label },
      value: i.values[0] ?? '', custom: { kind: i.kind === 'name' ? 'name' : 'id' },
    })))
  }

  /** A personal detail of the student's own (not a Hatch question): {{PERSONAL_n}}, masked from the next question on. */
  async addPersonal(label: string, value: string, isName: boolean): Promise<string> {
    const clean = value.trim()
    if (!label.trim() || !clean) throw new Error('A name and a value are needed.')
    const ids = this.secrets.read().identifiers
    let n = 1
    while (ids.some((i) => i.name === `PERSONAL_${n}`)) n++
    const name = `PERSONAL_${n}`
    this.secrets.update((d) => { d.identifiers.push({ name, values: [clean], kind: isName ? 'name' : 'id', label: label.trim(), custom: { label: label.trim() } }) })
    this.masker = new Masker(this.secrets.read().identifiers)
    await this.reloadEngineWhenIdle()
    return name
  }

  /**
   * The student changed their name, student number, …: stored encrypted, masked from the next event on. Memory keeps
   * the placeholder (the fact "name is {{FULL_NAME}}" is added when the value is new, removed when it is cleared), and
   * the engine reloads between questions so the privacy plugin knows the new value.
   */
  async setIdentity(id: string, value: string | Record<string, string>): Promise<void> {
    if (id.startsWith('custom:')) {
      // a detail the student added: change its value, or delete it when emptied
      const name = id.slice('custom:'.length)
      const v = typeof value === 'string' ? value.trim() : ''
      this.secrets.update((d) => {
        const e = d.identifiers.find((i) => i.name === name && i.custom)
        if (e && v) e.values = [v]
        if (!v) d.identifiers = d.identifiers.filter((i) => !(i.name === name && i.custom))
      })
      this.masker = new Masker(this.secrets.read().identifiers)
      await this.reloadEngineWhenIdle()
      return
    }
    const hatch = activeHatch(this.installedPack()?.hatch)
    const q = hatch.questions.find((x) => x.id === id && x.type === 'identifier' && x.variable)
    if (!q) throw new Error(`unknown identifier ${id}`)
    const entry = identifiersFrom({ ...hatch, questions: [q] }, { [id]: value })[0]
    this.secrets.update((d) => {
      d.identifiers = d.identifiers.filter((i) => i.name !== q.variable)
      if (entry) d.identifiers.push(entry)
    })
    this.masker = new Masker(this.secrets.read().identifiers)
    const placeholder = `{{${q.variable}}}`
    const user = this.userMemory('user')
    const has = user.some((e) => e.includes(placeholder))
    if (entry && !has && q.remember) this.writeMemory('user', [...user, q.remember.replace('{answer}', placeholder)])
    if (!entry && has) this.writeMemory('user', user.filter((e) => !e.includes(placeholder)))
    await this.reloadEngineWhenIdle()
  }

  private writeMemory(target: MemoryTarget, entries: string[]): void {
    const file = this.memoryFile(target)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, entries.length ? renderUserMd(entries) : '')
  }

  private get rpcClient(): HermesClient {
    if (!this.client || this.hermes?.state !== 'ready') throw new Error('The AI engine is not running.')
    return this.client
  }

  private get readyRpc(): HermesProcess['rpc'] {
    void this.rpcClient // throws when the engine is not running
    return this.hermes!.rpc
  }

  async listSessions(): Promise<SessionRow[]> {
    const res = await this.hermes!.rpc.request('session.list', { limit: 50 })
    const pins = this.settings.read().pinnedChats ?? []
    const rows = res.sessions
      .filter((r) => r.title !== 'Tomo provider check')
      .map((r) => ({ id: r.id, title: this.masker.mask(r.title || r.preview || ''), startedAt: r.started_at, messageCount: r.message_count, pinned: pins.includes(r.id) }))
    // pinned first (in pin order), then the rest as Hermes lists them (newest first)
    return [...rows.filter((r) => r.pinned).sort((a, b) => pins.indexOf(a.id) - pins.indexOf(b.id)), ...rows.filter((r) => !r.pinned)]
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    const t = title.trim()
    if (!t) return
    // the name goes into Hermes' database: identifiers typed into it become placeholders like everything else
    await this.withSession(sessionId, (id) => this.readyRpc.request('session.title', { session_id: id, title: this.masker.mask(t) }))
  }

  pinSession(sessionId: string, pinned: boolean): void {
    this.settings.update((s) => {
      const rest = (s.pinnedChats ?? []).filter((x) => x !== sessionId)
      s.pinnedChats = pinned ? [sessionId, ...rest] : rest
    })
  }

  /** Deletes a chat for good (Hermes' session and transcript). Hermes refuses to delete a chat that is open in the
   * engine, so an open one is stopped and closed first. */
  async deleteSession(sessionId: string): Promise<void> {
    const runtime = this.runtimeIds.get(sessionId)
    if (runtime) {
      if (this.runningTurns.has(sessionId)) await this.readyRpc.request('session.interrupt', { session_id: runtime }).catch(() => undefined)
      await this.readyRpc.request('session.close', { session_id: runtime }).catch(() => undefined)
      this.runtimeIds.delete(sessionId)
      this.storedIds.delete(runtime)
      this.runningTurns.delete(sessionId)
    }
    await this.readyRpc.request('session.delete', { session_id: sessionId })
    this.chatFiles.forget(sessionId)
    this.turnCounts.delete(sessionId)
    this.pinSession(sessionId, false)
  }

  /**
   * Chats are known to the window by their STORED id (the one in the chat list), which survives engine restarts. The
   * gateway runs each open chat under a runtime id that a restart (provider, pack update, identity, consent) makes
   * invalid; Hermes expects the client to session.resume the stored id then (tui_gateway/session_registry.py). So the
   * window never sees runtime ids: they are looked up here and resumed on first use after a restart.
   */
  private readonly runtimeIds = new Map<string, string>()
  private readonly storedIds = new Map<string, string>()

  private remember(stored: string, runtime: string): void {
    this.runtimeIds.set(stored, runtime)
    this.storedIds.set(runtime, stored)
  }

  /** The stored id for an event's runtime id (events of chats the window did not open keep theirs). */
  private storedId(runtime: string): string {
    return this.storedIds.get(runtime) ?? runtime
  }

  private async runtimeId(stored: string, fresh = false): Promise<string> {
    const known = this.runtimeIds.get(stored)
    if (known && !fresh) return known
    const res = await this.readyRpc.request('session.resume', { session_id: stored })
    this.remember(stored, res.session_id)
    return res.session_id
  }

  /** A chat call with the runtime id; once more after a resume when the gateway no longer knows it. */
  private async withSession<T>(stored: string, fn: (runtime: string) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.runtimeId(stored))
    } catch (e) {
      if (!/session not found/i.test(e instanceof Error ? e.message : String(e))) throw e
      return fn(await this.runtimeId(stored, true))
    }
  }

  async createSession(): Promise<string> {
    const { session_id, stored_session_id } = await this.rpcClient.createSession()
    const stored = stored_session_id || session_id
    this.remember(stored, session_id)
    this.turnCounts.set(stored, 0)
    return stored
  }

  async history(sessionId: string): Promise<HistoryMessage[]> {
    const res = await this.readyRpc.request('session.resume', { session_id: sessionId })
    this.remember(sessionId, res.session_id)
    const rows = res.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool')
      .filter((m) => m.display_kind !== 'hidden')
      .map((m): HistoryMessage => m.role === 'tool'
        ? { role: 'tool', text: '', name: m.name ?? undefined, args: m.args ? this.masker.maskAny(m.args) as Record<string, unknown> : undefined, ...privacyMarks(String(m.text ?? '')) }
        : { role: m.role as HistoryMessage['role'], text: this.masker.mask(String(m.text ?? '')), name: m.name ?? undefined })
      .filter((m) => m.role !== 'assistant' || m.text.trim())
    // the files Tomo made in each turn, after that turn's rows (the window shows them as cards again)
    const made = this.chatFiles.made(sessionId)
    const out: HistoryMessage[] = []
    let turn = 0
    const flush = (t: number) => { for (const e of made.filter((x) => x.turn === t)) out.push({ role: 'tool', text: '', name: 'tomo_files', args: { files: e.files } }) }
    for (const r of rows) {
      if (r.role === 'user') { flush(turn); turn++ }
      out.push(r)
    }
    flush(turn)
    this.turnCounts.set(sessionId, turn)
    return out
  }

  /** A file the window may open, preview, drag or save: in the workshop, or one a student added to a chat. */
  checkFile(path: string): string {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('not a file')
    const ok = inside(path, this.opts.paths.workshop) || this.chatFiles.allAdded().has(path)
    if (!ok || !existsSync(path) || !statSync(path).isFile()) throw new Error('not a file Tomo may open')
    return path
  }

  /** Sessions with a turn in progress (asked before quitting on close). */
  private readonly runningTurns = new Set<string>()
  get busy(): boolean {
    return this.runningTurns.size > 0 && this.hermes?.state === 'ready'
  }

  async send(sessionId: string, text: string, topic?: string, attachments: Attachment[] = []): Promise<void> {
    const files = checkAttachments(attachments, this.settings.read().filesAllowed !== false)
    this.chatFiles.addAdded(sessionId, files.map((f) => f.path))
    // which question of the chat this is, and the workshop before it (its new files become cards afterwards)
    if (!this.turnCounts.has(sessionId)) await this.history(sessionId).catch(() => this.turnCounts.set(sessionId, 0))
    const turn = (this.turnCounts.get(sessionId) ?? 0) + 1
    this.turnCounts.set(sessionId, turn)
    this.turnWorkshop.set(sessionId, { turn, before: snapshotWorkshop(this.opts.paths.workshop) })
    this.runningTurns.add(sessionId)
    this.study.turnStarted(sessionId, topic ?? null)
    try {
      await this.withSession(sessionId, async (id) => {
        // pictures go to the model as pixels with the next turn; Hermes writes their path into the message after Tomo
        // masked it (and auxiliary calls such as the chat title see it unmasked), so image.attach gets a copy in the
        // workshop under a neutral name, never a path with the student's name in it. Documents stay where they are
        // and are named in the prompt Tomo masks; the agent reads them with read_file.
        for (const f of files.filter((a) => a.kind === 'image')) await this.readyRpc.request('image.attach', { session_id: id, path: this.neutralImage(f.path) })
        return this.rpcClient.submit(id, withAttachments(text, files)) // masked inside HermesClient
      })
    } catch (e) {
      this.runningTurns.delete(sessionId)
      throw e
    }
  }

  async interrupt(sessionId: string): Promise<void> {
    await this.withSession(sessionId, (id) => this.rpcClient.interrupt(id))
  }

  // ------------------------------------------------------------------ settings
  async listModels() {
    return listModels(this.hermes!.rpc)
  }

  async setModel(model: string): Promise<void> {
    const s = this.settings.read()
    if (!s.provider) throw new Error('No provider')
    const provider = providerConfig(s.provider).model.provider as string
    const { session_id: sessionId } = await this.rpcClient.createSession()
    await setModel(this.hermes!.rpc, sessionId, model, provider)
    this.settings.update((st) => {
      st.provider = { ...st.provider!, model }
      st.connections = connectionsOf(st).map((c) => (c.id === st.provider!.id ? { ...c, model } : c))
    })
  }

  async setReasoning(level: Reasoning): Promise<void> {
    // Hermes' config.set refuses an empty level, so "default" is written into config.yaml (applies from the next chat)
    if (level !== 'default') await setReasoning(this.hermes!.rpc, level)
    this.settings.update((st) => {
      st.provider = { ...st.provider!, reasoning: level }
      st.connections = connectionsOf(st).map((c) => (c.id === st.provider!.id ? { ...c, reasoning: level } : c))
    })
    if (level === 'default') {
      const s = this.settings.read()
      writeConfig(this.opts.paths.hermesHome, this.configSettings(s))
    }
  }

  /** Hermes' memory files: USER.md (about the student) and MEMORY.md (Tomo's own notes). Entries keep placeholders. */
  private memoryFile(target: MemoryTarget): string {
    return join(this.opts.paths.hermesHome, 'memories', target === 'user' ? 'USER.md' : 'MEMORY.md')
  }

  userMemory(target: MemoryTarget = 'user'): string[] {
    const file = this.memoryFile(target)
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').split(USER_MD_SEPARATOR).map((e) => e.trim()).filter(Boolean)
  }

  /**
   * The student edited or deleted memory (Settings → Memory). The screen shows real values; they become placeholders
   * again before anything is written. Hermes reads memory when a chat starts, so the change applies from the next chat
   * (an open chat keeps its snapshot; Hermes re-reads the file under its own lock before it writes, so nothing is lost).
   */
  saveMemory(target: MemoryTarget, entries: string[]): string[] {
    const masked = entries.map((e) => this.masker.mask(e).trim()).filter(Boolean)
    this.writeMemory(target, masked)
    return masked
  }

  /** Export: settings (no secrets), what Tomo remembers, and the chat list — identifiers stay placeholders. */
  async exportData(target: string): Promise<string> {
    const data = {
      exported_at: new Date().toISOString(),
      settings: { ...this.settings.read() },
      memory: this.userMemory(),
      chats: this.hermes?.state === 'ready' ? await this.listSessions() : [],
    }
    writeFileSync(target, JSON.stringify(data, null, 2))
    return target
  }

  async deleteData(scope: 'chats' | 'everything'): Promise<void> {
    await this.stopEngine()
    if (scope === 'chats') {
      for (const f of ['state.db', 'state.db-wal', 'state.db-shm', 'sessions']) rmSync(join(this.opts.paths.hermesHome, f), { recursive: true, force: true })
      this.settings.update((st) => { st.pinnedChats = [] })
      await this.startEngine(true)
      return
    }
    for (const name of readdirSync(this.opts.paths.data)) rmSync(join(this.opts.paths.data, name), { recursive: true, force: true })
    this.opts.portableKey?.reset()
  }
}

/** Connected providers; settings from before connections existed hold only the one in use. */
export function connectionsOf(s: Settings): Connection[] {
  return s.connections ?? (s.provider ? [s.provider] : [])
}

/** Fallback is on by default: the student's pick, else the first other connection with its model; 'off' turns it off. */
export function fallbackOf(s: Settings): FallbackChoice | null {
  if (s.fallbackPick === 'off' || !s.provider) return null
  const others = connectionsOf(s).filter((c) => c.id !== s.provider!.id)
  const picked = s.fallbackPick ? others.find((c) => c.id === (s.fallbackPick as FallbackChoice).id) : undefined
  if (picked) return { id: picked.id, model: (s.fallbackPick as FallbackChoice).model }
  const first = others[0]
  return first ? { id: first.id, model: first.model } : null
}

function fallbackSelection(s: Settings): ProviderChoice | undefined {
  const fb = fallbackOf(s)
  const conn = fb ? connectionsOf(s).find((c) => c.id === fb.id) : undefined
  if (!fb || !conn) return undefined
  const { models: _models, ...choice } = conn
  return { ...choice, model: fb.model }
}
