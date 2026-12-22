import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { cors: true, logger: ['verbose'] });
  await app.listen(process.env.PORT);
}

bootstrap().catch((error: unknown) => {
  // A server that cannot start exits, so the container restarts instead of running without listening.
  console.error(error);
  process.exit(1);
});
