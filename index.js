import puppeteer from "puppeteer";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseGroupUrls(raw) {
  if (!raw) return [];
  const s = String(raw).trim();

  // JSON array: ["url1","url2"]
  if (s.startsWith("[") && s.endsWith("]")) {
    try {
      const arr = JSON.parse(s);
      return Array.isArray(arr) ? arr.filter(Boolean) : [];
    } catch {
      // fall through
    }
  }

  // newline separated
  if (s.includes("\n")) {
    return s
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
  }

  // comma separated
  if (s.includes(",")) {
    return s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }

  return [s];
}

function normalizeFbUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname === "www.facebook.com" || u.hostname === "facebook.com") {
      u.hostname = "m.facebook.com";
    } else if (u.hostname.endsWith(".facebook.com") && u.hostname !== "m.facebook.com") {
      // keep subdomain (rare) but still force mobile if it's facebook
      u.hostname = "m.facebook.com";
    }
    return u.toString();
  } catch {
    // fallback replace
    return String(url).replace("www.facebook.com", "m.facebook.com").replace("facebook.com", "m.facebook.com");
  }
}

async function applyCookies(page) {
  const raw = process.env.COOKIES_JSON;
  if (!raw) {
    console.log("⚠️ COOKIES_JSON not set");
    return false;
  }

  try {
    const cookies = JSON.parse(raw);
    if (!Array.isArray(cookies) || cookies.length === 0) {
      console.log("⚠️ COOKIES_JSON is empty / not array");
      return false;
    }

    // Must be on facebook domain before setting cookies
    await page.goto("https://m.facebook.com/", { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.setCookie(...cookies);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 90000 });

    console.log(`🍪 Cookies applied (${cookies.length})`);
    return true;
  } catch (e) {
    console.log("❌ Cookie parse/apply error:", e?.message || e);
    return false;
  }
}

async function autoScroll(page, rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await page.evaluate(() => window.scrollBy(0, 1200));
    await sleep(1200);
  }
}

async function scrapeGroup(page, rawUrl) {
  const url = normalizeFbUrl(rawUrl);
  console.log("🔎 Scraping:", url);

  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
  await sleep(2000);

  const cur = page.url();
  if (cur.includes("/login") || cur.includes("checkpoint")) {
    console.log("⛔ Login/Checkpoint detected:", cur);
    try {
      await page.screenshot({ path: "debug_login.png", fullPage: true });
    } catch {}
    return [];
  }

  await autoScroll(page, 6);

  const posts = await page.evaluate(() => {
    const nodes = document.querySelectorAll("div[role='article'], article");
    const arr = Array.from(nodes)
      .map((n) => (n?.innerText || "").trim())
      .filter((t) => t.length > 40);

    // dedupe
    const seen = new Set();
    const out = [];
    for (const t of arr) {
      const k = t.slice(0, 120);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(t);
      if (out.length >= 10) break;
    }
    return out;
  });

  console.log("📦 Posts found:", posts.length);

  if (!posts.length) {
    try {
      await page.screenshot({ path: "debug_empty.png", fullPage: true });
      console.log("🖼️ Saved debug_empty.png (no posts found)");
    } catch {}
  }

  return posts;
}

async function run() {
  const GROUP_URLS = parseGroupUrls(process.env.GROUP_URLS);

  if (!GROUP_URLS.length) {
    console.log("❌ GROUP_URLS empty");
    process.exit(1);
  }

  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });

  const page = await browser.newPage();

  // Mobile UA + viewport
  await page.setUserAgent(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
  );
  await page.setViewport({ width: 390, height: 844 });

  await applyCookies(page);

  for (const url of GROUP_URLS) {
    try {
      const posts = await scrapeGroup(page, url);

      console.log("=================================");
      console.log("URL:", url);
      console.log("Posts:", posts.length);
      if (posts.length) {
        console.log("Sample (first post):");
        console.log(posts[0].slice(0, 500));
      }
      console.log("=================================");
    } catch (e) {
      console.log("💥 Error scraping:", url, "|", e?.message || e);
      try {
        await page.screenshot({ path: "debug_error.png", fullPage: true });
        console.log("🖼️ Saved debug_error.png");
      } catch {}
    }
  }

  await browser.close();
}

run().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
