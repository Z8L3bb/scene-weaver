// Homepage and gallery share the administrator-published collection.
export const COVER_INTERVAL = 5000
export const COVER_FADE = 1000
export function coverProjects(items, origin) {
  return (Array.isArray(items) ? items : []).filter(p => (p.published ?? p.favorite) === true && p.scene_ready && !p.scene_stale).flatMap(p => {
    try {
      const url = new URL(p.thumbnail_url, origin)
      if (url.origin !== origin || !url.pathname.startsWith(`/jobs/${encodeURIComponent(p.job_id)}/`)) return []
      url.pathname = url.pathname.replace(/\/thumbnail\.jpg$/, '/image.png')
      if (!url.pathname.endsWith('/image.png')) return []
      return [{ id: p.job_id, name: p.name || '收藏作品', url: url.pathname, key: `${p.job_id}:${p.current_scene_version}:${url.pathname}` }]
    } catch { return [] }
  })
}
export function nextCover(items, currentKey, excluded = new Set()) {
  const start = items.findIndex(p => p.key === currentKey)
  for (let offset = 1; offset <= items.length; offset++) {
    const candidate = items[(start + offset) % items.length]
    if (!excluded.has(candidate.key)) return candidate
  }
  return null
}
