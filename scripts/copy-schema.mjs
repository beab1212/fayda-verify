// Ships the result JSON Schema inside the umbrella package too (fayda-verify/schema/result.schema.json).
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('schema', { recursive: true });
copyFileSync('../core/schema/result.schema.json', 'schema/result.schema.json');
