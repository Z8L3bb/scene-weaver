// JSON requests shared by the workbench and independent viewer.
export async function fetchJson(base, path, options = {}) {
  const { timeoutMs = 20000, signal, ...request } = options
  const controller = new AbortController()
  let timedOut = false
  const cancel = () => controller.abort(signal.reason)
  if (signal?.aborted) cancel()
  else signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  try {
    const response = await fetch(`${base}${path}`, { ...request, signal: controller.signal })
    let body
    try { body = await response.json() } catch (cause) {
      if (controller.signal.aborted) throw cause
      const error = new Error(`服务返回了无效响应（HTTP ${response.status}）`)
      error.status = response.ok ? undefined : response.status
      throw error
    }
    if (response.status===401 && typeof location!=='undefined') {
      globalThis.dispatchEvent?.(new Event('scene-auth-expired'))
      if(globalThis.document?.documentElement.dataset.guestAccess!=='true')
        location.assign('/login?reason=expired&next='+encodeURIComponent(location.pathname+location.search))
    }
    if (!response.ok) {
      const detail = body.detail
      const error = new Error(typeof detail === 'string' ? detail : detail?.message || `请求失败（HTTP ${response.status}）`)
      error.status = response.status
      throw error
    }
    return body
  } catch (error) {
    if (timedOut) { const timeout = new Error('连接超时，请检查网络；已提交的后台任务不会因此取消。'); timeout.name = 'TimeoutError'; throw timeout }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

export const postJson = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export function sceneInfoPath(jobId, versionId) {
  return `/jobs/${encodeURIComponent(jobId)}/scene_info${versionId ? `?version=${encodeURIComponent(versionId)}` : ''}`
}
