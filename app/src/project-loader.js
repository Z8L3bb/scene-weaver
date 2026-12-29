// Viewing a shared showcase does not require its private authoring prompt.
export async function loadProjectData(api, jobId, base) {
  const saved = await api(`/jobs/${jobId}/state`, {}, base)
  const prompt = saved.permissions?.write === false
    ? {}
    : await api(`/jobs/${jobId}/chat/prompt`, {}, base)
  return { saved, prompt }
}
