import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

// Native Rune renders into a canvas. Use keyboard entry and verify the new
// durable session message, independently of the screenshot.
export async function browserProbe(site, q) {
  const { chromium } = await import(pathToFileURL(process.env.GUARD_BROWSER));
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const { baseUrl, headers } = site.connection;
  const password = Buffer.from(headers.authorization.slice(6), "base64")
    .toString()
    .split(":")[1];
  const page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    httpCredentials: { origin: baseUrl, username: "opencode", password },
  });
  await page.route("**/*", (route) =>
    route
      .request()
      .url()
      .startsWith(baseUrl + "/")
      ? route.continue()
      : route.abort(),
  );
  let index = 0;
  const shot = () =>
    page.screenshot({
      path:
        "../.private/guard-ui-" +
        new URL(baseUrl).port +
        "-" +
        index++ +
        ".png",
    });
  try {
    await page.goto(
      baseUrl +
        "/?session=" +
        q.sessionID +
        "&password=" +
        encodeURIComponent(password),
    );
    await wait(3500);
    await shot();
  } catch (e) {
    await browser.close();
    throw e;
  }
  return {
    close: () => browser.close(),
    async prompt(blocked) {
      const last = async () =>
        (await site.api.session.context(q)).findLast((x) => x.type === "user");
      const previous = (await last())?.id;
      await page.mouse.click(640, 765);
      await page.keyboard.type("Hello", { delay: 40 });
      await page.keyboard.press("Enter");
      for (let i = 0; i < 40 && (await last())?.id === previous; i++)
        await wait(250);
      await site.api.experimental.session.wait(q, {
        signal: AbortSignal.timeout(15000),
      });
      await wait(1500);
      await shot();
      assert.notEqual(
        (await last())?.id,
        previous,
        "browser did not submit a new turn",
      );
      const m = (await site.api.session.context(q)).findLast(
        (x) => x.type === "assistant",
      );
      assert.equal(m.finish, blocked ? "error" : "stop");
      if (blocked) assert.match(m.error.message, /workspace\.native.*reload/i);
    },
  };
}
