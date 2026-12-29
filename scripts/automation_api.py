"""Scoped REST client; does not expose the credential in process arguments."""
import argparse,json,os,sys,urllib.request,urllib.error
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument('path');parser.add_argument('--method',choices=['GET','POST'],default='GET');parser.add_argument('--body-file',type=Path);parser.add_argument('--base',default=os.environ.get('SCENE_API_BASE_URL','http://127.0.0.1:8000'));parser.add_argument('--credential',type=Path,default=Path(os.environ.get('SCENE_AUTOMATION_FILE','.runtime/automation-credential.json')))
args=parser.parse_args()
if not args.path.startswith('/') or args.path.startswith('//'):parser.error('path must be an API path beginning with /')
if args.credential.stat().st_mode & 0o077:parser.error('凭证文件应仅允许本机用户读取（chmod 600）')
token=json.loads(args.credential.read_text())['token']
body=args.body_file.read_bytes() if args.body_file else (b'{}' if args.method=='POST' else None)
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
request=urllib.request.Request(args.base.rstrip('/')+args.path,data=body,method=args.method,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
try:
    with urllib.request.build_opener(NoRedirect).open(request,timeout=120) as response:sys.stdout.buffer.write(response.read())
except urllib.error.HTTPError as error:
    sys.stderr.write(f'HTTP {error.code}: '+error.read().decode(errors='replace')+'\n');sys.exit(1)
