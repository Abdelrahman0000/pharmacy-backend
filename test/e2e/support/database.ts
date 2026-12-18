import type { PrismaClient } from '../../../src/generated/prisma/client.js';
import {
  seedRoles,
  truncateAll,
} from '../../integration/support/database.js';

export {
  createClient,
  grantPermissions,
  seedRoles,
  truncateAll,
} from '../../integration/support/database.js';

export {
  assertLocalTestDatabase,
  describeDatabaseTarget,
  LOCAL_DATABASE_HOSTS,
  REQUIRED_TEST_DATABASE,
} from '../../integration/support/database-target.js';

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await truncateAll(prisma);
  await seedRoles(prisma);
}
