import { EnrollmentSelection } from "@/lib/enrollment-selection";
import { Header } from "@/components/layout/Header";
import { HomeFooter } from "@/components/sections/HomeFooter";
import { ResponsiveHome } from "@/components/layout/ResponsiveHome";

// Modular Section Components (Figma 1440px Web · Desktop 727:81)
import { HeroSection } from "@/components/sections/HeroSection";
import { FactsSection } from "@/components/sections/FactsSection";
import { ProblemSection } from "@/components/sections/ProblemSection";
import { CurriculumSection } from "@/components/sections/CurriculumSection";
import { SolutionSection } from "@/components/sections/SolutionSection";
import { OutcomesSection } from "@/components/sections/OutcomesSection";
import { TeachingSection } from "@/components/sections/TeachingSection";
import { AudienceSection } from "@/components/sections/AudienceSection";
import { ParentsSection } from "@/components/sections/ParentsSection";
import { PricingSection } from "@/components/sections/PricingSection";
import { FAQSection } from "@/components/sections/FAQSection";
import { SchoolsSection } from "@/components/sections/SchoolsSection";
import { FinalCTASection } from "@/components/sections/FinalCTASection";

export default function HomePage() {
  return (
    <EnrollmentSelection>
      <ResponsiveHome header={<Header />}>
        <main id="main">
          <HeroSection />
          <FactsSection />
          <ProblemSection />
          <CurriculumSection />
          <SolutionSection />
          <OutcomesSection />
          <TeachingSection />
          <AudienceSection />
          <ParentsSection />
          <PricingSection />
          <SchoolsSection />
          <FAQSection />
          <FinalCTASection />
        </main>
        <HomeFooter />
      </ResponsiveHome>
    </EnrollmentSelection>
  );
}
