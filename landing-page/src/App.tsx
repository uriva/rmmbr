import { useEffect, useState } from "react";
import { Toaster } from "@/components/ui/toast";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import Tokens from "./pages/Tokens";

const normalizePath = (pathname: string) => {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
};

const App = () => {
  const [pathname, setPathname] = useState(() =>
    normalizePath(window.location.pathname)
  );

  useEffect(() => {
    const onPopState = () =>
      setPathname(normalizePath(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const renderPage = () => {
    if (pathname === "/") return <Index />;
    if (pathname === "/tokens") return <Tokens />;
    return <NotFound />;
  };

  return (
    <>
      <Toaster />
      {renderPage()}
    </>
  );
};

export default App;
