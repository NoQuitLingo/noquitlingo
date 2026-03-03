# Plugin/Sources API v1 (Field-Level)

## Plugins

### `GET /api/plugins/discover`

- `version` (int): discover payload version.
- `plugins[]`:
  - `plugin_key` (string)
  - `name` (string)
  - `description` (string, optional)
  - `repo` (string, optional)
  - `is_official` (boolean)
  - `capabilities[]` (string)
  - `latest_release` (object, optional)
    - `version` (string)
    - `distribution` (`manifest-only|package`)
  - `installed_version` (string, optional)

### `POST /api/plugins/install`

- Request:
  - `plugin_key` (string, required)
  - `version` (string, optional; defaults to latest)
- Response:
  - `plugin_key` (string)
  - `installed_version` (string)
  - `capabilities[]` (string)

### `GET /api/plugins/installed`

- `items[]`:
  - `plugin_key` (string)
  - `name` (string)
  - `version` (string)
  - `capabilities[]` (string)
  - `is_official` (boolean)

## Sources

### `POST /api/sources`

- Request:
  - `plugin_key` (string)
  - `display_name` (string)
  - `config` (object)
  - `plugin_version` (string, optional)
  - `sync_policy` (object, optional)
- Response: `SourceInstanceView`

### `GET /api/sources`

- Response: `items[]: SourceInstanceView`

### `GET /api/sources/{source_id}`

- Response: `SourceInstanceView`

### Source Actions

- `POST /api/sources/{source_id}/test`
- `POST /api/sources/{source_id}/activate`
- `POST /api/sources/{source_id}/disable`
- `POST /api/sources/{source_id}/sync`

All action responses:

- `source_id` (string)
- `status` (`draft|testing|active|degraded|disabled`)
- `detail` (string)

### `GET /api/sources/{source_id}/collections`

- Response:
  - `source_id` (string)
  - `collections[]` (connector-defined objects)

### `GET /api/sources/{source_id}/items?collection_id=...`

- Response:
  - `source_id` (string)
  - `collection_id` (string | null)
  - `items[]` (`ContentItem`)

### `POST /api/sources/{source_id}/resolve`

- Request:
  - `item_id` (string)
  - `resource` (object, optional; required in current implementation)
  - `options` (object, optional)
- Response:
  - `bundle` (`UnifiedBundle`)

### `GET /api/sources/{source_id}/asset/{asset_id}`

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
