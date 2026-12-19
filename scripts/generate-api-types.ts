import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface OpenApiDocument {
  info?: { version?: string };
  paths?: Record<string, Record<string, unknown>>;
  components?: { schemas?: Record<string, Record<string, unknown>> };
}

function toTsType(schema: Record<string, unknown> | undefined, indent = 0): string {
  if (!schema) return 'unknown';
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.split('/').pop() ?? 'unknown';
    return `ApiSchema_${name.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
  }
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf
      .map((s) => toTsType(s as Record<string, unknown>, indent))
      .join(' | ');
  }
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf
      .map((s) => toTsType(s as Record<string, unknown>, indent))
      .join(' | ');
  }
  const type = schema.type;
  if (Array.isArray(type)) {
    return type.map((t) => toTsType({ ...schema, type: t }, indent)).join(' | ');
  }
  switch (type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      return `Array<${toTsType(schema.items as Record<string, unknown> | undefined, indent)}>`;
    case 'object': {
      const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
      if (!props || Object.keys(props).length === 0) {
        if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
          return `Record<string, ${toTsType(schema.additionalProperties as Record<string, unknown>, indent)}>`;
        }
        return 'Record<string, unknown>';
      }
      const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
      const pad = '  '.repeat(indent + 1);
      const closePad = '  '.repeat(indent);
      const entries = Object.entries(props).map(([k, v]) => {
        const key = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
        const opt = required.has(k) ? '' : '?';
        return `${pad}${key}${opt}: ${toTsType(v, indent + 1)};`;
      });
      return `{\n${entries.join('\n')}\n${closePad}}`;
    }
    default:
      return 'unknown';
  }
}

const specPath = join(process.cwd(), 'docs', 'openapi.json');
const outPath = join(process.cwd(), 'src', 'web', 'src', 'api', 'generated.ts');
const spec = JSON.parse(readFileSync(specPath, 'utf8')) as OpenApiDocument;
const schemas = spec.components?.schemas ?? {};
const paths = spec.paths ?? {};

const lines: string[] = [
  '/* eslint-disable */',
  `// Auto-generated from docs/openapi.json (v${spec.info?.version ?? 'unknown'}) via npm run api:types.`,
  '// Do not edit manually.',
  '',
];

for (const [name, schema] of Object.entries(schemas)) {
  const safeName = `ApiSchema_${name.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  lines.push(`export type ${safeName} = ${toTsType(schema, 0)};`);
  lines.push('');
}

lines.push('export type ApiPath =');
for (const p of Object.keys(paths).sort()) {
  lines.push(`  | ${JSON.stringify(p)}`);
}
lines.push(';');
lines.push('');

const out = `${lines.join('\n')}\n`;
if (process.argv.includes('--check')) {
  const current = readFileSync(outPath, 'utf8');
  if (current !== out) {
    console.error('src/web/src/api/generated.ts ist veraltet. Bitte `npm run api:types` ausführen.');
    process.exit(1);
  }
  console.log('Generierte API-Typen sind aktuell.');
} else {
  writeFileSync(outPath, out, 'utf8');
  console.log(`API-Typen geschrieben: ${outPath}`);
}
