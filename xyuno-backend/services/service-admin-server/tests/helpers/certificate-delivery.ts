import type {ConnectionOnboardingAdapter} from '../../src/ports/connection-onboarding.js';
export function fakeCertificateAdapter(character:string,onIssue:()=>void=()=>{}):ConnectionOnboardingAdapter{return {
  capabilities:()=>({diagnostics:true,certificate_issuing:true,certificate_import:true,allow_loopback:true}),validateTarget:(v)=>v,
  diagnose:async()=>{throw Error('unused diagnostic');},
  certificate:async()=>{onIssue();return {certificate_pem:'PUBLIC CERTIFICATE '+character,chain_pem:'PUBLIC CHAIN '+character,ca_pem:'PUBLIC CA '+character,certificate_ref:'certificate-'+character,trust_ref:'ca-'+character,public_key_fingerprint:character.repeat(64),certificate:{issuer:'test',serial:character,fingerprint256:character.repeat(64),not_before:'2026-01-01T00:00:00.000Z',not_after:'2028-01-01T00:00:00.000Z',revoked:false}};}
};}
