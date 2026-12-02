import React from "react";
import { cn } from "@/lib/utils";
import FadeIn from "../ui-custom/FadeIn";
import {
  Clock,
  Cloud,
  Cpu,
  HardDrive,
  Save,
  Shield,
  Zap,
} from "lucide-react";

const GitHubIcon: React.FC<{ size?: number; className?: string }> = (
  { size = 24, className },
) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
    <path d="M9 18c-4.51 2-5-2-7-2" />
  </svg>
);

interface FeatureCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  className?: string;
}

const FeatureCard: React.FC<FeatureCardProps> = (
  { icon, title, description, className },
) => {
  return (
    <div
      className={cn(
        "bg-card rounded-xl p-6 shadow-sm border border-border h-full",
        className,
      )}
    >
      <div className="bg-muted rounded-lg w-12 h-12 flex items-center justify-center mb-4">
        {icon}
      </div>
      <h3 className="font-medium text-foreground text-lg mb-2">{title}</h3>
      <p className="text-muted-foreground">{description}</p>
    </div>
  );
};

const Features: React.FC = () => {
  const features = [
    {
      icon: <Cloud size={24} className="text-rmmbr-400" />,
      title: "Cloud Persistence",
      description:
        "Cache your data across servers and devices with automatic cloud synchronization.",
    },
    {
      icon: <Shield size={24} className="text-rmmbr-400" />,
      title: "End-to-End Encryption",
      description:
        "Keep sensitive data secure with optional e2e encryption for all cached data.",
    },
    {
      icon: <Cpu size={24} className="text-rmmbr-400" />,
      title: "Language Support",
      description:
        "Utilize rmmbr in both Python and JavaScript/TypeScript environments.",
    },
    {
      icon: <Clock size={24} className="text-rmmbr-400" />,
      title: "Configurable TTL",
      description:
        "Set custom time-to-live for cached data to control freshness and storage.",
    },
    {
      icon: <HardDrive size={24} className="text-rmmbr-400" />,
      title: "Local Fallback",
      description:
        "Automatically falls back to local file caching when offline or without tokens.",
    },
    {
      icon: <Zap size={24} className="text-rmmbr-400" />,
      title: "Zero DevOps",
      description:
        "No servers to deploy, databases to manage, or infrastructure to maintain.",
    },
    {
      icon: <Save size={24} className="text-rmmbr-400" />,
      title: "Cost Efficient",
      description:
        "Save money on API calls by caching expensive external service responses.",
    },
    {
      icon: <GitHubIcon size={24} className="text-rmmbr-400" />,
      title: "Open Source",
      description:
        "Completely open source and free to use, modify, and contribute to the project.",
    },
  ];

  return (
    <section
      id="features"
      className="py-20 bg-background border-t border-border"
    >
      <div className="max-w-7xl mx-auto px-6 md:px-8 lg:px-12">
        <div className="text-center max-w-2xl mx-auto mb-16">
          <FadeIn>
            <h2 className="font-bold text-foreground mb-4">
              Why Choose rmmbr?
            </h2>
          </FadeIn>
          <FadeIn delay={200}>
            <p className="text-lg text-muted-foreground">
              Built to solve real-world caching problems without the overhead of
              complex infrastructure.
            </p>
          </FadeIn>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {features.map((feature, index) => (
            <FadeIn key={feature.title} delay={index * 100}>
              <FeatureCard
                icon={feature.icon}
                title={feature.title}
                description={feature.description}
              />
            </FadeIn>
          ))}
        </div>
      </div>
    </section>
  );
};

export default Features;
