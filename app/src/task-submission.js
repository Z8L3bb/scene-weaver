import { localRead, localWrite, localRemove, storageKey } from './local-state.js'

const journalKey = (base, jobId) => storageKey(base, `submission:${jobId}`)
export function readSubmission(base, jobId) {
  const value = localRead(journalKey(base, jobId))
  return value?.jobId === jobId && typeof value.path === 'string' && value.body?.request_id ? value : null
}
export function rememberSubmission(base, jobId, path, body, operation) {
  const request = { jobId, path, body: { ...body, request_id: crypto.randomUUID() }, operation }
  localWrite(journalKey(base, jobId), request)
  return request
}
export function forgetSubmission(base, request) {
  // An older tab must not clear a newer submission's recovery record.
  if (readSubmission(base, request.jobId)?.body.request_id === request.body.request_id) localRemove(journalKey(base, request.jobId))
}
export const uncertainSubmission = error => !error.status || error.status >= 500 || error.status === 408 || error.status === 429
