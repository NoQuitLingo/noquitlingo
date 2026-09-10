# Enhanced API Client

统一的 HTTP 客户端，基于原生 fetch API，提供便利方法、自动错误处理和 token 管理。

## Why Enhanced authFetch (Not Axios)

### 优势

1. **跨平台兼容** - 原生 fetch 在 Web 和 React Native 都原生支持
2. **流式响应支持** - 项目大量使用 SSE 和流式 LLM 输出，fetch 的 ReadableStream 更直接
3. **轻量级** - 无额外依赖，减少 bundle size
4. **TypeScript 友好** - 更简洁的类型定义
5. **完全掌控** - 代码在自己掌控中，可按需定制

### 对比 Axios

| 特性        | Enhanced authFetch | Axios           |
| ----------- | ------------------ | --------------- |
| Bundle Size | ~0KB (原生)        | ~13KB (gzipped) |
| 流式响应    | ✅ 原生支持        | ⚠️ 支持较弱     |
| RN 兼容性   | ✅ 原生支持        | ⚠️ 需要配置     |
| 自动 JSON   | ✅                 | ✅              |
| 拦截器      | ✅ (内置)          | ✅              |
| 请求取消    | ✅ AbortController | ✅ CancelToken  |
| 超时控制    | ✅                 | ✅              |

## Architecture

Auth runtime scope includes the account and normalized backend deployment path.
Current backend settings accept origins only; the cache identity can preserve a
base path but does not make path-prefixed deployments supported by all transports.
Changing that scope cancels the logical lifetime of pending login/refresh/profile
requests; late results must not persist tokens for the new account. Token methods
remain asynchronous.

Desktop Local-Only binds through Web `bindDesktopLocalAuthProfile` before
`AuthProvider` admits a local user. Its shared AuthService/cache identity is
`createCacheScope("http://desktop.local", "local:<profileId>")`, independent of
the managed/sidecar loopback port. The verified owned runtime supplies transport
routing; saved remote account origins/tokens must not override it. A tokenless
adapter leaves the remote account registry intact, disables token refresh/cookies,
and supplies only the local-profile header. HTTP, WebSocket, and resource URL
resolvers share that runtime; media fallbacks never attach saved remote tokens.
Unresolved/retired local runtimes fail closed. Leaving Local-Only restores normal
account-aware routing/storage, and runtime guards retire pending work across ABA
switches. Explicit offline audio follows this central scope, not a second identity.

`getCurrentUser()` distinguishes a confirmed invalid session (`null`) from a
temporary network/server failure (reject). Refresh is bounded to one reactive
retry, never recursive. A refresh transport failure must not be converted into an
anonymous request followed by a misleading 401.

The Python `UserResponse.id` wire contract is an integer, while client session
identities are canonical strings. Normalize positive safe integer IDs only at
the verified `/me` response boundary before publishing/storing the user. Keep
durable profile validation strict and match the canonical ID to the JWT subject;
do not silently coerce malformed IDs or accept noncanonical disk snapshots.
Authentication tests must include the generated integer-ID wire shape, not only
hand-authored string-ID fixtures.

Cached startup profiles have a separate 24-hour display lease scoped to the
account/backend. Restoration requires an intact token whose subject matches the
previously verified profile; decoding a token does not grant online authority.
Only successful `/auth/me` verification renews this lease. Read-cache hits do not.
Web/Desktop `AuthProvider` may publish this scoped profile before verification
finishes, while keeping an absolute expiry timer. Confirmed session expiry clears
protected display; transient failures do not renew the timer. Account removal uses
`removeAccountById` so its session snapshot and rebuildable read cache are cleared
without touching explicit downloads or event outboxes. Logout clears local tokens
before waiting for the remote logout request. Mobile store/root integration is
tracked in the implementation plan and must follow the same lease contract.
See [Client Read Cache](client-read-cache.md).

Cross-tab account registration/selection can arrive before its asynchronous
access/expiry/refresh token writes. A registry storage event must retire an old
scope immediately; coalesce the subsequent token events and retry bounded
admission when an anonymous tab gains a token without another scope change.
Reuse cached-profile lease/online verification rules, not token presence as
proof of authentication. Retired token reads must not clear a newer account,
and remote storage events must never replace a Desktop Local-Only profile.

```
┌─────────────────────────────────────────────────────────────┐
│  AuthService (packages/api/src/auth.ts)                     │
│  - authFetch(url, options) → Response (low-level)           │
│  - get<T>(url) → T (convenience)                            │
│  - post<T>(url, data) → T (convenience)                     │
│  - put<T>(url, data) → T (convenience)                      │
│  - delete<T>(url) → T (convenience)                         │
│  - patch<T>(url, data) → T (convenience)                    │
│  - getWithTimeout<T>(url, ms) → T                           │
│  - postWithTimeout<T>(url, data, ms) → T                    │
└─────────────────────────────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│  Token Management                                            │
│  - Proactive refresh (60s buffer)                           │
│  - Reactive retry on 401                                    │
│  - Cross-platform storage (TokenStorage interface)          │
└─────────────────────────────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│  Error Handling                                              │
│  - ApiError class with status code                          │
│  - is(status) - Check specific status                       │
│  - isClientError() - Check 4xx                              │
│  - isServerError() - Check 5xx                              │
└─────────────────────────────────────────────────────────────┘
```

## Key Files

| File                            | Description                 |
| ------------------------------- | --------------------------- |
| `packages/api/src/auth.ts`      | AuthService 核心实现        |
| `packages/api/src/storage.ts`   | Token 存储抽象层            |
| `apps/web/src/api/auth.js`      | Web 端重新导出              |
| `apps/web/src/api/client.js`    | Dictionary & Vocabulary API |
| `apps/web/src/api/podcast.js`   | Podcast API                 |
| `apps/web/src/api/audiobook.js` | Audiobook API               |

## Generated OpenAPI Types

The current FastAPI application is the only schema source. `scripts/generate-api-types.mjs` exports it through `scripts/export_openapi.py`, runs `openapi-typescript` once, and writes the same bytes to both committed destinations:

- `packages/api/src/schema.d.ts`
- `apps/web/src/types/schema.d.ts`

Rules:

- Run `pnpm gen:types` after backend route or Pydantic schema changes. `pnpm turbo gen:types` remains a compatibility entry and calls the same generator through the Web package.
- Run `pnpm check:api-types` to regenerate in memory and verify both committed files are current and byte-identical.
- Never hand-edit either declaration or generate only one destination.
- `tests/test_generated_api_schema_contract.py` and the `security-guardrails` workflow enforce freshness against the current backend, not merely equality between committed files.
- `apps/web/openapi.json` is an ignored local intermediate from the former Web-only command and is not a source of truth.

## Quick Start

### Basic Usage

```javascript
import { apiGet, apiPost, apiPut, apiDelete } from "@lumoralingo/api";

// GET request
const user = await apiGet("/api/user/profile");

// POST request
const result = await apiPost("/api/data", { name: "test", value: 123 });

// PUT request
const updated = await apiPut("/api/data/1", { name: "updated" });

// DELETE request
await apiDelete("/api/data/1");
```

### Error Handling

```javascript
import { apiGet, ApiError } from "@lumoralingo/api";

try {
  const data = await apiGet("/api/data");
} catch (error) {
  if (error instanceof ApiError) {
    console.log("Status:", error.status);

    if (error.is(404)) {
      console.log("Not found");
    }

    if (error.isClientError()) {
      console.log("Client error (4xx)");
    }
  }
}
```

### Request Cancellation

```javascript
import { apiGet } from "@lumoralingo/api";

const controller = new AbortController();

// Start request
const promise = apiGet("/api/data", { signal: controller.signal });

// Cancel request
controller.abort();
```

### Timeout Control

```javascript
import { authService } from "@lumoralingo/api";

// GET with 5 second timeout
const data = await authService.getWithTimeout("/api/data", 5000);

// POST with 10 second timeout
const result = await authService.postWithTimeout(
  "/api/data",
  { value: 123 },
  10000,
);
```

### Streaming Responses (SSE, Blobs)

For streaming responses, use the low-level `authFetch`:

```javascript
import { authFetch } from "@lumoralingo/api";

// Server-Sent Events (SSE)
const response = await authFetch("/api/stream");
const reader = response.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { value, done } = await reader.read();
  if (done) break;

  const chunk = decoder.decode(value, { stream: true });
  console.log("Received:", chunk);
}

// Blob download
const response = await authFetch("/api/file/download");
const blob = await response.blob();
```

### FormData Upload

```javascript
import { authFetch } from "@lumoralingo/api";

const formData = new FormData();
formData.append("file", fileInput.files[0]);

// Don't set Content-Type, browser will set it with boundary
const response = await authFetch("/api/upload", {
  method: "POST",
  body: formData,
});

if (!response.ok) throw new Error("Upload failed");
const result = await response.json();
```

## API Reference

### Convenience Methods

All methods automatically:

- Add authentication token
- Refresh token if expired
- Parse JSON responses
- Throw `ApiError` on failure

#### `apiGet<T>(url: string, options?: RequestInit): Promise<T>`

GET request with automatic JSON parsing.

```javascript
const users = await apiGet("/api/users");
const user = await apiGet("/api/users/123");
```

#### `apiPost<T>(url: string, data?: any, options?: RequestInit): Promise<T>`

POST request with automatic JSON serialization and parsing.

```javascript
const created = await apiPost("/api/users", {
  name: "John",
  email: "john@example.com",
});
```

#### `apiPut<T>(url: string, data?: any, options?: RequestInit): Promise<T>`

PUT request with automatic JSON serialization and parsing.

```javascript
const updated = await apiPut("/api/users/123", {
  name: "John Updated",
});
```

#### `apiDelete<T>(url: string, options?: RequestInit): Promise<T>`

DELETE request with automatic JSON parsing.

```javascript
await apiDelete("/api/users/123");
```

#### `apiPatch<T>(url: string, data?: any, options?: RequestInit): Promise<T>`

PATCH request with automatic JSON serialization and parsing.

```javascript
const patched = await apiPatch("/api/users/123", {
  email: "newemail@example.com",
});
```

### Low-Level Method

#### `authFetch(url: string, options?: RequestInit): Promise<Response>`

Low-level fetch with automatic token management. Use for:

- Streaming responses (SSE, ReadableStream)
- Blob downloads
- FormData uploads
- Custom response handling

```javascript
const response = await authFetch("/api/custom");
// Handle response manually
```

### Error Class

#### `ApiError`

Custom error class for API failures.

**Properties:**

- `status: number` - HTTP status code
- `message: string` - Error message
- `response?: Response` - Original Response object

**Methods:**

- `is(status: number): boolean` - Check if error is a specific status
- `isClientError(): boolean` - Check if error is 4xx
- `isServerError(): boolean` - Check if error is 5xx

## Migration Guide

### Before (Old authFetch)

```javascript
import { authFetch } from "./api/auth";

const response = await authFetch("/api/data", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ value: 123 }),
});

if (!response.ok) {
  throw new Error("Request failed");
}

const data = await response.json();
```

### After (New convenience methods)

```javascript
import { apiPost } from "./api/auth";

const data = await apiPost("/api/data", { value: 123 });
```

## Best Practices

### 1. Use Convenience Methods for JSON APIs

They handle serialization, parsing, and errors automatically.

```javascript
// ✅ Good
const data = await apiGet("/api/data");

// ❌ Avoid (unless you need custom handling)
const response = await authFetch("/api/data");
const data = await response.json();
```

### 2. Use authFetch for Special Cases

Streaming, blobs, FormData, or custom response handling.

```javascript
// ✅ Good - Streaming response
const response = await authFetch("/api/stream");
const reader = response.body.getReader();

// ✅ Good - FormData upload
const formData = new FormData();
formData.append("file", file);
const response = await authFetch("/api/upload", {
  method: "POST",
  body: formData,
});
```

### 3. Handle Errors Properly

Use `ApiError` to check status codes and error types.

```javascript
try {
  const data = await apiGet("/api/data");
} catch (error) {
  if (error instanceof ApiError) {
    if (error.is(404)) {
      // Handle not found
    } else if (error.isServerError()) {
      // Handle server error
    }
  }
}
```

### 4. Add Timeouts for Critical Requests

Prevent hanging requests with `getWithTimeout` / `postWithTimeout`.

```javascript
// ✅ Good - 5 second timeout
const data = await authService.getWithTimeout("/api/data", 5000);

// ❌ Avoid - No timeout, may hang forever
const data = await apiGet("/api/data");
```

### 5. Cancel Requests When Needed

Use `AbortController` for user-initiated cancellations.

```javascript
const controller = new AbortController();

// Start request
const promise = apiGet("/api/search", { signal: controller.signal });

// User cancels search
cancelButton.onclick = () => controller.abort();
```

## TypeScript Support

All methods support TypeScript generics:

```typescript
interface User {
  id: number;
  name: string;
  email: string;
}

// Type-safe response
const user = await apiGet<User>("/api/users/123");
console.log(user.name); // TypeScript knows this is a string

// Type-safe request
const created = await apiPost<User>("/api/users", {
  name: "John",
  email: "john@example.com",
});
```

## Common Patterns

### Complete CRUD Example

```javascript
import { apiGet, apiPost, apiPut, apiDelete, ApiError } from "@lumoralingo/api";

// List all items
async function listItems() {
  try {
    return await apiGet("/api/items");
  } catch (error) {
    if (error instanceof ApiError && error.is(404)) {
      return [];
    }
    throw error;
  }
}

// Get single item
async function getItem(id) {
  return apiGet(`/api/items/${id}`);
}

// Create item
async function createItem(data) {
  return apiPost("/api/items", data);
}

// Update item
async function updateItem(id, data) {
  return apiPut(`/api/items/${id}`, data);
}

// Delete item
async function deleteItem(id) {
  return apiDelete(`/api/items/${id}`);
}
```

### Search with Cancellation

```javascript
import { apiGet } from "@lumoralingo/api";

let currentSearch = null;

async function search(query) {
  // Cancel previous search
  if (currentSearch) {
    currentSearch.abort();
  }

  currentSearch = new AbortController();

  try {
    const results = await apiGet(`/api/search?q=${encodeURIComponent(query)}`, {
      signal: currentSearch.signal,
    });
    return results;
  } catch (error) {
    if (error.name === "AbortError") {
      console.log("Search cancelled");
      return null;
    }
    throw error;
  } finally {
    currentSearch = null;
  }
}
```

### Retry with Exponential Backoff

```javascript
import { apiGet, ApiError } from "@lumoralingo/api";

async function fetchWithRetry(url, maxRetries = 3) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await apiGet(url);
    } catch (error) {
      if (error instanceof ApiError && error.isServerError()) {
        // Retry on server errors
        if (i < maxRetries - 1) {
          const delay = Math.pow(2, i) * 1000; // 1s, 2s, 4s
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
      }
      throw error;
    }
  }
}
```

### Parallel Requests

```javascript
import { apiGet } from "@lumoralingo/api";

// Fetch multiple resources in parallel
const [user, posts, comments] = await Promise.all([
  apiGet("/api/user/123"),
  apiGet("/api/posts?user=123"),
  apiGet("/api/comments?user=123"),
]);
```

### Conditional Requests (ETag)

```javascript
import { authFetch } from "@lumoralingo/api";

let cachedData = null;
let etag = null;

async function fetchWithCache(url) {
  const headers = {};
  if (etag) {
    headers["If-None-Match"] = etag;
  }

  const response = await authFetch(url, { headers });

  if (response.status === 304) {
    // Not modified, use cached data
    return cachedData;
  }

  etag = response.headers.get("ETag");
  cachedData = await response.json();
  return cachedData;
}
```

## Troubleshooting

### Issue: "ApiError is not defined"

**Solution**: Import `ApiError` from `@lumoralingo/api`:

```javascript
import { apiGet, ApiError } from "@lumoralingo/api";
```

### Issue: Request hangs forever

**Solution**: Add timeout:

```javascript
// Instead of
const data = await apiGet("/api/slow");

// Use
const data = await authService.getWithTimeout("/api/slow", 10000);
```

### Issue: FormData upload fails

**Solution**: Don't set `Content-Type` header, let browser set it:

```javascript
// ❌ Wrong
const response = await authFetch("/api/upload", {
  method: "POST",
  headers: { "Content-Type": "multipart/form-data" }, // Wrong!
  body: formData,
});

// ✅ Correct
const response = await authFetch("/api/upload", {
  method: "POST",
  body: formData, // Browser sets Content-Type with boundary
});
```

### Issue: Streaming response not working

**Solution**: Use `authFetch`, not convenience methods:

```javascript
// ❌ Wrong - convenience methods parse JSON
const data = await apiGet("/api/stream");

// ✅ Correct - use authFetch for streaming
const response = await authFetch("/api/stream");
const reader = response.body.getReader();
```

## Related Skills

- [Mobile Architecture](./mobile-architecture.md) - Cross-platform token storage
- [Content Renderer](./content-renderer.md) - Using API client in renderers
