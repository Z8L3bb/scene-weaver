import os,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
TEMP=tempfile.TemporaryDirectory();ROOT=Path(TEMP.name);os.environ['DATA_DIR']=str(ROOT/'jobs');os.environ['SCENE_AUTH_DB']=str(ROOT/'auth/accounts.sqlite3');os.environ['SCENE_AUTH_REQUIRED']='1';os.environ['SCENE_USER_LOGIN_REQUIRED']='1';os.environ['COVER_DESIGN_ENABLED']='0'
from api import main
from fastapi.testclient import TestClient
from api.entrypoints import EntryApp
from api.accounts import Accounts
from unittest.mock import patch
import json

class AccountsTest(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  main.accounts.initialize()
  for name,role in [('admin','admin'),('reviewer','user'),('second','user')]:main.accounts.add(name,'test-password-long',role)
  cls.client=TestClient(EntryApp(main.app,'user'));cls.client.__enter__();cls.user_client=cls.client;cls.admin_client=TestClient(EntryApp(main.app,'admin'),base_url='http://testserver:8001')
 @classmethod
 def tearDownClass(cls):cls.client.__exit__(None,None,None);TEMP.cleanup()
 def login(self,name='reviewer'):
  self.client=self.admin_client if name=='admin' else self.user_client
  self.client.cookies.clear();r=self.client.post('/auth/login',json={'username':name,'password':'test-password-long'});self.assertEqual(r.status_code,200);return r
 def create(self,name='测试'):
  r=self.client.post('/projects',json={'name':name,'owner':'admin'});self.assertEqual(r.status_code,201);return r.json()['job_id']
 def test_login_logout_and_hashes(self):
  self.client.cookies.clear();self.assertEqual(self.client.get('/jobs').status_code,401);self.assertEqual(self.client.get('/login').status_code,200)
  self.assertEqual(self.client.post('/auth/login',json={'username':'reviewer','password':'wrong'}).status_code,401)
  r=self.login();self.assertIn('HttpOnly',r.headers['set-cookie']);self.assertEqual(self.client.get('/auth/me').json()['role'],'user')
  token=self.client.cookies.get('scene_user_session');self.client.post('/auth/logout');self.client.cookies.set('scene_user_session',token)
  self.assertEqual(self.client.get('/jobs').status_code,401)
  self.assertNotIn(b'test-password-long',main.AUTH_DB.read_bytes())
 def test_invalid_account_requests(self):
  for body in [None,[],"invalid"]:
   self.assertEqual(self.client.post('/auth/login',content=__import__('json').dumps(body),headers={'Content-Type':'application/json'}).status_code,400)
  self.assertEqual(self.client.post('/auth/login',content='{').status_code,400)
  self.login('admin')
  self.assertEqual(self.client.post('/admin/users',json=[]).status_code,400)
  self.assertEqual(self.client.post('/admin/users/reviewer',json=[]).status_code,400)
 def test_cross_user_and_task_access(self):
  self.login();job=self.create();self.assertEqual(main.accounts.owner(job),'reviewer')
  self.assertEqual(self.client.post(f'/jobs/{job}/project',json={'name':'自己的修改'}).status_code,200)
  self.login('second')
  for method,path,body in [('GET',f'/jobs/{job}/state',None),('POST',f'/jobs/{job}/delete',{}),('GET',f'/jobs/{job}/assets/image.png',None),('POST','/jobs',{'job_id':job,'prompt':'test'})]:
   self.assertIn(self.client.request(method,path,json=body).status_code,[403,404])
  self.assertNotIn(job,[r['job_id'] for r in self.client.get('/jobs').json()['jobs']])
  original=main._tasks().get;main._tasks().get=lambda task:{'job_id':job,'task_id':task}
  try:
   self.assertEqual(self.client.get('/tasks/task-private').status_code,404)
   self.assertEqual(self.client.post('/tasks/task-private/retry',json={}).status_code,404)
  finally:main._tasks().get=original
 def test_showcase_readonly_and_clone(self):
  self.login('admin');job=self.create();self.client.post(f'/jobs/{job}/project',json={'favorite':True});main.accounts.publish(job,True)
  self.login();r=self.client.get(f'/jobs/{job}/state');self.assertEqual(r.status_code,200);self.assertFalse(r.json()['permissions']['write']);self.assertEqual(r.json()['chat_history'],[])
  for suffix in ['project','delete','image','reconstruct','chat']:
   self.assertEqual(self.client.post(f'/jobs/{job}/{suffix}',json={}).status_code,403)
  self.assertEqual(self.client.get(f'/jobs/{job}/chat/prompt').status_code,403)
  self.assertEqual(self.client.post('/projects/showcase-order',json={'job_ids':[]}).status_code,404)
  copy=self.client.post(f'/jobs/{job}/clone',json={});self.assertEqual(copy.status_code,201);copyid=copy.json()['job_id'];self.assertEqual(main.accounts.owner(copyid),'reviewer');self.assertFalse(copy.json()['favorite'])
  self.assertEqual(self.client.post(f'/jobs/{copyid}/project',json={'name':'副本修改'}).status_code,200)
 def test_trash_and_local_file_boundary(self):
  self.login();job=self.create()
  r=self.client.post(f'/jobs/{job}/reconstruct',json={'image':'/etc/passwd'});self.assertEqual(r.status_code,403)
  trash=self.client.post(f'/jobs/{job}/delete',json={}).json()['trash_id'];self.login('second')
  self.assertNotIn(trash,[r['trash_id'] for r in self.client.get('/trash').json()['projects']])
  for action in ['restore','purge']:self.assertEqual(self.client.post(f'/trash/{trash}/{action}',json={}).status_code,404)
  self.login();self.assertEqual(self.client.post(f'/trash/{trash}/restore',json={}).status_code,200)
 def test_admin_accounts_disable_and_queue(self):
  self.login();self.assertEqual(self.client.get('/admin/users').status_code,404);self.assertEqual(self.client.get('/admin/tasks').status_code,404)
  self.login('admin');self.assertEqual(self.client.get('/admin/tasks').status_code,200)
  self.assertEqual(self.client.post('/admin/users',json={'username':'newuser','password':'test-password-long','role':'admin'}).status_code,200)
  self.login('newuser');self.assertEqual(self.client.get('/auth/me').json()['role'],'user');token=self.client.cookies.get('scene_user_session')
  self.login('admin');self.assertEqual(self.client.post('/admin/users/newuser',json={'enabled':False}).status_code,200)
  self.client=self.user_client;self.client.cookies.clear();self.client.cookies.set('scene_user_session',token);self.assertEqual(self.client.get('/auth/me').status_code,401)
 def test_csrf_and_cookie_security(self):
  self.login()
  self.assertEqual(self.client.post('/projects',json={},headers={'Origin':'https://unrelated.example'}).status_code,403)
  self.assertEqual(self.client.post('/auth/login',json={},headers={'Origin':'https://unrelated.example'}).status_code,403)
 def test_admin_audit_contains_actions_but_no_secrets(self):
  self.login('admin')
  secret='audit-test-password-long'
  self.assertEqual(self.client.post('/admin/users',json={'username':'audit-user','password':secret}).status_code,200)
  self.assertEqual(self.client.post('/admin/users/audit-user',json={'enabled':False}).status_code,200)
  self.assertEqual(self.client.post('/admin/users/audit-user/password',json={'password':'replacement-password-long'}).status_code,200)
  result=self.client.get('/admin/audit');self.assertEqual(result.status_code,200)
  events=[e for e in result.json()['events'] if e['target']=='audit-user']
  self.assertEqual({e['action'] for e in events},{'创建普通用户','停用用户','重置用户密码'})
  self.assertNotIn(secret,result.text)
  for event in events:self.assertEqual(set(event),{'id','at','actor','action','target'})
  self.login();self.assertEqual(self.client.get('/admin/audit').status_code,404)
 def test_mobile_assets_keep_project_permissions(self):
  from scripts.test_mobile_scene import source
  self.login();job=self.create();source(main.DATA_DIR/job,12)
  self.assertEqual(self.client.get(f'/jobs/{job}/assets/scene-mobile.ply').status_code,200)
  self.assertEqual(self.client.get(f'/jobs/{job}/assets/scene-mobile.ply',headers={'Range':'bytes=0-99'}).status_code,206)
  self.login('second');self.assertEqual(self.client.get(f'/jobs/{job}/assets/scene-mobile.ply').status_code,404)
 def test_entry_roles_cookie_replay_and_host_spoof(self):
  for client,name in [(self.user_client,'admin'),(self.admin_client,'reviewer')]:
   client.cookies.clear()
   self.assertEqual(client.post('/auth/login',json={'username':name,'password':'test-password-long'}).status_code,403)
  self.login('admin');admin_token=self.client.cookies.get('scene_admin_session')
  self.user_client.cookies.clear();self.user_client.cookies.set('scene_user_session',admin_token)
  self.assertEqual(self.user_client.get('/auth/me').status_code,401)
  self.assertEqual(self.user_client.get('/admin/users',headers={'Host':'localhost:8001','X-Scene-Entry':'admin'}).status_code,404)
  self.login();user_token=self.client.cookies.get('scene_user_session')
  self.admin_client.cookies.clear();self.admin_client.cookies.set('scene_admin_session',user_token)
  self.assertEqual(self.admin_client.get('/admin/users').status_code,401)
  self.login('admin')
  self.assertEqual(self.client.post('/admin/users',json={},headers={'Origin':'http://localhost:8000'}).status_code,403)
  self.assertEqual(self.client.get('/').url.path,'/admin')
  self.assertIn('管理工作台',self.client.get('/login').text)
  self.assertNotIn('用户管理',self.user_client.get('/login').text)
 def test_publication_is_independent_of_favorite(self):
  self.login('admin');job=self.create()
  self.client.post(f'/jobs/{job}/project',json={'favorite':True})
  self.login();self.assertEqual(self.client.get(f'/jobs/{job}/state').status_code,404)
  own=self.create();self.client.post(f'/jobs/{own}/project',json={'favorite':True})
  self.assertFalse(main.accounts.published(own))
  self.assertEqual(self.client.post(f'/admin/projects/{own}/publication',json={'published':True}).status_code,404)
  self.login('admin')
  self.assertEqual(self.client.post(f'/admin/projects/{job}/publication',json={'published':True}).status_code,409)
  with patch('api.previews.showcase_status',return_value={'visible':True,'code':'ready','message':'ready'}):
   self.assertEqual(self.client.post(f'/admin/projects/{job}/publication',json={'published':True}).status_code,200)
   self.client.post(f'/jobs/{job}/project',json={'favorite':False})
   self.login();shown=self.client.get('/jobs?showcase=true').json()['jobs'];self.assertIn(job,[p['job_id'] for p in shown]);self.assertNotIn(own,[p['job_id'] for p in shown])
   self.assertEqual(self.client.get(f'/jobs/{job}/state').status_code,200)
   clone=self.client.post(f'/jobs/{job}/clone',json={}).json()['job_id'];self.assertFalse(main.accounts.published(clone))
   self.login('admin');self.assertEqual(self.client.post(f'/admin/projects/{job}/publication',json={'published':False}).status_code,200)
   self.login();self.assertEqual(self.client.get(f'/jobs/{job}/state').status_code,404);self.assertEqual(self.client.get(f'/jobs/{clone}/state').status_code,200)
 def test_legacy_migration_once(self):
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory);jobs=root/'jobs';legacy=jobs/'legacy';legacy.mkdir(parents=True);(legacy/'project.json').write_text(json.dumps({'favorite':True}))
   a=Accounts(root/'auth/db',True);a.initialize();a.migrate_showcase(jobs);self.assertTrue(a.published('legacy'))
   a.publish('legacy',False);a.migrate_showcase(jobs);self.assertFalse(a.published('legacy'))
 def test_guest_entry_persists_and_isolates_projects(self):
  page=ROOT/'app/dist/chat/index.html';page.parent.mkdir(parents=True,exist_ok=True);page.write_text('<html>guest entry fixture</html>')
  with patch.object(main,'ROOT',ROOT),patch.object(main.accounts,'user_login_required',False):
   first=TestClient(EntryApp(main.app,'user'),base_url='https://testserver')
   second=TestClient(EntryApp(main.app,'user'),base_url='https://testserver')
   page=first.get('/login');self.assertEqual(page.status_code,200);self.assertEqual(page.url.path,'/chat')
   identity=first.get('/auth/me').json();self.assertFalse(identity['login_required']);self.assertEqual(identity['role'],'user')
   self.assertTrue(identity['username'].startswith('guest:'))
   token=first.cookies.get('scene_user_session');self.assertTrue(token)
   job=first.post('/projects',json={'name':'访客作品'}).json()['job_id']
   self.assertEqual(main.accounts.owner(job),identity['username'])
   restored=TestClient(EntryApp(main.app,'user'),base_url='https://testserver');restored.cookies.update(first.cookies)
   self.assertEqual(restored.get('/auth/me').json()['username'],identity['username'])
   self.assertEqual(restored.get(f'/jobs/{job}/state').status_code,200)
   self.assertNotEqual(second.get('/auth/me').json()['username'],identity['username'])
   self.assertEqual(second.get(f'/jobs/{job}/state').status_code,404)
   self.assertEqual(second.post(f'/jobs/{job}/delete',json={}).status_code,404)
   main.accounts.publish(job,True)
   self.assertFalse(second.get(f'/jobs/{job}/state').json()['permissions']['write'])
   self.assertEqual(second.post(f'/jobs/{job}/delete',json={}).status_code,403)
   clone=second.post(f'/jobs/{job}/clone',json={});self.assertEqual(clone.status_code,201)
   self.assertEqual(main.accounts.owner(clone.json()['job_id']),second.get('/auth/me').json()['username'])
   self.assertEqual(first.get('/account').url.path,'/chat')
   for path in ['/admin/users','/docs','/openapi.json']:
    self.assertEqual(first.get(path).status_code,404)
   admin=TestClient(EntryApp(main.app,'admin'))
   admin.cookies.set('scene_admin_session',token)
   self.assertEqual(admin.get('/admin/users').status_code,401)
   self.assertIn('管理工作台',admin.get('/login').text)
   self.assertEqual(first.post('/projects',json={},headers={'Origin':'https://unrelated.example'}).status_code,403)
   self.assertEqual(first.get('/jobs',headers={'Authorization':'Bearer invalid'}).status_code,401)
 def test_guest_cookie_and_existing_account_compatibility(self):
  with patch.object(main.accounts,'user_login_required',False):
   client=TestClient(EntryApp(main.app,'user'),base_url='https://testserver')
   response=client.get('/auth/me');cookie=response.headers['set-cookie']
   for flag in ['HttpOnly','Secure','SameSite=lax','Max-Age=31536000']:self.assertIn(flag,cookie)
   self.assertNotIn('set-cookie',client.get('/auth/me').headers)
   self.assertEqual(client.post('/auth/login',json={'username':'reviewer','password':'test-password-long'}).status_code,200)
   self.assertEqual(client.get('/auth/me').json()['username'],'reviewer')
   self.assertFalse(client.get('/auth/me').json()['login_required'])
 def test_old_database_upgrade_keeps_accounts_and_backups(self):
  import sqlite3,hashlib,time
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'accounts.sqlite3'
   with sqlite3.connect(path) as db:
    db.execute('CREATE TABLE sessions(token TEXT PRIMARY KEY, username TEXT NOT NULL, expires REAL NOT NULL)')
    db.execute('INSERT INTO sessions VALUES(?,?,?)',(hashlib.sha256(b'old-token').hexdigest(),'reviewer',time.time()+10000))
   a=Accounts(path,True);a.initialize()
   self.assertTrue(path.with_name(path.name+'.before-dual-entry').exists())
   self.assertIsNone(a.session('old-token'))
   a.add('reviewer','test-password-long');token,_=a.login('reviewer','test-password-long','local')
   self.assertIsNotNone(a.session(token));a.initialize();self.assertIsNotNone(a.session(token))
 def test_automation_scope_and_password_reset(self):
  main.accounts.add('automation-user','test-password-long');credential=main.accounts.issue_automation('automation-user')
  with self.assertRaises(ValueError):main.accounts.issue_automation('admin')
  client=TestClient(EntryApp(main.app,'user'));headers={'Authorization':'Bearer '+credential['token']}
  r=client.post('/projects',json={'name':'自动执行项目'},headers=headers);self.assertEqual(r.status_code,201);job=r.json()['job_id']
  self.assertEqual(main.accounts.owner(job),'automation-user')
  for path,expected in [('/jobs',200),('/tools',200),('/admin/users',404),('/chat',403),('/auth/me',403)]:self.assertEqual(client.get(path,headers=headers).status_code,expected)
  self.assertEqual(client.post(f'/jobs/{job}/reconstruct',json={'image':'/etc/passwd'},headers=headers).status_code,403)
  self.login('automation-user');old=self.client.cookies.get('scene_user_session')
  self.login('admin');self.assertEqual(self.client.post('/admin/users/automation-user/password',json={'password':'new-test-password-long'}).status_code,200)
  self.user_client.cookies.clear();self.user_client.cookies.set('scene_user_session',old)
  self.assertEqual(self.user_client.get('/auth/me').status_code,401)
  self.assertEqual(client.get('/jobs',headers=headers).status_code,401)
  self.assertEqual(self.user_client.post('/auth/login',json={'username':'automation-user','password':'new-test-password-long'}).status_code,200)
  with main.accounts.connect() as db:
   db.execute("INSERT INTO sessions(token,username,expires,audience) VALUES('legacy-token','reviewer',99999999999,'legacy')")
  self.assertIsNone(main.accounts.session('legacy-token'))

if __name__=='__main__':unittest.main()
