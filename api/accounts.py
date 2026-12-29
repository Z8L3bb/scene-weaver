"""Local accounts, revocable sessions, and project ownership."""
from contextvars import ContextVar
from pathlib import Path
import hashlib, hmac, json, os, re, secrets, sqlite3, threading, time
from fastapi import HTTPException

actor = ContextVar('scene_user', default=None)
COOKIE = 'scene_session'
ENTRY_COOKIE = {'user': 'scene_user_session', 'admin': 'scene_admin_session'}
GUEST_MAX_AGE = 365 * 24 * 60 * 60

class Accounts:
    def __init__(self, path, enabled=False, user_login_required=True):
        self.path=Path(path); self.enabled=enabled; self.user_login_required=user_login_required; self.attempts={}; self.lock=threading.Lock()
    def connect(self):
        con=sqlite3.connect(self.path, timeout=10); con.row_factory=sqlite3.Row; return con
    def initialize(self):
        self.path.parent.mkdir(parents=True,exist_ok=True);os.chmod(self.path.parent,0o700)
        if self.path.exists():
            with self.connect() as source:
                columns={r['name'] for r in source.execute('PRAGMA table_info(sessions)')}
                backup=self.path.with_name(self.path.name+'.before-dual-entry')
                if columns and 'audience' not in columns and not backup.exists():
                    fd=os.open(backup,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
                    with sqlite3.connect(backup) as destination:source.backup(destination)
        with self.connect() as db:
            db.executescript('''CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, password TEXT NOT NULL, role TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
            CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, username TEXT NOT NULL, expires REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS owners(job TEXT PRIMARY KEY, username TEXT NOT NULL);''')
            if 'audience' not in {r['name'] for r in db.execute('PRAGMA table_info(sessions)')}:
                db.execute("ALTER TABLE sessions ADD COLUMN audience TEXT NOT NULL DEFAULT 'legacy'")
            db.executescript('''CREATE TABLE IF NOT EXISTS publications(job TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS automation_tokens(id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, username TEXT NOT NULL, expires REAL NOT NULL);''')
            db.execute('CREATE TABLE IF NOT EXISTS audit_events(id INTEGER PRIMARY KEY, at REAL NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL)')
        os.chmod(self.path,0o600)
    def migrate_showcase(self,data_dir):
        with self.connect() as db:
            if db.execute("SELECT 1 FROM metadata WHERE key='publications-v1'").fetchone():return
            for path in Path(data_dir).glob('*/project.json'):
                if path.parent.name.startswith('.') or self.owner(path.parent.name)!='admin':continue
                saved=json.loads(path.read_text())
                if saved.get('favorite') is True:db.execute('INSERT OR IGNORE INTO publications VALUES(?,1)',(path.parent.name,))
            db.execute("INSERT INTO metadata VALUES('publications-v1','done')")
    def published(self,job):
        with self.connect() as db:
            row=db.execute('SELECT enabled FROM publications WHERE job=?',(job,)).fetchone()
        return bool(row and row['enabled'])
    def publish(self,job,enabled):
        with self.connect() as db:db.execute('INSERT INTO publications VALUES(?,?) ON CONFLICT(job) DO UPDATE SET enabled=excluded.enabled',(job,int(enabled)))
    def reset_password(self,name,password):
        if not isinstance(password,str) or not 12<=len(password)<=128:raise ValueError('密码需为12–128个字符')
        salt=secrets.token_hex(16);digest=hashlib.pbkdf2_hmac('sha256',password.encode(),salt.encode(),600000).hex()
        with self.connect() as db:
            row=db.execute('SELECT role FROM users WHERE name=?',(name,)).fetchone()
            if not row:raise HTTPException(404,'账号不存在')
            if row['role']!='user':raise HTTPException(400,'此处仅可重置普通用户密码')
            db.execute('UPDATE users SET password=? WHERE name=?',(salt+':'+digest,name))
            db.execute('DELETE FROM sessions WHERE username=?',(name,))
            db.execute('DELETE FROM automation_tokens WHERE username=?',(name,))
        self.audit('重置用户密码',name)
    def audit(self,action,target):
        user=actor.get()
        if not self.enabled or not user or user['role']!='admin':return
        with self.connect() as db:db.execute('INSERT INTO audit_events(at,actor,action,target) VALUES(?,?,?,?)',(time.time(),user['username'],action,str(target)[:256]))
    def add(self,name,password,role='user'):
        if not isinstance(name,str) or not re.fullmatch(r'[A-Za-z0-9_-]{3,32}',name):raise ValueError('用户名需为3–32位字母、数字、下划线或短横线')
        if not isinstance(password,str) or not 12<=len(password)<=128:raise ValueError('密码需为12–128个字符')
        if role not in {'user','admin'}:raise ValueError('角色无效')
        salt=secrets.token_hex(16);digest=hashlib.pbkdf2_hmac('sha256',password.encode(),salt.encode(),600000).hex()
        try:
            with self.connect() as db:db.execute('INSERT INTO users(name,password,role) VALUES(?,?,?)',(name,salt+':'+digest,role))
        except sqlite3.IntegrityError:raise ValueError('用户名已存在') from None
    def login(self,name,password,address,audience='user'):
        if not isinstance(name,str) or not isinstance(password,str) or len(name)>64 or len(password)>128:raise HTTPException(401,'用户名或密码不正确')
        now=time.time();key=(address,name)
        with self.lock:
            self.attempts={k:v for k,v in self.attempts.items() if now-v[0]<900}
            first,count=self.attempts.get(key,(now,0))
            if count>=8:raise HTTPException(429,'尝试次数较多，请15分钟后重试')
            self.attempts[key]=(first,count+1)
        with self.connect() as db:
            row=db.execute('SELECT * FROM users WHERE name=?',(name,)).fetchone()
            stored=row['password'] if row else 'invalid:'+('0'*64)
            salt,digest=stored.split(':');actual=hashlib.pbkdf2_hmac('sha256',password.encode(),salt.encode(),600000).hex()
            if not row or not hmac.compare_digest(actual,digest) or not row['enabled']:raise HTTPException(401,'用户名或密码不正确')
            if row['role']!=('admin' if audience=='admin' else 'user'):raise HTTPException(403,'请使用对应入口的账号登录')
            token=secrets.token_urlsafe(32);db.execute('DELETE FROM sessions WHERE expires<?',(now,))
            db.execute('INSERT INTO sessions(token,username,expires,audience) VALUES(?,?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),name,now+43200,audience))
        with self.lock:self.attempts.pop(key,None)
        return token,{'username':name,'role':row['role']}
    def session(self,token,audience='user'):
        if not token or len(token)>128:return None
        with self.connect() as db:
            row=db.execute('SELECT u.name,u.role FROM sessions s JOIN users u ON u.name=s.username WHERE s.token=? AND s.expires>? AND s.audience=? AND u.enabled=1',(hashlib.sha256(token.encode()).hexdigest(),time.time(),audience)).fetchone()
        if row and row['role']!=('admin' if audience=='admin' else 'user'):return None
        return {'username':row['name'],'role':row['role']} if row else None
    def guest(self):
        # The colon reserves this namespace: ordinary account names cannot use it.
        name='guest:'+secrets.token_hex(12)
        token=secrets.token_urlsafe(32)
        with self.connect() as db:
            db.execute('INSERT INTO users(name,password,role) VALUES(?,?,?)',
                       (name,secrets.token_hex(16)+':'+secrets.token_hex(32),'user'))
            db.execute('INSERT INTO sessions(token,username,expires,audience) VALUES(?,?,?,?)',
                       (hashlib.sha256(token.encode()).hexdigest(),name,time.time()+GUEST_MAX_AGE,'user'))
        return token,{'username':name,'role':'user'}
    def logout(self,token):
        with self.connect() as db:db.execute('DELETE FROM sessions WHERE token=?',(hashlib.sha256(token.encode()).hexdigest(),))
    def owner(self,job):
        if not self.enabled:return 'admin'
        with self.connect() as db:row=db.execute('SELECT username FROM owners WHERE job=?',(job,)).fetchone()
        return row['username'] if row else 'admin'
    def bind(self,job):
        if self.enabled:
            with self.connect() as db:db.execute('INSERT INTO owners VALUES(?,?)',(job,actor.get()['username']))
    def writable(self,job):
        user=actor.get()
        return not self.enabled or bool(user and (user['role']=='admin' or self.owner(job)==user['username']))
    def readable(self,job,data_dir):
        if self.writable(job):return True
        return self.published(job) and (Path(data_dir)/job/'project.json').is_file()
    def require(self,job,data_dir,write=False):
        if not (self.writable(job) if write else self.readable(job,data_dir)):
            raise HTTPException(403 if self.readable(job,data_dir) else 404,'此展示作品仅供浏览，请复制后创作' if self.readable(job,data_dir) else '项目不存在或无权访问')
    def admin(self):
        if self.enabled and (not actor.get() or actor.get()['role']!='admin'):raise HTTPException(403,'此操作仅限管理员')
    def issue_automation(self,username,days=30):
        if not isinstance(days,int) or not 1<=days<=90:raise ValueError('有效期需为1–90天')
        token=secrets.token_urlsafe(32);token_id=secrets.token_hex(8)
        with self.connect() as db:
            user=db.execute('SELECT role,enabled FROM users WHERE name=?',(username,)).fetchone()
            if not user or user['role']!='user' or not user['enabled']:raise ValueError('自动执行凭证必须绑定启用的普通用户')
            db.execute('INSERT INTO automation_tokens VALUES(?,?,?,?)',(token_id,hashlib.sha256(token.encode()).hexdigest(),username,time.time()+days*86400))
        return {'id':token_id,'token':token,'username':username}
    def automation(self,token):
        if not token or len(token)>128:return None
        with self.connect() as db:
            row=db.execute("SELECT u.name FROM automation_tokens t JOIN users u ON u.name=t.username WHERE t.digest=? AND t.expires>? AND u.enabled=1 AND u.role='user'",(hashlib.sha256(token.encode()).hexdigest(),time.time())).fetchone()
        return {'username':row['name'],'role':'user','automation':True} if row else None
