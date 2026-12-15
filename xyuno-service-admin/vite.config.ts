import {defineConfig,loadEnv} from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import {fileURLToPath, URL} from 'node:url'

// Only the public management routes belong on these browser-facing proxies.
const authRoutes='admin-auth/(?:config|login/(?:token|password|sms)|sms/challenges|me|logout|reauth|password/setup|sessions(?:/[A-Za-z0-9_-]+)?)|admin-users(?:/[A-Za-z0-9_.%-]+(?:/password-setup(?:/[A-Za-z0-9_-]+)?|/sessions(?:/revoke-all)?)?)?'
const connectionRoutes='service-connections(?:/capabilities|/diagnostics|/certificates(?:/[A-Za-z0-9_-]+/download)?|/clients(?:/requests/lookup|/[A-Za-z0-9_-]+(?:/diagnostics|/certificates(?:/generate)?|/tests|/activations|/reconcile|/resume|/restorations|/download)?)?|/authorization(?:/(?:business-to-client|client-to-business))?|/catalog|/requests/lookup|/[A-Za-z0-9_-]+(?:/audit|/revisions(?:/[0-9]+/discard)?|/tests(?:/[A-Za-z0-9_-]+)?|/activations|/restorations|/operations/[A-Za-z0-9_-]+(?:/reconcile|/resume)?)?)?'
const platformRoutes='model-catalog(?:/providers/(?:list|[A-Za-z0-9_.:%-]+/changes)|/delivery/status|/[A-Za-z0-9_.:%-]+(?:/(?:draft|publications|rollback))?)?|'+authRoutes+'|'+connectionRoutes+'|bootstrap|benchmark|licenses|apps?|access(?:/detail)?|audit|drafts|sync|operations(?:/reconcile)?|developer/(?:database|guide)|voices(?:/upload|/delete|/preview(?:/audio)?|/bindings(?:/reconcile)?)?'
const controlRoutes='(?:providers|models)(?:/[A-Za-z0-9_.:%-]+)?|procurement(?:/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_.:%-]+)?)?|supplier-costs'
const proxy=(target:string,prefix:string,replacement:string)=>({
  target,changeOrigin:false,rewrite:(path:string)=>path.replace(prefix,replacement)
})
export default defineConfig(({mode})=>{
  const origins={...loadEnv(mode,fileURLToPath(new URL('.',import.meta.url)),'SERVICE_'),...process.env}
  return {
  plugins:[react(),tailwindcss()],
  resolve:{dedupe:['@radix-ui/react-select','@radix-ui/react-checkbox','lucide-react','react','react-dom','sonner', '@tanstack/react-router', '@radix-ui/react-popover','tailwind-merge', 'react-day-picker'],alias:{'@':fileURLToPath(new URL('./src',import.meta.url))}},
  server:{host:'127.0.0.1',port:5175,strictPort:true,proxy:{
    ['^/platform-api/(?:'+platformRoutes+')(?:[?].*)?$']:proxy(origins.SERVICE_PLATFORM_ORIGIN||'http://127.0.0.1:18086','/platform-api','/api'),
    '^/control-api/(?:capabilities(?:/[A-Za-z0-9_.:%-]+)?|tasks|actions)(?:[?].*)?$':proxy(origins.SERVICE_POLICY_ORIGIN||'http://127.0.0.1:18087','/control-api','/admin/v1'),
    ['^/control-api/(?:'+controlRoutes+')(?:[?].*)?$']:proxy(origins.SERVICE_CONTROL_ORIGIN||'http://127.0.0.1:18086','/control-api','/admin/v1')
  }}
  }
})
