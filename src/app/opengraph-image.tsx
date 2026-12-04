import { ImageResponse } from "next/og";

import { SHARE_IMAGE, SITE_DESCRIPTION, SITE_NAME } from "@/lib/metadata";

// The preview image shown when a WorkBot link is shared (Slack, LinkedIn, X...),
// generated as a PNG at build time. Pages link it through pageMetadata(), which
// shares its size and alt text through SHARE_IMAGE.

export const alt = SHARE_IMAGE.alt;
export const size = { width: SHARE_IMAGE.width, height: SHARE_IMAGE.height };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        background: "#171717",
        color: "#fff",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
        {/* lucide's "workflow" glyph, as in the header and icons. Inlined because
            lucide-react's components are client components. */}
        <svg
          width={72}
          height={72}
          viewBox="0 0 24 24"
          fill="none"
          stroke="#fff"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect width="8" height="8" x="3" y="3" rx="2" />
          <path d="M7 11v4a2 2 0 0 0 2 2h4" />
          <rect width="8" height="8" x="13" y="13" rx="2" />
        </svg>
        <span style={{ fontSize: 56, fontWeight: 600 }}>{SITE_NAME}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <span style={{ fontSize: 72, fontWeight: 600, lineHeight: 1.1 }}>
          The work between your teams, on autopilot.
        </span>
        <span style={{ fontSize: 32, color: "#a3a3a3" }}>
          {SITE_DESCRIPTION}
        </span>
      </div>
    </div>,
    size,
  );
}
