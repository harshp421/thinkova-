export function safeAuthRedirect(value: string | null) {
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  const localOrigin = "https://thinkova.test";
  const destination = new URL(value, localOrigin);
  return destination.origin === localOrigin ? value : null;
}

export function portalDestination(destination: string, requested: string | null) {
  const safe = safeAuthRedirect(requested);
  if (!safe || destination === "/tutor-pending") return destination;
  const section = new URL(safe, "https://thinkova.test").pathname.split("/")[1];
  if (destination === "/admin") return section === "admin" ? safe : destination;
  if (destination === "/tutor") return section === "tutor" ? safe : destination;
  return section === "admin" || section === "tutor" || section === "tutor-pending" ? destination : safe;
}

export function checkoutParentSignIn(checkoutPath: string) {
  return "/login-student?" + new URLSearchParams({ redirect: checkoutPath });
}
