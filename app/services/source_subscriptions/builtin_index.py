from typing import Any, Dict


BUILTIN_SOURCE_REGISTRY: Dict[str, Any] = {
    "version": 1,
    "sources": [
        {
            "source_definition_id": "builtin-local-epub",
            "name": "Built-in Local EPUB",
            "description": "Read EPUB books from local resources directory.",
            "is_official": True,
            "repo": "builtin://local",
            "manifest": {
                "source_definition_id": "builtin-local-epub",
                "name": "Built-in Local EPUB",
                "version": "1.0.0",
                "api_version": "v1",
                "capabilities": [
                    "list_collections",
                    "list_items",
                    "resolve_resource",
                    "healthcheck",
                ],
                "config_schema": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
                "permissions": {"network": {"allow_hosts": []}, "storage": {}},
                "entry": {"type": "connector", "name": "local_epub"},
            },
            "releases": [
                {
                    "version": "1.0.0",
                    "distribution": "manifest-only",
                }
            ],
        },
        {
            "source_definition_id": "builtin-github-epub-directory",
            "name": "Built-in GitHub EPUB Directory",
            "description": "Load EPUB books from GitHub using index JSON (preferred) or directory scan fallback.",
            "is_official": True,
            "repo": "https://github.com/hehonghui/awesome-english-ebooks",
            "manifest": {
                "source_definition_id": "builtin-github-epub-directory",
                "name": "Built-in GitHub EPUB Directory",
                "version": "1.0.0",
                "api_version": "v1",
                "capabilities": [
                    "list_collections",
                    "list_items",
                    "resolve_resource",
                    "healthcheck",
                ],
                "config_schema": {
                    "type": "object",
                    "required": ["tree_url"],
                    "properties": {
                        "tree_url": {
                            "type": "string",
                            "format": "uri",
                            "default": "https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist",
                        },
                        "index_url": {
                            "type": "string",
                            "format": "uri",
                            "description": "Optional source index JSON URL. When provided, listing uses this index instead of scanning directories.",
                        },
                    },
                },
                "permissions": {
                    "network": {
                        "allow_hosts": [
                            "github.com",
                            "api.github.com",
                            "raw.githubusercontent.com",
                        ]
                    },
                    "storage": {"cache_mb": 256},
                },
                "entry": {"type": "connector", "name": "github_epub"},
            },
            "releases": [
                {
                    "version": "1.0.0",
                    "distribution": "manifest-only",
                }
            ],
        },
        {
            "source_definition_id": "builtin-webdav-filesystem",
            "name": "Built-in WebDAV Filesystem",
            "description": "Browse remote files via WebDAV.",
            "is_official": True,
            "repo": "builtin://webdav",
            "manifest": {
                "source_definition_id": "builtin-webdav-filesystem",
                "name": "Built-in WebDAV Filesystem",
                "version": "1.0.0",
                "api_version": "v1",
                "capabilities": [
                    "list_collections",
                    "list_items",
                    "resolve_resource",
                    "healthcheck",
                ],
                "config_schema": {
                    "type": "object",
                    "required": ["base_url", "username", "password"],
                    "properties": {
                        "base_url": {"type": "string", "format": "uri"},
                        "username": {"type": "string"},
                        "password": {"type": "string", "x-secret": True},
                        "root_path": {"type": "string", "default": "/"},
                    },
                },
                "permissions": {
                    "network": {"allow_hosts": []},
                    "storage": {"cache_mb": 256},
                },
                "entry": {"type": "connector", "name": "webdav"},
            },
            "releases": [{"version": "1.0.0", "distribution": "manifest-only"}],
        },
        {
            "source_definition_id": "builtin-openlist-filesystem",
            "name": "Built-in alist/openlist Filesystem",
            "description": "Browse remote files via alist/openlist API.",
            "is_official": True,
            "repo": "builtin://openlist",
            "manifest": {
                "source_definition_id": "builtin-openlist-filesystem",
                "name": "Built-in alist/openlist Filesystem",
                "version": "1.0.0",
                "api_version": "v1",
                "capabilities": [
                    "list_collections",
                    "list_items",
                    "resolve_resource",
                    "healthcheck",
                ],
                "config_schema": {
                    "type": "object",
                    "required": ["base_url"],
                    "properties": {
                        "base_url": {"type": "string", "format": "uri"},
                        "token": {"type": "string", "x-secret": True},
                        "root_path": {"type": "string", "default": "/"},
                    },
                },
                "permissions": {
                    "network": {"allow_hosts": []},
                    "storage": {"cache_mb": 256},
                },
                "entry": {"type": "connector", "name": "openlist"},
            },
            "releases": [{"version": "1.0.0", "distribution": "manifest-only"}],
        },
    ],
}
