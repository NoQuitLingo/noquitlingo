# Source-First API v1 (Field-Level)

## Discover

### `GET /api/discover/sources`

- Response:
  - `items[]`
    - `catalog_source_id` (string)
    - `name` (string)
    - `description` (string, optional)
    - `source_type` (string, optional)
    - `default_config` (object, optional)
    - `subscribed` (boolean)
    - `installed_version` (string, optional)

## Reading Sources

### `POST /api/reading-sources/subscribe`

- Request:
  - `catalog_source_id` (string, required)
  - `display_name` (string, optional)
  - `config_override` (object, optional)
    - GitHub source supports optional `index_url` in `config_override` for JSON-index-based listing/update.
- Response:
  - `source_id` (string)
  - `name` (string)
  - `status` (string)

### `GET /api/reading-sources`

- Response:
  - `items[]`
    - `source_id` (string)
    - `name` (string)
    - `source_type` (string)
    - `status` (string)
    - `last_sync_at` (string | null)

### `POST /api/reading-sources/{source_id}/refresh`

- Response:
  - `source_id` (string)
  - `detail` (string)
  - `stats` (object)

### `DELETE /api/reading-sources/{source_id}`

- Response:
  - `source_id` (string)
  - `detail` (string)

## Books and Bundle

### `GET /api/reading-sources/{source_id}/books`

- Response:
  - `source_id` (string)
  - `items[]`
    - `book_id` (string)
    - `title` (string)
    - `collection_id` (string)
    - `media_type` (string)

### `GET /api/reading-sources/{source_id}/books/{book_id}/units`

- Response:
  - `source_id` (string)
  - `book_id` (string)
  - `items[]`
    - `unit_id` (string)
    - `title` (string)

### `GET /api/reading-sources/{source_id}/bundle?book_id=...&unit_id=...`

- Response:
  - `bundle` (`UnifiedBundle`)

### `GET /api/reading-sources/{source_id}/asset/{asset_id}`

- Response: proxied binary stream
- Security: `asset_id` contains HMAC signature bound to `source_id`

## Error Codes (detail)

- `PLUGIN_NOT_INSTALLED`
- `PLUGIN_NOT_WHITELISTED`
- `PLUGIN_SIGNATURE_INVALID`
- `PLUGIN_VERSION_INCOMPATIBLE`
- `SOURCE_CONFIG_INVALID`
- `SOURCE_NOT_FOUND`
- `ASSET_FORBIDDEN`
- `RESOURCE_UNSUPPORTED`
