# Source-First API v1 (Field-Level)

## Discover

### `GET /api/discover/sources`

- Query:
  - `q` (string, optional)
  - `refresh` (boolean, optional)
- Response:
  - `items[]`
    - `source_definition_id` (string)
    - `name` (string)
    - `description` (string, optional)
    - `source_type` (string, optional)
    - `connector_type` (string, optional)
    - `resource_domain` (string, optional)
    - `default_config` (object, optional)
    - `subscribed` (boolean)
    - `definition_version` (string, optional)
  - `registries[]`
    - `registry_id` (string)
    - `name` (string)
    - `url` (string)
    - `enabled` (boolean)
    - `builtin` (boolean)

## Source Registries

### `GET /api/source-registries`

- Response:
  - `items[]`
    - `registry_id` (string)
    - `name` (string)
    - `url` (string)
    - `enabled` (boolean)
    - `builtin` (boolean)

### `POST /api/source-registries`

- Request:
  - `url` (string, required)
  - `name` (string, optional)

### `DELETE /api/source-registries/{registry_id}`

- Response:
  - `registry_id` (string)
  - `detail` (string)

## Reading Sources

### `POST /api/reading-sources/subscribe`

- Request:
  - `source_definition_id` (string, required)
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
    - `source_definition_id` (string)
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

- Query:
  - `q` (string, optional)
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

### `GET /api/reading-sources/search-books?q=...`

- Query:
  - `q` (string, required)
  - `limit` (number, optional, default 50, max 200)
- Response:
  - `items[]`
    - `source_id` (string)
    - `source_name` (string)
    - `book` (object)
  - `truncated` (boolean)

## Error Codes (detail)

- `SOURCE_DEFINITION_NOT_FOUND`
- `SOURCE_DEFINITION_SIGNATURE_INVALID`
- `SOURCE_DEFINITION_VERSION_INCOMPATIBLE`
- `SOURCE_DEFINITION_CAPABILITY_MISSING`
- `SOURCE_DEFINITION_CHECKSUM_MISMATCH`
- `SOURCE_CONFIG_INVALID`
- `SOURCE_NOT_FOUND`
- `ASSET_FORBIDDEN`
- `RESOURCE_UNSUPPORTED`
