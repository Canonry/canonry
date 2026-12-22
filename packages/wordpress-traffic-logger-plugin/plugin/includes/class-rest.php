<?php
/**
 * REST endpoint: GET /wp-json/canonry/v1/events.
 *
 * Auth: Application Password via Basic auth. WP's normal REST stack
 * authenticates the request before this controller runs (via
 * wp_authenticate_application_password); we only check the final capability.
 * That keeps the surface honest — a stolen Application Password still requires
 * a manage_options-capable user to be useful.
 *
 * Pagination: ascending `(observed_at, id)`. Cursor is `base64(JSON({ts,id}))`.
 * Returning an opaque blob means callers can't construct fake cursors offline
 * and skip ahead; they can only continue from a real next_cursor we emitted.
 */

declare(strict_types=1);

namespace Canonry\TrafficLogger;

final class Rest {
    public const REST_NAMESPACE = 'canonry/v1';
    public const ROUTE = '/events';
    public const DEFAULT_LIMIT = 500;
    public const MAX_LIMIT = 1000;

    public static function register(): void {
        register_rest_route(self::REST_NAMESPACE, self::ROUTE, [
            'methods'             => 'GET',
            'callback'            => ['\\Canonry\\TrafficLogger\\Rest', 'handleList'],
            'permission_callback' => ['\\Canonry\\TrafficLogger\\Rest', 'checkPermission'],
            'args' => [
                'limit'  => ['type' => 'integer', 'required' => false],
                'cursor' => ['type' => 'string',  'required' => false],
                // Window filter: ISO 8601 timestamps. `since` is INCLUSIVE,
                // `until` is EXCLUSIVE, so adjacent backfill windows tile
                // without overlap or gap. Both are optional and can combine
                // with `cursor` for pagination inside the window.
                'since'  => ['type' => 'string',  'required' => false],
                'until'  => ['type' => 'string',  'required' => false],
            ],
        ]);
    }

    public static function checkPermission(\WP_REST_Request $request) {
        if (function_exists('current_user_can') && current_user_can('manage_options')) {
            return true;
        }
        return new \WP_Error(
            'rest_forbidden',
            'Authentication required (manage_options).',
            ['status' => function_exists('rest_authorization_required_code') ? rest_authorization_required_code() : 401]
        );
    }

    /**
     * Tell a fronting page cache not to store this endpoint's response.
     * The events feed is authenticated and per-request; a cached copy
     * silently freezes the traffic the canonry sync reads. WordPress already
     * sends `Cache-Control: no-cache` for an authenticated REST request, but
     * page caches key on the URL and ignore it, so the common ones are
     * signalled explicitly. The canonry pull adapter also appends a unique
     * cache-buster param as a second line of defense.
     */
    private static function disablePageCache(): void {
        // LiteSpeed Cache plugin: its documented per-request opt-out action.
        if (function_exists('do_action')) {
            do_action('litespeed_control_set_nocache', 'canonry traffic events endpoint is per-request');
        }
        // W3 Total Cache / WP Super Cache / WP Rocket / Batcache honor this.
        if (!defined('DONOTCACHEPAGE')) {
            define('DONOTCACHEPAGE', true);
        }
        // LiteSpeed at the web-server level reads this response header.
        if (!headers_sent()) {
            header('X-LiteSpeed-Cache-Control: no-cache');
        }
    }

    public static function handleList(\WP_REST_Request $request) {
        self::disablePageCache();

        $limitRaw = $request->get_param('limit');
        $limit = self::clampLimit($limitRaw);
        $cursorRaw = $request->get_param('cursor');

        $cursor = null;
        if ($cursorRaw !== null && $cursorRaw !== '') {
            $cursor = self::decodeCursor((string) $cursorRaw);
            if ($cursor === null) {
                return new \WP_Error(
                    'invalid_cursor',
                    'Cursor is not a valid canonry traffic-logger cursor.',
                    ['status' => 400]
                );
            }
        }

        $sinceRaw = $request->get_param('since');
        $untilRaw = $request->get_param('until');
        $since = self::parseWindowBound($sinceRaw);
        if ($since === false) {
            return new \WP_Error(
                'invalid_since',
                '`since` must be an ISO 8601 timestamp.',
                ['status' => 400]
            );
        }
        $until = self::parseWindowBound($untilRaw);
        if ($until === false) {
            return new \WP_Error(
                'invalid_until',
                '`until` must be an ISO 8601 timestamp.',
                ['status' => 400]
            );
        }

        global $wpdb;
        $table = $wpdb->prefix . Recorder::TABLE;

        // Fetch limit+1 so we can tell `has_more` without a second COUNT round-trip.
        $fetch = $limit + 1;

        // Compose the WHERE clause. Cursor + window filters are independent
        // and both narrow the result set; building the SQL by appending AND
        // clauses keeps the cursor (observed_at, id) keyset semantics intact
        // because the window predicates apply to the same `observed_at`
        // column already used by the cursor walk.
        $whereParts = [];
        $whereArgs  = [];
        if ($cursor !== null) {
            $whereParts[] = '((observed_at > %s) OR (observed_at = %s AND id > %d))';
            $whereArgs[] = $cursor['ts'];
            $whereArgs[] = $cursor['ts'];
            $whereArgs[] = (int) $cursor['id'];
        }
        if ($since !== null) {
            // Lower bound INCLUSIVE so a window that starts at second N
            // captures the row written at second N (typical when the caller
            // hands back the previous window's `until` as the next window's
            // `since`).
            $whereParts[] = 'observed_at >= %s';
            $whereArgs[] = $since;
        }
        if ($until !== null) {
            // Upper bound EXCLUSIVE so [since, until) tiles cleanly with the
            // next [until, ...) window without double-counting the boundary
            // row.
            $whereParts[] = 'observed_at < %s';
            $whereArgs[] = $until;
        }
        $whereClause = $whereParts === [] ? '' : ('WHERE ' . implode(' AND ', $whereParts) . ' ');

        $sql = $wpdb->prepare(
            "SELECT id, observed_at, method, host, path, query_string, status, user_agent, remote_ip, referer "
            . "FROM {$table} "
            . $whereClause
            . "ORDER BY observed_at ASC, id ASC "
            . "LIMIT %d",
            ...array_merge($whereArgs, [$fetch])
        );

        $rows = $wpdb->get_results($sql, ARRAY_A) ?: [];

        $hasMore = count($rows) > $limit;
        if ($hasMore) {
            $rows = array_slice($rows, 0, $limit);
        }

        $events = array_map([self::class, 'serializeRow'], $rows);

        $nextCursor = null;
        if ($hasMore && !empty($rows)) {
            $last = $rows[count($rows) - 1];
            $nextCursor = self::encodeCursor((string) $last['observed_at'], (int) $last['id']);
        }

        return new \WP_REST_Response([
            'events'      => $events,
            'next_cursor' => $nextCursor,
            'has_more'    => $hasMore,
            'site'        => [
                'url'             => function_exists('home_url') ? home_url() : null,
                'plugin_version'  => Plugin::VERSION,
                'anonymous_id'    => Plugin::anonymousId(),
            ],
        ], 200);
    }

    /** @param array<string,mixed> $row */
    private static function serializeRow(array $row): array {
        return [
            'id'             => (int) $row['id'],
            'observed_at'    => (string) $row['observed_at'],
            'method'         => $row['method'] !== null ? (string) $row['method'] : null,
            'host'           => $row['host'] !== null ? (string) $row['host'] : null,
            'path'           => (string) $row['path'],
            'query_string'   => $row['query_string'] !== null ? (string) $row['query_string'] : null,
            'status'         => $row['status'] !== null ? (int) $row['status'] : null,
            'user_agent'     => $row['user_agent'] !== null ? (string) $row['user_agent'] : null,
            'remote_ip'      => $row['remote_ip'] !== null ? (string) $row['remote_ip'] : null,
            'referer'        => $row['referer'] !== null ? (string) $row['referer'] : null,
        ];
    }

    private static function clampLimit($raw): int {
        if ($raw === null || $raw === '') return self::DEFAULT_LIMIT;
        $n = is_numeric($raw) ? (int) $raw : self::DEFAULT_LIMIT;
        if ($n < 1) return self::DEFAULT_LIMIT;
        if ($n > self::MAX_LIMIT) return self::MAX_LIMIT;
        return $n;
    }

    /**
     * Parse an optional ISO 8601 timestamp window bound. Returns:
     *   - null  if the param is absent/empty (no bound)
     *   - false on invalid input (caller should emit 400)
     *   - string on success in the same sortable UTC format as stored rows
     *
     * @return null|false|string
     */
    private static function parseWindowBound($raw) {
        if ($raw === null || $raw === '') return null;
        if (!is_string($raw)) return false;
        // PHP also accepts relative dates and silently rolls invalid calendar
        // dates forward. Neither is a stable boundary for a paginated walk.
        if (!preg_match('/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.(\d+))?)?(?:Z|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)?)?$/iD', $raw, $parts)) {
            return false;
        }
        try {
            $utc = new \DateTimeZone('UTC');
            $dt = new \DateTimeImmutable($raw, $utc);
            $errors = \DateTimeImmutable::getLastErrors();
            if ($errors && ($errors['warning_count'] || $errors['error_count'])) return false;
            $dt = $dt->setTimezone($utc);
            // On a millisecond grid both >= since and < until compare against
            // the ceiling. Check the source digits even beyond PHP microseconds.
            if (preg_match('/[1-9]/', substr($parts[1] ?? '', 3) ?: '')) {
                $dt = $dt->modify('+1 millisecond');
            }
            $bound = $dt->format('Y-m-d\\TH:i:s.v\\Z');
            return strlen($bound) === 24 ? $bound : false;
        } catch (\Throwable $e) {
            return false;
        }
    }

    private static function encodeCursor(string $observedAt, int $id): string {
        $payload = json_encode(['ts' => $observedAt, 'id' => $id]);
        // Use unpadded base64url so the cursor survives in query strings without escaping.
        return rtrim(strtr(base64_encode($payload), '+/', '-_'), '=');
    }

    /** @return array{ts:string,id:int}|null */
    private static function decodeCursor(string $raw): ?array {
        // base64url -> standard base64 round-trip.
        $b = strtr($raw, '-_', '+/');
        $pad = strlen($b) % 4;
        if ($pad !== 0) {
            $b .= str_repeat('=', 4 - $pad);
        }
        $decoded = base64_decode($b, true);
        if ($decoded === false) return null;
        $obj = json_decode($decoded, true);
        if (!is_array($obj)) return null;
        if (!isset($obj['ts']) || !is_string($obj['ts'])) return null;
        if (!isset($obj['id']) || !is_int($obj['id'])) return null;
        return ['ts' => $obj['ts'], 'id' => $obj['id']];
    }
}

// WP defines ARRAY_A as 'ARRAY_A'; provide a default so the plugin file loads
// in environments (tests, MU bootstrap) that haven't constants loaded yet.
if (!defined('ARRAY_A')) {
    define('ARRAY_A', 'ARRAY_A');
}
