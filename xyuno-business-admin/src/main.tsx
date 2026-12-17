import { AdminErrorBoundary } from "@xinyuzhou/admin-ui/admin";
import { getActiveTarget } from "./live/infra/target";
import { preserveLoginDestination } from "./app/login-destination";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { AdminToaster } from "./components/ui/admin-toaster";
import { router } from "./app/router";
import { AdminSession } from "./live/auth/session";
import "./styles/index.css";
import { ThemeProvider } from "./context/theme-provider";
import { DirectionProvider } from "./context/direction-provider";
createRoot(document.getElementById("root")!).render(
  <StrictMode><AdminErrorBoundary>
    <ThemeProvider storageKey="xyuno-ui-theme">
      <DirectionProvider>
        <AdminSession onAuthenticated={() => { if (!preserveLoginDestination(getActiveTarget().version, router.history.location.pathname, router.state.location.search)) router.history.replace("/"); }}>
          <RouterProvider router={router} />
        </AdminSession>
        <AdminToaster />
      </DirectionProvider>
    </ThemeProvider>
  </AdminErrorBoundary></StrictMode>,
);
