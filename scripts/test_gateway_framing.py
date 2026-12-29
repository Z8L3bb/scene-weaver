"""Gateway protocol regression checks without starting any listener."""
import contextlib
import io
import json
import unittest
from email.message import Message
from unittest.mock import patch
from scripts.public_gateway import read_request_body, RequestBodyError, make_handler


def headers(**values):
    result = Message()
    for name, value in values.items(): result[name.replace('_', '-')] = value
    return result


class FramingTest(unittest.TestCase):
    def test_chunked_get_and_post(self):
        self.assertEqual(read_request_body(headers(Transfer_Encoding='chunked'), io.BytesIO(b'0\r\n\r\n')), b'')
        raw=b'4;example=yes\r\n{"a"\r\n3\r\n:1}\r\n0\r\nX-Note: discarded\r\n\r\n'
        self.assertEqual(read_request_body(headers(Transfer_Encoding='chunked'), io.BytesIO(raw)), b'{"a":1}')

    def test_reject_ambiguous_or_invalid_bodies(self):
        duplicate=headers(Content_Length='0');duplicate['Content-Length']='0'
        cases=[(duplicate,b''), (headers(Content_Length='0',Transfer_Encoding='chunked'),b''),
               (headers(Transfer_Encoding='gzip, chunked'),b''),
               (headers(Transfer_Encoding='chunked'),b'+1\r\nx\r\n0\r\n\r\n'),
               (headers(Transfer_Encoding='chunked'),b'2\r\nx'),
               (headers(Transfer_Encoding='chunked'),b'1\r\nxZZ0\r\n\r\n'),
               (headers(Content_Length='2'),b'x'),(headers(Content_Length='-1'),b'')]
        for hdr,body in cases:
            with self.subTest(headers=list(hdr.items()),body=body):
                with self.assertRaises(RequestBodyError):read_request_body(hdr,io.BytesIO(body))
        for hdr,body in [(headers(Content_Length='9'),b''),(headers(Transfer_Encoding='chunked'),b'9\r\n')]:
            with self.assertRaises(RequestBodyError) as caught:read_request_body(hdr,io.BytesIO(body),limit=8)
            self.assertEqual(caught.exception.status,413)

    def test_forward_normalized_body_and_log_failure_reason(self):
        class Socket:
            def __init__(self,raw):self.input=io.BytesIO(raw);self.output=bytearray()
            def makefile(self,*args):return self.input
            def sendall(self,value):self.output.extend(value)
            def settimeout(self,value):pass
        class Response:
            status=200
            def getheaders(self):return [('Content-Length','2'),('Content-Type','application/json')]
            def read1(self,size):return b''
        for method,path,chunked,expected in [('GET','/assets/app.js',b'0\r\n\r\n',b''),('POST','/projects',b'2\r\n{}\r\n0\r\n\r\n',b'{}')]:
            socket=Socket(f'{method} {path} HTTP/1.1\r\nHost: example.test\r\nTransfer-Encoding: chunked\r\nCookie: private-cookie\r\nCF-Ray: audit-ray\r\n\r\n'.encode()+chunked)
            with patch('scripts.public_gateway.http.client.HTTPConnection') as connection,contextlib.redirect_stdout(io.StringIO()) as output:
                connection.return_value.getresponse.return_value=Response()
                make_handler('','',8000,True)(socket,('127.0.0.1',1),None)
                args=connection.return_value.request.call_args
                self.assertEqual(args.kwargs['body'],expected)
                self.assertEqual(args.kwargs['headers']['Content-Length'],str(len(expected)))
                self.assertNotIn('transfer-encoding',{k.lower() for k in args.kwargs['headers']})
                self.assertEqual(args.kwargs['headers']['Cookie'],'private-cookie')
                self.assertNotIn('private-cookie',output.getvalue())
                self.assertEqual(json.loads(output.getvalue())['status'],200)
        socket=Socket(b'GET /login HTTP/1.1\r\nHost: example.test\r\nContent-Length: 0\r\nTransfer-Encoding: chunked\r\n\r\n')
        with patch('scripts.public_gateway.http.client.HTTPConnection') as connection,contextlib.redirect_stdout(io.StringIO()) as output:
            make_handler('','',8000,True)(socket,('127.0.0.1',1),None)
            connection.assert_not_called()
            self.assertEqual(json.loads(output.getvalue())['reason'],'Ambiguous request framing')
            self.assertIn(b'400',socket.output)

if __name__=='__main__':unittest.main()
