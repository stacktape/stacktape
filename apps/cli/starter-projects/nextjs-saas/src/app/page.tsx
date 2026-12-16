import Link from 'next/link';

export default function Home() {
  return (
    <main>
      <h1>My SaaS</h1>
      <p className="muted">Create an account to add projects. Every user sees only their own.</p>
      <p>
        <Link className="button" href="/sign-up">
          Create an account
        </Link>
      </p>
      <p>
        Already have one? <Link href="/sign-in">Sign in</Link>
      </p>
    </main>
  );
}
