let storageUser=''
export function setStorageUser(name){storageUser=name||''}
export const storageKey = (base, suffix) => `scene-weaver:${base}:${storageUser?storageUser+':':''}${suffix}`
export function localRead(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
}
export function localWrite(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Browser storage can be unavailable. */ }
}
export function localRemove(key) {
  try { localStorage.removeItem(key) } catch { }
}

// Trash keeps drafts for restoration. Only permanent removal forgets them.
export function forgetProjectState(base, jobId) {
  const exact = [storageKey(base, `draft:${jobId}`), storageKey(base, `selection:${jobId}`), storageKey(base, `submission:${jobId}`)]
  const viewPrefix = storageKey(base, `view:${jobId}:`)
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    for (const key of keys) if (exact.includes(key) || key?.startsWith(viewPrefix)) localRemove(key)
    const activeKey = storageKey(base, 'active-project')
    if (localRead(activeKey) === jobId) localRemove(activeKey)
  } catch { }
}
