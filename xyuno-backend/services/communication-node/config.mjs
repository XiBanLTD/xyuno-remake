import fs from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import { createHash, X509Certificate } from 'node:crypto'

export const directions = ['business-to-client', 'client-to-business']
export const receiver = direction => direction === directions[0] ? 'client' : 'business'
export function requireValue(condition, message) {
  if (!condition) throw Error(message)
}
export const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value
export const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
export function port(n) { requireValue(Number.isInteger(n) && n > 0 && n < 65536, 'invalid port'); return n }
// Link-local and unspecified targets are never application peers (including mapped IPv4).
const blocked = new net.BlockList()
blocked.addSubnet('169.254.0.0',16,'ipv4')
blocked.addSubnet('fe80::',10,'ipv6')
blocked.addSubnet('ff00::',8,'ipv6')
blocked.addSubnet('224.0.0.0',4,'ipv4')
blocked.addSubnet('0.0.0.0',8,'ipv4')
blocked.addAddress('100.100.100.200','ipv4')
blocked.addAddress('fd00:ec2::254','ipv6')
export function endpoint(peer) {
  requireValue(net.isIP(peer.address) && !['0.0.0.0','::'].includes(peer.address) &&
     !blocked.check(peer.address, net.isIPv6(peer.address) ? 'ipv6' : 'ipv4') && typeof peer.servername === 'string' && /^[a-zA-Z0-9.-]+$/.test(peer.servername) &&
    typeof peer.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(peer.fingerprint), 'invalid enrolled endpoint')
  requireValue(!net.isIP(peer.servername) && !peer.servername.includes('..'), 'TLS identity must be DNS name')
  port(peer.port)
  return peer
}
export function secret(path, privateFile = false) {
  requireValue(typeof path === 'string' && path.startsWith('/'), 'material path must be absolute')
  const file = fs.statSync(path)
  requireValue(file.isFile() && (!privateFile || (file.mode & 0o077) === 0), 'invalid material file permissions')
  return fs.readFileSync(path)
}
export function identity(identity, ca) {
  requireValue(identity && typeof identity === 'object', 'unknown local certificate reference')
  const material = {cert:secret(identity.cert), key:secret(identity.key, true), ca:secret(ca)}
  tls.createSecureContext(material)
  const x509 = new X509Certificate(material.cert)
  const now = Date.now()
  requireValue(Date.parse(x509.validFrom) <= now && now < Date.parse(x509.validTo), 'expired local identity')
  return material
}
// API authorization carried by a profile: every catalogued API with its `allowed` flag, expanded by Service Admin.
// The most specific matching rule decides (a literal segment beats a parameter, so /accounts/export is judged on its
// own and not by /accounts/:id); a request that matches no rule is refused.
// A profile without `api_authorization` keeps the built-in path allowlist only (existing connections).
const apiMethods = ['GET','POST','PUT','PATCH','DELETE']
export function compileAuthorization(value) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => key === 'rules') &&
    Array.isArray(value.rules) && value.rules.length <= 500, 'invalid api authorization')
  const ids = new Set()
  const compiled = value.rules.map((rule, order) => {
    requireValue(rule && typeof rule === 'object' && Object.keys(rule).every(key => ['id','methods','path','allowed'].includes(key)) &&
      typeof rule.id === 'string' && /^[a-z][a-z0-9.-]{1,80}$/.test(rule.id) && !ids.has(rule.id), 'invalid api authorization rule')
    requireValue(typeof rule.allowed === 'boolean', 'invalid api authorization flag')
    ids.add(rule.id)
    requireValue(Array.isArray(rule.methods) && rule.methods.length > 0 && new Set(rule.methods).size === rule.methods.length &&
      rule.methods.every(method => apiMethods.includes(method)), 'invalid api authorization methods')
    requireValue(typeof rule.path === 'string' && rule.path.startsWith('/internal/v1/') && rule.path.length <= 200 &&
      !rule.path.includes('//') && !rule.path.endsWith('/'), 'invalid api authorization path')
    const segments = rule.path.slice(1).split('/').map(segment => {
      if (/^:[a-z][a-z0-9_]*$/.test(segment)) return '[^/]+'
      requireValue(/^[a-z0-9][\w.~%-]*$/i.test(segment) && !/^\.+$/.test(segment), 'invalid api authorization path')
      return segment.replace(/[.~]/g,'\\$&')
    })
    return {id:rule.id,allowed:rule.allowed,order,literals:segments.filter(segment => segment !== '[^/]+').length,
      methods:new Set(rule.methods),pattern:new RegExp('^/'+segments.join('/')+'/?$')}
  })
  return compiled.sort((a, b) => b.literals - a.literals || a.order - b.order)
}
/** True when no authorization is configured (legacy) or the most specific matching rule allows it; the query string is ignored. */
export function authorizedApi(rules, method, url) {
  if (!rules) return true
  const [path] = url.split('?')
  const wanted = method === 'HEAD' ? 'GET' : method
  return rules.find(rule => rule.methods.has(wanted) && rule.pattern.test(path))?.allowed === true
}
// Authenticated control commands may supply public endpoints and certificate metadata.
// Keys, trust roots, application credentials and local listeners remain deployment assets.
export function resolveProfile(config, profile) {
  requireValue(profile && typeof profile === 'object' &&
    Object.keys(profile).every(key => ['environment','direction','profile_id','label','endpoint_refs','timeout_profile_ref','bindings','client_names','endpoints','api_authorization'].includes(key)), 'profile contains unsupported fields')
  const direction = profile.direction
  if (profile.api_authorization !== undefined) compileAuthorization(profile.api_authorization)
  requireValue(profile.environment === config.environment && directions.includes(direction), 'profile scope mismatch')
  requireValue(Array.isArray(profile.bindings) && Array.isArray(profile.endpoint_refs), 'invalid profile inventory')
  for (const binding of profile.bindings) {
    requireValue(binding && Object.keys(binding).every(key => ['node_id','role','certificate_ref','certificate','trust_ref','credential_ref'].includes(key)), 'binding contains unsupported fields')
    if (binding.certificate) requireValue(Object.keys(binding.certificate).every(key => ['issuer','serial','fingerprint256','not_before','not_after','revoked'].includes(key)), 'certificate contains unsupported fields')
  }
  const role = config.service === receiver(direction) ? 'receiver' : 'caller'
  const local = profile.bindings.filter(b => b.node_id === config.node_id)
  requireValue(local.length === 1 && local[0].role === role, 'node not enrolled for role')
  requireValue(new Set(profile.bindings.map(b => b.node_id)).size === profile.bindings.length &&
    profile.bindings.every(b => ['caller','receiver'].includes(b.role)), 'invalid binding inventory')
  const legacy = Object.values(config.profiles ?? {}).filter(entry => entry.profile.direction === direction)
  const exact = legacy.find(entry => digest(entry.profile) === digest(profile))
  if (exact && !profile.endpoints) return structuredClone(exact)
  const dynamic = (profile.endpoints ?? []).map(target => {
    requireValue(Object.keys(target).every(key => ['ref','node_id','address','port','servername','candidate_port','fingerprint','connect_timeout_ms','request_timeout_ms'].includes(key)), 'endpoint contains unsupported fields')
    const binding = profile.bindings.find(binding => binding.node_id === target.node_id)
    requireValue(binding?.certificate && !binding.certificate.revoked &&
      (!target.fingerprint || target.fingerprint === binding.certificate.fingerprint256), 'endpoint identity lacks verified certificate')
    const peer = {...target,endpoint_ref:target.ref,fingerprint:binding.certificate.fingerprint256,
      connect_timeout_ms:target.connect_timeout_ms ?? 3000,request_timeout_ms:target.request_timeout_ms ?? 10000}
    delete peer.ref
    endpoint(peer)
    const loopback = new net.BlockList(); loopback.addSubnet('127.0.0.0',8,'ipv4'); loopback.addAddress('::1','ipv6')
    requireValue(config.allow_loopback || !loopback.check(peer.address,net.isIPv6(peer.address)?'ipv6':'ipv4'), 'loopback target requires local development option')
    requireValue(Number.isInteger(peer.connect_timeout_ms) && peer.connect_timeout_ms >= 100 && peer.connect_timeout_ms <= 10000 &&
      Number.isInteger(peer.request_timeout_ms) && peer.request_timeout_ms >= 100 && peer.request_timeout_ms <= 120000, 'invalid connection time budget')
    return peer
  })
  requireValue(new Set(dynamic.map(peer=>peer.node_id)).size === dynamic.length,'ambiguous node endpoint inventory')
  const oldInventory = [...(config.assets?.peers?.[direction] ?? []), ...legacy.flatMap(entry => entry.peers)]
  const inventory = [...dynamic, ...oldInventory.filter(peer=>!dynamic.some(target=>target.node_id===peer.node_id))]
  const endpoints = new Set([...(config.assets?.endpoint_refs?.[direction] ?? []), ...legacy.flatMap(entry => entry.profile.endpoint_refs), ...inventory.map(peer => peer.endpoint_ref).filter(Boolean)])
  requireValue(profile.endpoint_refs.length > 0 && new Set(profile.endpoint_refs).size === profile.endpoint_refs.length &&
    profile.endpoint_refs.every(ref => endpoints.has(ref)), 'unregistered endpoint reference')
  const required = profile.bindings.filter(b => b.role !== role)
  const peers = required.map(binding => {
    const matches = inventory.filter(peer => peer.node_id === binding.node_id &&
      (!binding.certificate || peer.fingerprint === binding.certificate.fingerprint256) &&
      (role === 'receiver' || profile.endpoint_refs.includes(peer.endpoint_ref)))
    const unique = new Map(matches.map(peer => [digest(peer),peer]))
    requireValue(unique.size === 1, 'peer reference is missing or ambiguous')
    return structuredClone(unique.values().next().value)
  })
  let candidate_port
  let budget
  if (role === 'receiver') {
    const ports = new Set([config.assets?.candidate_ports?.[direction], ...legacy.map(entry => entry.candidate_port)].filter(value => value !== undefined))
    const own = dynamic.find(peer=>peer.node_id===config.node_id)
    if (own) {
      requireValue(own.port === config.listeners[direction]?.port,'published listener port differs from deployed listener')
      requireValue(ports.has(own.candidate_port),'published candidate port differs from deployed listener')
      budget = {connect_timeout_ms:own.connect_timeout_ms,request_timeout_ms:own.request_timeout_ms}
    }
    requireValue(ports.size === 1, 'candidate listener is missing or ambiguous')
    candidate_port = port(ports.values().next().value)
    requireValue(candidate_port !== config.listeners[direction]?.port &&
      candidate_port !== config.listeners[direction]?.application_port, 'candidate listener conflicts with live listener')
  }
  return {profile:structuredClone(profile),peers,...(budget ? {budget} : {}),...(candidate_port === undefined ? {} : {candidate_port})}
}
export function loadProfile(config, id, wantedDigest) {
  const frozen = config.runtimeProfiles?.[wantedDigest]
  const entry = frozen ?? (Object.hasOwn(config.profiles ?? {}, id) && config.profiles[id])
  requireValue(entry && digest(entry.profile) === wantedDigest, 'profile digest differs from enrollment')
  const p = entry.profile
  requireValue(p.profile_id === id && p.environment === config.environment && directions.includes(p.direction), 'profile scope mismatch')
  const binding = p.bindings.find(b => b.node_id === config.node_id)
  const role = config.service === receiver(p.direction) ? 'receiver' : 'caller'
  requireValue(binding?.role === role, 'node not enrolled for role')
  const cert = config.identities[binding.certificate_ref]
  const material = identity(cert, config.trust[binding.trust_ref])
  if (config.control) {
    const dataPin = new X509Certificate(material.cert).fingerprint256
    requireValue(dataPin !== new X509Certificate(secret(config.control.cert)).fingerprint256,'control and data identity must differ')
  }
  if (binding.certificate) {
    const pin = new X509Certificate(material.cert).fingerprint256.replaceAll(':','').toLowerCase()
    requireValue(!binding.certificate.revoked && binding.certificate.fingerprint256 === pin, 'local certificate differs from catalog')
  }
  // Direction mappings are deployment assets, never supplied by a control profile.
  // An explicitly configured mapping must pass the same file/material checks;
  // an invalid mapping cannot silently fall back to a legacy reference.
  const directional = config.credentials_by_direction?.[p.direction]
  const credentialPath = Object.hasOwn(config.credentials_by_direction ?? {}, p.direction) ?
    directional?.[binding.credential_ref] : config.credentials?.[binding.credential_ref]
  const token = secret(credentialPath, true).toString().trimEnd()
  requireValue(token.length >= 32 && /^[\x21-\x7e]+$/.test(token), 'invalid credential material')
  const peers = entry.peers
  const required = p.bindings.filter(b => b.role !== role)
  requireValue(required.length > 0 && Array.isArray(peers) && required.length === peers.length &&
    required.every(b => peers.filter(x => x.node_id === b.node_id).length === 1), 'incomplete peer inventory')
  for (const peer of peers) {
    endpoint(peer)
    const enrolled = required.find(b => b.node_id === peer.node_id)?.certificate
    if (enrolled) requireValue(!enrolled.revoked && enrolled.fingerprint256 === peer.fingerprint, 'peer certificate differs from catalog')
    if (role === 'caller') {
      port(peer.candidate_port)
      requireValue(p.endpoint_refs.includes(peer.endpoint_ref), 'unregistered receiver endpoint')
    }
  }
  if (role === 'caller') requireValue(p.endpoint_refs.every(ref => peers.some(peer => peer.endpoint_ref === ref)), 'endpoint lacks receiver')
  const timeout = config.timeouts[p.timeout_profile_ref]
  requireValue(Number.isInteger(timeout) && timeout > 0 && timeout <= 10000, 'unknown probe timeout profile')
  // The selector pins local resolutions too. Replacing files behind a versioned reference
  // must never make a previously confirmed revision load different wire material.
  const stamp = digest({cert:digest(material.cert.toString()),trust:digest(material.ca.toString()),credential:digest(token),
    peers,timeout,...(entry.budget ? {budget:entry.budget} : {}),candidate_port:entry.candidate_port,listener:config.listeners[p.direction]})
  const authorization = p.api_authorization === undefined ? undefined : compileAuthorization(p.api_authorization)
  return {id, timeout, stamp, digest:wantedDigest, direction:p.direction, role, material, token, peers, budget:entry.budget, candidate_port:entry.candidate_port, authorization}
}
