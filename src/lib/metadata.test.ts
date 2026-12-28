import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfig = vi.hoisted(() => ({
  config: {
    customer: "fieldstone-supply",
    deployment: { productionUrl: null as string | null },
  },
}));
vi.mock("@/lib/config", () => mockConfig);

import { pageMetadata, SHARE_IMAGE, SITE_NAME, siteUrl } from "./metadata";

describe("siteUrl", () => {
  beforeEach(() => {
    mockConfig.config.deployment.productionUrl = null;
  });

  it("is the production domain over https on Vercel", () => {
    mockConfig.config.deployment.productionUrl = "workbot.vercel.app";

    expect(siteUrl().href).toBe("https://workbot.vercel.app/");
  });

  it("falls back to localhost on your machine", () => {
    expect(siteUrl().href).toBe("http://localhost:3000/");
  });
});

describe("pageMetadata", () => {
  it("builds the full set for a page, with the site name in shared titles", () => {
    expect(
      pageMetadata({
        title: "Settings",
        description: "Deployment details.",
        path: "/settings",
      }),
    ).toStrictEqual({
      title: "Settings",
      description: "Deployment details.",
      alternates: { canonical: "/settings" },
      openGraph: {
        type: "website",
        siteName: SITE_NAME,
        locale: "en_US",
        url: "/settings",
        title: "Settings · WorkBot",
        description: "Deployment details.",
        images: [SHARE_IMAGE],
      },
      twitter: {
        card: "summary_large_image",
        title: "Settings · WorkBot",
        description: "Deployment details.",
        images: [SHARE_IMAGE],
      },
    });
  });

  it("uses the bare site name and leaves the title to the layout for the home page", () => {
    const metadata = pageMetadata({ description: "Home.", path: "/" });

    expect(metadata).not.toHaveProperty("title");
    expect(metadata.openGraph?.title).toBe("WorkBot");
    expect(metadata.twitter?.title).toBe("WorkBot");
  });

  it("points both share images at the generated 1200x630 opengraph-image", () => {
    expect(SHARE_IMAGE).toMatchObject({
      url: "/opengraph-image",
      width: 1200,
      height: 630,
    });
  });
});
