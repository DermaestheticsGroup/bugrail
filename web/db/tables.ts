export type SyncedTable =
  | 'files' | 'file_shares' | 'testcases' | 'bugs' | 'bug_events'
  | 'bug_status_master' | 'custom_field_defs' | 'activity_log' | 'tc_events' | 'scope_items' | 'bug_levels';
export type TableKind = 'lww' | 'lww+status' | 'insert-only';

export interface TableDef {
  name: SyncedTable;
  kind: TableKind;
  columns: string[];
  statusCols: string[];
}

export const TABLES: Record<SyncedTable, TableDef> = {
  files: {
    name: 'files', kind: 'lww', statusCols: [],
    columns: ['id', 'name', 'workspace_id', 'created_by', 'created_at', 'hlc', 'deleted_at', 'updated_by', 'server_seq'],
  },
  file_shares: {
    name: 'file_shares', kind: 'lww', statusCols: [],
    columns: ['id', 'file_id', 'workspace_id', 'hlc', 'deleted_at', 'updated_by', 'server_seq'],
  },
  testcases: {
    name: 'testcases', kind: 'lww+status', statusCols: ['status'],
    columns: [
      'id', 'code', 'file_id', 'module', 'role_user', 'scenario', 'test_case', 'preconditions', 'steps',
      'test_data', 'expected_result', 'type_test', 'status', 'status_hlc', 'actual_result', 'evidence',
      'execution_date', 'custom_fields', 'created_by', 'created_at', 'extra', 'hlc', 'deleted_at',
      'updated_by', 'server_seq',
    ],
  },
  bugs: {
    name: 'bugs', kind: 'lww+status', statusCols: ['status_code'],
    columns: [
      'id', 'code', 'file_id', 'test_case_id', 'title', 'module', 'severity', 'priority',
      'status_code', 'status_hlc', 'description', 'steps', 'expected_result', 'actual_result',
      'platform', 'environment', 'browser', 'device', 'build_version', 'attachments', 'tester',
      'assignee', 'report_date', 'extra', 'hlc', 'deleted_at', 'updated_by', 'server_seq',
    ],
  },
  bug_events: {
    name: 'bug_events', kind: 'insert-only', statusCols: [],
    columns: ['id', 'bug_id', 'kind', 'at', 'email', 'from_status', 'to_status', 'note', 'attachment', 'text', 'assignee', 'server_seq'],
  },
  bug_status_master: {
    name: 'bug_status_master', kind: 'lww', statusCols: [],
    columns: ['id', 'name', 'color', 'sort_order', 'hlc', 'deleted_at', 'updated_by', 'server_seq'],
  },
  custom_field_defs: {
    name: 'custom_field_defs', kind: 'lww', statusCols: [],
    columns: ['id', 'label', 'hlc', 'deleted_at', 'updated_by', 'server_seq'],
  },
  activity_log: {
    name: 'activity_log', kind: 'insert-only', statusCols: [],
    columns: ['id', 'ts', 'actor_email', 'actor_role', 'workspace_id', 'action', 'label', 'evidence', 'server_seq'],
  },
  // Runs and review decisions per test case. Insert-only, so history is never overwritten (see lib/domain/review.ts).
  tc_events: {
    name: 'tc_events', kind: 'insert-only', statusCols: [],
    columns: ['id', 'testcase_id', 'kind', 'at', 'server_at', 'email', 'status', 'evidence', 'decision', 'reason', 'note', 'server_seq'],
  },
  // Expected modules and coverage areas per test file (lib/domain/scope.ts). areas is a comma-separated list.
  scope_items: {
    name: 'scope_items', kind: 'lww', statusCols: [],
    columns: ['id', 'file_id', 'module', 'areas', 'hlc', 'deleted_at', 'updated_by', 'server_seq'],
  },
  // Severity and priority master (lib/domain/levels.ts).
  bug_levels: {
    name: 'bug_levels', kind: 'lww', statusCols: [],
    columns: ['id', 'kind', 'name', 'sla_hours', 'sort_order', 'hlc', 'deleted_at', 'updated_by', 'server_seq'],
  },
};

export const SYNCED_TABLES = Object.keys(TABLES) as SyncedTable[];

export function isSyncedTable(x: unknown): x is SyncedTable {
  return typeof x === 'string' && Object.hasOwn(TABLES, x);
}
