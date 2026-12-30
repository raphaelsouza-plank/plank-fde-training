import { Suspense } from "react";

import { pageMetadata } from "@/lib/metadata";
import { customer } from "@/lib/customer";
import { safeNext } from "@/lib/sign-in";

import { SignInForm } from "./sign-in-form";

export const metadata = pageMetadata({
  title: "Sign in",
  description: `Sign in to ${customer.assistant} with your key.`,
  path: "/sign-in",
});

/** Sign in with a key, then go back to the page that sent you here. */
export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="mx-auto w-full max-w-md px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Paste the key an admin gave you. You stay signed in on this browser for
        7 days. The first admin is made in the terminal with{" "}
        <code>pnpm users add</code>.
      </p>
      <Suspense fallback={<SignInForm next="/" />}>
        <Form searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Form({
  searchParams,
}: Pick<PageProps<"/sign-in">, "searchParams">) {
  const { next } = await searchParams;
  return <SignInForm next={safeNext(next)} />;
}
