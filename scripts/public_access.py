"""Start, inspect, or stop the competition preview tunnel. No API restart needed."""
from pathlib import Path
import argparse, json, os, re, secrets, signal, subprocess, sys, time, urllib.request, urllib.error
ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / '.runtime/public-access'


def running(pid, marker):
    try:
        return marker in Path(f'/proc/{pid}/cmdline').read_bytes().decode()
    except (OSError, TypeError):
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['start', 'status', 'stop', 'restart-gateway'])
    args = parser.parse_args()
    RUNTIME.mkdir(parents=True, exist_ok=True)
    os.chmod(RUNTIME, 0o700)
    state_path = RUNTIME / 'state.json'
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    if args.action == 'status':
        print(json.dumps({**state, 'gateway_running': running(state.get('gateway_pid'), 'public_gateway.py'),
                          'tunnel_running': running(state.get('tunnel_pid'), str(RUNTIME / 'cloudflared'))}, indent=2))
        return
    if args.action == 'restart-gateway':
        # User-invoked maintenance: preserve the tunnel and its guest-cookie domain.
        if not running(state.get('tunnel_pid'), str(RUNTIME / 'cloudflared')):
            raise RuntimeError('Tunnel is not running; inspect status before restarting the gateway')
        old_pid = state.get('gateway_pid')
        if running(old_pid, 'public_gateway.py'):
            os.kill(old_pid, signal.SIGTERM)
            for _ in range(50):
                if not running(old_pid, 'public_gateway.py'): break
                time.sleep(.1)
            else: raise RuntimeError('Old gateway has not exited; no replacement started')
        with (RUNTIME / 'gateway.log').open('a') as log:
            gateway = subprocess.Popen([sys.executable, str(ROOT / 'scripts/public_gateway.py'),
                                        '--application-auth'], cwd=ROOT,
                                       stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
        time.sleep(1)
        if gateway.poll() is not None: raise RuntimeError('Gateway failed; see gateway.log')
        state['gateway_pid'] = gateway.pid
        state_path.write_text(json.dumps(state, indent=2))
        print('Gateway restarted; existing tunnel URL preserved:', state.get('url', ''))
        return
    if args.action == 'stop':
        for key, marker in [('tunnel_pid', str(RUNTIME / 'cloudflared')), ('gateway_pid', 'public_gateway.py')]:
            if running(state.get(key), marker): os.kill(state[key], signal.SIGTERM)
        for _ in range(35):
            if not running(state.get('tunnel_pid'), str(RUNTIME / 'cloudflared')) and not running(state.get('gateway_pid'), 'public_gateway.py'): break
            time.sleep(1)
        print('Public preview stop requested; local API remains running.')
        return
    if running(state.get('gateway_pid'), 'public_gateway.py') or running(state.get('tunnel_pid'), str(RUNTIME / 'cloudflared')):
        print('Preview processes already exist. Use status or stop before restarting.'); return
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open('http://127.0.0.1:8000/auth/me',timeout=5) as response:
            identity=json.load(response)
        if not (identity.get('authentication_enabled') is True and identity.get('entry')=='user'
                and identity.get('role')=='user' and identity.get('login_required') is False):
            raise RuntimeError('Application access control must be enabled before publishing')
    except urllib.error.HTTPError as error:
        if error.code != 401:raise
    (RUNTIME / 'empty.yml').write_text('{}\n')
    with (RUNTIME / 'gateway.log').open('w') as log:
        gateway = subprocess.Popen([sys.executable, str(ROOT / 'scripts/public_gateway.py'),
                                    '--application-auth'], cwd=ROOT,
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    time.sleep(1)
    if gateway.poll() is not None: raise RuntimeError('Gateway failed; see gateway.log')
    try:
        with (RUNTIME / 'tunnel.log').open('w') as log:
            tunnel = subprocess.Popen([str(RUNTIME / 'cloudflared'), 'tunnel', '--config', str(RUNTIME / 'empty.yml'),
                                       '--no-autoupdate', '--edge-ip-version', '4', '--protocol', 'http2', '--metrics', '127.0.0.1:0',
                                       '--url', 'http://127.0.0.1:8097'], cwd=ROOT, stdin=subprocess.DEVNULL,
                                      stdout=log, stderr=log, start_new_session=True)
    except Exception:
        gateway.terminate(); raise
    state = {'gateway_pid': gateway.pid, 'tunnel_pid': tunnel.pid}
    state_path.write_text(json.dumps(state, indent=2))
    for _ in range(45):
        text = (RUNTIME / 'tunnel.log').read_text()
        match = re.search(r'https://[a-z0-9-]+\.trycloudflare\.com', text)
        if match and 'Registered tunnel connection' in text:
            state['url'] = match.group(0)
            state_path.write_text(json.dumps(state, indent=2))
            access = RUNTIME / '访问方式.txt'
            access.write_text(f'临时体验地址：{state["url"]}/chat\n默认用户端无需登录；作品归属保存在当前浏览器中。\n管理员仅通过本机 http://127.0.0.1:8001/admin 登录。\n隧道停止后链接失效；重新启动时地址可能变化。\n')
            os.chmod(access, 0o600)
            print('Preview URL:', state['url'] + '/chat')
            print('Credentials saved locally:', access)
            return
        if tunnel.poll() is not None: break
        time.sleep(1)
    print('No URL yet; see .runtime/public-access/tunnel.log and run status.')


if __name__ == '__main__': main()
