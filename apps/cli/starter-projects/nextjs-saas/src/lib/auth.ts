import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from './prisma';

export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: 'postgresql' }),
  // Add Google, GitHub or another provider with `socialProviders`: https://www.better-auth.com/docs/authentication
  emailAndPassword: { enabled: true },
  // The addresses the app runs at. Add your own domain here.
  baseURL: { allowedHosts: ['*.stacktape-app.com', '*.cloudfront.net', 'localhost:*'] },
  // The CDN in front of the app puts the address the visitor used into `x-forwarded-host`.
  advanced: { trustedProxyHeaders: true },
  rateLimit: { storage: 'database' },
  plugins: [nextCookies()]
});

/** The signed-in user. Sends everyone else to the sign-in page. */
export const requireUser = async () => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect('/sign-in');
  return session.user;
};
