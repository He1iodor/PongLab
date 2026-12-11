import type { Metadata } from "next";
import Navbar from "@/components/Navbar";
import Hero from "@/sections/Hero";
import HowItWorks from "@/sections/HowItWorks";
import AnalyticsPreview from "@/sections/AnalyticsPreview";
import Benefits from "@/sections/Benefits";
import CTA from "@/sections/CTA";

export const metadata: Metadata = {
  title: "Настольный теннис с роботом-тренажёром",
  description:
    "Тренируйтесь в PongLab: роботизированная подача мячей, самостоятельная практика и онлайн-выбор студии и времени тренировки.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: "/",
    title: "Настольный теннис с роботом-тренажёром | PongLab",
    description:
      "Роботизированные тренировки по настольному теннису. Выберите студию и время в онлайн-календаре PongLab.",
  },
};

export default function HomePage() {
  return (
    <div className="studio-site">
      <Navbar />
      <main>
        <Hero />
        <HowItWorks />
        <AnalyticsPreview />
        <Benefits />
        <CTA />
      </main>
    </div>
  );
}
