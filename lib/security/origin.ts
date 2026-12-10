export function isTrustedOrigin(origin: string | null): boolean {
  const configuredAppUrl = process.env.PONGLAB_APP_URL?.trim();

  if (!origin || !configuredAppUrl) {
    return false;
  }

  try {
    const configuredUrl = new URL(configuredAppUrl);
    const requestOrigin = new URL(origin);

    if (
      configuredUrl.protocol !== "https:" ||
      requestOrigin.protocol !== "https:" ||
      configuredUrl.username ||
      configuredUrl.password ||
      configuredUrl.search ||
      configuredUrl.hash ||
      configuredUrl.pathname !== "/" ||
      requestOrigin.username ||
      requestOrigin.password ||
      requestOrigin.search ||
      requestOrigin.hash ||
      requestOrigin.pathname !== "/"
    ) {
      return false;
    }

    return requestOrigin.origin === configuredUrl.origin;
  } catch {
    return false;
  }
}
