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
        $expected = $request->get_header('X-Canonry-Expected-Modified');
        $guardedCreate = $request->get_route() === '/wp/v2/posts'
            && ($reference !== null || $request->get_header('X-Canonry-Unreferenced') === '1');
        $guardedUpdate = $expected !== null && preg_match('#^/wp/v2/posts/[1-9][0-9]*$#D', $request->get_route());
        if (!$guardedCreate && !$guardedUpdate) {
            return $result;
        }

        global $wpdb;
        $lock = 'canonry_post_write_lock';
        $owner = self::acquire($lock);
        if ($owner === null) {
            return new \WP_Error('canonry_unknown_outcome', 'Could not obtain the WordPress post write lock.', ['status' => 503]);
        }

        try {
            $guard = $guardedCreate
                ? self::checkCreate($request, $reference)
                : self::checkUpdate($request, $expected);
            if ($guard !== null) {
                return $guard;
            }
            return call_user_func($handler['callback'], $request);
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

    private static function checkUpdate(\WP_REST_Request $request, string $expected)
    {
        global $wpdb;
        $id = (int) $request['id'];
        $post = $wpdb->get_row($wpdb->prepare(
            "SELECT post_status, post_modified, post_modified_gmt FROM $wpdb->posts WHERE ID = %d AND post_type = 'post'",
            $id
        ));
        if (!$post || $post->post_status !== 'draft') {
            return self::conflict('WordPress post must be a draft before it can be updated.');
        }
        // Core synthesizes the REST UTC value for drafts with a zero GMT date.
        $modified = $post->post_modified_gmt === '0000-00-00 00:00:00'
            ? get_gmt_from_date($post->post_modified)
            : $post->post_modified_gmt;
        if (str_replace(' ', 'T', $modified) . '.000Z' !== $expected) {
            return self::conflict('The post changed. Read it again before updating it.');
        }
        if ($request->has_param('slug') && !self::slugAvailable((string) $request['slug'], $id)) {
            return self::conflict('This slug is already in use.');
        }
        return null;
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
