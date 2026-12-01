import { mkdirSync } from 'node:fs'
import { delimiter, join } from 'node:path'

// Variables the gateway inherits from Tomo's own environment. Everything else (including any API keys the user
// happens to have exported in their shell) is dropped: Hermes reads `.env`-style variables from the process, so
// inheriting the whole environment would silently change which provider and key it uses.
const PASS_THROUGH = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TZ',
  // Windows
  'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'COMSPEC', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE',
  'LOCALAPPDATA', 'APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
]

export interface HermesEnvInput {
  base: Record<string, string | undefined>
  hermesHome: string
  /** Hermes' tool runtime (agent-browser, Python, uv) — default `<hermesHome>/tools`; the app may point it at a shared copy. */
  runtimeDir?: string
  /** Folder for npm / uv / node caches that Hermes' tools may create. */
  cacheDir: string
  /** API keys by variable name (OPENAI_API_KEY, GAKUEN_API_KEY, …). Never written to disk. */
  keys?: Record<string, string>
  /** Serialized identifier values for the privacy plugin, which reads and removes it on load. */
  privatePayload?: string
  browser?: { executablePath?: string; profileDir?: string }
  /** Folders put first on PATH (agent-browser, which Tomo installs itself). */
  pathPrefix?: string[]
  /** Tomo's workshop (the agent's working folder: results for the student) and its downloads folder (school files
   * fetched to read, intermediate files). Older packs know the workshop as TOMO_DOCUMENTS. */
  folders?: { workshop?: string; downloads?: string }
  /** Where uv keeps the Pythons it downloads for the terminal (skill venvs point at them): never inside the cache
   * folder, which Settings → Storage can clear. Default `<cacheDir>/python` (before 0.4.0). */
  pythonInstallDir?: string
  /** The engine's own Python: pack skills run their bundled scripts with it (`TOMO_PYTHON`; students rarely have one). */
  python?: string
}

/** The complete environment for the gateway process. */
export function buildHermesEnv(input: HermesEnvInput): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of PASS_THROUGH) {
    const value = input.base[name]
    if (value !== undefined) env[name] = value
  }
  Object.assign(env, {
    HERMES_HOME: input.hermesHome,
    HERMES_RUNTIME_DIR: input.runtimeDir ?? join(input.hermesHome, 'tools'),
    HERMES_GATEWAY_LOCK_DIR: join(input.hermesHome, 'locks'),
    npm_config_cache: join(input.cacheDir, 'npm'),
    UV_CACHE_DIR: join(input.cacheDir, 'uv'),
    UV_PYTHON_INSTALL_DIR: input.pythonInstallDir ?? join(input.cacheDir, 'python'),
    NODE_COMPILE_CACHE: join(input.cacheDir, 'node-compile'),
    // Tools Hermes probes (gh for Copilot detection, git, npm, …) follow XDG / GH_CONFIG_DIR: keep their state in
    // Tomo's folder and hide the user's own GitHub CLI login from the agent (hermes_cli/copilot_auth.py:80-120).
    GH_CONFIG_DIR: join(input.hermesHome, 'xdg', 'gh'),
    XDG_CONFIG_HOME: join(input.hermesHome, 'xdg', 'config'),
    XDG_STATE_HOME: join(input.hermesHome, 'xdg', 'state'),
    XDG_CACHE_HOME: join(input.cacheDir, 'xdg'),
    XDG_DATA_HOME: join(input.hermesHome, 'xdg', 'data'),
    // bytecode caches of every Python the engine starts (incl. the system one) stay in Tomo's folder
    PYTHONPYCACHEPREFIX: join(input.cacheDir, 'pycache'),
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
  })
  if (input.pathPrefix?.length) env.PATH = [...input.pathPrefix, ...(env.PATH ? [env.PATH] : [])].join(delimiter)
  if (input.browser?.executablePath) env.AGENT_BROWSER_EXECUTABLE_PATH = input.browser.executablePath
  if (input.browser?.profileDir) env.AGENT_BROWSER_PROFILE = input.browser.profileDir
  for (const [name, value] of Object.entries(input.keys ?? {})) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`invalid key variable name: ${name}`)
    env[name] = value
  }
  if (input.folders?.downloads) {
    env.TOMO_DOWNLOADS = input.folders.downloads
    try { mkdirSync(input.folders.downloads, { recursive: true }) } catch { /* created by the first download */ }
  }
  // The agent's working folder (terminal commands, and where Hermes looks for project files such as AGENTS.md): Tomo's
  // workshop, never the folder Hermes was started in (its own source tree, with its contributor AGENTS.md, or — in
  // development — inside Tomo's repository). Hermes honours only an existing folder.
  const work = input.folders?.workshop ?? input.folders?.downloads ?? join(input.hermesHome, 'work')
  try { mkdirSync(work, { recursive: true }) } catch { /* Hermes then falls back to its launch folder */ }
  env.TERMINAL_CWD = work
  // packs written for Tomo before 0.4.0 save the files a student keeps into TOMO_DOCUMENTS: the workshop now
  if (input.folders?.workshop) {
    env.TOMO_DOCUMENTS = input.folders.workshop
    env.TOMO_WORKSHOP = input.folders.workshop // tomo-privacy: writes stay inside it
  }
  if (input.python) env.TOMO_PYTHON = input.python
  if (input.privatePayload !== undefined) env.TOMO_PRIVATE = input.privatePayload
  return env
}
