import React, { useEffect } from "react";
import { ArrowLeft, Calendar, Clock } from "lucide-react";
import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import Terminal from "@/components/ui-custom/Terminal";
import { Badge } from "@/components/ui/badge";
import {
  type BlogBlock,
  blogPosts,
  getBlogPostBySlug,
} from "@/data/blogPosts";
import NotFound from "./NotFound";

interface BlogPostProps {
  slug: string;
  onNavigate?: (path: string) => void;
}

const INLINE_TOKEN_RE = /(`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\))/g;

const renderInlineText = (text: string): React.ReactNode[] => {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      parts.push(text.slice(lastIndex, index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.875em] text-rmmbr-200 border border-border/70"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const splitIdx = token.indexOf("](");
      const label = token.slice(1, splitIdx);
      const url = token.slice(splitIdx + 2, -1);
      parts.push(
        <a
          key={key++}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-rmmbr-400 underline underline-offset-4 hover:text-rmmbr-300 transition-colors"
        >
          {label}
        </a>,
      );
    }
    lastIndex = index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
};

const renderBlock = (block: BlogBlock, index: number) => {
  switch (block.type) {
    case "heading":
      return (
        <h2
          key={index}
          className="text-2xl md:text-3xl font-medium text-foreground mt-10 mb-4"
        >
          {block.text}
        </h2>
      );
    case "subheading":
      return (
        <h3
          key={index}
          className="text-xl font-medium text-foreground mt-8 mb-3"
        >
          {block.text}
        </h3>
      );
    case "paragraph":
      return (
        <p
          key={index}
          className="text-base md:text-[1.0625rem] leading-7 text-foreground/85 mb-5"
        >
          {renderInlineText(block.text)}
        </p>
      );
    case "list":
      return (
        <ul
          key={index}
          className="list-disc pl-6 space-y-2.5 mb-6 text-base md:text-[1.0625rem] leading-7 text-foreground/85 marker:text-rmmbr-400"
        >
          {block.items.map((item, idx) => (
            <li key={idx}>{renderInlineText(item)}</li>
          ))}
        </ul>
      );
    case "code":
      return (
        <div key={index} className="my-7">
          <Terminal
            code={block.code}
            language={block.language}
            title={block.title}
          />
        </div>
      );
    case "metrics":
      return (
        <div
          key={index}
          className="grid grid-cols-1 sm:grid-cols-3 gap-4 my-7"
        >
          {block.items.map((item, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-border bg-card p-4"
            >
              <div className="text-xs uppercase tracking-wide text-muted-foreground mb-1">
                {item.label}
              </div>
              <div className="text-xl font-semibold text-rmmbr-300 font-mono mb-1">
                {item.value}
              </div>
              <div className="text-xs text-muted-foreground leading-relaxed">
                {item.detail}
              </div>
            </div>
          ))}
        </div>
      );
  }
};

const BlogPost: React.FC<BlogPostProps> = ({ slug, onNavigate }) => {
  const post = getBlogPostBySlug(slug);

  useEffect(() => {
    if (post) {
      document.title = `${post.title} | rmmbr`;
    } else {
      document.title = "Not Found | rmmbr";
    }
  }, [post]);

  if (!post) {
    return <NotFound />;
  }

  const otherPosts = blogPosts.filter((p) => p.slug !== post.slug);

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
        <article className="max-w-3xl mx-auto">
          <a
            href="/blog"
            onClick={(e) => handleLinkClick(e, "/blog")}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-rmmbr-400 transition-colors mb-8"
          >
            <ArrowLeft className="h-4 w-4" />
            All posts
          </a>

          <header className="mb-10 pb-8 border-b border-border">
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground mb-4">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5" />
                {post.date}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                {post.readingTime}
              </span>
            </div>

            <h1 className="text-3xl md:text-4xl lg:text-[2.75rem] lg:leading-tight font-medium text-foreground mb-4">
              {post.title}
            </h1>

            <p className="text-lg text-muted-foreground leading-relaxed mb-5">
              {post.summary}
            </p>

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
          </header>

          <div>{post.blocks.map((block, i) => renderBlock(block, i))}</div>

          {otherPosts.length > 0 && (
            <section className="mt-16 pt-8 border-t border-border">
              <h2 className="text-lg font-medium text-foreground mb-4">
                More from the blog
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {otherPosts.map((other) => {
                  const href = `/blog/${other.slug}`;
                  return (
                    <a
                      key={other.slug}
                      href={href}
                      onClick={(e) => handleLinkClick(e, href)}
                      className="block rounded-lg border border-border bg-card p-5 hover:border-rmmbr-500/60 transition-colors"
                    >
                      <div className="text-xs text-muted-foreground mb-2">
                        {other.date} · {other.readingTime}
                      </div>
                      <div className="font-medium text-foreground hover:text-rmmbr-400 transition-colors mb-1.5">
                        {other.title}
                      </div>
                      <p className="text-sm text-muted-foreground line-clamp-2">
                        {other.summary}
                      </p>
                    </a>
                  );
                })}
              </div>
            </section>
          )}
        </article>
      </main>
      <Footer onNavigate={onNavigate} />
    </div>
  );
};

export default BlogPost;
