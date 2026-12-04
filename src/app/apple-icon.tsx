import { ImageResponse } from "next/og";

// Home-screen icon for iOS, generated as a PNG at build time. Unlike icon.svg it
// fills the whole square: iOS rounds the corners itself, and would show transparent
// corners as black.
//
// The glyph is lucide's "workflow" icon, as in the site header and icon.svg. It is
// inlined because lucide-react's components are client components, which an image
// route cannot render.

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#171717",
      }}
    >
      <svg
        width={112}
        height={112}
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
    </div>,
    size,
  );
}
