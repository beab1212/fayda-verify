// `fayda-verify` command-line interface. A stable subprocess contract for non-Node stacks:
// JSON on stdout (--json), diagnostics on stderr (never containing card data), and exit codes:
//
//   0  verified (signature valid)                 [--no-verify: parsed]
//   1  parsed, but the signature is not valid, or the version is unsupported
//   2  not a Fayda credential (NOT_FAYDA)
//   3  usage error (bad arguments, unreadable key file, missing input file)
//   4  could not read the input (NO_QR_FOUND, QR_UNREADABLE, INPUT_TOO_LARGE, PDF_NOT_ALLOWED)

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  FaydaUsageError,
  LIBRARY_VERSION,
  redact,
  serializeResult,
  toPredicates,
  type Expectations,
  type FaydaResult,
  type PublicKeyInput,
} from '@fayda-verify/core';
import { FaydaVerifier } from '@fayda-verify/scan';

export const EXIT = { VERIFIED: 0, INVALID: 1, NOT_FAYDA: 2, USAGE: 3, UNREADABLE: 4 } as const;

const HELP = `Usage: fayda-verify <image|pdf|-> [options]

Verifies the Fayda national ID QR credential in a photo, scan or PDF of the card, offline.
Use "-" to read the input from stdin.

Output
  --json                 print the result as JSON (stable member order)
  --stable               omit volatile members (meta.parsedAt, meta.durationMs) from JSON
  --redact               print only the log-safe summary (no personal data)
  --predicate            print only { signatureValid, isOver18, genderMatches, fanMatchesExpected, code }
  --expect-gender <M|F>  expected gender for --predicate
  --expect-fan <digits>  expected card number for --predicate
  --face                 include the face photograph (personal data; off by default)
  --no-face              accepted for clarity; the face is already excluded by default
  --raw                  include the raw payload text (contains the face)

Input
  --payload              the input is QR text (file or "-"), not an image or PDF
  --pdf                  scan PDF input (off by default; needs the pdfjs-dist package)

Trust
  --key <file.pem>       trust this public key (repeatable); replaces the bundled keys
  --bundled-keys         also trust the bundled NIDP keys when --key is given
  --accept-versions <l>  comma-separated payload versions to accept (default 2,3,4)
  --no-verify            parse only; do not check the signature

  --help, --version

Exit codes: 0 verified, 1 invalid/unsupported signature, 2 not Fayda, 3 usage, 4 unreadable input
(including a PDF without --pdf).
A valid signature does NOT prove the card is current or that the presenter is its subject.
Not affiliated with or endorsed by NIDP.
`;

export interface Io {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  stdin: () => Promise<Buffer>;
}

function exitFor(r: FaydaResult, verified: boolean): number {
  const code = r.error?.code;
  if (code === 'NOT_FAYDA') return EXIT.NOT_FAYDA;
  if (code === 'NO_QR_FOUND' || code === 'QR_UNREADABLE' || code === 'INPUT_TOO_LARGE' || code === 'PDF_NOT_ALLOWED') return EXIT.UNREADABLE;
  if (code === 'UNSUPPORTED_VERSION') return EXIT.INVALID;
  if (!verified) return EXIT.VERIFIED;
  return r.signature.signatureValid ? EXIT.VERIFIED : EXIT.INVALID;
}

function human(r: FaydaResult, verified: boolean): string {
  const lines: string[] = [];
  if (r.error) {
    lines.push(`Result:    ${r.error.code}`);
    if (r.error.code === 'PDF_NOT_ALLOWED') lines.push('Hint:      add --pdf to scan PDF input');
  } else if (!verified) {
    lines.push('Result:    PARSED (signature not checked)');
  } else {
    lines.push(`Result:    ${r.signature.signatureValid ? 'SIGNATURE VALID' : `SIGNATURE NOT VALID (${r.signature.reason})`}`);
  }
  if (r.document) lines.push(`Format:    ${r.format} v${r.payloadVersion ?? '?'}`);
  if (r.signature.keyFingerprint) lines.push(`Key:       ${r.signature.keySource} ${r.signature.keyLabel ?? ''} sha256:${r.signature.keyFingerprint}`);
  if (r.parsed) {
    lines.push(`Name:      ${r.fields.fullName ?? '-'}`);
    lines.push(`Gender:    ${r.fields.gender ?? '-'}`);
    lines.push(`FAN:       ${r.fields.fan ?? '-'}`);
    lines.push(`DOB:       ${r.fields.dateOfBirth ?? '-'}`);
  }
  for (const i of r.issues) lines.push(`Issue:     ${i.field} ${i.code}`);
  if (r.signature.signatureValid) lines.push('Note:      a valid signature does not prove the card is current or that the presenter is its subject.');
  return lines.join('\n') + '\n';
}

export async function main(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        stable: { type: 'boolean' },
        redact: { type: 'boolean' },
        predicate: { type: 'boolean' },
        'expect-gender': { type: 'string' },
        'expect-fan': { type: 'string' },
        face: { type: 'boolean' },
        'no-face': { type: 'boolean' },
        raw: { type: 'boolean' },
        payload: { type: 'boolean' },
        pdf: { type: 'boolean' },
        key: { type: 'string', multiple: true },
        'bundled-keys': { type: 'boolean' },
        'accept-versions': { type: 'string' },
        'no-verify': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    io.stderr(`fayda-verify: ${(e as Error).message}\n\n${HELP}`);
    return EXIT.USAGE;
  }
  const v = args.values;
  if (v.help) {
    io.stdout(HELP);
    return EXIT.VERIFIED;
  }
  if (v.version) {
    io.stdout(`${LIBRARY_VERSION}\n`);
    return EXIT.VERIFIED;
  }
  if (args.positionals.length !== 1) {
    io.stderr(`fayda-verify: expected exactly one input\n\n${HELP}`);
    return EXIT.USAGE;
  }
  if (v.face && v['no-face']) {
    io.stderr('fayda-verify: --face and --no-face are mutually exclusive\n');
    return EXIT.USAGE;
  }

  try {
    const keys: PublicKeyInput[] = [];
    for (const path of v.key ?? []) {
      try {
        keys.push(readFileSync(path, 'utf8'));
      } catch {
        throw new FaydaUsageError(`cannot read key file ${path}`);
      }
    }
    let acceptVersions: number[] | undefined;
    if (v['accept-versions'] !== undefined) {
      acceptVersions = v['accept-versions'].split(',').map((s) => Number(s.trim()));
      if (acceptVersions.some((n) => !Number.isInteger(n) || n < 0)) throw new FaydaUsageError('--accept-versions must be a comma-separated list of integers');
    }
    const expect: Expectations = {};
    if (v['expect-gender'] !== undefined) {
      if (v['expect-gender'] !== 'M' && v['expect-gender'] !== 'F') throw new FaydaUsageError('--expect-gender must be M or F');
      expect.gender = v['expect-gender'];
    }
    if (v['expect-fan'] !== undefined) expect.fan = v['expect-fan'];
    const verify = !v['no-verify'];

    const verifier = new FaydaVerifier({
      ...(keys.length > 0 ? { publicKeys: keys, useBundledKeys: v['bundled-keys'] === true } : {}),
      ...(acceptVersions ? { acceptVersions } : {}),
      includeFace: v.face === true && !v.predicate && !v.redact,
      includeRaw: v.raw === true && !v.predicate && !v.redact,
      allowPdf: v.pdf === true,
      verify,
    });

    const input = args.positionals[0]!;
    const bytes = input === '-' ? new Uint8Array(await io.stdin()) : null;
    let result: FaydaResult;
    if (v.payload) {
      let text: Uint8Array;
      try {
        text = bytes ?? new Uint8Array(readFileSync(input));
      } catch {
        throw new FaydaUsageError('the input file does not exist or cannot be read');
      }
      result = verify ? verifier.verify(text) : verifier.parse(text);
    } else {
      result = await verifier.scan(bytes ?? input);
    }

    if (v.predicate) io.stdout(JSON.stringify(toPredicates(result, expect)) + '\n');
    else if (v.redact) io.stdout(JSON.stringify(redact(result)) + '\n');
    else if (v.json) io.stdout(serializeResult(result, { stable: v.stable === true }) + '\n');
    else io.stdout(human(result, verify));
    return exitFor(result, verify);
  } catch (e) {
    if (e instanceof FaydaUsageError) {
      io.stderr(`fayda-verify: ${e.message}\n`);
      return EXIT.USAGE;
    }
    io.stderr('fayda-verify: internal error\n');
    return EXIT.UNREADABLE;
  }
}

/** Entry point used by bin/fayda-verify.cjs. */
export function run(): void {
  const io: Io = {
    stdout: (s) => void process.stdout.write(s),
    stderr: (s) => void process.stderr.write(s),
    stdin: async () => {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      return Buffer.concat(chunks);
    },
  };
  main(process.argv.slice(2), io).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write('fayda-verify: internal error\n');
      process.exitCode = EXIT.UNREADABLE;
    },
  );
}
