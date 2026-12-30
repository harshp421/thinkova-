import type { Metadata, Viewport } from "next";
import { NewLandingPage } from "@/components/landing/NewLandingPage";

const title = "Thinkova: the play-and-learn platform for Grades 5 to 11";
const description =
  "Thinkova is a play-and-learn platform for Grades 5 to 11. Every lesson has its own game. Start with AI, IoT or Robotics, with more courses on the way. ₹349 a month or ₹2,999 a year.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon.png", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title,
    description,
    type: "website",
    locale: "en_IN",
    images: [{ url: "/share.jpg", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/share.jpg"],
  },
};

export const viewport: Viewport = {
  themeColor: "#0B0C0F",
  width: "device-width",
  initialScale: 1,
};

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "EducationalOrganization",
    name: "Thinkova",
    url: "https://thinkova.ai",
    email: "info@thinkova.ai",
    telephone: "+919606626152",
    address: {
      "@type": "PostalAddress",
      addressLocality: "Pune",
      addressCountry: "IN",
    },
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      {
        "@type": "Question",
        name: "Do I need to know coding or electronics?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "No. Every course starts from the beginning. You write your first line of code in the third IoT lesson, and the AI course has no code to write.",
        },
      },
      {
        "@type": "Question",
        name: "Which course should I start with?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Any of them. The courses don’t depend on each other, and your plan opens all three.",
        },
      },
      {
        "@type": "Question",
        name: "Do I need to buy a kit?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "No. Code runs on a simulated board on your screen. If you have a kit, every build also comes with a wiring diagram and a parts list so you can make the real one.",
        },
      },
      {
        "@type": "Question",
        name: "Can I use a phone?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Yes. Lessons and games work on a phone, a tablet or a computer. A keyboard makes the code builds easier.",
        },
      },
      {
        "@type": "Question",
        name: "What happens at the tutor session?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "You bring questions about that week’s lessons, and the tutor helps you with them or shows you how to go further. It’s once a week.",
        },
      },
      {
        "@type": "Question",
        name: "Which courses are coming next?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "We’re working on more, and we’ll name each one when it’s ready. If there’s something you’d love to learn, tell us in the courses section above.",
        },
      },
      {
        "@type": "Question",
        name: "Does the plan renew by itself?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "No. When your month or year ends, you decide whether to pay again. Prices include 18% GST.",
        },
      },
    ],
  },
];

export default function HomePage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <NewLandingPage />
    </>
  );
}
