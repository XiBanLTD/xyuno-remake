import sys, json, os
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, sys.argv[1])
sys.path.insert(0, str(Path(sys.argv[1]).parent))
from webui.tenancy import Tenancy
from webui.voices import Voices
from webui.business_voices import BusinessVoices
from webui.voice_bindings import VoiceBindings
from webui.access import AccessError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

body = json.load(sys.stdin)
access = Tenancy.__new__(Tenancy)
access.path, access.dsn = sys.argv[2], sys.argv[3]
access.secret_cipher = AESGCM(Path(sys.argv[2] + '.sk-key').read_bytes())
registry = Voices.__new__(Voices)
registry.access, registry.presets = access, {'cosyvoice-v2-public': '公共音色'}
registry.system_codes, registry.cloning_enabled, registry.uploads = [], True, object()
service = BusinessVoices.__new__(BusinessVoices)
service.c = SimpleNamespace(access=access, voice_registry=registry,
                           storage=SimpleNamespace(get=lambda *_: None),
                           voice_preview=SimpleNamespace())
bindings = VoiceBindings.__new__(VoiceBindings)
bindings.s, bindings.c = service, service.c
service.bindings = bindings
os.environ['WEBAPP2_LAZY_VOICE'] = '1' if body.get('lazy') else '0'
os.environ['WEBAPP2_VOICE_SNAPSHOT'] = '0'
try:
    if body.get('operation') == 'reserve':
        principal = access.resolve(key=body['api_key'])
        identity, old = service.reserve(principal, body['request'], body['kind'], body.get('code', ''))
        result = {'identity': identity, 'old': dict(old) if old else None}
    else:
        result = service.handle({'api_key': body['api_key'], 'request': body['request']})
    print(json.dumps({'ok': result}, ensure_ascii=False))
except AccessError as error:
    print(json.dumps({'status': error.status, 'message': error.message}, ensure_ascii=False))
