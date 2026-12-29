import {accountReady} from './account.js'
import { introFinished } from './intro.js'

// Keep Spark, project requests and restoration out of the unattended opening.
const preview = document.documentElement.classList.contains('spaces-mode')
introFinished.then(async () => {
  await accountReady
  const app = document.getElementById('app')
  if (preview) {
    app.hidden = true; app.inert = true
    document.getElementById('spaces-preview').hidden = false
    await import('./spaces.js')
  } else {
    document.getElementById('spaces-preview').hidden = true
    const chat = await import('./chat.js')
    await chat.ready
    app.inert = false; app.removeAttribute('aria-hidden')
  }
}).catch(() => {
  if (preview) {
    const notice = document.getElementById('spaces-notice')
    notice.textContent = '预览暂时未能加载，请刷新重试。'; notice.hidden = false
    document.getElementById('spaces-empty').hidden = false
    return
  }
  const app = document.getElementById('app')
  app.inert = false; app.removeAttribute('aria-hidden')
  document.getElementById('task-text').textContent = '工作台暂时未能加载，请刷新页面重试。'
  const start = document.getElementById('btn-start')
  start.textContent = '重新加载工作台'; start.onclick = () => location.reload()
})
