import type { Finding } from '../engine/report.ts';
import { advice } from './evidence.ts';

// These values belong to the local report only. Escape terminal controls and
// bidirectional overrides before placing contract text on a single line.
export function display(value: string, limit = 240) {
  const line = value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, c =>
    '\\u' + c.codePointAt(0)!.toString(16).padStart(4,'0'));
  return line.length > limit ? line.slice(0, limit - 1) + '…' : line;
}

function context(location: string) {
  const parts = location.slice(1).split('/').map(p => p.replaceAll('~1','/').replaceAll('~0','~'));
  let area = 'Operation', field = '', start = parts.length;
  if (parts[0] === 'parameters' && parts[1] && parts[2]) {
    area = parts[1][0].toUpperCase() + parts[1].slice(1) + ' parameter';
    field = parts[2];
    start = 4;
  } else if (parts[0] === 'responses') {
    area = 'Response ' + parts[1] + (parts[3] ? ' · ' + parts[3] : '');
    start = 5;
  } else if (parts[0] === 'requestBody') {
    area = 'Request body' + (parts[2] ? ' · ' + parts[2] : '');
    start = 4;
  }
  // Walk the engine's JSON Pointer grammar. A property can itself be named
  // "items", "schema" or "properties", or contain a slash or a literal dot.
  for (let i = start; i < parts.length; i++) {
    if (parts[i] === 'properties' && i + 1 < parts.length) {
      const key = parts[++i];
      field += /^[A-Za-z_$][\w$]*$/.test(key)
        ? (field ? '.' : '') + key : '[' + JSON.stringify(key) + ']';
    } else if (parts[i] === 'items') field += '[]';
    else if (parts[i] === 'additionalProperties') field += '[*]';
  }
  return {area:display(area), ...(field ? {field:display(field)} : {})};
}

const types = new Map([
  ['integer','an integer'], ['number','a number'], ['string','text'], ['boolean','a boolean'],
  ['object','an object'], ['array','an array'], ['any','any JSON value']
]);

function typeName(value: Finding['before']) {
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      typeof value.type === 'string' && types.has(value.type)) {
    return value.type;
  }
}

function describeValue(value: Finding['before']) {
  if (value === null) return 'Absent';
  if (typeof value === 'string') return display(value);
  if (typeof value === 'object' && !Array.isArray(value)) {
    if (value.type) return display(String(value.type)) + (value.nullable ? ' or null' : '');
    if (typeof value.required === 'boolean') return value.required ? 'Required' : 'Optional';
    if (typeof value.allowed === 'boolean') return value.allowed ? 'Allowed' : 'Forbidden';
  }
  return display(JSON.stringify(value));
}

function comparison(f: Finding) {
  switch (f.ruleId) {
    case 'CG003': case 'CG006': return ['Undeclared', 'Required'];
    case 'CG004': case 'CG005': case 'CG007': return ['Optional', 'Required'];
    case 'CG012': return ['Required', 'No longer declared'];
    case 'CG013': return ['Required', 'Optional'];
    case 'CG009': case 'CG015':
      return [f.before,f.after].map(v => v === null ? 'No enum constraint' : describeValue(v));
    case 'CG023': return f.location.startsWith('/responses/')
      ? ['Forbidden', 'Allowed'] : ['Allowed', 'Forbidden'];
    default: return [describeValue(f.before),describeValue(f.after)];
  }
}

// Fixed illustrations of value semantics, never executable input or claims
// about traffic. In particular a query parameter is validated by its schema.
function illustration(rule: string, before?: string, after?: string) {
  const numeric = (t?: string) => t === 'integer' || t === 'number';
  if (rule === 'CG014' && numeric(before) && after === 'string') {
    return 'In JavaScript without a type check, 3 + 3 gives 6, but "3" + 3 gives "33".';
  }
  if (rule === 'CG014' && before === 'string' && numeric(after)) {
    return 'In JavaScript, "3".trim() returns "3", but calling trim() on the number 3 throws a TypeError.';
  }
  if ((rule === 'CG008' && before === 'number' && after === 'integer') ||
      (rule === 'CG014' && before === 'integer' && after === 'number')) {
    return 'A value such as 2.5 satisfies the number type but fails an integer check.';
  }
  if (rule === 'CG008' && before === 'string' && numeric(after)) {
    return 'A JSON string such as "3" fails a numeric type check even when its characters are digits.';
  }
}

function impact(f: Finding) {
  switch (f.ruleId) {
    case 'CG001': case 'CG002': return 'Calls to the original operation may no longer reach a handler.';
    case 'CG003': case 'CG004': case 'CG005': case 'CG006': case 'CG007':
      return 'Requests that omit the newly required input may fail validation before the handler runs.';
    case 'CG012': case 'CG013': return 'Clients that read the field without checking for its presence may fail.';
    case 'CG014': case 'CG016': return 'Clients may reject the response while decoding it, even when the HTTP request succeeds.';
    case 'CG015': return 'Clients may have no matching branch for a newly allowed value.';
    case 'CG019': return 'Clients may be unable to submit a request in their existing format.';
    case 'CG020': return 'Clients may lack a decoder for the new response format.';
    case 'CG021': return f.classification === 'review' ? 'Clients may still expect the previous success status.'
      : 'Clients may lack a handler for the new response status.';
    case 'CG025': return f.location.startsWith('/parameters/')
      ? 'Older callers may still send this parameter. How the server handles it is unknown.'
      : 'Callers that relied on this optional field may need a fallback.';
    case 'SDK001': case 'SDK002': return 'Regenerating a client may change names used by application code.';
    default: return f.location.startsWith('/responses/')
      ? 'An older client may reject a response that passes the new schema.'
      : 'The server may reject an input accepted under the previous contract.';
  }
}

function describeChange(f: Finding, field: string | undefined, fallback: string) {
  if (!field) return fallback;
  switch (f.ruleId) {
    case 'CG003': case 'CG004': case 'CG006': case 'CG007':
      return 'Callers must now supply ' + field + ' even though they could previously omit it.';
    case 'CG009': return 'The API no longer accepts every previously valid value of ' + field + '.';
    case 'CG011': return 'The API no longer accepts null for ' + field + '.';
    case 'CG012': case 'CG013': return 'The response can now omit ' + field + ', which callers previously expected to receive.';
    case 'CG015': return 'The response can now include a value for ' + field + ' outside the original list.';
    case 'CG016': return 'The response can now contain null for ' + field + '.';
    case 'CG023': return f.location.startsWith('/responses/')
      ? 'The response may now include ' + field + ', which the previous schema forbade.'
      : 'Older callers could send ' + field + ', which the new request schema forbids.';
    case 'CG025': return 'The new contract no longer documents ' + field + '.';
    default: return fallback;
  }
}

export function localGuidance(f: Finding) {
  const {area, field} = context(f.location);
  const [previous, current] = comparison(f);
  const rule = advice(f);
  const before = typeName(f.before), after = typeName(f.after);
  const isTypeChange = (f.ruleId === 'CG014' || f.ruleId === 'CG008') && before && after && before !== after;
  const response = f.ruleId === 'CG014';
  const subject = field || (response ? 'the response value' : 'this input');
  let explanation = describeChange(f, field, rule?.[0] ?? f.reason);
  let fix = rule?.[1];
  let consumerAction = f.classification === 'breaking'
    ? 'Test the client against both versions before switching it to the new contract.' : undefined;
  if (isTypeChange) {
    const original = types.get(before)!, proposed = types.get(after)!;
    if (response) {
      explanation = before === 'integer' && after === 'number'
        ? 'The API can now return a fraction where clients expected a whole number.'
        : 'The API can now return ' + subject + ' as ' + proposed + '. The old contract specified ' + original + '.';
      fix = 'Keep ' + subject + ' as ' + original + ' in the schema and in responses to existing callers.';
      consumerAction = 'Test client decoding with both representations before switching versions.';
    } else {
      explanation = 'The new contract expects ' + proposed + ' for ' + subject + '. The old contract accepted ' + original + '.';
      fix = before === 'number' && after === 'integer'
        ? 'Keep accepting fractional values for ' + subject + ' on the existing endpoint.'
        : 'Continue accepting the original type for ' + subject + ' on the existing endpoint.';
      consumerAction = 'Check which callers send the old type and test their requests against the new schema.';
    }
  }
  const remediations = fix ? [fix] : [];
  if (fix && f.classification === 'breaking') {
    remediations.push(f.ruleId === 'CG001' || f.ruleId === 'CG002'
      ? 'Route calls through a compatibility adapter that preserves the original request and response contract.'
      : 'Introduce a versioned endpoint for the new behavior and keep the original endpoint available during migration.');
  }
  return {
    operation:display(f.operation), area, field, previous, current,
    explanation, possibleImpact:impact(f), example:illustration(f.ruleId,before,after),
    remediations, consumerAction,
    limitations:'Downstream code and live traffic were not analyzed.'
  };
}
