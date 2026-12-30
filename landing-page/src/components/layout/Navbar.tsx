import React, { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { INSTANTDB_APP_URL } from "@/lib/links";
import Button from "../ui-custom/Button";
import { Menu, X } from "lucide-react";

interface NavbarProps {
  onNavigate?: (path: string) => void;
}

const Navbar: React.FC<NavbarProps> = ({ onNavigate }) => {
  const [isScrolled, setIsScrolled] = useState(false);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 10);
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

  const isHome = typeof window !== "undefined" &&
    (window.location.pathname === "/" || window.location.pathname === "");

  const navItems = [
    { label: "Features", href: isHome ? "#features" : "/#features" },
    {
      label: "Code Examples",
      href: isHome ? "#code-examples" : "/#code-examples",
    },
    { label: "Pricing", href: isHome ? "#pricing" : "/#pricing" },
    { label: "Blog", href: "/blog" },
    { label: "Tokens", href: "/tokens" },
  ];

  const handleNavClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    href: string,
    closeMobile = false,
  ) => {
    if (closeMobile) setIsOpen(false);
    if (
      !onNavigate ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      href.startsWith("#") ||
      href.startsWith("/#")
    ) {
      return;
    }
    e.preventDefault();
    onNavigate(href);
  };

  return (
    <header
      className={cn(
        "fixed top-0 left-0 right-0 z-50 transition-all duration-300 px-6 py-4",
        isScrolled
          ? "bg-background/80 backdrop-blur-md shadow-sm border-b border-border"
          : "bg-transparent",
      )}
    >
      <div className="max-w-7xl mx-auto flex items-center justify-between">
        <a
          href="/"
          onClick={(e) => handleNavClick(e, "/")}
          className="flex items-center gap-2 z-10"
        >
          <span className="text-rmmbr-400 font-medium text-xl md:text-2xl">
            rmmbr
          </span>
        </a>

        <div className="hidden md:flex items-center space-x-8">
          <nav className="flex items-center space-x-6">
            {navItems.map((item) => (
              <a
                key={item.label}
                href={item.href}
                onClick={(e) => handleNavClick(e, item.href)}
                className="text-muted-foreground hover:text-rmmbr-400 text-sm font-medium transition-colors"
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="flex items-center space-x-3">
            <Button
              href="https://github.com/uriva/rmmbr"
              variant="outline"
              size="sm"
            >
              GitHub
            </Button>
            <Button href={INSTANTDB_APP_URL} size="sm">
              Get Started
            </Button>
          </div>
        </div>

        <button
          className="md:hidden z-10 focus:outline-none"
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen
            ? <X className="h-6 w-6 text-foreground" />
            : <Menu className="h-6 w-6 text-foreground" />}
        </button>

        {/* Mobile menu */}
        <div
          className={cn(
            "fixed inset-0 bg-background z-0 flex flex-col pt-24 px-6 transition-transform duration-300 ease-in-out md:hidden",
            isOpen ? "translate-x-0" : "translate-x-full",
          )}
        >
          <nav className="flex flex-col space-y-6 mb-8">
            {navItems.map((item) => (
              <a
                key={item.label}
                href={item.href}
                className="text-foreground hover:text-rmmbr-400 text-lg font-medium transition-colors"
                onClick={(e) => handleNavClick(e, item.href, true)}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="flex flex-col space-y-4">
            <Button
              href="https://github.com/uriva/rmmbr"
              variant="outline"
              fullWidth
            >
              Documentation
            </Button>
            <Button href={INSTANTDB_APP_URL} fullWidth>
              Get Started
            </Button>
          </div>
        </div>
      </div>
    </header>
  );
};

export default Navbar;
