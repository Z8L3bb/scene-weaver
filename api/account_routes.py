from pathlib import Path
from fastapi import Request, HTTPException
from fastapi.responses import JSONResponse, FileResponse, RedirectResponse, HTMLResponse
from api.accounts import actor, ENTRY_COOKIE
from api.entrypoints import entry
import os

UI=Path(__file__).parent/'account_ui'

async def object_body(request):
    raw=await request.body()
    if len(raw)>4096:raise HTTPException(413,'请求内容过长')
    try:
        body=await request.json()
    except ValueError:raise HTTPException(400,'请输入有效的请求内容') from None
    if not isinstance(body,dict):raise HTTPException(400,'请求内容应为对象')
    return body

def install(app,accounts,tasks):
    @app.get('/login')
    def login_page(request:Request):
        if entry(request)=='user' and not accounts.user_login_required:
            return RedirectResponse('/chat',status_code=303)
        content=(UI/'login.html').read_text()
        if entry(request)=='admin':content=content.replace('登录一语成景','登录管理工作台').replace('用你的账号进入课文里的世界。','管理作品展示、体验账号与生成任务。').replace('体验账号由管理员提供。','此入口仅供管理员使用。')
        return HTMLResponse(content)
    @app.get('/account')
    def account_page(request:Request):
        if entry(request)=='admin':return RedirectResponse('/admin')
        if not accounts.user_login_required:return RedirectResponse('/chat',status_code=303)
        return FileResponse(UI/'account.html')
    @app.get('/admin')
    def admin_page():
        accounts.admin();return FileResponse(UI/'admin.html')
    @app.get('/auth/entry')
    def entry_info(request:Request):return {'entry':entry(request),'user_url':f"http://127.0.0.1:{os.environ.get('SCENE_USER_PORT','8000')}/chat"}
    @app.get('/auth/ui/{name}')
    def ui(name:str,request:Request):
        if name not in {'account.css','account.js','admin.js'}:raise HTTPException(404)
        if name=='admin.js' and entry(request)=='user':raise HTTPException(404)
        return FileResponse(UI/name)
    @app.post('/auth/login')
    async def login(request:Request):
        if not accounts.enabled:raise HTTPException(503,'账号服务尚未配置')
        if int(request.headers.get('content-length','0'))>4096:raise HTTPException(413)
        body=await object_body(request);audience=entry(request);token,user=accounts.login(body.get('username'),body.get('password'),request.client.host,audience)
        response=JSONResponse({**user,'entry':audience});response.set_cookie(ENTRY_COOKIE[audience],token,max_age=43200,httponly=True,secure=request.url.scheme=='https',samesite='lax',path='/')
        response.headers['Cache-Control']='no-store';return response
    @app.post('/auth/logout')
    def logout(request:Request):
        cookie=ENTRY_COOKIE[entry(request)];accounts.logout(request.cookies.get(cookie,''));response=JSONResponse({'ok':True});response.delete_cookie(cookie,path='/');return response
    @app.get('/auth/me')
    def me(request:Request):return {**(actor.get() or {'username':'local','role':'admin','authentication_enabled':False}),
                                   'entry':entry(request),'authentication_enabled':accounts.enabled,
                                   'login_required':entry(request)=='admin' or accounts.user_login_required}
    @app.get('/admin/users')
    def users():
        accounts.admin()
        counts={}
        for path in tasks().data_dir.iterdir():
            if path.is_dir() and not path.name.startswith('.'):
                owner=accounts.owner(path.name);counts[owner]=counts.get(owner,0)+1
        with accounts.connect() as db:return {'users':[{**dict(r),'project_count':counts.get(r['username'],0)} for r in db.execute('SELECT name AS username,role,enabled FROM users ORDER BY name')]}
    @app.post('/admin/users')
    async def add_user(request:Request):
        accounts.admin();body=await object_body(request);accounts.add(body.get('username'),body.get('password'),'user');accounts.audit('创建普通用户',body['username']);return {'ok':True}
    @app.post('/admin/users/{name}')
    async def change_user(name:str,request:Request):
        accounts.admin();body=await object_body(request)
        if type(body.get('enabled')) is not bool:raise ValueError('账号状态无效')
        with accounts.connect() as db:
            row=db.execute('SELECT role FROM users WHERE name=?',(name,)).fetchone()
            if not row:raise HTTPException(404,'账号不存在')
            if row['role']=='admin':raise HTTPException(400,'管理员账号不能在此停用')
            db.execute('UPDATE users SET enabled=? WHERE name=?',(int(body['enabled']),name))
            db.execute('DELETE FROM sessions WHERE username=?',(name,))
            if not body['enabled']:db.execute('DELETE FROM automation_tokens WHERE username=?',(name,))
        accounts.audit('启用用户' if body['enabled'] else '停用用户',name)
        return {'ok':True}
    @app.post('/admin/users/{name}/password')
    async def reset_password(name:str,request:Request):
        accounts.admin();body=await object_body(request);accounts.reset_password(name,body.get('password'));return {'ok':True}
    @app.get('/admin/tasks')
    def queue():
        accounts.admin();manager=tasks()
        with manager.condition:
            records=sorted(manager.records.values(),key=lambda x:x['created_at'],reverse=True)
            result=[]
            for r in records[:100]:
                latest=manager.latest(r['job_id']);public=manager.get(r['task_id'])
                retryable=r['status']=='failed' and latest and latest['task_id']==r['task_id'] and (manager.data_dir/r['job_id']).exists()
                result.append({**{k:public.get(k) for k in ('task_id','job_id','operation','status','stage','phase','message','created_at','started_at','finished_at','elapsed_sec','queue_position','error')},'owner':accounts.owner(r.get('job_id','')),'retryable':bool(retryable),'retry_hint':'可重试失败任务' if retryable else '项目已有更新任务或已删除，请打开作品检查' if r['status']=='failed' else ''})
            return {'tasks':result}
    @app.get('/admin/audit')
    def audit():
        accounts.admin()
        with accounts.connect() as db:return {'events':[dict(row) for row in db.execute('SELECT id,at,actor,action,target FROM audit_events ORDER BY id DESC LIMIT 100')]}
