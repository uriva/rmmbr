import React, { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { tokenizeLine } from "@/lib/highlight";
import { Check, Copy, Terminal as TerminalIcon } from "lucide-react";

interface TerminalProps {
  code: string;
  language?: string;
  title?: string;
  showLineNumbers?: boolean;
  className?: string;
  maxHeight?: string;
}

const Terminal: React.FC<TerminalProps> = ({
  code,
  language = "typescript",
  title = "Example",
  showLineNumbers = false,
  className,
  maxHeight = "max-h-[500px]",
}) => {
  const [copied, setCopied] = useState(false);

  const lines = useMemo(
    () => code.split("\n").map((line) => tokenizeLine(line, language)),
    [code, language],
  );

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className={cn(
        "rounded-lg overflow-hidden shadow-xl bg-card border border-border",
        className,
      )}
    >
      <div className="flex items-center justify-between px-4 py-2 bg-muted border-b border-border">
        <div className="flex items-center space-x-2">
          <div className="flex space-x-1">
            <div className="w-3 h-3 rounded-full bg-red-500" />
            <div className="w-3 h-3 rounded-full bg-yellow-500" />
            <div className="w-3 h-3 rounded-full bg-green-500" />
          </div>
          <div className="flex items-center ml-2 text-sm font-medium text-muted-foreground">
            <TerminalIcon size={14} className="mr-1.5" />
            {title}
          </div>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center space-x-1 text-xs text-muted-foreground hover:text-rmmbr-400 transition-colors cursor-pointer"
        >
          {copied
            ? <Check size={14} className="text-green-500" />
            : <Copy size={14} />}
          <span>{copied ? "Copied!" : "Copy"}</span>
        </button>
      </div>
      <div
        className={cn("overflow-auto p-4 bg-muted/50 terminal-code", maxHeight)}
      >
        <pre className="m-0 overflow-x-auto bg-transparent p-0">
          <code className="font-mono text-sm">
            {lines.map((tokens, lineIdx) => (
              <div key={lineIdx} className="whitespace-pre">
                {showLineNumbers && (
                  <span className="inline-block w-8 select-none pr-4 text-right text-muted-foreground/50">
                    {lineIdx + 1}
                  </span>
                )}
                {tokens.length === 0
                  ? "\n"
                  : tokens.map((token, tokenIdx) =>
                    token.kind === "plain"
                      ? <React.Fragment key={tokenIdx}>{token.text}</React.Fragment>
                      : (
                        <span key={tokenIdx} className={`token-${token.kind}`}>
                          {token.text}
                        </span>
                      )
                  )}
              </div>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
};

export default Terminal;
