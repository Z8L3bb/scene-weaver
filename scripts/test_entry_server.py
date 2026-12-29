"""Verify dual-listener orchestration without binding sockets or starting the website."""
import asyncio,sys,unittest
from pathlib import Path
from contextlib import asynccontextmanager
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from scripts.test_accounts import main
from scripts.start_server import serve_entries

class EntryServerTest(unittest.TestCase):
 def test_single_lifespan_for_both_listeners(self):
  events=[]
  class Socket:
   def close(self):events.append('close')
  class Config:
   def __init__(self,app,**kwargs):self.app=app;events.append((app.entry,kwargs['host'],kwargs['port'],kwargs['lifespan']))
   def bind_socket(self):events.append('bind');return Socket()
  class Server:
   def __init__(self,config):self.config=config;self.should_exit=False
   async def serve(self,**kwargs):
    self.assert_running=events.count('start')==1;assert self.assert_running
    assert self.config.app.app is main.app
    events.append('serve-'+self.config.app.entry);await asyncio.sleep(.01)
  @asynccontextmanager
  async def lifespan(app):
   events.append('start');yield;events.append('stop')
  with patch('uvicorn.Config',Config),patch('uvicorn.Server',Server),patch.object(main.app.router,'lifespan_context',lifespan):
   asyncio.run(serve_entries('127.0.0.1',8000,8001))
  self.assertEqual(events.count('start'),1);self.assertEqual(events.count('stop'),1);self.assertEqual(events.count('close'),2)
  self.assertIn(('user','127.0.0.1',8000,'off'),events);self.assertIn(('admin','127.0.0.1',8001,'off'),events)
 def test_bind_failure_starts_no_worker(self):
  events=[]
  class Socket:
   def close(self):events.append('closed')
  class Config:
   def __init__(self,app,**kwargs):self.entry=app.entry
   def bind_socket(self):
    if self.entry=='admin':raise OSError('occupied')
    return Socket()
  @asynccontextmanager
  async def lifespan(app):events.append('started');yield
  with patch('uvicorn.Config',Config),patch.object(main.app.router,'lifespan_context',lifespan):
   with self.assertRaises(OSError):asyncio.run(serve_entries('127.0.0.1',8000,8001))
  self.assertEqual(events,['closed'])
if __name__=='__main__':unittest.main()
