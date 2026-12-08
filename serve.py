import http.server, functools, os, sys

class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

os.chdir(sys.argv[1] if len(sys.argv) > 1 else '.')
http.server.HTTPServer(('', 8787), NoCacheHandler).serve_forever()
