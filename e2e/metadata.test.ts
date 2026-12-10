import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

// Outside Vercel there is no production domain, so absolute URLs use localhost.
const ORIGIN = "http://localhost:3000";

async function head(path: string) {
  const html = await (await fetch(`${BASE_URL}${path}`)).text();
  return html.slice(0, html.indexOf("</head>"));
}

/** Content of <meta property|name="key">, with HTML entities decoded. */
function meta(head: string, key: string) {
  const tag = head.match(
    new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`),
  );
  return tag?.[1].replaceAll("&amp;", "&");
}

function canonical(head: string) {
  return head.match(/<link rel="canonical" href="([^"]*)"/)?.[1];
}

describe("page metadata (production build)", () => {
  it.each([
    ["/", "WorkBot", "WorkBot", `${ORIGIN}`],
    ["/chat", "Chat · WorkBot", "Chat · WorkBot", `${ORIGIN}/chat`],
    [
      "/dashboards",
      "Dashboards · WorkBot",
      "Dashboards · WorkBot",
      `${ORIGIN}/dashboards`,
    ],
    [
      "/admin/settings",
      "Settings · WorkBot",
      "Settings · WorkBot",
      `${ORIGIN}/admin/settings`,
    ],
  ])(
    "%s has its title, description, canonical and share tags",
    async (path, title, shareTitle, url) => {
      const tags = await head(path);

      expect(tags).toContain(`<title>${title}</title>`);
      expect(meta(tags, "description")).toBeTruthy();
      expect(canonical(tags)).toBe(url);
      expect(meta(tags, "og:url")).toBe(url);
      expect(meta(tags, "og:title")).toBe(shareTitle);
      expect(meta(tags, "og:site_name")).toBe("WorkBot");
      expect(meta(tags, "og:image")).toBe(`${ORIGIN}/opengraph-image`);
      expect(meta(tags, "twitter:card")).toBe("summary_large_image");
      expect(meta(tags, "twitter:image")).toBe(`${ORIGIN}/opengraph-image`);
      expect(meta(tags, "theme-color")).toBe("#ffffff");
    },
  );

  it("gives the 404 page a description but no canonical link", async () => {
    const tags = await head("/missing-page");

    expect(tags).toContain("<title>Page not found · WorkBot</title>");
    expect(meta(tags, "description")).toBe(
      "This page does not exist on WorkBot.",
    );
    expect(canonical(tags)).toBeUndefined();
  });

  it("serves the share image as a 1200x630 PNG", async () => {
    const response = await fetch(`${BASE_URL}/opengraph-image`);
    const png = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/png");
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});
