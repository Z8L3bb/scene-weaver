"""Issue/revoke a scoped automation credential. Secrets are written only to a private file."""
import argparse,json,os,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from api.accounts import Accounts
parser=argparse.ArgumentParser();parser.add_argument('--database',type=Path,default=Path(__file__).resolve().parents[1]/'data/auth/accounts.sqlite3')
sub=parser.add_subparsers(dest='command',required=True)
issue=sub.add_parser('issue');issue.add_argument('username');issue.add_argument('--days',type=int,default=30);issue.add_argument('--output',type=Path,required=True)
revoke=sub.add_parser('revoke');revoke.add_argument('id')
args=parser.parse_args();accounts=Accounts(args.database,True);accounts.initialize()
if args.command=='issue':
    args.output.parent.mkdir(parents=True,exist_ok=True)
    # Refuse to overwrite another credential; never print the bearer secret.
    fd=os.open(args.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    try:
        credential=accounts.issue_automation(args.username,args.days)
        with os.fdopen(fd,'w') as stream:json.dump(credential,stream)
    except Exception:
        args.output.unlink(missing_ok=True);raise
    print('凭证已保存：',args.output,'；标识：',credential['id'])
else:
    with accounts.connect() as db:db.execute('DELETE FROM automation_tokens WHERE id=?',(args.id,))
    print('凭证已撤销')
