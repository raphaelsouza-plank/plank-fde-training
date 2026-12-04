import type { MetadataRoute } from "next";

// Served as /robots.txt. Asks every crawler and scraper to stay off the whole site.
// robots.txt is a request, not access control: well-behaved bots (search engines,
// most AI crawlers) honour it, but it cannot stop one that ignores it.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}
