// Tomo's workshop (<data>/workshop, 0.4.0): the agent's working folder. Before 0.4.0 that was <data>/downloads; its
// files move into workshop/downloads once. Never Documents: OneDrive often backs it up without the student knowing.
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Moves `<data>/downloads` into `<data>/workshop/downloads` (idempotent). One rename when the target does not exist
 * yet; when both exist (an interrupted move, or files written meanwhile) the remaining entries move one by one and an
 * entry already in the target is kept there (the newer copy), and the old folder is removed once empty.
 */
export function moveDownloadsIntoWorkshop(dataDir: string): void {
  const old = join(dataDir, 'downloads')
  if (!existsSync(old)) return
  const target = join(dataDir, 'workshop', 'downloads')
  mkdirSync(join(dataDir, 'workshop'), { recursive: true })
  if (!existsSync(target)) {
    renameSync(old, target)
    return
  }
  for (const name of readdirSync(old)) {
    if (!existsSync(join(target, name))) renameSync(join(old, name), join(target, name))
  }
  try { if (readdirSync(old).length === 0) rmdirSync(old) } catch { /* locked (Windows): tried again at the next start */ }
}
