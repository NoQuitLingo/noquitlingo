import assert from "node:assert/strict";
import {
  buildManagedBackendContentEnv,
  buildSqliteDatabaseUrl,
} from "../out/main/managedBackendEnv.js";
import { buildManagedDictionaryEnv } from "../out/main/managedDictionaryEnv.js";

const root = "C:\\content\\nce-content-download-local";

const env = buildManagedBackendContentEnv({ EXISTING_VALUE: "kept" }, root);

assert.equal(env.EXISTING_VALUE, "kept");
assert.equal(env.CONTENT_ROOT, root);
for (const keyParts of [
  ["CONTENT", "DOWNLOAD", "DIR"],
  ["LOCAL", "RESOURCES", "DIR"],
  ["LOCAL", "EPUB", "LIBRARY", "DIR"],
  ["LOCAL", "COMIC", "LIBRARY", "DIR"],
  ["LOCAL", "AUDIOBOOK", "LIBRARY", "DIR"],
  ["LOCAL", "CONVERTED", "EPUB", "DIR"],
]) {
  assert.equal(env[keyParts.join("_")], undefined);
}

const inheritedNetworkEnv = { PODCAST_TRUSTED_DNS_CIDRS: '["198.19.0.0/16"]' };
assert.equal(
  buildManagedBackendContentEnv(inheritedNetworkEnv, "")
    .PODCAST_TRUSTED_DNS_CIDRS,
  inheritedNetworkEnv.PODCAST_TRUSTED_DNS_CIDRS,
);
const networkEnv = buildManagedBackendContentEnv(inheritedNetworkEnv, "", "", {
  network: { trustedDnsCidrs: ["198.18.0.0/16"] },
});
assert.equal(networkEnv.PODCAST_TRUSTED_DNS_CIDRS, '["198.18.0.0/16"]');
assert.equal(
  inheritedNetworkEnv.PODCAST_TRUSTED_DNS_CIDRS,
  '["198.19.0.0/16"]',
);
assert.equal(
  buildManagedBackendContentEnv(inheritedNetworkEnv, "", "", {
    network: { trustedDnsCidrs: [] },
  }).PODCAST_TRUSTED_DNS_CIDRS,
  "[]",
);
assert.throws(
  () =>
    buildManagedBackendContentEnv({}, "", "", {
      network: { trustedDnsCidrs: ["198.18.0.1/16"] },
    }),
  TypeError,
);

const emptyEnv = buildManagedBackendContentEnv(
  { CONTENT_ROOT: "from-parent" },
  " ",
);
assert.equal(emptyEnv.CONTENT_ROOT, "from-parent");

const bundledArchiveTool =
  "D:\\Program Files\\LumoraLingo\\archive-tools\\7z.exe";
const archiveToolEnv = buildManagedBackendContentEnv(
  { EXISTING_VALUE: "kept" },
  root,
  bundledArchiveTool,
);
assert.equal(archiveToolEnv.COMIC_ARCHIVE_BUNDLED_TOOL, bundledArchiveTool);
assert.equal(archiveToolEnv.COMIC_ARCHIVE_TOOL, undefined);

const existingArchiveEnv = buildManagedBackendContentEnv(
  {
    COMIC_ARCHIVE_TOOL: "D:\\Tools\\7z.exe",
    COMIC_ARCHIVE_BUNDLED_TOOL: "D:\\Existing\\7z.exe",
  },
  root,
  bundledArchiveTool,
);
assert.equal(existingArchiveEnv.COMIC_ARCHIVE_TOOL, "D:\\Tools\\7z.exe");
assert.equal(
  existingArchiveEnv.COMIC_ARCHIVE_BUNDLED_TOOL,
  "D:\\Existing\\7z.exe",
);

const blankArchiveEnv = buildManagedBackendContentEnv({}, root, " ");
assert.equal(blankArchiveEnv.COMIC_ARCHIVE_BUNDLED_TOOL, undefined);

const localDatabasePath =
  "C:\\Users\\Ada\\AppData\\Roaming\\LumoraLingo\\local\\lumoralingo.sqlite";
assert.equal(
  buildSqliteDatabaseUrl(localDatabasePath),
  "sqlite+aiosqlite:///C:/Users/Ada/AppData/Roaming/LumoraLingo/local/lumoralingo.sqlite",
);

const inheritedLlmEnv = {
  LLM_PRIMARY_BASE_URL: "https://primary.invalid/v1",
  LLM_PRIMARY_API_KEY: "private-primary",
  LLM_PRIMARY_MODEL: "primary-model",
  LLM_FALLBACK_BASE_URL: "https://backup.invalid/v1",
  LLM_FALLBACK_API_KEY: "private-backup",
  LLM_FALLBACK_MODEL: "backup-model",
  LLM_FALLBACK_EXTRA_BODY: '{"provider_option":true}',
};
const localOnlyEnv = buildManagedBackendContentEnv(
  { DATABASE_URL: "postgresql+asyncpg://localhost/cloud", ...inheritedLlmEnv },
  root,
  "",
  {
    desktopRuntimeMode: "local-only",
    localDatabasePath,
  },
);
assert.equal(
  localOnlyEnv.DATABASE_URL,
  "sqlite+aiosqlite:///C:/Users/Ada/AppData/Roaming/LumoraLingo/local/lumoralingo.sqlite",
);
assert.equal(localOnlyEnv.LUMORALINGO_LOCAL_DATABASE_PATH, localDatabasePath);
assert.equal(localOnlyEnv.SPEECH_SYNTHESIS_PROVIDER, undefined);
assert.equal(localOnlyEnv.CONTENT_OCR_PROVIDER, "disabled");
assert.equal(localOnlyEnv.TRANSCRIPTION_LOCAL_ENGINE, "disabled");
assert.equal(localOnlyEnv.TRANSCRIPTION_REMOTE_URL, "");
assert.equal(localOnlyEnv.REALTIME_CAPTION_PROVIDER, "disabled");
assert.equal(localOnlyEnv.REALTIME_CAPTION_ENABLED_PROVIDERS, "[]");
assert.equal(localOnlyEnv.DEEPSEEK_API_KEY, "");
assert.equal(localOnlyEnv.MINIMAX_API_KEY, "");
assert.equal(localOnlyEnv.DASHSCOPE_API_KEY, "");
assert.equal(localOnlyEnv.ZHIPU_API_KEY, "");
assert.equal(localOnlyEnv.ENABLE_IMAGE_GENERATION, "false");
for (const role of ["PRIMARY", "FALLBACK"]) {
  for (const field of ["BASE_URL", "API_KEY", "MODEL"]) {
    assert.equal(localOnlyEnv[`LLM_${role}_${field}`], "");
  }
  assert.equal(localOnlyEnv[`LLM_${role}_EXTRA_BODY`], "{}");
}
assert.equal(inheritedLlmEnv.LLM_PRIMARY_API_KEY, "private-primary");

const cloudEnv = buildManagedBackendContentEnv(
  { DATABASE_URL: "postgresql+asyncpg://localhost/cloud" },
  root,
  "",
  {
    desktopRuntimeMode: "cloud",
    localDatabasePath,
  },
);
assert.equal(cloudEnv.DATABASE_URL, "postgresql+asyncpg://localhost/cloud");
assert.equal(cloudEnv.LUMORALINGO_LOCAL_DATABASE_PATH, undefined);

const providerEnv = buildManagedBackendContentEnv(inheritedLlmEnv, root, "", {
  desktopRuntimeMode: "local-only",
  localDatabasePath,
  providerSettings: {
    ai: {
      mode: "remote",
      provider: "deepseek",
      endpointUrl: "http://127.0.0.1:11434/v1",
      configured: true,
    },
    voice: {
      mode: "remote",
      provider: "deepgram",
      configured: true,
    },
    ocr: {
      mode: "local",
      provider: "local",
      configured: true,
    },
    transcription: {
      mode: "local",
      provider: "faster_whisper",
      endpointUrl: "http://127.0.0.1:9000/api/transcribe",
      configured: true,
    },
    realtime_caption: {
      mode: "local",
      provider: "fun_asr",
      endpointUrl: "ws://127.0.0.1:8001/v1/realtime",
      configured: true,
    },
  },
});
assert.equal(providerEnv.LLM_PROVIDER, "deepseek");
assert.equal(providerEnv.LLM_PRIMARY_BASE_URL, "");
assert.equal(providerEnv.LLM_FALLBACK_API_KEY, "");
assert.equal(providerEnv.DEEPSEEK_BASE_URL, "http://127.0.0.1:11434/v1");
assert.equal(providerEnv.SPEECH_SYNTHESIS_PROVIDER, undefined);
assert.equal(providerEnv.CONTENT_OCR_PROVIDER, "local");
assert.equal(providerEnv.TRANSCRIPTION_LOCAL_ENGINE, "faster_whisper");
assert.equal(
  providerEnv.TRANSCRIPTION_REMOTE_URL,
  "http://127.0.0.1:9000/api/transcribe",
);
assert.equal(providerEnv.REALTIME_CAPTION_PROVIDER, "fun_asr");
assert.equal(providerEnv.REALTIME_CAPTION_ENABLED_PROVIDERS, "fun_asr");
assert.equal(providerEnv.REALTIME_CAPTION_DEFAULT_WS_URL, undefined);

for (const alignedProvider of ["qwen3_asr", "cohere_transcribe"]) {
  const alignedProviderEnv = buildManagedBackendContentEnv({}, root, "", {
    desktopRuntimeMode: "local-only",
    localDatabasePath,
    providerSettings: {
      transcription: {
        mode: "local",
        provider: alignedProvider,
        configured: true,
      },
    },
  });
  assert.equal(alignedProviderEnv.TRANSCRIPTION_LOCAL_ENGINE, alignedProvider);
}

const captionOnlyEnv = buildManagedBackendContentEnv(
  { DASHSCOPE_API_KEY: "caption-only-key" },
  root,
  "",
  {
    desktopRuntimeMode: "local-only",
    localDatabasePath,
    providerSettings: {
      realtime_caption: {
        mode: "remote",
        provider: "fun_asr",
        configured: true,
      },
    },
  },
);
assert.equal(captionOnlyEnv.REALTIME_CAPTION_PROVIDER, "fun_asr");
assert.equal(captionOnlyEnv.REALTIME_CAPTION_ENABLED_PROVIDERS, "fun_asr");
assert.equal(captionOnlyEnv.DASHSCOPE_API_KEY, "caption-only-key");

const explicitSpeechSynthesisEnv = buildManagedBackendContentEnv(
  { SPEECH_SYNTHESIS_PROVIDER: "worker" },
  root,
  "",
  {
    desktopRuntimeMode: "local-only",
    localDatabasePath,
  },
);
assert.equal(explicitSpeechSynthesisEnv.SPEECH_SYNTHESIS_PROVIDER, "worker");

const explicitDeepgramSpeechSynthesisEnv = buildManagedBackendContentEnv(
  {
    SPEECH_SYNTHESIS_PROVIDER: "deepgram",
    DEEPGRAM_API_KEY: "speech-synthesis-key",
  },
  root,
  "",
  {
    desktopRuntimeMode: "local-only",
    localDatabasePath,
  },
);
assert.equal(
  explicitDeepgramSpeechSynthesisEnv.SPEECH_SYNTHESIS_PROVIDER,
  "deepgram",
);
assert.equal(
  explicitDeepgramSpeechSynthesisEnv.DEEPGRAM_API_KEY,
  "speech-synthesis-key",
);

const dictionaryArtifactDir = "C:\\Users\\Ada\\Dictionaries\\runtime-artifacts";
const dictionaryEnv = buildManagedDictionaryEnv(
  { EXISTING_VALUE: "kept" },
  {
    dictionaryArtifactDir,
    localImportOutputRoot:
      "C:\\Users\\Ada\\AppData\\Roaming\\LumoraLingo\\dictionary-local-import-artifacts",
    localImportWorkDir:
      "C:\\Users\\Ada\\AppData\\Roaming\\LumoraLingo\\dictionary-local-imports",
    localImportAllowedRoots: [
      "C:\\Users\\Ada\\Documents",
      "C:\\Users\\Ada\\Documents",
      "",
    ],
    enableLocalImport: true,
  },
);
assert.equal(dictionaryEnv.EXISTING_VALUE, "kept");
assert.equal(dictionaryEnv.DICTIONARY_ARTIFACTS_DIR, dictionaryArtifactDir);
assert.equal(dictionaryEnv.DICTIONARY_LOCAL_IMPORT_ENABLED, "true");
assert.equal(
  dictionaryEnv.DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS,
  "C:\\Users\\Ada\\Documents",
);
assert.equal(
  dictionaryEnv.DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT,
  "C:\\Users\\Ada\\AppData\\Roaming\\LumoraLingo\\dictionary-local-import-artifacts",
);
assert.equal(
  dictionaryEnv.DICTIONARY_LOCAL_IMPORT_WORK_DIR,
  "C:\\Users\\Ada\\AppData\\Roaming\\LumoraLingo\\dictionary-local-imports",
);

const existingDictionaryEnv = buildManagedDictionaryEnv(
  {
    DICTIONARY_ARTIFACTS_DIR: "D:\\Existing\\Artifacts",
    DICTIONARY_LOCAL_IMPORT_ENABLED: "false",
    DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS: "D:\\Existing\\Roots",
    DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT: "D:\\Existing\\Output",
    DICTIONARY_LOCAL_IMPORT_WORK_DIR: "D:\\Existing\\Work",
  },
  {
    localImportOutputRoot: "D:\\New\\Output",
    localImportWorkDir: "D:\\New\\Work",
    localImportAllowedRoots: ["D:\\New\\Roots"],
    enableLocalImport: true,
  },
);
assert.equal(
  existingDictionaryEnv.DICTIONARY_ARTIFACTS_DIR,
  "D:\\Existing\\Artifacts",
);
assert.equal(existingDictionaryEnv.DICTIONARY_LOCAL_IMPORT_ENABLED, "false");
assert.equal(
  existingDictionaryEnv.DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS,
  "D:\\Existing\\Roots",
);
assert.equal(
  existingDictionaryEnv.DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT,
  "D:\\Existing\\Output",
);
assert.equal(
  existingDictionaryEnv.DICTIONARY_LOCAL_IMPORT_WORK_DIR,
  "D:\\Existing\\Work",
);
