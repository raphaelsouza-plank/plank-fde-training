/** What WorkBot does, in one sentence. The app at the repo root uses the same line. */
const PRODUCT =
  "WorkBot automates the workflows that run between your teams, from intake to approval.";

/** What the app can do today. Keep these true to the app: no planned features. */
const CAPABILITIES = [
  {
    title: "One front door for requests",
    description:
      "Ask any team for work with a single form: a title, the details, the team that should do it and how urgent it is. Other tools can send requests through the API.",
  },
  {
    title: "Every request tracked to done",
    description:
      "See each request's team, priority and status, filter the list by team and status, and move work from open to in progress to done. The overview counts every status.",
  },
  {
    title: "Company policies in one place",
    description:
      "Expenses, travel, time off, security and more, each with the team that owns it and the date it last changed, so everyone reads the current version.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6">
      <section className="flex flex-col items-center gap-6 py-24 text-center sm:py-32">
        <p className="rounded-full border border-black/10 px-3 py-1 text-xs font-medium text-zinc-600 dark:border-white/15 dark:text-zinc-400">
          WorkBot
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
          {PRODUCT}
        </h1>
      </section>

      <section aria-labelledby="capabilities-heading" className="pb-24">
        <h2 id="capabilities-heading" className="sr-only">
          What WorkBot does
        </h2>
        <ul className="grid gap-6 sm:grid-cols-3">
          {CAPABILITIES.map(({ title, description }) => (
            <li
              key={title}
              className="rounded-xl border border-black/10 p-6 dark:border-white/15"
            >
              <h3 className="font-semibold">{title}</h3>
              <p className="mt-2 text-sm leading-6 text-pretty text-zinc-600 dark:text-zinc-400">
                {description}
              </p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
