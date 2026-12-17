import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { createProject, deleteProject, signOut } from './actions';

export default async function DashboardPage() {
  const user = await requireUser();
  const projects = await prisma.project.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: 'desc' } });

  return (
    <main>
      <header>
        <span className="muted">{user.email}</span>
        <form action={signOut}>
          <button className="quiet">Sign out</button>
        </form>
      </header>

      <h1>Projects</h1>
      <form className="row" action={createProject}>
        <input name="name" aria-label="Project name" placeholder="Project name" maxLength={100} required />
        <button>Add project</button>
      </form>

      {projects.length === 0 && <p className="muted">You have no projects yet.</p>}
      <ul>
        {projects.map((project) => (
          <li key={project.id}>
            {project.name}
            <form action={deleteProject.bind(null, project.id)}>
              <button className="quiet" aria-label={`Delete ${project.name}`}>
                Delete
              </button>
            </form>
          </li>
        ))}
      </ul>
    </main>
  );
}
