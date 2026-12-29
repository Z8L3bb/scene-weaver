import {setStorageUser} from './local-state.js'
export const accountReady=fetch('/auth/me').then(async response=>{
 if(response.status===401){location.replace('/login');throw Error('请先登录')}
 if(!response.ok)return null
 const user=await response.json();setStorageUser(user.username);document.documentElement.dataset.accountRole=user.role
 if(user.login_required===false){
  document.documentElement.dataset.guestAccess='true'
  const settings=document.querySelector('#settings-dialog > .settings-fields')
  if(settings){const note=document.createElement('p');note.className='muted';note.textContent='作品会保留在当前浏览器中。换设备或清除网站数据后，无法找回此处的个人作品。';settings.prepend(note)}
  const order=document.getElementById('project-order-toggle');if(order)order.hidden=true
  return user
 }
 const link=document.createElement('a');link.href='/account';link.textContent=`${user.username} · ${user.role==='admin'?'管理员':'普通用户'}`;link.className='account-access';link.setAttribute('aria-label','账号与退出登录')
 const style=document.createElement('style');style.textContent='.account-access{position:fixed;right:20px;bottom:16px;z-index:80;padding:6px 12px;background:#f7f5ef;color:#205d49;border:1px solid #b6c4b9;border-radius:6px;font:13px/1.6 system-ui;text-decoration:none}.account-access:focus-visible{outline:3px solid #af7834;outline-offset:3px}.account-access:hover{background:#e7eee6}.account-access-inline{position:static;display:inline-flex;align-items:center;justify-content:center;min-height:44px;box-sizing:border-box;white-space:nowrap;flex-shrink:0;padding:6px 10px}html #project-order-toggle{display:none!important}';document.head.append(style);const header=document.querySelector('.spaces-header-actions');if(header){link.textContent='账号';link.title=`${user.username} · ${user.role==='admin'?'管理员':'普通用户'}`;link.classList.add('account-access-inline');header.append(link);const settings=document.querySelector('#settings-dialog .settings-fields');if(settings){const account=link.cloneNode(true);account.textContent=`账号：${user.username} · ${user.role==='admin'?'管理员':'普通用户'}`;settings.prepend(account)}}else document.body.append(link);return user
}).catch(error=>{if(location.pathname!=='/login')console.warn('账号状态读取失败');return null})
