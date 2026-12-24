// scripts/lib/eval-api-error.mjs
//
// A claude run that dies on a login or API error ends with subtype "success", is_error true
// and terminal_reason "api_error". It measured nothing, so scripts/eval-run.mjs stops there.

/** The error text of a result event that ended on a login or API error, else null. */
export function apiErrorText(result) {
  if (result?.is_error !== true || result.terminal_reason !== 'api_error') return null;
  return String(result.result || 'no error text');
}

/** Ends the whole run: the scenario it happened in and what its unfinished attempt spent. */
export class ApiStop extends Error {
  constructor(text, { id, cost }) {
    super(text);
    this.id = id;
    this.cost = cost;
  }
}
