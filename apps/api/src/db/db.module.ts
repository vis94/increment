import { Global, Module } from '@nestjs/common';
import { createDb, type Db } from './client';

// Injection token for the Drizzle database handle.
export const DB = Symbol('DB');

// Global so every feature module can inject the DB without re-importing. The single
// instance wraps one connection pool to the primary writer (INV-2).
@Global()
@Module({
  providers: [{ provide: DB, useFactory: (): Db => createDb() }],
  exports: [DB],
})
export class DbModule {}
