// Run one request at a time and release the timer while the page is hidden.
export function pollWhileVisible(
  load: () => Promise<unknown>,
  intervalMs: number,
  refreshOnFocus = false,
) {
  let stopped = false;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function refresh() {
    clearTimeout(timer);
    if (stopped || document.hidden || busy) return;
    busy = true;
    try {
      await load();
    } finally {
      busy = false;
      if (!stopped && !document.hidden) {
        timer = setTimeout(refresh, intervalMs);
      }
    }
  }

  document.addEventListener("visibilitychange", refresh);
  if (refreshOnFocus) window.addEventListener("focus", refresh);
  void refresh();

  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
    if (refreshOnFocus) window.removeEventListener("focus", refresh);
  };
}
