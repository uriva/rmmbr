import React from "react";

interface FooterProps {
  onNavigate?: (path: string) => void;
}

const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  const currentYear = new Date().getFullYear();

  const footerLinks = [
    {
      title: "Resources",
      links: [
        { label: "Blog", href: "/blog", external: false },
        { label: "Tokens", href: "/tokens", external: false },
        {
          label: "GitHub",
          href: "https://github.com/uriva/rmmbr",
          external: true,
        },
        {
          label: "JSR Package",
          href: "https://jsr.io/@uri/rmmbr",
          external: true,
        },
      ],
    },
    {
      title: "Legal",
      links: [
        {
          label: "Terms of Service",
          href:
            "https://github.com/uriva/rmmbr/blob/main/legal/terms_of_service.md",
          external: true,
        },
        {
          label: "Privacy Policy",
          href:
            "https://github.com/uriva/rmmbr/blob/main/legal/privacy_policy.md",
          external: true,
        },
        {
          label: "Service Level Agreement",
          href:
            "https://github.com/uriva/rmmbr/blob/main/legal/service_level_agreement.md",
          external: true,
        },
      ],
    },
  ];

  const handleInternalClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    href: string,
  ) => {
    if (!onNavigate || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    onNavigate(href);
  };

  return (
    <footer className="bg-card border-t border-border">
      <div className="max-w-7xl mx-auto py-12 px-6 md:px-8 lg:px-12">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 mb-12">
          {footerLinks.map((section) => (
            <div key={section.title}>
              <h3 className="text-foreground font-medium mb-4">
                {section.title}
              </h3>
              <ul className="space-y-2">
                {section.links.map((link) => (
                  <li key={link.label}>
                    {link.external
                      ? (
                        <a
                          href={link.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-muted-foreground hover:text-rmmbr-400 text-sm transition-colors"
                        >
                          {link.label}
                        </a>
                      )
                      : (
                        <a
                          href={link.href}
                          onClick={(e) => handleInternalClick(e, link.href)}
                          className="text-muted-foreground hover:text-rmmbr-400 text-sm transition-colors"
                        >
                          {link.label}
                        </a>
                      )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="pt-8 border-t border-border flex flex-col md:flex-row justify-between items-center">
          <div className="flex items-center mb-4 md:mb-0">
            <a
              href="/"
              onClick={(e) => handleInternalClick(e, "/")}
              className="text-rmmbr-400 font-medium text-xl"
            >
              rmmbr
            </a>
          </div>

          <div className="text-muted-foreground text-sm">
            © {currentYear} rmmbr. All rights reserved.
          </div>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
