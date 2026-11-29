const DEFAULT_RETURN_TO = "/account?tab=bookings";

const ALLOWED_PATHS = new Set([
  "/booking",
  "/account",
  "/maxapp",
  "/miniapp",
]);

const ALLOWED_TABS = new Set([
  "bookings",
  "new",
  "passes",
  "profile",
  "stats",
  "notifications",
  "telegram",
  "max",
  "settings",
]);

function parseSafeReturnPath(value: string): string | null {
  if (
    value.length > 300 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    value.includes("#")
  ) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(value, "https://ponglab.invalid");
  } catch {
    return null;
  }

  if (
    url.origin !== "https://ponglab.invalid" ||
    !ALLOWED_PATHS.has(url.pathname)
  ) {
    return null;
  }

  const keys = Array.from(url.searchParams.keys());

  if (
    keys.some((key) => key !== "tab") ||
    url.searchParams.getAll("tab").length > 1
  ) {
    return null;
  }

  const tab = url.searchParams.get("tab");

  if (tab !== null && !ALLOWED_TABS.has(tab)) {
    return null;
  }

  return `${url.pathname}${url.search}`;
}

export function sanitizePaymentReturnTo(
  value: unknown,
  fallback = DEFAULT_RETURN_TO,
): string {
  if (typeof value === "string") {
    const safeValue = parseSafeReturnPath(value);

    if (safeValue) {
      return safeValue;
    }
  }

  return parseSafeReturnPath(fallback) ?? DEFAULT_RETURN_TO;
}
