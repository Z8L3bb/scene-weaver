"""Create a local account without putting passwords in shell arguments."""
import argparse,getpass,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from api.accounts import Accounts
parser=argparse.ArgumentParser();parser.add_argument('username');parser.add_argument('--role',choices=['user','admin'],default='user');parser.add_argument('--database',type=Path,default=Path(__file__).resolve().parents[1]/'data/auth/accounts.sqlite3');args=parser.parse_args()
password=getpass.getpass('Password: ')
if password!=getpass.getpass('Confirm password: '):raise SystemExit('Passwords do not match')
a=Accounts(args.database,True);a.initialize();a.add(args.username,password,args.role);print('Account created:',args.username,args.role)
