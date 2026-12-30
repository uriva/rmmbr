import React, { useEffect } from "react";
import { ArrowRight, Calendar, Clock } from "lucide-react";
import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import { Badge } from "@/components/ui/badge";
import { blogPosts } from "@/data/blogPosts";

interface BlogIndexProps {
  onNavigate?: (path: string) => void;
}

const BlogIndex: React.FC<BlogIndexProps> = ({ onNavigate }) => {
  useEffect(() => {
    document.title = "Blog | rmmbr";
  }, []);

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    path: string,
  ) => {
    if (!onNavigate || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <Navbar onNavigate={onNavigate} />
      <main className="flex-1 pt-28 pb-20 px-6 md:px-8">
        <div className="max-w-4xl mx-auto">
          <div className="mb-12">
            <p className="text-sm font-medium text-rmmbr-400 mb-3">
              Engineering notes
            </p>
            <h1 className="text-3xl md:text-5xl font-medium text-foreground mb-4">
              Blog
            </h1>
            <p className="text-lg text-muted-foreground max-w-2xl">
              Notes on caching, Deno test infrastructure, Cloudflare Workers,
              and keeping CI fast without burning API credits.
            </p>
          </div>

          <div className="space-y-6">
            {blogPosts.map((post) => {
              const href = `/blog/${post.slug}`;
              return (
                <article
                  key={post.slug}
                  className="group rounded-lg border border-border bg-card p-6 md:p-8 transition-colors hover:border-rmmbr-500/60"
                >
                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground mb-3">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5" />
                      {post.date}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5" />
                      {post.readingTime}
                    </span>
                  </div>

                  <h2 className="text-xl md:text-2xl font-medium text-foreground mb-3 group-hover:text-rmmbr-400 transition-colors">
                    <a
                      href={href}
                      onClick={(e) => handleLinkClick(e, href)}
                      className="focus:outline-none"
                    >
                      {post.title}
                    </a>
                  </h2>

                  <p className="text-muted-foreground leading-relaxed mb-5">
                    {post.summary}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap gap-2">
                      {post.tags.map((tag) => (
                        <Badge
                          key={tag}
                          variant="secondary"
                          className="font-mono text-xs"
                        >
                          {tag}
                        </Badge>
                      ))}
                    </div>

                    <a
                      href={href}
                      onClick={(e) => handleLinkClick(e, href)}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-rmmbr-400 hover:text-rmmbr-300 transition-colors"
                    >
                      Read post
                      <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </main>
      <Footer onNavigate={onNavigate} />
    </div>
  );
};

export default BlogIndex;
