import { isTauri } from '@tauri-apps/api/core'
import { tauriApi } from './tauriApi'
import { createMock } from './mockApi'
export const desktop = isTauri()
export const api = desktop ? tauriApi : createMock()
export const message = (e: unknown) =>
  typeof e === 'object' && e && 'message' in e ? String(e.message) : '操作失败，请重试'
