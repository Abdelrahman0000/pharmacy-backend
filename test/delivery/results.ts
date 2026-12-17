/** Collects per-case results so the run can be reported case by case. */
import { writeFileSync, mkdirSync } from 'node:fs';

export type CaseResult = {
  section: string;
  no: number;
  name: string;
  expected: string;
  actual: string;
  ok: boolean;
  detail?: string;
};

const results: CaseResult[] = [];

export function record(result: CaseResult) {
  results.push(result);
  const mark = result.ok ? 'PASS' : 'FAIL';
  // eslint-disable-next-line no-console
  console.log(
    `[${mark}] §${result.section} #${result.no} ${result.name} :: expected ${result.expected} :: actual ${result.actual}`,
  );
}

export function summary(section: string) {
  const mine = results.filter((r) => r.section === section);
  const passed = mine.filter((r) => r.ok).length;
  return {
    section,
    total: mine.length,
    passed,
    failed: mine.length - passed,
    failures: mine.filter((r) => !r.ok),
  };
}

export function dump(name: string) {
  mkdirSync('/tmp/delivery-results', { recursive: true });
  writeFileSync(
    `/tmp/delivery-results/${name}.json`,
    JSON.stringify(results, null, 2),
  );
}

export function describeBody(body: unknown) {
  if (body === null || body === undefined) return 'empty body';
  if (typeof body === 'string') return body.slice(0, 200);
  const obj = body as Record<string, unknown>;
  const message = obj.message ?? obj.error ?? obj.statusCode;
  if (message !== undefined) return JSON.stringify(message).slice(0, 200);
  return JSON.stringify(body).slice(0, 200);
}
