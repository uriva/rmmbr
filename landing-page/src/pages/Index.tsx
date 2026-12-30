import React from "react";
import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import Hero from "@/components/sections/Hero";
import Features from "@/components/sections/Features";
import CodeExample from "@/components/sections/CodeExample";
import Pricing from "@/components/sections/Pricing";

interface IndexProps {
  onNavigate?: (path: string) => void;
}

const Index: React.FC<IndexProps> = ({ onNavigate }) => {
  return (
    <div className="min-h-screen bg-background">
      <Navbar onNavigate={onNavigate} />
      <main>
        <Hero />
        <Features />
        <CodeExample />
        <Pricing />
      </main>
      <Footer onNavigate={onNavigate} />
    </div>
  );
};

export default Index;
