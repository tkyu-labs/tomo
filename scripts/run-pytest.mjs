// Runs the Hermes plugin unit tests with the project-local test environment (macOS and Windows); creates it the
// first time (.dev/test-venv: the pinned Python and pytest, with the uv that ships with Tomo).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root = resolve(import.meta.dirname, '..')
const win = process.platform === 'win32'
const venv = join(root, '.dev', 'test-venv')
const py = win ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python')
if (!existsSync(py)) {
  const uv = join(root, 'build', 'uv', win ? 'uv.exe' : 'uv')
  if (!existsSync(uv)) execFileSync(process.execPath, [join(root, 'scripts', 'fetch-uv.mjs')], { stdio: 'inherit' })
  const python = readFileSync(join(root, 'scripts', 'hermes-pin.env'), 'utf8').match(/^HERMES_PYTHON=(.+)$/m)[1].trim()
  rmSync(venv, { recursive: true, force: true }) // a broken one (its Python removed) is made again
  const env = { ...process.env, UV_PYTHON_INSTALL_DIR: join(root, '.dev', 'cache', 'python'), UV_CACHE_DIR: join(root, '.dev', 'cache', 'uv'), UV_PYTHON_PREFERENCE: 'only-managed' }
  execFileSync(uv, ['venv', '-q', venv, '--python', python], { env, stdio: 'inherit' })
  execFileSync(uv, ['pip', 'install', '-q', '-p', venv, 'pytest'], { env, stdio: 'inherit' })
}
// tomo-privacy decrypts kept records with cryptography, a dependency of the pinned Hermes (same version); added to
// an environment made before it was needed
if (spawnSync(py, ['-c', 'import cryptography'], { stdio: 'ignore' }).status !== 0) {
  const uv = join(root, 'build', 'uv', win ? 'uv.exe' : 'uv')
  if (!existsSync(uv)) execFileSync(process.execPath, [join(root, 'scripts', 'fetch-uv.mjs')], { stdio: 'inherit' })
  const env = { ...process.env, UV_CACHE_DIR: join(root, '.dev', 'cache', 'uv') }
  execFileSync(uv, ['pip', 'install', '-q', '-p', venv, 'cryptography==50.0.1'], { env, stdio: 'inherit' })
}
process.exit(spawnSync(py, ['-m', 'pytest', '-q', 'plugins/tests'], { cwd: root, stdio: 'inherit' }).status ?? 1)
