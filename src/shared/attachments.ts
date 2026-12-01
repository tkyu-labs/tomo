// Files a student adds to a message (0.4.0). They go into the prompt in Hermes' own drop format, so the agent sees
// where they are and reads them with read_file (documents) or as pictures (images, through image.attach); the window
// turns these lines back into chips, for a message just sent and for a stored chat alike.

export interface Attachment {
  /** absolute path on this computer (dropped / chosen files: where they are; pasted screenshots: in the workshop) */
  path: string
  name: string
  kind: 'file' | 'image'
  size: number
}

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']

export function attachmentKind(name: string, mime = ''): 'file' | 'image' {
  const lower = name.toLowerCase()
  return mime.startsWith('image/') || IMAGE_EXTENSIONS.some((e) => lower.endsWith(e)) ? 'image' : 'file'
}

const LINE = /\n*\[User attached (file|image): ([^\]\n]+)\]/g

/** The prompt: the student's text, then one line per attachment (a document by its path, an image by its name). */
export function withAttachments(text: string, attachments: Pick<Attachment, 'path' | 'name' | 'kind'>[]): string {
  if (!attachments.length) return text
  const lines = attachments.map((a) => `[User attached ${a.kind}: ${a.kind === 'image' ? a.name : a.path}]`)
  return [text.trim(), ...lines].filter(Boolean).join('\n')
}

/** The text without the attachment lines, and the attachments named in them (file name only, for chips). */
export function splitAttachments(prompt: string): { text: string; files: { name: string; kind: 'file' | 'image' }[] } {
  const files: { name: string; kind: 'file' | 'image' }[] = []
  const text = prompt.replace(LINE, (_m, kind: 'file' | 'image', ref: string) => {
    files.push({ kind, name: ref.trim().split(/[\\/]/).pop() ?? ref.trim() })
    return ''
  }).trim()
  return { text, files }
}
