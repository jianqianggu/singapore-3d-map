// A timed-out service should allow a fallback. An intentional cancellation
// belongs to an obsolete user action and must propagate to the caller.
export async function fetchJSON(url, signal, timeout = 5000) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    // Public map services need neither cookies nor the booking page's path or query.
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
      credentials: "omit",
      referrerPolicy: "strict-origin",
    });
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    return await res.json();
  } catch (error) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    if (controller.signal.aborted) throw new Error("Request timed out");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
