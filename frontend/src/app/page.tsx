import { EnrollmentSelection } from "@/lib/enrollment-selection";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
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
import { PricingSection } from "@/components/sections/PricingSection";
import { EnrolSection } from "@/components/sections/EnrolSection";
import { SafetySection } from "@/components/sections/SafetySection";
import { JoiningProcessSection } from "@/components/sections/JoiningProcessSection";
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
          <PricingSection />
          <EnrolSection />
          <SafetySection />
          <JoiningProcessSection />
          <FAQSection />
          <SchoolsSection />
          <FinalCTASection />
        </main>
        <Footer />
      </ResponsiveHome>
    </EnrollmentSelection>
  );
}
