// Operator-only transport for the bounded stdio host. Never exposed as an MCP tool.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import '../district-scenarios/verifier.mjs';
const [output, input] = process.argv.slice(2);
if (!output) throw Error('node tools/riverbend/frame.mjs <new.ows> [Riverbend.schem]');
const { riverbendInput } = await import('../../packages/client/src/riverbend.ts');
const { schematicInput } = await import('../../packages/client/src/blueprints.ts');
if (input && statSync(input).size > 2 * 1024 * 1024)
  throw Error('Riverbend sample exceeds frame budget');
const frame = input
  ? await schematicInput('Riverbend.schem', new Uint8Array(readFileSync(input)))
  : await riverbendInput();
if (frame.bytes.length > 16 * 1024 * 1024) throw Error('Transport frame too large');
writeFileSync(output, frame.bytes, { flag: 'wx', mode: 0o600 });
