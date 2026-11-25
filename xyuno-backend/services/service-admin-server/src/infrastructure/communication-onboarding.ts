import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, statSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlockList, isIP, createConnection } from 'node:net';
import { connect, checkServerIdentity } from 'node:tls';
import { request } from 'node:https';
import { X509Certificate, createPublicKey, createHash, randomBytes } from 'node:crypto';
import { ConnectionError } from '../business/connection-profiles.js';
import type { ConnectionOnboardingAdapter, ConnectionTarget, DiagnosticLayer, DiagnosticResult, PublicCertificate } from '../ports/connection-onboarding.js';

const run = promisify(execFile);
export interface CommunicationOnboardingOptions {
  allowLoopback?: boolean;
  timeoutMs?: number;
  opensslPath?: string;
  pingPath?: string;
  ca?: { certFile: string; keyFile: string; chainFile?: string; trustRef?: string; days?: number };
  probe?: { certFile: string; keyFile: string; caFile: string; tokenFile?: string };
}
function invalid(message: string): never { throw new ConnectionError(400, 'INVALID_CONFIG', message); }
function unavailable(message: string): never { throw new ConnectionError(503, 'MATERIAL_NOT_READY', message); }
const pin = (certificate: X509Certificate) => certificate.fingerprint256.replaceAll(':', '').toLowerCase();
function privateFile(file: string) {
  if ((statSync(file).mode & 0o077) !== 0) throw Error('Communication private material must have mode 0600 or 0400');
  return readFileSync(file);
}
function pemBlocks(value: string, type: string) {
  if (typeof value !== 'string' || value.length > 32768 || /PRIVATE KEY/.test(value)) invalid('只能上传公开 CSR 或证书 PEM，不能上传私钥。');
  const pattern = new RegExp(`-----BEGIN ${type}-----[\\s\\S]*?-----END ${type}-----`, 'g');
  const blocks = value.match(pattern) ?? [];
  if (!blocks.length || value.replace(pattern, '').trim()) invalid('PEM 文件格式或类型错误。');
  return blocks;
}
function validCertificate(certificate: X509Certificate, servername: string, address?: string) {
  if (certificate.ca || Date.parse(certificate.validFrom) > Date.now() || Date.parse(certificate.validTo) <= Date.now()) invalid('证书已过期、尚未生效或不是节点证书。');
  if (!certificate.checkHost(servername, { subject: 'never', wildcards: false }) || (address && !certificate.checkIP(address))) invalid('证书 SAN 与 Client 身份或 IP 不匹配。');
  const sans = certificate.subjectAltName?.split(/,\s*/) ?? [];
  if (!sans.includes('DNS:' + servername) || sans.length !== (address ? 2 : 1) || sans.filter(value=>value.startsWith('IP Address:')).length !== (address ? 1 : 0)) invalid('证书 SAN 含有 Client 以外的身份。');
  const usage = certificate.keyUsage ?? [];
  if (!usage.includes('1.3.6.1.5.5.7.3.1') || !usage.includes('1.3.6.1.5.5.7.3.2')) invalid('节点证书必须同时允许 TLS 服务端和客户端用途。');
  const key = certificate.publicKey;
  if (!((key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) ||
    (key.asymmetricKeyType === 'ec' && ['prime256v1', 'secp384r1'].includes(key.asymmetricKeyDetails?.namedCurve ?? '')))) invalid('证书公钥算法不符合要求。');
}
function reason(error: unknown): { code: string; message: string } {
  const code = (error as NodeJS.ErrnoException).code ?? 'PROBE_FAILED';
  const messages: Record<string, string> = {
    ECONNREFUSED: '目标明确拒绝连接，请检查服务监听端口和防火墙。', ETIMEDOUT: '连接超时，可能被防火墙丢弃或目标不可达。',
    EHOSTUNREACH: '无法到达目标主机，请检查路由或网络。', ENETUNREACH: '目标网络不可达，请检查本机路由。',
    ECONNRESET: '目标重置连接，请检查监听协议和服务状态。', CERT_HAS_EXPIRED: 'TLS 证书已过期。',
    DEPTH_ZERO_SELF_SIGNED_CERT: '目标证书未被当前 CA 信任。', UNABLE_TO_VERIFY_LEAF_SIGNATURE: '无法验证目标证书链。',
    CERTIFICATE_PIN_MISMATCH: '目标证书与已登记指纹不一致，未发送服务凭据。',
    APPLICATION_UNAUTHENTICATED:'应用拒绝认证（401），请检查服务凭据。', APPLICATION_FORBIDDEN:'应用拒绝访问（403），请检查节点准入与权限。',
    APPLICATION_PROBE_UNSUPPORTED:'目标未提供既有通信探针（404）。', APPLICATION_SERVER_ERROR:'目标应用返回服务器错误。',
    APPLICATION_RESPONSE_TOO_LARGE:'探针响应超过16KiB限制。', APPLICATION_INVALID_JSON:'目标未返回协议JSON。', APPLICATION_IDENTITY_MISMATCH:'目标响应不是预期Client内部协议。',
    ERR_TLS_CERT_ALTNAME_INVALID: 'TLS 证书 SAN 与固定 Client 身份不匹配。'
  };
  return { code, message: messages[code] ?? '探测未通过；请检查目标协议、证书链和双向 TLS 身份配置。' };
}
export function createCommunicationOnboarding(options: CommunicationOnboardingOptions = {}): ConnectionOnboardingAdapter {
  const timeout = options.timeoutMs ?? 2500;
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 10000) throw Error('Invalid communication diagnostic timeout');
  const deny = new BlockList();
  for (const [network, bits] of [['0.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 4]] as const) deny.addSubnet(network, bits, 'ipv4');
  deny.addAddress('255.255.255.255', 'ipv4');
  deny.addAddress('100.100.100.200','ipv4'); deny.addAddress('fd00:ec2::254','ipv6');
  for (const [network, bits] of [['::', 128], ['fe80::', 10], ['ff00::', 8]] as const) deny.addSubnet(network, bits, 'ipv6');
  if (!options.allowLoopback) { deny.addSubnet('127.0.0.0', 8, 'ipv4'); deny.addAddress('::1', 'ipv6'); }
  const caPem = options.ca ? readFileSync(options.ca.certFile, 'utf8') : undefined;
  const authority = caPem ? new X509Certificate(caPem) : undefined;
  if (authority && (!authority.ca || Date.parse(authority.validFrom) > Date.now() || Date.parse(authority.validTo) <= Date.now())) throw Error('Communication issuing CA is invalid or expired');
  if (options.ca && authority) {
    const key = createPublicKey(privateFile(options.ca.keyFile));
    if (!key.export({ type: 'spki', format: 'der' }).equals(authority.publicKey.export({ type: 'spki', format: 'der' }))) throw Error('Communication CA key does not match certificate');
  }
  const chainPem = options.ca?.chainFile ? readFileSync(options.ca.chainFile, 'utf8') : '';
  const probe = options.probe ? { cert: readFileSync(options.probe.certFile), key: privateFile(options.probe.keyFile), ca: readFileSync(options.probe.caFile) } : undefined;
  const token = options.probe?.tokenFile ? privateFile(options.probe.tokenFile).toString().trimEnd() : undefined;
  function validateTarget(input: ConnectionTarget): ConnectionTarget {
    if (!input || !isIP(input.address) || deny.check(input.address, isIP(input.address) === 6 ? 'ipv6' : 'ipv4')) invalid('请填写允许连接的 Client IP；未指定、元数据/链路本地和组播地址不可使用，回环仅限明确开启的本地开发。');
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) invalid('Client 端口必须为 1–65535。');
    if (typeof input.servername !== 'string' || input.servername.length > 253 || !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(input.servername) || input.servername.includes('..') || isIP(input.servername)) invalid('Client TLS 身份名称无效。');
    const extra = input as ConnectionTarget & { expectedFingerprint?: string; connect_timeout_ms?: number; request_timeout_ms?: number };
    if (extra.expectedFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(extra.expectedFingerprint)) invalid('已登记证书指纹格式无效。');
    for (const [value,max] of [[extra.connect_timeout_ms,10000],[extra.request_timeout_ms,120000]]) if (value !== undefined && (!Number.isInteger(value) || value < 100 || value > max!)) invalid('通信超时设置无效。');
    return { address: input.address, port: input.port, servername: input.servername,
      ...(extra.expectedFingerprint ? {expectedFingerprint:extra.expectedFingerprint} : {}),
      ...(extra.connect_timeout_ms ? {connect_timeout_ms:extra.connect_timeout_ms} : {}),
      ...(extra.request_timeout_ms ? {request_timeout_ms:extra.request_timeout_ms} : {}) } as ConnectionTarget;
  }
  async function layer(operation: () => Promise<void>): Promise<DiagnosticLayer> {
    const start = Date.now();
    try { await operation(); return { status: 'passed', code: 'OK', message: '检查通过。', duration_ms: Date.now() - start }; }
    catch (error) { return { status: 'failed', ...reason(error), duration_ms: Date.now() - start }; }
  }
  async function diagnose(input: ConnectionTarget): Promise<DiagnosticResult> {
    const target = validateTarget(input) as ConnectionTarget & { expectedFingerprint?: string; connect_timeout_ms?: number; request_timeout_ms?: number };
    const connectTimeout = target.connect_timeout_ms ?? timeout;
    const idleTimeout = target.request_timeout_ms ?? timeout;
    let icmp: DiagnosticLayer;
    const start = Date.now();
    if (!['darwin', 'linux'].includes(process.platform)) icmp = { status: 'unavailable', code: 'UNSUPPORTED_PLATFORM', message: '当前平台不支持 ICMP 探测，继续检查 TCP。' };
    else {
      try {
        const args = process.platform === 'darwin' ? ['-n', '-c', '1', '-W', String(timeout), target.address] : ['-n', '-c', '1', '-W', String(Math.ceil(timeout / 1000)), target.address];
        await run(options.pingPath ?? (isIP(target.address) === 6 && process.platform === 'darwin' ? '/sbin/ping6' : '/sbin/ping'), args, { timeout: timeout + 500, maxBuffer: 8192 });
        icmp = { status: 'passed', code: 'ICMP_REPLY', message: '目标回应 ICMP。', duration_ms: Date.now() - start };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        icmp = { status: ['ENOENT', 'EACCES', 'EPERM'].includes(code ?? '') ? 'unavailable' : 'failed', code: code === 'ENOENT' ? 'PING_UNAVAILABLE' : 'NO_ICMP_REPLY',
          message: '未获得 ICMP 回应；目标或防火墙可能禁用 ping，继续检查 TCP。', duration_ms: Date.now() - start };
      }
    }
    const tcp = await layer(() => new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: target.address, port: target.port });
      socket.setTimeout(connectTimeout, () => socket.destroy(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' })));
      socket.once('error', reject); socket.once('connect', () => { socket.destroy(); resolve(); });
    }));
    const skipped: DiagnosticLayer = { status: 'skipped', code: 'TCP_UNAVAILABLE', message: 'TCP 未连通，尚不能检查上层协议。' };
    if (tcp.status !== 'passed') return { layers: { icmp, tcp, tls: skipped, application: skipped } };
    if (!probe) {
      const missing: DiagnosticLayer = { status: 'unavailable', code: 'MTLS_IDENTITY_NOT_CONFIGURED', message: 'TCP 可达；当前 Admin 尚未配置探测用 CA 与双向 TLS 身份，应用认证尚未验证。' };
      return { layers: { icmp, tcp, tls: missing, application: missing } };
    }
    const tls = await layer(() => new Promise<void>((resolve, reject) => {
      const socket = connect({ host: target.address, port: target.port, servername: target.servername, ...probe, rejectUnauthorized: true, minVersion: 'TLSv1.3' });
      socket.setTimeout(connectTimeout, () => socket.destroy(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' })));
      socket.once('error', reject); socket.once('secureConnect', () => {
        if (target.expectedFingerprint && socket.getPeerCertificate().fingerprint256?.replaceAll(':','').toLowerCase() !== target.expectedFingerprint) { socket.destroy(); reject(Object.assign(Error('pin mismatch'),{code:'CERTIFICATE_PIN_MISMATCH'})); return; }
        socket.end(); resolve();
      });
    }));
    if (tls.status !== 'passed') return { layers: { icmp, tcp, tls, application: { status: 'skipped', code: 'TLS_UNAVAILABLE', message: 'TLS 验证未通过，未发送应用探针。' } } };
    if (!target.expectedFingerprint) return { layers: { icmp, tcp, tls, application: {status:'unavailable',code:'CERTIFICATE_PIN_NOT_ENROLLED',message:'TLS 可达；目标证书尚未登记指纹，未发送服务凭据。'} } };
    if (!token) return { layers: { icmp, tcp, tls, application: { status: 'unavailable', code: 'APPLICATION_CREDENTIAL_NOT_CONFIGURED', message: 'TLS 已通过；尚未配置内部协议探针凭据，应用认证尚未验证。' } } };
    const application = await layer(() => new Promise<void>((resolve, reject) => {
      const req = request({ host: target.address, port: target.port, servername: target.servername, ...probe, agent: false, rejectUnauthorized: true, minVersion: 'TLSv1.3', method: 'POST',
        checkServerIdentity:(name,cert)=>{ const identityError = checkServerIdentity(name,cert); return identityError ?? (cert.fingerprint256?.replaceAll(':','').toLowerCase() !== target.expectedFingerprint ? Object.assign(Error('pin mismatch'),{code:'CERTIFICATE_PIN_MISMATCH'}) : undefined); },
        path: '/internal/v1/communication-check', headers: { authorization: 'Bearer ' + token, 'content-length': '0' } }, res => {
        let size = 0; const chunks: Buffer[] = [];
        res.setTimeout(idleTimeout,()=>res.destroy(Object.assign(Error('idle timeout'),{code:'ETIMEDOUT'})));
        res.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 16384) res.destroy(Object.assign(Error('probe too large'),{code:'APPLICATION_RESPONSE_TOO_LARGE'})); else chunks.push(chunk); });
        res.once('error', reject);
        res.once('end', () => {
          const statuses: Record<number,string> = {401:'APPLICATION_UNAUTHENTICATED',403:'APPLICATION_FORBIDDEN',404:'APPLICATION_PROBE_UNSUPPORTED'};
          if (res.statusCode !== 200) { reject(Object.assign(Error('application status'),{code:statuses[res.statusCode ?? 0] ?? ((res.statusCode ?? 0) >= 500 ? 'APPLICATION_SERVER_ERROR' : 'APPLICATION_UNEXPECTED_STATUS')})); return; }
          let body: {code?:string;data?:{protocol?:string;service?:string}};
          try { body = JSON.parse(Buffer.concat(chunks).toString()); }
          catch { reject(Object.assign(Error('invalid JSON'),{code:'APPLICATION_INVALID_JSON'})); return; }
          if (body?.code !== 'ok' || body.data?.protocol !== 'mtls-proxy-v1' || body.data.service !== 'client') { reject(Object.assign(Error('protocol mismatch'),{code:'APPLICATION_IDENTITY_MISMATCH'})); return; }
          resolve();
        });
      });
      const timer = setTimeout(() => req.destroy(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' })), connectTimeout);
      req.once('socket',socket=>socket.once('secureConnect',()=>{clearTimeout(timer); req.setTimeout(idleTimeout,()=>req.destroy(Object.assign(Error('idle timeout'),{code:'ETIMEDOUT'})));}));
      req.once('close', () => clearTimeout(timer)); req.once('error', reject); req.end();
    }));
    return { layers: { icmp, tcp, tls, application } };
  }
  async function certificate(input: Parameters<ConnectionOnboardingAdapter['certificate']>[0] & { address?: string }): Promise<PublicCertificate> {
    if (!options.ca || !authority || !caPem) unavailable('尚未配置独立通信签发 CA。');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/.test(input.node_id) || !/^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/.test(input.environment)) invalid('节点标识或环境无效。');
    const target = validateTarget({ address: input.address ?? (options.allowLoopback ? '127.0.0.1' : '192.0.2.1'), port: 18443, servername: input.servername });
    const dir = await mkdtemp(join(tmpdir(), 'xyuno-public-pki-'));
    try {
      const execute = (args: string[]) => run(options.opensslPath ?? 'openssl', args, { timeout: 10000, maxBuffer: 65536 });
      let certificatePem: string;
      let intermediates = chainPem;
      if (input.action === 'issue') {
        if (pemBlocks(input.pem, 'CERTIFICATE REQUEST').length !== 1) invalid('每次只能签发一个 CSR。');
        const csrFile = join(dir, 'request.pem'); await writeFile(csrFile, input.pem, { mode: 0o600 });
        let text: string;
        try {
          const result = await execute(['req', '-in', csrFile, '-noout', '-verify', '-text']);
          if (!/verify OK/i.test(result.stdout + '\n' + result.stderr)) invalid('CSR 自签名验证失败。');
          text = result.stdout;
        } catch (error) { if (error instanceof ConnectionError) throw error; invalid('CSR 格式或自签名验证失败。'); }
        const rsa = /Public Key Algorithm: rsaEncryption/.test(text) && Number(/Public-Key: \((\d+) bit\)/.exec(text)?.[1] ?? 0) >= 2048;
        const ec = /Public Key Algorithm: id-ecPublicKey/.test(text) && /ASN1 OID: (prime256v1|secp384r1)/.test(text);
        if ((!rsa && !ec) || /CA:TRUE/.test(text) || !/Signature Algorithm: (?:ecdsa-with-SHA(?:256|384|512)|sha(?:256|384|512)WithRSAEncryption)/.test(text)) invalid('CSR 公钥必须为 RSA 2048 位以上或 P-256/P-384，且不能申请 CA。');
        const san = /X509v3 Subject Alternative Name:[^\n]*\n\s*([^\n]+)/.exec(text)?.[1]?.trim().split(/,\s*/) ?? [];
        const normalizedIP = (value:string) => isIP(value) === 6 ? new URL('http://[' + value + ']').hostname : value;
        if (!san.includes('DNS:' + target.servername) || san.some(value => value !== 'DNS:' + target.servername && !(input.address && value.startsWith('IP Address:') && isIP(value.slice(11)) && normalizedIP(value.slice(11)) === normalizedIP(input.address)))) invalid('CSR SAN 必须包含固定 Client TLS 名称，且不能申请其他身份。');
        const extensionFile = join(dir, 'extensions.cnf');
        await writeFile(extensionFile, `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth,clientAuth\nsubjectAltName=DNS:${target.servername}${input.address ? ',IP:' + input.address : ''}\n`, { mode: 0o600 });
        const output = join(dir, 'certificate.pem');
        const remaining = Math.floor((Date.parse(authority.validTo) - Date.now()) / 86400000);
        const days = Math.min(options.ca.days ?? 90, Math.max(1,remaining));
        if (days < 1) unavailable('签发 CA 有效期不足一天。');
        await execute(['x509', '-req', '-in', csrFile, '-CA', options.ca.certFile, '-CAkey', options.ca.keyFile, '-set_serial', '0x' + randomBytes(16).toString('hex'), '-days', String(days), '-sha256',
          '-subj', '/CN=' + input.node_id + '/OU=' + input.environment, '-extfile', extensionFile, '-out', output]);
        certificatePem = await readFile(output, 'utf8');
      } else { const blocks = pemBlocks(input.pem, 'CERTIFICATE'); certificatePem = blocks[0]!; intermediates = blocks.slice(1).join('\n') + '\n' + chainPem; }
      let cert: X509Certificate;
      try { cert = new X509Certificate(certificatePem); } catch { invalid('证书 PEM 无效。'); }
      validCertificate(cert, target.servername, input.address);
      const imported = join(dir, 'imported.pem'); await writeFile(imported, certificatePem, { mode: 0o600 });
      const intermediateFile = join(dir,'intermediates.pem');
      if(intermediates.trim()) await writeFile(intermediateFile,intermediates,{mode:0o600});
      try {
        for (const purpose of ['sslclient', 'sslserver']) {
          const args = ['verify', '-CAfile', options.ca.certFile, '-purpose', purpose];
          if (intermediates.trim()) args.push('-untrusted', intermediateFile);
          await execute([...args, imported]);
        }
      } catch { invalid('证书不是由当前受信通信 CA 签发，或证书链/用途验证失败。'); }
      const fingerprint = pin(cert);
      return { certificate_pem: certificatePem, chain_pem: certificatePem + '\n' + intermediates + '\n' + caPem, ca_pem: caPem,
        public_key_fingerprint: createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
        certificate_ref: 'client-cert-' + fingerprint.slice(0, 24), trust_ref: options.ca.trustRef ?? 'ca-' + pin(authority).slice(0, 24),
        certificate: { issuer: cert.issuer, serial: cert.serialNumber, fingerprint256: fingerprint, not_before: new Date(cert.validFrom).toISOString(), not_after: new Date(cert.validTo).toISOString(), revoked: false } };
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  return { capabilities: () => ({ diagnostics: true, certificate_issuing: !!options.ca, certificate_import: !!options.ca, allow_loopback: !!options.allowLoopback,
    ...(authority ? { ca_name: authority.subject } : { reason: 'TCP/ICMP 诊断可用；证书功能需要配置独立通信 CA。' }) }), validateTarget, diagnose, certificate };
}
