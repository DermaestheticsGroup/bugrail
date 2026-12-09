// Coverage against an expected scope. A module in scope with no test cases is a gap the go-live report must show;
// an area (e.g. "kalkulasi harga", "jurnal") counts as covered when some test case in that module mentions it in its
// scenario, test case, steps or expected result. A keyword match is a floor, not proof: it flags promotion tests that
// only check validation, it can't judge whether a test that mentions journaling checks it well.

export interface ScopeItem { module: string; areas: string[] }
export interface ScopeGap { module: string; noTests: boolean; missingAreas: string[] }

type Tc = { module?: string; scenario?: string; testCase?: string; test_case?: string; steps?: string; expectedResult?: string; expected_result?: string };

export const key = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
export const parseAreas = (s: unknown): string[] => String(s ?? '').split(',').map((a) => a.trim()).filter(Boolean);

export function coverageGaps(scope: ScopeItem[], tcs: Tc[]): ScopeGap[] {
  const out: ScopeGap[] = [];
  for (const item of scope) {
    const mine = tcs.filter((t) => key(t.module) === key(item.module));
    const hay = mine.map((t) => key([t.scenario, t.testCase ?? t.test_case, t.steps, t.expectedResult ?? t.expected_result].join(' '))).join('\n');
    const missingAreas = item.areas.filter((a) => !hay.includes(key(a)));
    if (!mine.length || missingAreas.length) out.push({ module: item.module, noTests: !mine.length, missingAreas });
  }
  return out;
}
