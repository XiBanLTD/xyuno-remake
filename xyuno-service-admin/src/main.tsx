import { AdminErrorBoundary, AdminToaster } from "@xinyuzhou/admin-ui/admin";
import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {RouterProvider} from '@tanstack/react-router'
import {router} from './app/router'
import {SessionProvider} from './api/session'
import {ThemeProvider,useTheme} from './context/theme-provider'
import {DirectionProvider} from './context/direction-provider'
import './styles/index.css'
function Notifications() {
  return <AdminToaster richColors theme={useTheme().resolvedTheme} />
}
createRoot(document.getElementById('root')!).render(<StrictMode><AdminErrorBoundary><ThemeProvider defaultTheme="light" storageKey="xyuno-service-theme"><DirectionProvider><SessionProvider onAuthenticated={() => router.navigate({ to: "/", search: {}, hash: "", replace: true })}><RouterProvider router={router}/><Notifications/></SessionProvider></DirectionProvider></ThemeProvider></AdminErrorBoundary></StrictMode>)
