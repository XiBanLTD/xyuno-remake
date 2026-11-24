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
  const material = {cert:secret(identity.cert), key:secret(identity.key, true), ca:secret(ca)}
  tls.createSecureContext(material)
  const x509 = new X509Certificate(material.cert)
  const now = Date.now()
  requireValue(Date.parse(x509.validFrom) <= now && now < Date.parse(x509.validTo), 'expired local identity')
  return material
}
export function loadProfile(config, id, wantedDigest) {
  const entry = Object.hasOwn(config.profiles, id) && config.profiles[id]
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
  const token = secret(config.credentials[binding.credential_ref], true).toString().trimEnd()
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
    peers,timeout,candidate_port:entry.candidate_port,listener:config.listeners[p.direction]})
  return {id, timeout, stamp, digest:wantedDigest, direction:p.direction, role, material, token, peers, candidate_port:entry.candidate_port}
}
