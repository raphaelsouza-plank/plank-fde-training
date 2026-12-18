import Link from "next/link";
import type { ComponentProps, ElementType, JSX } from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
} from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

import { CodeBlock } from "@/components/code-block";

/**
 * An element with fixed classes. react-markdown also passes the syntax tree `node`,
 * which must not reach the DOM, so it is dropped here.
 */
function styled<Tag extends keyof JSX.IntrinsicElements>(
  Tag: Tag,
  className: string,
) {
  return function Styled(props: ComponentProps<Tag> & ExtraProps) {
    const rest: Record<string, unknown> = { ...props };
    delete rest.node;
    const Element = Tag as ElementType;
    return <Element {...rest} className={className} />;
  };
}

const LINK_CLASS = "font-medium underline underline-offset-4";
const H2_CLASS = "mt-10 mb-3 text-xl font-semibold tracking-tight first:mt-0";

/**
 * A path on this site: one slash, not two. A browser reads `//host` and `/\host` as
 * another site, so those open in a new tab like any outside link (Markdown writes the
 * backslash as `%5C`).
 */
function isSameOrigin(href: string) {
  return /^\/(?![/\\]|%5c)/i.test(href);
}

/**
 * Tailwind classes for each Markdown element. Headings start at h2, since the page
 * that renders the Markdown owns its h1: a `#` heading renders as an h2.
 */
const components: Components = {
  h1: styled("h2", H2_CLASS),
  h2: styled("h2", H2_CLASS),
  h3: styled("h3", "mt-8 mb-2 text-lg font-semibold"),
  p: styled("p", "my-4 leading-7 text-pretty"),
  ul: styled("ul", "my-4 list-disc space-y-1.5 pl-6"),
  ol: styled("ol", "my-4 list-decimal space-y-1.5 pl-6"),
  li: styled("li", "leading-7"),
  strong: styled("strong", "font-semibold"),
  // Fenced code keeps the highlighter's classes (hljs, language-…) inside a CodeBlock;
  // inline code gets a tinted background.
  code: ({ className, children }) =>
    className?.includes("hljs") || className?.includes("language-") ? (
      <code className={className}>{children}</code>
    ) : (
      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-sm">
        {children}
      </code>
    ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  // Never load an image a reply names: fetching it would send its URL, which text injected
  // into the model could fill with the conversation. It shows as a link to open instead.
  img: ({ src, alt }) =>
    typeof src === "string" && src ? (
      <a
        href={src}
        className={LINK_CLASS}
        target="_blank"
        rel="noopener noreferrer nofollow"
      >
        {alt ? `Image: ${alt}` : "Image"}
      </a>
    ) : null,
  // Links inside the app navigate client-side; any other link opens in a new tab.
  a: ({ href = "", children }) =>
    isSameOrigin(href) ? (
      <Link href={href} className={LINK_CLASS}>
        {children}
      </Link>
    ) : (
      <a
        href={href}
        className={LINK_CLASS}
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    ),
  table: ({ children }) => (
    <div className="my-6 overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">{children}</table>
    </div>
  ),
  thead: styled("thead", "bg-muted/50"),
  tr: styled("tr", "border-b border-border last:border-0"),
  th: styled("th", "px-4 py-2 text-left font-medium"),
  td: styled("td", "px-4 py-2"),
};

/**
 * Renders Markdown (with GitHub tables and lists) as styled HTML: the policies on the
 * server, and the chat's replies in the browser. Raw HTML in the source is escaped, not
 * rendered. Fenced code is highlighted (rehype-highlight, for code blocks that name their
 * language) and shown in a CodeBlock with a Copy button.
 */
export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={components}
    >
      {children}
    </ReactMarkdown>
  );
}
