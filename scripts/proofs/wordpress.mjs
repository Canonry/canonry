// Symbolic inputs start after successful WP validation, DateTime parsing,
// numeric conversion and cursor decoding. Timestamps have a common, sortable
// UTC millisecond representation. SQL returns a stable snapshot ordered by
// the requested tuple with a unique positive id and no null keys.
import assert from 'node:assert/strict'
import { matchPhp, phpMethod } from './php.mjs'

function variable(node) {
  assert.equal(node.kind, 'variable')
  assert.equal(node.curly, false)
  return node.name
}

function literal(node) {
  assert.equal(node.kind, 'string')
  return node.value
}

function expression(node, values, constants) {
  const lower = n => expression(n, values, constants)
  switch (node.kind) {
    case 'number':
      assert.match(node.value, /^(?:0|[1-9]\d*)$/)
      return node.value
    case 'boolean': return String(node.value)
    case 'variable':
      assert.ok(Object.hasOwn(values, variable(node)), node.name)
      return values[node.name]
    case 'staticlookup':
      assert.equal(node.what.kind, 'selfreference')
      assert.equal(node.offset.kind, 'identifier')
      return lower(constants.get(node.offset.name))
    case 'call': {
      const { name } = node.what
      assert.equal(node.what.kind, 'name')
      assert.equal(node.arguments.length, 1)
      const input = variable(node.arguments[0])
      if (name === 'count' && input === 'rows') return values.rows
      assert.ok(name === 'is_numeric' && input === 'raw')
      return '(= category 2)'
    }
    case 'cast':
      assert.equal(node.type, 'int')
      assert.equal(variable(node.expr), 'raw')
      return 'converted'
    case 'empty':
      assert.equal(variable(node.expression), 'rows')
      return '(= ' + values.rows + ' 0)'
    case 'retif':
      return '(ite ' + lower(node.test) + ' ' + lower(node.trueExpr) + ' ' + lower(node.falseExpr) + ')'
    case 'unary':
      assert.equal(node.type, '!')
      return '(not ' + lower(node.what) + ')'
    case 'bin': {
      const op = node.type
      if (op === '===' && variable(node.left) === 'raw') {
        if (node.right.kind === 'nullkeyword') return '(= category 0)'
        assert.equal(literal(node.right), '')
        return '(= category 1)'
      }
      const operator = new Map([['&&', 'and'], ['||', 'or'], ['!==', 'distinct'], ['===', '=']]).get(op) ?? op
      assert.ok(['<', '>', '>=', '<=', '+', '-', 'and', 'or', 'distinct', '='].includes(operator))
      return '(' + operator + ' ' + lower(node.left) + ' ' + lower(node.right) + ')'
    }
    default: throw new Error('Unsupported PHP operand ' + node.kind)
  }
}

// Each guard branches into a returned value or the remainder of the body.
// category partitions null, empty string, numeric and all other inputs.
// converted is the PHP integer cast, unrestricted even for large inputs.
function bounds(unit, name, expected) {
  const { body, constants } = phpMethod(unit, name, ['raw'])
  const values = {}
  const lower = node => expression(node, values, constants)
  function walk([head, ...tail]) {
    if (head.kind === 'return') {
      assert.equal(tail.length, 0)
      return lower(head.expr)
    }
    if (head.kind === 'if') {
      assert.equal(head.alternate, null)
      const branch = head.body.kind === 'block' ? head.body.children : [head.body]
      return '(ite ' + lower(head.test) + ' ' + walk(branch) + ' ' + walk(tail) + ')'
    }
    const { value } = matchPhp([head], '$n = $__value;')
    values.n = lower(value)
    return walk(tail)
  }
  const actual = walk(body)
  return { name, variables: { category: 'Int', converted: 'Int' }, actual, expected }
}

// Parse the assembled SQL for each optional-argument combination, *after*
// concatenation. SQL AND binds tighter than OR. Losing the outer parentheses
// around the cursor must therefore fail when a window is also present.
function sqlPredicate(sql, args) {
  const tokens = sql.match(/\w+|%[sd]|[<>]=?|\S/g) ?? []
  let pos = 0
  let index = 0
  function atom() {
    const token = tokens[pos++]
    if (token === '(') {
      const inner = disjunction()
      assert.equal(tokens[pos++], ')')
      return inner
    }
    assert.ok(token === 'observed_at' || token === 'id')
    const op = tokens[pos++]
    assert.match(op, /^(?:[<>]=?|=)$/)
    const arg = args[index++]
    const integer = token === 'id'
    assert.equal(tokens[pos++], integer ? '%d' : '%s')
    assert.equal(arg === 'cursorId', integer)
    return '(' + op + ' ' + (integer ? 'rowId' : 'observed') + ' ' + arg + ')'
  }
  function fold(op, next) {
    let term = next()
    while (tokens[pos] === op) {
      pos++
      term = '(' + op.toLowerCase() + ' ' + term + ' ' + next() + ')'
    }
    return term
  }
  const disjunction = () => fold('OR', () => fold('AND', atom))
  const predicate = tokens.length ? disjunction() : 'true'
  assert.equal(pos, tokens.length)
  assert.equal(index, args.length)
  return predicate
}

function parameter(node) {
  if (node.kind === 'variable') {
    assert.ok(['since', 'until'].includes(variable(node)))
    return node.name
  }
  const cast = node.kind === 'cast'
  if (cast) assert.equal(node.type, 'int')
  const access = cast ? node.expr : node
  assert.equal(access.kind, 'offsetlookup')
  assert.equal(variable(access.what), 'cursor')
  assert.equal(literal(access.offset), cast ? 'id' : 'ts')
  return cast ? 'cursorId' : 'cursorTime'
}

function windows(branches, joiner) {
  assert.match(joiner, /^ +(AND|OR) +$/)
  const parts = branches.map(branch => {
    assert.equal(branch.kind, 'if')
    assert.equal(branch.alternate, null)
    assert.equal(branch.test.kind, 'bin')
    assert.equal(branch.test.type, '!==')
    assert.equal(branch.test.right.kind, 'nullkeyword')
    const key = variable(branch.test.left)
    const [append, ...params] = branch.body.children
    const sql = literal(matchPhp([append], '$whereParts[] = $__sql;').sql)
    const args = params.map(p => parameter(matchPhp([p], '$whereArgs[] = $__param;').param))
    return { key, sql, args }
  })
  assert.deepEqual(parts.map(p => p.key).sort(), ['cursor', 'since', 'until'])
  return Array.from({ length: 8 }, (_, mask) => {
    const enabled = { cursor: mask & 1, since: mask & 2, until: mask & 4 }
    const active = parts.filter(p => enabled[p.key])
    const args = active.flatMap(p => p.args)
    assert.ok(args.every(arg => enabled[arg.startsWith('cursor') ? 'cursor' : arg]))
    const actual = sqlPredicate(active.map(p => p.sql).join(joiner), args)
    const expected = '(and ' + [
      enabled.cursor ? '(ite (= observed cursorTime) (> rowId cursorId) (> observed cursorTime))' : 'true',
      enabled.since ? '(not (< observed since))' : 'true',
      enabled.until ? '(not (>= observed until))' : 'true',
    ].join(' ') + ')'
    return {
      name: 'WordPress event window ' + mask,
      variables: { observed: 'Int', rowId: 'Int', cursorTime: 'Int', cursorId: 'Int', since: 'Int', until: 'Int' },
      actual, expected,
    }
  })
}

const projection = {
  id: 'int', observed_at: 'string', method: '?string', host: '?string', path: 'string',
  query_string: '?string', status: '?int', user_agent: '?string', remote_ip: '?string', referer: '?string',
}

// The finite projection must preserve each key, nullable state and wire type.
function serialization() {
  const { body } = phpMethod('rest', 'Rest::serializeRow', ['row'])
  const entries = Object.entries(projection).map(([key, type]) => {
    const source = "$row['" + key + "']"
    const cast = '(' + type.replace('?', '') + ') ' + source
    return "'" + key + "' => " + (type.startsWith('?') ? source + ' !== null ? ' + cast + ' : null' : cast)
  })
  matchPhp(body, 'return [' + entries.join(',') + '];')
  const cursor = phpMethod('rest', 'Rest::encodeCursor', ['observedAt', 'id'])
  matchPhp(cursor.body, `
    $payload = json_encode(['ts' => $observedAt, 'id' => $id]);
    return rtrim(strtr(base64_encode($payload), '+/', '-_'), '=');
  `)
}

function pagination() {
  const { body } = phpMethod('rest', 'Rest::handleList', ['request'])
  const { fetch } = matchPhp(body.slice(0, 17), String.raw`
    self::disablePageCache();
    $limitRaw = $request->get_param('limit');
    $limit = self::clampLimit($limitRaw);
    $cursorRaw = $request->get_param('cursor');
    $cursor = null;
    if ($cursorRaw !== null && $cursorRaw !== '') {
      $cursor = self::decodeCursor((string) $cursorRaw);
      if ($cursor === null) { return new \WP_Error('invalid_cursor', $__cursorMsg, ['status' => 400]); }
    }
    $sinceRaw = $request->get_param('since');
    $untilRaw = $request->get_param('until');
    $since = self::parseWindowBound($sinceRaw);
    if ($since === false) { return new \WP_Error('invalid_since', $__sinceMsg, ['status' => 400]); }
    $until = self::parseWindowBound($untilRaw);
    if ($until === false) { return new \WP_Error('invalid_until', $__untilMsg, ['status' => 400]); }
    global $wpdb;
    $table = $wpdb->prefix . Recorder::TABLE;
    $fetch = $__fetch;
    $whereParts = [];
    $whereArgs = [];
  `)
  const tail = matchPhp(body.slice(20), String.raw`
    $whereClause = $whereParts === [] ? '' : ('WHERE ' . implode($__joiner, $whereParts) . ' ');
    $sql = $wpdb->prepare(
      "SELECT ${Object.keys(projection).join(', ')} "
      . "FROM {$table} "
      . $whereClause
      . "ORDER BY observed_at ASC, id ASC "
      . "LIMIT %d",
      ...array_merge($whereArgs, [$fetch])
    );
    $rows = $wpdb->get_results($sql, ARRAY_A) ?: [];
    $hasMore = $__more;
    if ($hasMore) {
      $rows = array_slice($rows, 0, $__length);
    }
    $events = array_map([self::class, 'serializeRow'], $rows);
    $nextCursor = null;
    if ($__continue) {
      $last = $rows[$__last];
      $nextCursor = self::encodeCursor((string) $last['observed_at'], (int) $last['id']);
    }
    return new \WP_REST_Response([
      'events' => $events, 'next_cursor' => $nextCursor, 'has_more' => $hasMore, 'site' => $__site,
    ], 200);
  `)
  const values = { limit: 'limit' }
  const lower = node => expression(node, values)
  const cap = lower(fetch)
  values.rows = '(ite (< total ' + cap + ') total ' + cap + ')'
  values.hasMore = lower(tail.more)
  const size = lower(tail.length)
  values.rows = '(ite (and ' + values.hasMore + ' (< ' + size + ' ' + values.rows + ')) ' + size + ' ' + values.rows + ')'
  const valid = '(and (>= total 0) (>= limit 1) (<= limit 1000))'
  const conditions = [
    '(= ' + cap + ' (+ limit 1))',
    '(= ' + size + ' limit)',
    '(= ' + values.rows + ' (ite (<= total limit) total limit))',
    '(= ' + values.hasMore + ' (> total limit))',
    '(= ' + lower(tail.continue) + ' (> total limit))',
    '(=> (> total limit) (= ' + lower(tail.last) + ' (- limit 1)))',
  ]
  return [
    ...windows(body.slice(17, 20), literal(tail.joiner)),
    {
      name: 'WordPress page prefix, continuation and last emitted key',
      variables: { total: 'Int', limit: 'Int' },
      actual: '(=> ' + valid + ' (and ' + conditions.join(' ') + '))',
      expected: 'true',
    },
  ]
}

export function wordpressClaims() {
  serialization()
  return [
    bounds('plugin', 'Plugin::normalizeRetention',
      '(ite (= category 2) (ite (< converted 7) 7 (ite (> converted 365) 365 converted)) 90)'),
    bounds('rest', 'Rest::clampLimit',
      '(ite (and (= category 2) (> converted 0)) (ite (< converted 1000) converted 1000) 500)'),
    ...pagination(),
    retention(), windowRounding(), ...recording(),
  ]
}

function retention() {
  const reader = phpMethod('plugin', 'Plugin::retentionDays', [])
  assert.equal(literal(reader.constants.get('RETENTION_OPTION')), 'canonry_traffic_logger_retention_days')
  matchPhp(reader.body, 'return self::normalizeRetention(get_option(self::RETENTION_OPTION, null));')
  const settings = phpMethod('settings-page', 'SettingsPage::sanitizeRetention', ['value'])
  matchPhp(settings.body, 'return Plugin::normalizeRetention($value);')
  const prune = phpMethod('plugin', 'Plugin::pruneExpired', [])
  const { sql } = matchPhp(prune.body, String.raw`
    global $wpdb;
    $table = $wpdb->prefix . Recorder::TABLE;
    $days = self::retentionDays();
    try {
      $cutoff = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))
        ->modify('-' . $days . ' days')
        ->format('Y-m-d\\TH:i:s.v\\Z');
    } catch (\Throwable $e) { return; }
    $sql = $wpdb->prepare($__sql, $cutoff);
    $wpdb->query($sql);
  `)
  assert.equal(sql.kind, 'encapsed')
  assert.equal(sql.value.length, 3)
  assert.equal(literal(sql.value[0].expression), 'DELETE FROM ')
  assert.equal(variable(sql.value[1].expression), 'table')
  const clause = literal(sql.value[2].expression)
  assert.ok(clause.startsWith(' WHERE '))
  return {
    name: 'WordPress strict retention cutoff in UTC',
    variables: { observed: 'Int', nowMs: 'Int', days: 'Int' },
    actual: sqlPredicate(clause.slice(7), ['(- nowMs (* days 86400000))']),
    expected: '(> (- nowMs observed) (* 24 60 60 1000 days))',
  }
}

// For a parsed instant, whole is the UTC millisecond floor, and tail
// distinguishes the grid point from *any* positive sub-millisecond remainder.
// PHP truncates format('v') even for inputs with more than six digits.
function windowRounding() {
  const { body } = phpMethod('rest', 'Rest::parseWindowBound', ['raw'])
  const { pattern, offset, shift } = matchPhp(body, String.raw`
    if ($raw === null || $raw === '') return null;
    if (!is_string($raw)) return false;
    if (!preg_match($__pattern, $raw, $parts)) { return false; }
    try {
      $utc = new \DateTimeZone('UTC');
      $dt = new \DateTimeImmutable($raw, $utc);
      $errors = \DateTimeImmutable::getLastErrors();
      if ($errors && ($errors['warning_count'] || $errors['error_count'])) return false;
      $dt = $dt->setTimezone($utc);
      if (preg_match('/[1-9]/', substr($parts[1] ?? '', $__offset) ?: '')) {
        $dt = $dt->modify($__shift);
      }
      $bound = $dt->format('Y-m-d\\TH:i:s.v\\Z');
      return strlen($bound) === 24 ? $bound : false;
    } catch (\Throwable $e) { return false; }
  `)
  // This grammar has a single capturing group, the decimal second digits.
  assert.equal(literal(pattern), String.raw`/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.(\d+))?)?(?:Z|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)?)?$/iD`)
  assert.equal(expression(offset, {}), '3')
  const [, step] = /^\+([1-9]\d*) milliseconds?$/.exec(literal(shift))
  const bound = '(ite tail (+ whole ' + step + ') whole)'
  return {
    name: 'WordPress millisecond comparisons preserve arbitrary fractional window endpoints',
    variables: { whole: 'Int', tail: 'Bool', observed: 'Int' },
    actual: '(and (= (>= observed ' + bound + ') (or (> observed whole) (and (= observed whole) (not tail))))'
      + ' (= (< observed ' + bound + ') (or (< observed whole) (and (= observed whole) tail))))',
    expected: 'true',
  }
}

function recording() {
  const record = phpMethod('recorder', 'Recorder::record', ['server', 'status'])
  assert.equal(literal(record.constants.get('TABLE')), 'canonry_traffic_events')
  const fields = Object.keys(projection).slice(1)
  const input = { observed_at: 'observedAt', query_string: 'queryString', user_agent: 'userAgent', remote_ip: 'remoteIp' }
  const columns = fields.map(key => "'" + key + "' => $" + (input[key] ?? key))
  const formats = fields.map(key => projection[key].endsWith('int') ? "'%d'" : "'%s'")
  matchPhp(record.body, `
    $uri = self::stringOrNull($server['REQUEST_URI'] ?? null);
    if ($uri === null) return;
    [$path, $queryString] = self::splitUri($uri);
    if (!self::shouldRecord($server, $path)) return;
    $method = self::stringOrNull($server['REQUEST_METHOD'] ?? null);
    $host = self::stringOrNull($server['HTTP_HOST'] ?? null);
    $userAgent = self::stringOrNull($server['HTTP_USER_AGENT'] ?? null);
    $referer = self::stringOrNull($server['HTTP_REFERER'] ?? null);
    $remoteIp = ClientIp::resolve($server, Plugin::trustProxy());
    $observedAt = self::nowIsoUtc();
    global $wpdb;
    $table = $wpdb->prefix . self::TABLE;
    $wpdb->insert($table, [${columns.join(',')}], [${formats.join(',')}]);
  `)
  const split = phpMethod('recorder', 'Recorder::splitUri', ['uri'])
  const { length, start } = matchPhp(split.body, `
    $qPos = strpos($uri, '?');
    if ($qPos === false) { return [$uri, null]; }
    $path = substr($uri, 0, $__length);
    $q = substr($uri, $__start);
    return [$path, $q === '' ? null : $q];
  `)
  const guard = phpMethod('recorder', 'Recorder::shouldRecord', ['server', 'path'])
  const { admin, rest, method } = matchPhp(guard.body, `
    if ($path === '') return false;
    if (strpos($path, $__admin) !== false) return false;
    if (strpos($path, $__rest) !== false) return false;
    if (defined('DOING_AJAX') && DOING_AJAX) return false;
    $method = strtoupper((string) ($server['REQUEST_METHOD'] ?? ''));
    if ($method !== '' && $method !== $__method) return false;
    return true;
  `)
  const [adminPart, restPart, verb] = [admin, rest, method].map(node => {
    const value = literal(node)
    assert.match(value, /^[a-z_/-]+$/i)
    return JSON.stringify(value)
  })
  const values = { qPos: 'prefix' }
  return [{
    name: 'WordPress splits at the first delimiter without logging query bytes as path',
    variables: { prefix: 'Int', suffix: 'Int' },
    actual: '(=> (and (>= prefix 0) (>= suffix 0)) (and (= ' + expression(length, values)
      + ' prefix) (= (- (+ prefix 1 suffix) ' + expression(start, values) + ') suffix)))',
    expected: 'true',
  }, {
    name: 'WordPress traffic eligibility on the isolated path',
    variables: { path: 'String', method: 'String', ajax: 'Bool' },
    actual: `(not (or (= path "") (str.contains path ${adminPart}) (str.contains path ${restPart}) ajax
      (and (distinct method "") (distinct method ${verb}))))`,
    expected: `(and (> (str.len path) 0) (or (= method "GET") (= method "")) (not ajax)
      (not (str.contains path "/wp-admin/")) (not (str.contains path "/wp-json/canonry/")))`,
  }]
}
