// `npm run dev:indev`: Tomo in development with the school packs still being worked on (the mirror's packs/indev,
// uploaded with tomo-ui's mirror/push-indev.sh) instead of tomo-packs main. Same as `npm run dev` otherwise.
import { spawn } from 'node:child_process'

const child = spawn('npx', ['electron-vite', 'dev'], { stdio: 'inherit', shell: true, env: { ...process.env, TOMO_PACKS_CHANNEL: 'indev' } })
child.on('exit', (code) => process.exit(code ?? 0))
