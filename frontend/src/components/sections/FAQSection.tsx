import { faqItems } from "@/data/faq";

export function FAQSection({ id = "faq" }: { id?: string }) {
  return (
    <section id={id} aria-labelledby="faq-title" className="bg-[#F4F3EE] py-12 font-sans text-[#16181E] md:py-20 lg:py-24">
      <div className="mx-auto grid w-[calc(100%-40px)] max-w-[1200px] gap-y-7 md:w-[calc(100%-80px)] md:grid-cols-[41.4%_58.6%]">
        <h2 id="faq-title" className="text-[34px] font-medium leading-[1.12] tracking-[-0.045em] md:text-[40px] lg:text-[52px]">
          Questions <br className="hidden md:block" />people ask
        </h2>
        <div className="space-y-2.5">
          {faqItems.map(({ question, answer }) => (
            <details key={question} className="group rounded-xl bg-white shadow-[0_10px_32px_#17182010,0_1px_3px_#17182008]">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-4 py-[18px] text-base font-semibold leading-[26px] sm:px-[22px] sm:text-[17px] [&::-webkit-details-marker]:hidden">
                {question}
                <svg
                  aria-hidden="true" width="22" height="22" viewBox="0 0 24 24"
                  stroke="currentColor" strokeWidth={1.6} strokeLinecap="round"
                  className="shrink-0 transition-transform duration-300 ease-in-out group-open:rotate-180"
                >
                  <path d="M5 12h14" />
                  <path d="M12 5v14" className="transition-opacity duration-300 ease-in-out group-open:opacity-0" />
                </svg>
              </summary>
              <p className="px-4 pb-[22px] text-base leading-[26px] text-[#5A606F] sm:pl-[22px] sm:pr-16">
                {answer}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
