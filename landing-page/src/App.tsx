import { useCallback, useEffect, useState } from "react";
import { Toaster } from "@/components/ui/toast";
import BlogIndex from "./pages/BlogIndex";
import BlogPost from "./pages/BlogPost";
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

  const navigate = useCallback((to: string) => {
    const normalized = normalizePath(to);
    if (normalized === pathname) return;
    window.history.pushState({}, "", normalized);
    setPathname(normalized);
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [pathname]);

  useEffect(() => {
    const onPopState = () =>
      setPathname(normalizePath(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (pathname === "/") {
      document.title = "rmmbr";
    } else if (pathname === "/tokens") {
      document.title = "Tokens | rmmbr";
    }
  }, [pathname]);

  const renderPage = () => {
    if (pathname === "/") return <Index onNavigate={navigate} />;
    if (pathname === "/tokens") return <Tokens />;
    if (pathname === "/blog") return <BlogIndex onNavigate={navigate} />;
    if (pathname.startsWith("/blog/")) {
      const slug = decodeURIComponent(pathname.slice("/blog/".length));
      if (slug && !slug.includes("/")) {
        return <BlogPost slug={slug} onNavigate={navigate} />;
      }
    }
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
