import { useEffect, useState } from "react";

export const homeLinks = [
  { label: "Parents", href: "#parents" },
  { label: "Price", href: "#fees" },
  { label: "Schools", href: "#schools" },
];

export function useActiveHomeLink() {
  const [active, setActive] = useState("");
  useEffect(() => {
    const update = () => {
      const current = homeLinks.find(({ href }) => {
        const rect = document.getElementById(href.slice(1))?.getBoundingClientRect();
        return rect && rect.top <= 100 && rect.bottom > 100;
      });
      setActive(current?.href ?? "");
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return active;
}
