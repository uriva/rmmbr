import React from "react";
import { cn } from "@/lib/utils";
import { INSTANTDB_APP_URL } from "@/lib/links";
import FadeIn from "../ui-custom/FadeIn";
import Button from "../ui-custom/Button";
import { Check } from "lucide-react";

interface PricingTierProps {
  title: string;
  price: string;
  description: string;
  features: string[];
  highlighted?: boolean;
  buttonText: string;
  buttonHref: string;
  metadata: {
    requests: string;
    entrySize: string;
    ttl: string;
    encryption: string;
  };
}

const PricingTier: React.FC<PricingTierProps> = ({
  title,
  price,
  description,
  features,
  highlighted = false,
  buttonText,
  buttonHref,
  metadata,
}) => {
  return (
    <div
      className={cn(
        "rounded-2xl p-8 h-full flex flex-col",
        highlighted
          ? "bg-rmmbr-600 text-white shadow-xl border-2 border-rmmbr-500"
          : "bg-card border border-border",
      )}
    >
      <div className="mb-6">
        <h3
          className={cn(
            "text-xl font-medium mb-2",
            highlighted ? "text-white" : "text-foreground",
          )}
        >
          {title}
        </h3>
        <div className="mb-3">
          <span
            className={cn(
              "text-3xl font-bold",
              highlighted ? "text-white" : "text-foreground",
            )}
          >
            {price}
          </span>
          <span
            className={highlighted
              ? "text-rmmbr-100"
              : "text-muted-foreground"}
          >
            /month
          </span>
        </div>
        <p className={highlighted ? "text-rmmbr-100" : "text-muted-foreground"}>
          {description}
        </p>
      </div>

      <div
        className={cn(
          "grid grid-cols-2 gap-4 mb-6 text-sm p-4 rounded-lg",
          highlighted ? "bg-rmmbr-700/50" : "bg-muted",
        )}
      >
        <div>
          <div
            className={highlighted
              ? "text-rmmbr-100"
              : "text-muted-foreground"}
          >
            Requests / month
          </div>
          <div className="font-medium">{metadata.requests}</div>
        </div>
        <div>
          <div
            className={highlighted
              ? "text-rmmbr-100"
              : "text-muted-foreground"}
          >
            Max Entry Size
          </div>
          <div className="font-medium">{metadata.entrySize}</div>
        </div>
        <div>
          <div
            className={highlighted
              ? "text-rmmbr-100"
              : "text-muted-foreground"}
          >
            Max TTL
          </div>
          <div className="font-medium">{metadata.ttl}</div>
        </div>
        <div>
          <div
            className={highlighted
              ? "text-rmmbr-100"
              : "text-muted-foreground"}
          >
            Encryption
          </div>
          <div className="font-medium">{metadata.encryption}</div>
        </div>
      </div>

      <div className="space-y-3 mb-8 flex-grow">
        {features.map((feature) => (
          <div key={feature} className="flex items-start">
            <div
              className={cn(
                "rounded-full p-1 mr-3 flex-shrink-0 mt-0.5",
                highlighted ? "bg-rmmbr-400" : "bg-rmmbr-900/30",
              )}
            >
              <Check
                size={12}
                className={highlighted ? "text-white" : "text-rmmbr-400"}
              />
            </div>
            <span
              className={highlighted
                ? "text-rmmbr-50"
                : "text-muted-foreground"}
            >
              {feature}
            </span>
          </div>
        ))}
      </div>

      <Button
        href={buttonHref}
        variant={highlighted ? "secondary" : "primary"}
        className={cn(
          "w-full justify-center",
          highlighted ? "bg-white text-rmmbr-600 hover:bg-gray-100" : "",
        )}
      >
        {buttonText}
      </Button>
    </div>
  );
};

const Pricing: React.FC = () => {
  const tiers: PricingTierProps[] = [
    {
      title: "Free",
      price: "$0",
      description: "Start caching in minutes — no credit card required.",
      features: [
        "Local file caching & cloud persistence",
        "JavaScript / TypeScript & Python clients",
        "Optional end-to-end encryption",
        "Instant self-serve API tokens",
      ],
      metadata: {
        requests: "10,000",
        entrySize: "64 KB",
        ttl: "90 days",
        encryption: "Optional E2EE",
      },
      buttonText: "Start for Free",
      buttonHref: INSTANTDB_APP_URL,
    },
    {
      title: "Pro",
      price: "$19",
      description: "For production workloads and higher cache throughput.",
      highlighted: true,
      features: [
        "Everything in Free",
        "100x higher monthly request quota",
        "16x larger cache entries (up to 1 MB)",
        "Self-serve Stripe billing — cancel anytime",
      ],
      metadata: {
        requests: "1,000,000",
        entrySize: "1 MB",
        ttl: "90 days",
        encryption: "Optional E2EE",
      },
      buttonText: "Upgrade to Pro",
      buttonHref: INSTANTDB_APP_URL,
    },
  ];

  return (
    <section id="pricing" className="py-20 bg-background border-t border-border">
      <div className="max-w-7xl mx-auto px-6 md:px-8 lg:px-12">
        <div className="text-center max-w-2xl mx-auto mb-16">
          <FadeIn>
            <h2 className="font-bold text-foreground mb-4">
              Simple, Transparent Pricing
            </h2>
          </FadeIn>
          <FadeIn delay={200}>
            <p className="text-lg text-muted-foreground">
              Self-serve from day one. Start free, and upgrade in one click when
              you need more volume.
            </p>
          </FadeIn>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 max-w-4xl mx-auto">
          {tiers.map((tier, index) => (
            <FadeIn key={tier.title} delay={index * 100}>
              <PricingTier {...tier} />
            </FadeIn>
          ))}
        </div>
      </div>
    </section>
  );
};

export default Pricing;
