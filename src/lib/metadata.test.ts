import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfig = vi.hoisted(() => ({
  config: { deployment: { productionUrl: null as string | null } },
}));
vi.mock("@/lib/config", () => mockConfig);

import { pageMetadata, SITE_NAME, siteUrl } from "./metadata";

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
      },
      twitter: {
        card: "summary_large_image",
        title: "Settings · WorkBot",
        description: "Deployment details.",
      },
    });
  });

  it("uses the bare site name and leaves the title to the layout for the home page", () => {
    const metadata = pageMetadata({ description: "Home.", path: "/" });

    expect(metadata).not.toHaveProperty("title");
    expect(metadata.openGraph?.title).toBe("WorkBot");
    expect(metadata.twitter?.title).toBe("WorkBot");
  });

  it("leaves share images to the generated opengraph-image", () => {
    const metadata = pageMetadata({ description: "Home.", path: "/" });

    expect(metadata.openGraph).not.toHaveProperty("images");
    expect(metadata.twitter).not.toHaveProperty("images");
  });
});
