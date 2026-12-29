const byId=id=>document.getElementById(id);
async function api(path,body){const res=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await res.json();if(!res.ok)throw Error(data.detail||'操作未完成，请重试');return data;}
function resetLocal(){for(const key of Object.keys(localStorage))if(key.startsWith('scene-weaver:'))localStorage.removeItem(key);}
if(byId('login'))byId('login').onsubmit=async event=>{event.preventDefault();const button=event.target.querySelector('button');button.disabled=true;byId('notice').textContent='';try{const user=await api('/auth/login',Object.fromEntries(new FormData(event.target)));const next=new URLSearchParams(location.search).get('next')||'';const safe=/^\/(chat|viewer)(\?|$)/.test(next);location.replace(user.entry==='admin'?'/admin':safe?next:'/chat');}catch(e){byId('notice').textContent=e.message;}finally{button.disabled=false;}};
if(byId('identity'))api('/auth/me').then(user=>byId('identity').textContent=user.username+' · 普通用户').catch(e=>byId('notice').textContent=e.message);
if(byId('logout'))byId('logout').onclick=async()=>{try{await api('/auth/logout',{});resetLocal();location.replace('/login');}catch(e){byId('notice').textContent=e.message;}};

if(byId('login')&&new URLSearchParams(location.search).get('reason')==='expired')byId('notice').textContent='登录已过期，请重新登录；原账号的创作草稿仍保留。';
