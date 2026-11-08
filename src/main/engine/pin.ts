// The Hermes release Tomo installs (mirrors scripts/hermes-pin.env; a test keeps them in step).
export interface HermesPin {
  tag: string
  commit: string
  python: string
  archiveUrl: string
  archiveSha256: string
  /** agent-browser as pinned in that release's pm/lock.json (npm package with every platform's binary). */
  agentBrowser: { version: string; url: string; sha256: string }
}

export const HERMES_PIN: HermesPin = {
  tag: 'v0.22.5',
  commit: 'bf0203a794a07aac3ff764972ab9087baa4e4f4e',
  python: '3.14',
  archiveUrl: 'https://codeload.github.com/NousResearch/hermes-agent/tar.gz/bf0203a794a07aac3ff764972ab9087baa4e4f4e',
  archiveSha256: '0dc2cca54657d162845a77f634e107c61c3fb0bd6c8505212aa2e200591b7cc9',
  agentBrowser: {
    version: '0.26.0',
    url: 'https://registry.npmjs.org/agent-browser/-/agent-browser-0.26.0.tgz',
    sha256: '8a48cf4110d7dc2c12c1c4d6d25e0babdfa31604b537f05df0dc835fe2f854bf',
  },
}
