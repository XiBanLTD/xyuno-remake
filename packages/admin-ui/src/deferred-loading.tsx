import { useEffect, useState, type ReactNode } from "react";

/** Mount only while a read is pending. Fast responses never announce a loading state. */
export function DeferredLoading({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 250);
    return () => clearTimeout(timer);
  }, []);
  return visible ? children : null;
}
