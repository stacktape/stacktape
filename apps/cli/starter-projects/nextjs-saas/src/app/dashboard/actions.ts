'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { auth, requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

// Anyone can call a server action directly, so each one checks who the user is.

export async function createProject(form: FormData) {
  const user = await requireUser();
  const name = String(form.get('name') ?? '').trim().slice(0, 100);
  if (name) await prisma.project.create({ data: { name, ownerId: user.id } });
  revalidatePath('/dashboard');
}

export async function deleteProject(id: string) {
  const user = await requireUser();
  await prisma.project.deleteMany({ where: { id, ownerId: user.id } });
  revalidatePath('/dashboard');
}

export async function signOut() {
  await auth.api.signOut({ headers: await headers() });
  redirect('/');
}
