const REPO = "Jakub-Nowicki/wishlist";
const LISTS = {
  jakub: { file: "items.json", secret: "PASSWORD_JAKUB" },
  kalina: { file: "kalina.json", secret: "PASSWORD_KALINA" }
};
const ORIGIN = "https://jakub-nowicki.github.io";

const BRANDS = {
  "nike.com": "Nike", "adidas.com": "adidas", "on.com": "On", "casio.com": "Casio",
  "slayybrand.com": "SLAYY", "hufworldwide.com": "HUF", "oakley.com": "Oakley",
  "arcteryx.com": "Arc'teryx", "amazon.com": "Amazon", "backmarket.com": "Back Market",
  "coros.com": "COROS", "newbalance.com": "New Balance", "hoka.com": "HOKA", "asics.com": "ASICS"
};

const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors } });

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const path = new URL(req.url).pathname;
    if (req.method !== "POST" || path !== "/add") return json({ error: "Not found" }, 404);

    let body;
    try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }

    const list = LISTS[body.list];
    if (!list) return json({ error: "Pick Jakub or Kalina." }, 400);
    if (!(await same(body.password || "", env[list.secret] || ""))) return json({ error: "Wrong password." }, 401);

    let url;
    try { url = new URL(body.url); } catch { return json({ error: "That doesn't look like a link." }, 400); }
    if (!/^https?:$/.test(url.protocol)) return json({ error: "That doesn't look like a link." }, 400);

    const found = await scrape(url);
    const item = {
      brand: clean(body.brand) || found.brand,
      name: clean(body.name) || found.name,
      url: url.href,
      img: fixImg(clean(body.img) || found.img, url)
    };

    if (!item.name) return json({ error: "Missing name", found: { ...found, img: fixImg(found.img, url) } }, 422);

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await save(env, item, list.file);
      if (res === "ok") return json({ item });
      if (res === "dupe") return json({ error: "That item is already on the list." }, 409);
      if (res !== "conflict") return json({ error: "Couldn't save to GitHub." }, 502);
    }
    return json({ error: "Couldn't save to GitHub. Try again." }, 502);
  }
};

async function same(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  return b.length > 0 && crypto.subtle.timingSafeEqual(x, y);
}

function clean(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, 200);
}

function decode(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&reg;|&trade;|®|™/g, "").replace(/&amp;/g, "&");
}

function brandFor(url, siteName) {
  const host = url.hostname.replace(/^www\./, "");
  for (const [d, b] of Object.entries(BRANDS)) if (host === d || host.endsWith("." + d)) return b;
  if (siteName) return siteName;
  const part = host.split(".").slice(-2, -1)[0] || host;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

function meta(html, key) {
  const a = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`, "i").exec(html);
  const b = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`, "i").exec(html);
  return decode((a || b)?.[1] || "").trim();
}

function fromJsonLd(html) {
  const out = {};
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = node => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) return node.forEach(walk);
        const type = [].concat(node["@type"] || []);
        if (type.includes("Product") || type.includes("ProductGroup")) {
          out.name ||= node.name;
          const img = [].concat(node.image || [])[0];
          out.img ||= typeof img === "string" ? img : img?.url;
          out.brand ||= typeof node.brand === "string" ? node.brand : node.brand?.name;
        }
        Object.values(node).forEach(walk);
      };
      walk(JSON.parse(m[1]));
    } catch {}
  }
  return out;
}

function tidyName(name, brand) {
  let n = decode(name).split(/\s+\|\s+/)[0];
  n = n.replace(/\s*[.|-]\s*(Nike\.com|Amazon\.com.*|Back Market)$/i, "");
  n = n.replace(/^Buy\s+/i, "");
  if (brand && n.toLowerCase().startsWith(brand.toLowerCase() + " ")) n = n.slice(brand.length + 1);
  return clean(n);
}

async function scrape(url) {
  let html = "";
  try {
    const r = await fetch(url.href, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9"
      },
      redirect: "follow",
      cf: { cacheTtl: 0 }
    });
    if (r.ok) html = (await r.text()).slice(0, 1_500_000);
  } catch {}

  const ld = fromJsonLd(html);
  const titleTag = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "").trim();
  const brand = brandFor(url, meta(html, "og:site_name") || clean(ld.brand));
  const rawName = ld.name || meta(html, "og:title") || meta(html, "twitter:title") || titleTag;
  const name = rawName && !/access denied|just a moment|robot|captcha/i.test(rawName) ? tidyName(rawName, brand) : "";
  const img = meta(html, "og:image") || meta(html, "og:image:secure_url") || meta(html, "twitter:image") || ld.img || "";
  return { brand, name, img };
}

function fixImg(img, base) {
  if (!img) return "";
  try {
    const u = new URL(img, base);
    if (u.protocol === "http:") u.protocol = "https:";
    return u.href;
  } catch { return ""; }
}

function b64decode(s) {
  const bin = atob(s.replace(/\n/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

function b64encode(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function save(env, item, file) {
  const api = `https://api.github.com/repos/${REPO}/contents/${file}`;
  const headers = {
    "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
    "Accept": "application/vnd.github+json",
    "User-Agent": "wishlist-worker"
  };
  const r = await fetch(api, { headers });
  if (!r.ok) return "error";
  const current = await r.json();
  const items = JSON.parse(b64decode(current.content));
  if (items.some(i => i.url === item.url)) return "dupe";
  items.push(item);
  const put = await fetch(api, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `Add ${item.name}`,
      content: b64encode(JSON.stringify(items, null, 2) + "\n"),
      sha: current.sha
    })
  });
  if (put.status === 409 || put.status === 422) return "conflict";
  return put.ok ? "ok" : "error";
}
