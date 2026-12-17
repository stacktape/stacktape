'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { authClient } from '@/lib/auth-client';

export function AuthForm({ mode }: { mode: 'sign-in' | 'sign-up' }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const isSignUp = mode === 'sign-up';

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = { email: String(form.get('email')), password: String(form.get('password')) };
    setIsBusy(true);
    const result = isSignUp
      ? await authClient.signUp.email({ ...credentials, name: String(form.get('name')) })
      : await authClient.signIn.email(credentials);
    if (result.error) {
      setError(result.error.message ?? 'Something went wrong. Try again.');
      setIsBusy(false);
      return;
    }
    router.push('/dashboard');
  };

  return (
    <main>
      <h1>{isSignUp ? 'Create an account' : 'Sign in'}</h1>
      <form onSubmit={submit}>
        {isSignUp && (
          <label>
            Name
            <input name="name" autoComplete="name" required />
          </label>
        )}
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={isSignUp ? 'new-password' : 'current-password'}
            minLength={8}
            required
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button disabled={isBusy}>{isSignUp ? 'Create account' : 'Sign in'}</button>
      </form>
      {isSignUp ? <Link href="/sign-in">Sign in instead</Link> : <Link href="/sign-up">Create an account</Link>}
    </main>
  );
}
