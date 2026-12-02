import React, { useState } from "react";
import { cn } from "@/lib/utils";
import { INSTANTDB_APP_URL } from "@/lib/links";
import FadeIn from "../ui-custom/FadeIn";
import Terminal from "../ui-custom/Terminal";

const CodeExample: React.FC = () => {
  const [activeTab, setActiveTab] = useState<"typescript" | "python">(
    "typescript",
  );

  const typescriptCode = `import { cache } from "rmmbr";

const cacher = cache({
  cacheId: "llm-completions",
  ttl: 60 * 60 * 24, // Expire after 1 day (max 90 days)
  token: process.env.RMMBR_TOKEN, // Get a token at hi.rmmbr.net/tokens
  url: "https://rmmbr.net",
  encryptionKey: process.env.RMMBR_KEY, // Optional - enables e2e encryption
});

// Your expensive API call
const generateCompletion = async (prompt: string) => {
  console.log("Calling upstream API...");
  const response = await fetch("https://api.example.com/complete", {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
  return response.json();
};

const cachedGenerate = cacher(generateCompletion);

// First call runs the function; subsequent calls return from cloud cache
const result = await cachedGenerate("Tell me a joke about caching");
console.log(result);`;

  const pythonCode = `import asyncio
import os
import rmmbr

@rmmbr.cache(
    "llm-completions",
    60 * 60 * 24,                   # TTL in seconds (max 90 days)
    os.environ.get("RMMBR_KEY"),    # Optional e2e encryption key
    "https://rmmbr.net",
    os.environ["RMMBR_TOKEN"],      # Get a token at hi.rmmbr.net/tokens
)
async def expensive_call(prompt: str):
    print("Calling upstream API...")
    return {"prompt": prompt, "answer": "cached result"}

async def main():
    # First call invokes the function; second call reads from cache
    print(await expensive_call("Tell me a joke about caching"))
    print(await expensive_call("Tell me a joke about caching"))
    await rmmbr.wait_all_writes()

asyncio.run(main())`;

  return (
    <section id="code-examples" className="py-20 bg-card">
      <div className="max-w-7xl mx-auto px-6 md:px-8 lg:px-12">
        <div className="text-center max-w-2xl mx-auto mb-12">
          <FadeIn>
            <h2 className="font-bold text-foreground mb-4">
              Simple Integration
            </h2>
          </FadeIn>
          <FadeIn delay={200}>
            <p className="text-lg text-muted-foreground">
              Install the package, grab a token from{" "}
              <a
                href={INSTANTDB_APP_URL}
                className="text-rmmbr-400 hover:underline"
              >
                /tokens
              </a>
              , and wrap your async functions in a few lines of code.
            </p>
          </FadeIn>
        </div>

        <div className="bg-muted rounded-xl shadow-lg overflow-hidden border border-border max-w-4xl mx-auto">
          <div className="flex border-b border-border">
            <button
              type="button"
              className={cn(
                "py-3 px-6 text-sm font-medium flex-1 transition-colors cursor-pointer",
                activeTab === "typescript"
                  ? "bg-card text-rmmbr-400 border-b-2 border-rmmbr-500"
                  : "bg-muted text-muted-foreground hover:bg-muted/80",
              )}
              onClick={() => setActiveTab("typescript")}
            >
              JavaScript / TypeScript
            </button>
            <button
              type="button"
              className={cn(
                "py-3 px-6 text-sm font-medium flex-1 transition-colors cursor-pointer",
                activeTab === "python"
                  ? "bg-card text-rmmbr-400 border-b-2 border-rmmbr-500"
                  : "bg-muted text-muted-foreground hover:bg-muted/80",
              )}
              onClick={() => setActiveTab("python")}
            >
              Python
            </button>
          </div>

          <div className="p-6">
            {activeTab === "typescript"
              ? (
                <Terminal
                  code={typescriptCode}
                  language="typescript"
                  title="TypeScript Example"
                  showLineNumbers={true}
                />
              )
              : (
                <Terminal
                  code={pythonCode}
                  language="python"
                  title="Python Example"
                  showLineNumbers={true}
                />
              )}
          </div>
        </div>

        <div className="mt-12 text-center">
          <FadeIn>
            <div className="inline-block rounded-lg px-4 py-2 bg-muted text-muted-foreground text-sm mb-2">
              Install SDK
            </div>
          </FadeIn>
          <FadeIn delay={200}>
            <Terminal
              code={activeTab === "typescript"
                ? "npm install rmmbr   # or: deno add jsr:@uri/rmmbr"
                : "pip install rmmbr"}
              language="bash"
              title={activeTab === "typescript"
                ? "JavaScript / TypeScript"
                : "Python"}
              className="max-w-2xl mx-auto"
            />
          </FadeIn>
        </div>
      </div>
    </section>
  );
};

export default CodeExample;
