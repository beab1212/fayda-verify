import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures.js';

/** The schema the umbrella package publishes (copied from core at build time). */
export const RESULT_SCHEMA_PATH = existsSync(join(ROOT, 'packages/fayda-verify/schema/result.schema.json'))
  ? join(ROOT, 'packages/fayda-verify/schema/result.schema.json')
  : null;
