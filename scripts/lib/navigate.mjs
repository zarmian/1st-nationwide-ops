/**
 * Open a page, trying once more when the site is too slow to answer.
 *
 * Nexus's portal sometimes doesn't load within a minute — in Dec 2026 about
 * one sync in three at some hours, with the next sync four hours later
 * working — so a slow moment cost four hours of Nexus updates (and the daily
 * site sync, a whole day's). Used by nexus-callouts, nexus-activities and
 * nexus-sync. Only a
 * timeout is tried again, after a short pause; a login or page problem fails
 * at once, as before. Nothing about the page or its address is logged.
 */
export async function gotoWithRetry(page, url, { timeout = 60_000, pauseMs = 20_000, tries = 2 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    } catch (err) {
      const timedOut = err?.name === "TimeoutError" || /Timeout \d+ms exceeded/.test(String(err?.message ?? ""));
      if (!timedOut || attempt >= tries) throw err;
      console.log(`The site was slow to load (try ${attempt} of ${tries}); trying again in ${Math.round(pauseMs / 1000)} s.`);
      // Stop the stuck load first, or the browser cancels the next one.
      await page.goto("about:blank", { timeout: 10_000 }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}
