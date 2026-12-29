"""Load local configuration and run the API plus the built web UI."""
from __future__ import annotations

import argparse
import asyncio
import signal
from contextlib import contextmanager
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def load_local_environment():
    env_file = ROOT / '.env'
    if not env_file.exists():
        return
    for raw in env_file.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        key = key.strip()
        # The AI client reads these from the private file on every request.
        # An explicitly exported process variable still takes precedence.
        if key in {'DASHSCOPE_API_KEY', 'DASHSCOPE_BASE_URL', 'DASHSCOPE_MODEL'}:
            continue
        os.environ.setdefault(key, value.strip().strip("\"'"))

async def serve_entries(host,port,admin_port):
    import uvicorn
    from api.main import app,accounts
    from api.entrypoints import EntryApp
    if not accounts.enabled:raise RuntimeError('双入口部署需要启用账号认证，请设置 SCENE_AUTH_REQUIRED=1')
    class Server(uvicorn.Server):
        @contextmanager
        def capture_signals(self):yield
    configs=[uvicorn.Config(EntryApp(app,'user'),host=host,port=port,lifespan='off'),
             uvicorn.Config(EntryApp(app,'admin'),host='127.0.0.1',port=admin_port,lifespan='off',proxy_headers=False)]
    sockets=[];servers=[];running=[]
    try:
        # Bind both listeners before starting the single task worker.
        for config in configs:sockets.append(config.bind_socket())
        servers=[Server(config) for config in configs]
        loop=asyncio.get_running_loop()
        def stop():
            for server in servers:server.should_exit=True
        for sig in (signal.SIGINT,signal.SIGTERM):loop.add_signal_handler(sig,stop)
        async with app.router.lifespan_context(app):
            try:
                running=[asyncio.create_task(server.serve(sockets=[sock])) for server,sock in zip(servers,sockets)]
                await asyncio.wait(running,return_when=asyncio.FIRST_COMPLETED)
            finally:
                stop()
                if running:await asyncio.gather(*running)
    finally:
        for sock in sockets:sock.close()
        if servers:
            for sig in (signal.SIGINT,signal.SIGTERM):asyncio.get_running_loop().remove_signal_handler(sig)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument('--admin-port',type=int,default=8001)
    args = parser.parse_args()
    load_local_environment()
    os.environ["PATH"] = os.pathsep.join([str(ROOT / ".envs/sharp/bin"), "/usr/local/cuda/bin", os.environ.get("PATH", "")])
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    if args.port==args.admin_port:parser.error('用户端和管理端必须使用不同端口')
    os.environ['SCENE_USER_PORT']=str(args.port)
    os.environ.setdefault('SCENE_AUTH_REQUIRED','1')

    print(f"对话页面：http://{args.host}:{args.port}/chat", flush=True)
    print(f"管理工作台：http://127.0.0.1:{args.admin_port}/admin",flush=True)
    print("开场后先预览空间，点击项目进入工作台；回收站在项目库，底部爱思入口可展开对话。", flush=True)
    print("后台任务已启用：生成时可以切换项目或刷新，重新打开原项目查看状态。", flush=True)
    asyncio.run(serve_entries(args.host,args.port,args.admin_port))


if __name__ == "__main__":
    main()
