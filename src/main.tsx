import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { AdminToaster } from "./components/ui/admin-toaster";
import { router } from "./app/router";
import { AdminSession } from "./live/session";
import "./styles/index.css";
import { ThemeProvider } from "./context/theme-provider";
import { DirectionProvider } from "./context/direction-provider";
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider storageKey="xyuno-ui-theme">
      <DirectionProvider>
        <AdminSession>
          <RouterProvider router={router} />
          <AdminToaster />
        </AdminSession>
      </DirectionProvider>
    </ThemeProvider>
  </StrictMode>,
);
