import { describe, expect, it } from 'vitest'
import { engineTasks } from './EngineSetup'

describe('the engine install screen', () => {
  it('marks the steps from the installer stage', () => {
    expect(engineTasks('download', undefined)).toEqual({ download: 'running', unpack: 'pending', install: 'pending', browser: 'pending' })
    expect(engineTasks('install', undefined)).toEqual({ download: 'done', unpack: 'done', install: 'running', browser: 'pending' })
    expect(engineTasks('done', undefined)).toEqual({ download: 'done', unpack: 'done', install: 'done', browser: 'done' })
  })
  it('shows a failure on the step that was running', () => {
    expect(engineTasks('error', 'install')).toEqual({ download: 'done', unpack: 'done', install: 'error', browser: 'pending' })
    expect(engineTasks('error', undefined).download).toBe('error')
  })
})
