<?php
/**
 * Plugin Name: Canonry Post References
 * Description: Registers and guards caller references on native WordPress post REST requests.
 * Requires PHP: 7.4
 * Author: Canonry
 * License: MIT
 */

declare(strict_types=1);

namespace Canonry\WordPress;

if (!defined('ABSPATH')) {
    return;
}

final class PostReferences
{
    private const META = '_canonry_reference';
    private const FIELDS = ['title', 'slug', 'content', 'excerpt', 'categories', 'tags', 'author', 'featured_media'];

    public static function registerMeta(): void
    {
        register_post_meta('post', self::META, [
            'type' => 'string',
            'single' => true,
            'show_in_rest' => [
                'schema' => [
                    'context' => ['edit'],
                    'maxLength' => 200,
                ],
            ],
            'auth_callback' => static function ($allowed, $key, $postId, $userId): bool {
                return user_can($userId, 'edit_post', $postId);
            },
        ]);
    }

    public static function collectionParams(array $params): array
    {
        $params['canonry_reference'] = [
            'description' => 'Find a post by its Canonry reference. Requires edit context.',
            'type' => 'string',
            'minLength' => 1,
            'maxLength' => 200,
        ];
        return $params;
    }

    public static function filterCollection(array $args, \WP_REST_Request $request): array
    {
        if (!$request->has_param('canonry_reference')) {
            return $args;
        }
        if ($request['context'] !== 'edit' || !current_user_can('edit_posts')) {
            $args['post__in'] = [0];
            return $args;
        }
        $args['meta_query'][] = [
            'key' => self::META,
            'value' => $request['canonry_reference'],
            'type' => 'BINARY',
        ];
        return $args;
    }

    public static function dispatch($result, \WP_REST_Request $request, string $route, array $handler)
    {
        if ($result !== null || $request->get_method() !== 'POST') {
            return $result;
        }

        $meta = $request['meta'];
        $value = is_array($meta) ? ($meta[self::META] ?? null) : null;
        // The block editor may submit the registered empty default.
        $reference = is_string($value) && $value !== '' ? $value : null;
        $guardedCreate = $request->get_route() === '/wp/v2/posts'
            && ($reference !== null || $request->get_header('X-Canonry-Unreferenced') === '1');
        if (!$guardedCreate) {
            return $result;
        }

        return self::withSlugLock(static function () use ($request, $reference, $handler) {
            $guard = self::checkCreate($request, $reference);
            if ($guard !== null) {
                return $guard;
            }
            return call_user_func($handler['callback'], $request);
        });
    }

    private static function withSlugLock(callable $write)
    {
        global $wpdb;
        $lock = 'canonry_post_write_lock';
        $owner = self::acquire($lock);
        if ($owner === null) {
            return new \WP_Error('canonry_unknown_outcome', 'Could not obtain the WordPress post write lock.', ['status' => 503]);
        }

        try {
            return $write();
        } finally {
            $wpdb->delete($wpdb->options, ['option_name' => $lock, 'option_value' => $owner]);
        }
    }

    private static function insertOption(string $name, string $value): bool
    {
        global $wpdb;
        $previous = $wpdb->suppress_errors(true);
        try {
            return $wpdb->insert($wpdb->options, [
                'option_name' => $name,
                'option_value' => $value,
                'autoload' => 'no',
            ]) === 1;
        } finally {
            $wpdb->suppress_errors($previous);
        }
    }

    private static function acquire(string $lock): ?string
    {
        global $wpdb;
        // The unique option name gives us an atomic claim on both native
        // MySQL and SQLite-backed WordPress. Only replace an expired claim.
        $token = bin2hex(random_bytes(16));
        for ($attempt = 0; $attempt < 30; $attempt++) {
            $now = time();
            $owner = sprintf('%010d:%s', $now + 300, $token);
            if (self::insertOption($lock, $owner) || $wpdb->query($wpdb->prepare(
                "UPDATE $wpdb->options SET option_value = %s WHERE option_name = %s AND option_value < %s",
                $owner,
                $lock,
                sprintf('%010d:', $now)
            )) === 1) {
                return $owner;
            }
            usleep(100000);
        }
        return null;
    }

    private static function checkCreate(\WP_REST_Request $request, $reference)
    {
        global $wpdb;
        $slug = sanitize_title((string) $request['slug']);
        if ($request['status'] !== 'draft' || $slug === '' || $slug !== $request['slug']) {
            return new \WP_Error('canonry_invalid_post', 'Provide a canonical slug and draft status.', ['status' => 400]);
        }

        if ($reference !== null) {
            // Compare bytes so references with distinct case remain distinct
            // under WordPress's typically case-insensitive database collation.
            $matches = $wpdb->get_col($wpdb->prepare(
                "SELECT DISTINCT posts.ID FROM $wpdb->posts posts
                JOIN $wpdb->postmeta meta ON posts.ID = meta.post_id
                WHERE posts.post_type = 'post' AND meta.meta_key = %s
                AND CAST(meta.meta_value AS BINARY) = %s LIMIT 2",
                self::META,
                $reference
            ));
            if (count($matches) > 1) {
                return self::conflict('Multiple posts already have this reference.');
            }
            if (count($matches) === 1) {
                $id = (int) $matches[0];
                if (!current_user_can('edit_post', $id)) {
                    return self::conflict('This reference is already in use.');
                }
                return new \WP_REST_Response(['id' => $id], 200, ['X-Canonry-Adopted' => '1']);
            }
        }

        if (!self::slugAvailable($slug, 0)) {
            return self::conflict('This slug is already in use.');
        }
        if ($reference === null) {
            return null;
        }

        // Keep a durable reservation even if the native callback stops between
        // inserting the post and storing its meta. A later request can recover
        // the post by its reference, but cannot create a second one.
        $reservation = 'canonry_post_reference_' . hash('sha256', $reference);
        if (!self::insertOption($reservation, '1')) {
            return new \WP_Error(
                'canonry_unknown_outcome',
                'This reference could not be reserved. Check the post before attempting another write.',
                ['status' => 503]
            );
        }
        return null;
    }

    /** Bind the revision to the fields actually returned in edit context, including same-second changes. */
    public static function revision($response, $post, $request)
    {
        if ($request['context'] !== 'edit' || !current_user_can('edit_post', $post->ID)) {
            return $response;
        }
        $data = $response->get_data();
        if (!isset($data['title']['raw'], $data['content']['raw'], $data['excerpt']['raw'],
            $data['slug'], $data['status'], $data['categories'], $data['tags'], $data['author'], $data['featured_media'])) {
            return $response;
        }
        $data['canonry_revision'] = hash('sha256', serialize([
            get_site_url(), $post->ID, $data['status'], $data['modified_gmt'] ?? null, $data['slug'],
            $data['title']['raw'], $data['content']['raw'], $data['excerpt']['raw'],
            $data['categories'], $data['tags'], $data['author'], $data['featured_media'],
            $data['meta'][self::META] ?? '',
        ]));
        $response->set_data($data);
        return $response;
    }

    public static function registerDraftRoute(): void
    {
        register_rest_route('canonry/v1', '/drafts', [
            'methods' => 'POST',
            'permission_callback' => static function (): bool {
                return current_user_can(get_post_type_object('post')->cap->create_posts);
            },
            'callback' => [self::class, 'createDraft'],
        ]);
        register_rest_route('canonry/v1', '/drafts/(?P<id>[1-9][0-9]*)', [
            'methods' => 'POST',
            'permission_callback' => static function ($request): bool {
                return current_user_can('edit_post', (int) $request->get_url_params()['id']);
            },
            'callback' => [self::class, 'updateDraft'],
        ]);
    }

    /** A referenced create must never reach core when this module has been disabled. */
    public static function createDraft(\WP_REST_Request $request)
    {
        $fields = $request->get_json_params();
        $reference = $fields['meta'][self::META] ?? null;
        if (!is_string($reference) || trim($reference) === '' || ($fields['status'] ?? '') !== 'draft' ||
            array_diff(array_keys($fields), self::FIELDS, ['status', 'meta']) ||
            array_keys($fields['meta']) !== [self::META]) {
            return new \WP_Error('canonry_invalid_draft', 'Supply a draft and caller reference.', ['status' => 400]);
        }
        $create = new \WP_REST_Request('POST', '/wp/v2/posts');
        $create->set_body_params($fields);
        $create->set_param('context', 'edit');
        return rest_do_request($create);
    }

    public static function updateDraft(\WP_REST_Request $request)
    {
        $id = (int) $request->get_url_params()['id'];
        $expected = $request->get_header('X-Canonry-Revision');
        $fields = $request->get_json_params();
        if (!$expected || !$fields || !is_array($fields) || array_diff(array_keys($fields), self::FIELDS)) {
            return new \WP_Error('canonry_invalid_edit', 'Supply a reviewed revision and draft fields.', ['status' => 400]);
        }

        $write = static function () use ($id, $expected, $fields) {
            return self::saveDraft($id, $expected, $fields);
        };
        // Draft slugs are not unique in core. Check and commit renames under
        // the same site lock as creates, before taking any database locks.
        return isset($fields['slug']) ? self::withSlugLock($write) : $write();
    }

    private static function saveDraft(int $id, string $expected, array $fields)
    {
        global $wpdb;
        // Normal editor saves take the same row lock when updating wp_posts. Never fall
        // back to a native unguarded POST on installations without transactional storage.
        $tables = $wpdb->get_var($wpdb->prepare(
            "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME IN (%s, %s, %s) AND ENGINE = 'InnoDB'",
            $wpdb->posts, $wpdb->postmeta, $wpdb->term_relationships
        ));
        if ((int) $tables !== 3 || $wpdb->query('START TRANSACTION') === false) {
            return self::conflict('This site cannot safely lock a draft for editing.');
        }
        $committed = false;
        try {
            $status = $wpdb->get_var($wpdb->prepare(
                "SELECT post_status FROM $wpdb->posts WHERE ID = %d AND post_type = 'post' FOR UPDATE", $id
            ));
            if ($status !== 'draft') {
                return self::conflict('WordPress post must be a draft before it can be updated.');
            }
            if ($wpdb->query($wpdb->prepare("SELECT meta_id FROM $wpdb->postmeta WHERE post_id = %d FOR UPDATE", $id)) === false ||
                $wpdb->query($wpdb->prepare("SELECT term_taxonomy_id FROM $wpdb->term_relationships WHERE object_id = %d FOR UPDATE", $id)) === false) {
                return self::conflict('Could not lock draft metadata.');
            }
            // The permission callback may already have cached a pre-lock version.
            clean_post_cache($id);
            $path = '/wp/v2/posts/' . $id;
            $read = new \WP_REST_Request('GET', $path);
            $read->set_param('context', 'edit');
            $current = rest_do_request($read);
            $data = $current->get_data();
            if ($current->is_error() || ($data['status'] ?? '') !== 'draft' ||
                !hash_equals($data['canonry_revision'] ?? '', $expected)) {
                return self::conflict('The post changed. Read it again before updating it.');
            }
            if (isset($fields['slug']) && !self::slugAvailable((string) $fields['slug'], $id)) {
                return self::conflict('This slug is already in use.');
            }

            // Keep core's edit checks, sanitization and hooks inside the transaction.
            $write = new \WP_REST_Request('POST', $path);
            $write->set_body_params($fields);
            $result = rest_do_request($write);
            if ($result->is_error()) {
                return $result;
            }
            // Core can return success after ignoring a failed featured media update.
            // Verify the saved draft before committing any part of the edit.
            clean_post_cache($id);
            $saved = rest_do_request($read)->get_data();
            if (($saved['status'] ?? '') !== 'draft' ||
                ($saved['meta'][self::META] ?? '') !== ($data['meta'][self::META] ?? '')) {
                return self::conflict('The saved draft status or reference changed.');
            }
            foreach (self::FIELDS as $field) {
                $actual = $saved[$field] ?? null;
                $previous = $data[$field] ?? null;
                if (in_array($field, ['title', 'excerpt', 'content'], true)) {
                    $actual = $actual['raw'] ?? null;
                    $previous = $previous['raw'] ?? null;
                }
                $value = $fields[$field] ?? $previous;
                if (in_array($field, ['categories', 'tags'], true) && is_array($actual) && is_array($value)) {
                    $value = array_unique($value);
                    sort($actual);
                    sort($value);
                }
                if ($actual !== $value) {
                    return self::conflict('WordPress did not save the requested fields. The draft edit was rolled back.');
                }
            }
            if ($wpdb->query('COMMIT') === false) {
                return new \WP_Error('canonry_unknown_outcome', 'Check the draft before retrying.', ['status' => 503]);
            }
            $committed = true;
            return new \WP_REST_Response(['id' => $id]);
        } finally {
            if (!$committed) {
                $wpdb->query('ROLLBACK');
            }
            clean_post_cache($id);
        }
    }

    private static function slugAvailable(string $slug, int $postId): bool
    {
        global $wpdb;
        return !$wpdb->get_var($wpdb->prepare(
            "SELECT ID FROM $wpdb->posts WHERE post_type IN ('post', 'attachment') AND post_name = %s AND ID <> %d LIMIT 1",
            $slug,
            $postId
        ));
    }

    private static function conflict(string $message): \WP_Error
    {
        return new \WP_Error('canonry_conflict', $message, ['status' => 409]);
    }
}

add_action('init', [PostReferences::class, 'registerMeta']);
add_filter('rest_post_collection_params', [PostReferences::class, 'collectionParams']);
add_filter('rest_post_query', [PostReferences::class, 'filterCollection'], 10, 2);
add_filter('rest_dispatch_request', [PostReferences::class, 'dispatch'], 100, 4);
add_filter('rest_prepare_post', [PostReferences::class, 'revision'], 100, 3);
add_action('rest_api_init', [PostReferences::class, 'registerDraftRoute']);
