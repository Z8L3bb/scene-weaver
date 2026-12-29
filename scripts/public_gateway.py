"""Authenticated loopback gateway for a temporary public preview tunnel."""
from __future__ import annotations
import argparse
import base64
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from datetime import datetime, timezone
from pathlib import Path

HOP_HEADERS = {'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
               'te', 'trailer', 'transfer-encoding', 'upgrade'}

class RequestBodyError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def read_request_body(headers, stream, limit=20 * 1024 * 1024):
    """Normalize HTTP/1 framing before forwarding to the loopback application."""
    lengths = headers.get_all('Content-Length', [])
    encodings = headers.get_all('Transfer-Encoding', [])
    if len(lengths) > 1 or len(encodings) > 1 or (lengths and encodings):
        raise RequestBodyError('Ambiguous request framing')

    def exact(length):
        value = stream.read(length)
        if len(value) != length:
            raise RequestBodyError('Incomplete request body')
        return value

    if encodings:
        if encodings[0].strip().lower() != 'chunked':
            raise RequestBodyError('Unsupported transfer encoding')
        chunks, total, framing = [], 0, 0
        while True:
            line = stream.readline(8193)
            framing += len(line)
            if len(line) > 8192 or framing > 65536 or not line.endswith(b'\r\n'):
                raise RequestBodyError('Invalid chunk framing')
            size = line[:-2].split(b';', 1)[0]
            if not re.fullmatch(rb'[0-9a-fA-F]{1,16}', size):
                raise RequestBodyError('Invalid chunk size')
            length = int(size, 16)
            total += length
            if total > limit:
                raise RequestBodyError('Request body too large', 413)
            if not length:
                # Trailers are consumed but never forwarded as trusted headers.
                while True:
                    line = stream.readline(8193)
                    framing += len(line)
                    if len(line) > 8192 or framing > 65536 or not line.endswith(b'\r\n'):
                        raise RequestBodyError('Invalid request trailers')
                    if line == b'\r\n':
                        return b''.join(chunks)
                    if not re.match(rb'[!#$%&\x27*+.^_`|~0-9A-Za-z-]+:', line):
                        raise RequestBodyError('Invalid request trailer')
            chunks.append(exact(length))
            if exact(2) != b'\r\n':
                raise RequestBodyError('Invalid chunk terminator')
    if not lengths:
        return None
    value = lengths[0].strip()
    if not re.fullmatch(r'[0-9]{1,16}', value):
        raise RequestBodyError('Invalid content length')
    length = int(value)
    if length > limit:
        raise RequestBodyError('Request body too large', 413)
    return exact(length)


def make_handler(username, password, upstream_port, application_auth=False):
    expected = hashlib.sha256(('Basic ' + base64.b64encode(
        f'{username}:{password}'.encode()).decode()).encode()).digest()

    class Gateway(BaseHTTPRequestHandler):
        server_version = 'SceneWeaverGateway'

        def do_GET(self): self.proxy()
        def do_HEAD(self): self.proxy()
        def do_POST(self): self.proxy()
        def do_OPTIONS(self): self.proxy()

        def proxy(self):
            actual = hashlib.sha256(self.headers.get('Authorization', '').encode()).digest()
            if not application_auth and not hmac.compare_digest(actual, expected):
                self.send_response(401)
                self.send_header('WWW-Authenticate', 'Basic realm="Scene Weaver", charset="UTF-8"')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            # Only origin-form requests; no arbitrary outbound proxying.
            if not self.path.startswith('/') or self.path.startswith('//'):
                self.send_error(400); return
            self.connection.settimeout(60)
            try:
                body = read_request_body(self.headers, self.rfile)
            except RequestBodyError as error:
                self.send_error(error.status, str(error)); return
            except (OSError, TimeoutError):
                self.send_error(408, 'Request body timed out'); return
            headers = {k: v for k, v in self.headers.items()
                       if k.lower() not in HOP_HEADERS | {'content-length', 'authorization', 'forwarded', 'x-forwarded-for',
                                                        'x-forwarded-host', 'x-forwarded-proto'}}
            if application_auth and self.headers.get('Authorization'):
                headers['Authorization']=self.headers['Authorization']
            # Public entrance is HTTPS; uvicorn trusts this loopback proxy.
            headers['X-Forwarded-Proto'] = 'https'
            headers['Connection'] = 'close'
            if body is not None:
                headers['Content-Length'] = str(len(body))
            connection = http.client.HTTPConnection('127.0.0.1', upstream_port, timeout=600)
            started = False
            try:
                connection.request(self.command, self.path, body=body, headers=headers)
                response = connection.getresponse()
                self.send_response(response.status)
                for key, value in response.getheaders():
                    if key.lower() not in HOP_HEADERS | {'server', 'date', 'cache-control'}:
                        self.send_header(key, value)
                self.send_header('Cache-Control', 'private, no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.end_headers(); started = True
                if self.command != 'HEAD':
                    while chunk := response.read1(128 * 1024):
                        self.wfile.write(chunk)
            except (OSError, http.client.HTTPException):
                if not started: self.send_error(502, 'Local service unavailable')
            finally:
                connection.close()

        def log_request(self, code='-', size='-'):
            # No cookies, authorization, bodies, or query strings in logs.
            print(json.dumps({'at': datetime.now(timezone.utc).isoformat(),
                              'method': self.command, 'path': getattr(self, 'path', '').split('?')[0],
                              'status': code, 'transfer_encoding': getattr(self, 'headers', {}).get('Transfer-Encoding', ''),
                              'cf_ray': getattr(self, 'headers', {}).get('CF-Ray', ''),
                              'reason': getattr(self, '_error_reason', '')}), flush=True)

        def send_error(self, code, message=None, explain=None):
            self._error_reason = message or self.responses.get(code, ('',))[0]
            super().send_error(code, message, explain)

        def log_message(self, fmt, *args):
            pass

    return Gateway


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--credentials', type=Path)
    parser.add_argument('--application-auth', action='store_true')
    parser.add_argument('--port', type=int, default=8097)
    parser.add_argument('--upstream-port', type=int, default=8000)
    args = parser.parse_args()
    credentials = json.loads(args.credentials.read_text()) if args.credentials else {'username':'','password':''}
    if not args.application_auth and not args.credentials:parser.error('credentials or application-auth required')
    server = ThreadingHTTPServer(('127.0.0.1', args.port),
                                make_handler(credentials['username'], credentials['password'], args.upstream_port,args.application_auth))
    server.daemon_threads = True
    print(f'Gateway listening on 127.0.0.1:{args.port}', flush=True)
    server.serve_forever()
