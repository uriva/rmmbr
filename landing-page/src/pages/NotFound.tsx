import { useEffect } from "react";

const NotFound = () => {
  const pathname = window.location.pathname;

  useEffect(() => {
    console.error(
      "404 Error: User attempted to access non-existent route:",
      pathname,
    );
  }, [pathname]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="text-center">
        <h1 className="text-4xl font-bold mb-4 text-foreground">404</h1>
        <p className="text-xl text-muted-foreground mb-4">
          Oops! Page not found
        </p>
        <a
          href="/"
          className="text-rmmbr-400 hover:text-rmmbr-300 underline"
        >
          Return to Home
        </a>
      </div>
    </div>
  );
};

export default NotFound;
