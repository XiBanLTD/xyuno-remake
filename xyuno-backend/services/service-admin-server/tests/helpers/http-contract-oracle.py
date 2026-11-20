"""Original Handler over real loopback HTTP, controlled dispatch destinations only."""
import base64
import http.client
import json
import os
import socket
import sys
import threading
from types import SimpleNamespace
from pathlib import Path
legacy=Path(os.environ['XYUNO_LEGACY_ROOT'])
sys.path[:0]=[str(legacy/'apps'),str(legacy)]
from webui.server import Server, Problem
from webui.access import AccessError
def shape(value):
    if isinstance(value,dict): return {key:shape(item) for key,item in value.items()}
    if isinstance(value,list): return [shape(item) for item in value]
    return type(value).__name__
class Access:
    def authenticate(self,token):
        if token=='dealer': return {'id':'dealer','name':'dealer','role':'dealer'}
        raise AccessError(401,'fixture unauthorized')
    def require_console(self,actor): pass
    def provision_web_account(self,app,subject): return {'shape':shape(subject)}
    def resolve(self,**values): return {'shape':shape(values)}
class Registry:
    uploads=True
    enabled=True
    upload_slots=threading.BoundedSemaphore(4)
    def require_cloning(self):
        if not self.enabled: raise AccessError(403,'音色克隆已关闭，请选择已有音色。')
    def create_uploaded(self,actor,metadata,data): return {'metadata':metadata,'length':len(data)}
class Console:
    token='root-fixture'
    access=Access()
    voice_registry=Registry()
    registration_app_id='fixture-app'
    def clean(self,value): return value
    def read(self,path,query,actor):
        if path=='/api/bootstrap': return {'ok':True}
        if path=='/api/apps': return {'sn':query.get('sn',[None])[0]}
        raise Problem(404,'接口不存在。')
    def mutate_access(self,actor,body):
        if isinstance(body,dict) and body.get('action')=='raise_type': raise TypeError('fixture type')
        return {'shape':shape(body)}
server=Server(('127.0.0.1',0),Console())
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    results=[]
    for case in json.load(sys.stdin):
        server.console.voice_registry.enabled=case.get('cloning',True)
        server.console.voice_registry.uploads=case.get('uploads',True)
        method=case.get('method','POST');body=base64.b64decode(case.get('bytes',''))
        headers={'Host':'fixture.local','Authorization':'Bearer root-fixture','Content-Type':'application/json','Content-Length':str(len(body)),**case.get('headers',{})}
        raw=(method+' '+case.get('path','/api/access')+' HTTP/1.1\r\n'+''.join(key+': '+value+'\r\n' for key,value in headers.items() if value is not None)+'\r\n').encode('latin-1')+body
        with socket.create_connection(server.server_address,timeout=5) as sock:
            sock.sendall(raw);sock.shutdown(socket.SHUT_WR)
            response=http.client.HTTPResponse(sock,method=method);response.begin();data=response.read()
            try: value=json.loads(data)
            except (ValueError,UnicodeError): value={'non_json':True}
            results.append({'status':response.status,'body':value,'contentType':response.getheader('Content-Type'),'raw':data.decode('utf-8',errors='replace')})
    print(json.dumps(results,ensure_ascii=True))
finally:
    server.shutdown();server.server_close()
