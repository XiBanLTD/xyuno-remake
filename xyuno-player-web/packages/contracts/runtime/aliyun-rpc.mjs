// Alibaba Cloud ACS3 RPC POST: all business parameters are in the form body.
const utf8 = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', utf8.encode(text)));

export async function signedRpc(host, action, version, fields, credentials) {
  const body = new URLSearchParams(fields).toString();
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    host,
    'x-acs-action': action,
    'x-acs-content-sha256': await sha256(body),
    'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': crypto.randomUUID(),
    'x-acs-version': version,
  };
  if (credentials.SecurityToken) headers['x-acs-security-token'] = credentials.SecurityToken;
  const names = Object.keys(headers).sort();
  const canonical = names.map(name => name + ':' + headers[name] + '\n').join('');
  const signed = names.join(';');
  const request = ['POST', '/', '', canonical, signed, headers['x-acs-content-sha256']].join('\n');
  const algorithm = 'ACS3-HMAC-SHA256';
  const key = await crypto.subtle.importKey('raw', utf8.encode(credentials.AccessKeySecret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const signature = hex(await crypto.subtle.sign('HMAC', key, utf8.encode(algorithm + '\n' + await sha256(request))));
  headers.authorization = algorithm + ' Credential=' + credentials.AccessKeyId + ',SignedHeaders=' + signed + ',Signature=' + signature;
  delete headers.host; // fetch supplies the signed host itself.
  return fetch('https://' + host + '/', { method:'POST', headers, body, credentials:'omit', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(12000) });
}
