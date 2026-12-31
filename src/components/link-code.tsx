"use client";

import { useState, useTransition } from "react";

import { Button, buttonVariants } from "@/components/ui/button";

/** What a Server Function that makes a link code answers. */
export type LinkResult =
  { code: string; expiresAt: string } | { error: string };

/** The message that links an address, as the sender types it. */
export const linkMessage = (code: string) => `link ${code}`;

/**
 * A button that makes a link code (`link`, a Server Function) and shows it: the message
 * to send, `link <code>`, where to send it (`where`), and that it works once, for 10
 * minutes. With `phone`, the number SMS and WhatsApp reach the assistant at, it also
 * shows links that open WhatsApp or the SMS app with the message typed in. Each press
 * makes a new code, which replaces the last one.
 */
export function LinkCode({
  label,
  where,
  link,
  phone,
}: {
  label: string;
  where: string;
  link: () => Promise<LinkResult>;
  phone?: string | null;
}) {
  const [result, setResult] = useState<LinkResult | null>(null);
  const [pending, startTransition] = useTransition();

  const make = () =>
    startTransition(async () => {
      try {
        setResult(await link());
      } catch {
        setResult({ error: "No code could be made. Try again." });
      }
    });

  const message = result && "code" in result ? linkMessage(result.code) : null;

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={make}
          disabled={pending}
          aria-busy={pending}
        >
          {label}
        </Button>
      </div>
      {result && "error" in result && (
        <p role="alert" className="text-destructive">
          {result.error}
        </p>
      )}
      {message && (
        <div className="flex flex-col gap-2">
          <p>
            Send <code className="font-mono font-semibold">{message}</code>{" "}
            {where}. It works once, for 10 minutes.
          </p>
          {phone && (
            <div className="flex flex-wrap gap-2">
              <a
                className={buttonVariants({ variant: "outline", size: "sm" })}
                href={`https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(message)}`}
                target="_blank"
                rel="noreferrer"
              >
                Open WhatsApp
              </a>
              <a
                className={buttonVariants({ variant: "outline", size: "sm" })}
                href={`sms:${phone}?body=${encodeURIComponent(message)}`}
              >
                Open Messages
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
