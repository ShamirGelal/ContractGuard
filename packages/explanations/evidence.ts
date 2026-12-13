import type { Finding } from '../engine/report.ts';

// Keep contract-authored strings out of prompts, even when they look like ordinary identifiers.
// The first sentence describes the rule. The second is useful offline as well.
const guidance: Record<string, [string, string]> = {
  CG001: ['An endpoint path was removed.', 'Keep the old path available while callers migrate.'],
  CG002: ['An HTTP method was removed.', 'Keep handling the original method on this path.'],
  CG003: ['A new parameter is required.', 'Accept requests without the new parameter during migration.'],
  CG004: ['An optional parameter became required.', 'Keep the parameter optional for existing callers.'],
  CG005: ['The request now requires a body.', 'Continue accepting requests without a body.'],
  CG006: ['A new request property is required.', 'Accept older payloads that omit the new property.'],
  CG007: ['An optional request property became required.', 'Keep the property optional for older payloads.'],
  CG008: ['A previously valid request type is excluded.', 'Accept the old input type and convert it internally when safe.'],
  CG009: ['The request enum excludes previously valid values.', 'Continue accepting all previously valid enum values.'],
  CG011: ['The request no longer accepts null.', 'Preserve the previous handling of null inputs.'],
  CG012: ['A required response property was removed.', 'Keep returning the original property for existing callers.'],
  CG013: ['A required response property became optional.', 'Keep the response property required and return it consistently.'],
  CG014: ['The response allows a type outside the old schema.', 'Keep the original response type in both the schema and the implementation.'],
  CG015: ['The response permits values outside the old enum.', 'Restrict existing responses to their original enum values.'],
  CG016: ['The response now permits null.', 'Keep returning a non-null value to existing callers.'],
  CG019: ['A request media type was removed.', 'Keep accepting the previous request format.'],
  CG020: ['A response media type falls outside the previous contract.', 'Preserve the old response format for existing callers.'],
  CG023: ['A receiving schema forbids a property allowed by the sender.', 'Align the allowed properties with the previous contract.'],
  SDK001: ['Path placeholder names changed.', 'Keep the old placeholder names or check generated parameter bindings.'],
  SDK002: ['The operation identifier changed.', 'Preserve the original identifier or offer a client alias.']
};

export function advice(f: Finding): [string, string] | undefined {
  if (f.ruleId === 'CG021') return f.classification === 'review'
    ? ['A success status is no longer documented.', 'Check which callers expect the previous success status.']
    : ['The response may use a previously uncovered status.', 'Keep existing callers within the original status coverage.'];
  if (f.ruleId === 'CG025') return f.location.startsWith('/parameters/')
    ? ['A parameter is no longer documented.', 'Check how the server handles requests that still include the parameter.']
    : ['An optional response property is no longer documented.', 'Check whether callers rely on the optional property.'];
  if (Object.hasOwn(guidance, f.ruleId)) return guidance[f.ruleId];
}

function shape(value: Finding['before']) {
  if (value === null || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return {enumSize: value.length};
  if (typeof value !== 'object') return 'present';
  if (typeof value.required === 'boolean') return {required: value.required};
  if (typeof value.allowed === 'boolean') return {allowed: value.allowed};
  if (typeof value.type === 'string' && ['integer','number','string','boolean','array','object','any'].includes(value.type)) {
    return {type: value.type, nullable: value.nullable === true};
  }
  return 'present';
}

export function evidence(f: Finding) {
  const rule = advice(f);
  if (!rule) return;
  const method = /^(GET|PUT|POST|PATCH|DELETE|HEAD|OPTIONS|TRACE) /.exec(f.operation)?.[1];
  const area = /^\/(parameters|responses|requestBody|method|path|operationId)(?:\/|$)/.exec(f.location)?.[1];
  if (!method || !area || !['breaking','review'].includes(f.classification)) return;
  return {
    ruleId: f.ruleId, classification: f.classification, method, area,
    parameter: /^\/parameters\/(path|query|header|cookie)\//.exec(f.location)?.[1],
    status: /^\/responses\/([1-5]\d\d|[1-5]XX|default)(?:\/|$)/.exec(f.location)?.[1],
    before: shape(f.before), after: shape(f.after), rationale: rule[0]
  };
}
