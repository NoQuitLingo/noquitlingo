import { ContentBlock, ArticleDetail } from "@lumoralingo/shared";
import { normalizePhrase } from "@lumoralingo/shared";
import { buildReadingAssetUrl } from "../features/reading/readingAssetUrl";

interface CollocationItem {
  text: string;
  start_word_idx: number;
  end_word_idx: number;
  difficulty?: number;
  confidence?: number;
  isStudiedPhrase?: boolean;
}

type CollocationMap = Record<string, CollocationItem[]>;

const normalizeWordToken = (token: string) =>
  token.toLowerCase().replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, "");

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const CSS_STYLES = `
:root {
  --color-bg-base: #f4f5f7;
  --color-bg-surface: #ffffff;
  --color-text-primary: #1b1f24;
  --color-text-secondary: #4b5563;
  --color-text-muted: #6b7280;
  --color-accent-primary-rgb: 28 28 30;
  --color-study-highlight-bg-rgb: 255 192 0;
  --color-study-highlight-border: #e6a817;
}

body {
  background-color: var(--color-bg-base);
  color: var(--color-text-primary);
  font-family: 'Charter', 'Georgia', 'Times New Roman', serif;
  margin: 0;
  padding: 24px;
  padding-bottom: 100px;
  line-height: 2;
  font-size: 18px;
  -webkit-font-smoothing: antialiased;
}

.article-header {
  margin-bottom: 2rem;
}

.article-kicker {
  color: var(--color-text-muted);
  font-family: 'Menlo', 'Consolas', monospace;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  margin-bottom: 0.75rem;
}

.article-meta {
  color: var(--color-text-muted);
  font-family: 'Menlo', 'Consolas', monospace;
  font-size: 12px;
  margin-top: 0.75rem;
}

h1, h2, h3 {
  font-weight: bold;
  line-height: 1.3;
  margin-top: 2rem;
  margin-bottom: 1rem;
}

h1 {
  font-size: 32px;
  color: var(--color-text-primary);
  margin-top: 0;
}
h2 { font-size: 24px; color: var(--color-text-primary); }
h3 { font-size: 20px; color: var(--color-text-secondary); }

.subtitle {
  font-size: 18px;
  font-style: italic;
  color: var(--color-text-secondary);
  margin-bottom: 1.5rem;
}

.image-container {
  margin: 2rem 0;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid #dde1e7;
  background: var(--color-bg-surface);
  text-align: center;
}
.image-container img {
  max-width: 100%;
  height: auto;
  display: block;
}

.image-caption {
  font-family: 'Menlo', 'Consolas', monospace;
  font-size: 12px;
  color: var(--color-text-secondary);
  padding: 10px 12px 12px;
  font-style: italic;
}

.reading-word {
  cursor: pointer;
  transition:
    background-color 0.15s ease-out,
    color 0.15s ease-out;
  padding: 0 2px;
  border-radius: 2px;
}

.reading-word:active {
  background-color: rgb(var(--color-accent-primary-rgb) / 0.2);
  color: rgb(var(--color-accent-primary-rgb));
}

.study-highlight-warm {
  background-color: rgb(var(--color-study-highlight-bg-rgb) / 0.1);
  border-bottom: 1.5px solid var(--color-study-highlight-border);
}

.vocab-highlight {
  color: var(--color-text-primary);
  background-color: rgb(var(--color-accent-primary-rgb) / 0.05);
  border-bottom: 1.5px dotted rgb(var(--color-accent-primary-rgb) / 0.7);
}

.collocation-highlight {
  color: var(--color-text-primary);
  border-bottom: 1.5px solid rgb(var(--color-accent-primary-rgb) / 0.7);
  background-color: rgb(var(--color-accent-primary-rgb) / 0.03);
}

.sentence[data-unclear="true"] {
  border-bottom: 1px dashed var(--color-study-highlight-border);
  cursor: help;
}

.sentence-target {
  background-color: rgb(var(--color-accent-primary-rgb) / 0.06);
  border-radius: 6px;
}
`;

const JS_SCRIPT = `
function notifyNative(type, payload) {
    const message = JSON.stringify({ type, payload });
    
    if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(message);
    } else {
        window.parent.postMessage(message, '*');
    }
}

let activeSentenceTarget = null;

function focusSentenceTarget(target) {
    if (!target) {
        return false;
    }

    if (activeSentenceTarget && activeSentenceTarget !== target) {
        activeSentenceTarget.classList.remove('sentence-target');
    }

    activeSentenceTarget = target;
    target.classList.add('sentence-target');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });

    window.setTimeout(() => {
        if (activeSentenceTarget === target) {
            target.classList.remove('sentence-target');
            activeSentenceTarget = null;
        }
    }, 1600);

    return true;
}

window.jumpToSentence = (index) => {
    const targetIndex = Number(index);
    if (!Number.isFinite(targetIndex)) {
        return;
    }

    let attempts = 0;
    const maxAttempts = 12;
    const timer = window.setInterval(() => {
        const target = document.querySelector('[data-index="' + targetIndex + '"]');
        attempts += 1;
        if (focusSentenceTarget(target) || attempts >= maxAttempts) {
            window.clearInterval(timer);
        }
    }, 120);
};

document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) {
        return;
    }
    
    if (target.classList.contains('word')) {
        e.stopPropagation();
        const word = target.getAttribute('data-word') || target.innerText;
        const sentence = target.closest('.sentence')?.innerText || target.parentElement.innerText;
        notifyNative('wordClick', { word, sentence });
        return;
    }

    if (target.tagName === 'IMG') {
        e.stopPropagation();
        notifyNative('imageClick', { src: target.src });
        return;
    }

    const sentenceEl = target.closest('.sentence');
    if (sentenceEl && sentenceEl.getAttribute('data-unclear') === 'true') {
        const sentenceText = sentenceEl.innerText;
        const index = sentenceEl.getAttribute('data-index');
        notifyNative('sentenceClick', { text: sentenceText, index });
    }
});

const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            const index = entry.target.getAttribute('data-index');
            if (index !== null) {
                notifyNative('sentenceView', parseInt(index, 10));
            }
        }
    });
}, {
    root: null, // viewport
    rootMargin: '0px',
    threshold: 0.5 // 50% visible
});

document.querySelectorAll('.sentence').forEach(el => observer.observe(el));

window.updateHighlights = (showHighlights) => {
    document.body.classList.toggle('show-highlights', showHighlights);
};
`;

function renderSentence(
  text: string,
  highlightSet?: Record<string, number>, // rank
  studyHighlightSet?: Record<string, boolean>,
  studyPhraseSet?: Set<string>,
  wordbookHighlights?: Set<string>,
  highlightFilter: { min: number; max: number } = { min: 0, max: 99999 },
  collocations: CollocationItem[] = [],
) {
  const words = text.split(" ");
  const collocationByWordIndex: Array<CollocationItem | null> = new Array(
    words.length,
  ).fill(null);
  const usedIndices = new Set<number>();

  const hasStudiedPhrase = (phraseText: string) => {
    const normalized = normalizePhrase(phraseText);
    if (!normalized) return false;
    if (studyPhraseSet?.has(normalized)) return true;
    if (!studyHighlightSet) return false;
    if (Object.prototype.hasOwnProperty.call(studyHighlightSet, normalized)) {
      return true;
    }
    return Object.keys(studyHighlightSet).some(
      (candidate) => normalizePhrase(candidate) === normalized,
    );
  };

  const sortedCollocations = [...(collocations || [])]
    .map((item) => ({ ...item, isStudiedPhrase: hasStudiedPhrase(item.text) }))
    .sort((a, b) => {
      if (a.isStudiedPhrase !== b.isStudiedPhrase) {
        return a.isStudiedPhrase ? -1 : 1;
      }
      const aLen = a.end_word_idx - a.start_word_idx;
      const bLen = b.end_word_idx - b.start_word_idx;
      if (aLen !== bLen) return bLen - aLen;
      const aConfidence = Number(a.confidence || 0);
      const bConfidence = Number(b.confidence || 0);
      return bConfidence - aConfidence;
    });

  sortedCollocations.forEach((collocation) => {
    if (
      typeof collocation.start_word_idx !== "number" ||
      typeof collocation.end_word_idx !== "number"
    ) {
      return;
    }

    let overlap = false;
    for (
      let i = collocation.start_word_idx;
      i <= collocation.end_word_idx;
      i += 1
    ) {
      if (usedIndices.has(i)) {
        overlap = true;
        break;
      }
    }
    if (overlap) return;

    for (
      let i = collocation.start_word_idx;
      i <= collocation.end_word_idx;
      i += 1
    ) {
      if (i >= 0 && i < words.length) {
        collocationByWordIndex[i] = collocation;
        usedIndices.add(i);
      }
    }
  });

  const rendered: string[] = [];
  let i = 0;

  while (i < words.length) {
    const collocation = collocationByWordIndex[i];

    if (collocation && i === collocation.start_word_idx) {
      const phraseWords = words.slice(
        collocation.start_word_idx,
        collocation.end_word_idx + 1,
      );
      const phraseText = phraseWords.join(" ");
      const normalizedPhrase = normalizePhrase(phraseText) || phraseText;
      const collocationClasses = [
        "word",
        "reading-word",
        "collocation-highlight",
      ];
      if (collocation.isStudiedPhrase) {
        collocationClasses.push("study-highlight", "study-highlight-warm");
      }
      rendered.push(
        `<span class="${collocationClasses.join(" ")}" data-collocation="true" data-word="${escapeHtml(normalizedPhrase)}">${escapeHtml(phraseText)}</span>`,
      );
      i = collocation.end_word_idx + 1;
      continue;
    }

    if (collocation) {
      i += 1;
      continue;
    }

    const part = words[i];
    const cleanWord = normalizeWordToken(part);
    const isWord = /^[a-zA-Z\u00C0-\u00FF'-]+$/.test(cleanWord);

    if (!isWord) {
      rendered.push(`<span>${part}</span>`);
      i += 1;
      continue;
    }

    let classes = "word";
    classes += " reading-word";
    if (
      studyHighlightSet &&
      Object.prototype.hasOwnProperty.call(studyHighlightSet, cleanWord)
    ) {
      classes += " study-highlight study-highlight-warm";
    } else if (wordbookHighlights?.has(cleanWord)) {
      classes += " vocab-highlight";
    } else if (
      highlightSet &&
      Object.prototype.hasOwnProperty.call(highlightSet, cleanWord)
    ) {
      const rank = highlightSet[cleanWord];
      if (rank >= highlightFilter.min && rank < highlightFilter.max) {
        classes += " vocab-highlight";
      }
    }

    rendered.push(
      `<span class="${classes}" data-word="${escapeHtml(cleanWord)}">${escapeHtml(part)}</span>`,
    );
    i += 1;
  }

  return rendered.join(" ");
}

export function generateArticleHTML(
  article: ArticleDetail,
  showHighlights: boolean,
  baseUrl: string = "",
  highlightFilter: { min: number; max: number } = { min: 0, max: 99999 },
  collocationsBySentence: CollocationMap = {},
  wordbookHighlights: Set<string> = new Set<string>(),
  accessToken?: string,
) {
  let globalSentenceIndex = 0;
  const articleSourceId = String(article.source_id || article.id || "");

  const contentHtml = article.blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
          return `<h${block.level || 2}>${escapeHtml(block.text || "")}</h${block.level || 2}>`;
        case "subtitle":
          return `<div class="subtitle">${escapeHtml(block.text || "")}</div>`;
        case "paragraph":
          const sentencesHtml = block.sentences
            ?.map((s) => {
              const idx = globalSentenceIndex++;
              const isUnclear = article.unclearSentenceMap?.[idx];
              const sentenceCollocations = collocationsBySentence[s] || [];
              // Use data-unclear attribute for detection
              return `<span class="sentence" data-index="${idx}" data-unclear="${!!isUnclear}">${renderSentence(s, article.highlightSet, article.studyHighlightSet, article.studyPhraseSet, wordbookHighlights, highlightFilter, sentenceCollocations)}</span>`;
            })
            .join(" ");
          return `<p>${sentencesHtml}</p>`;
        case "image": {
          const imageUrl = buildReadingAssetUrl({
            baseUrl,
            sourceId: articleSourceId,
            assetPath: block.image_path,
            accessToken,
          });
          return `
                    <div class="image-container">
                        <img src="${imageUrl}" alt="${escapeHtml(block.alt || "Article Image")}" loading="lazy" />
                        ${block.caption ? `<div class="image-caption">${escapeHtml(block.caption)}</div>` : ""}
                    </div>
                `;
        }
        default:
          return "";
      }
    })
    .join("");

  return `
<!DOCTYPE html>
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
    <style>
        ${CSS_STYLES}
        ${showHighlights ? "" : ".study-highlight-warm, .vocab-highlight, .collocation-highlight { color: inherit; background-color: transparent; border-bottom-color: transparent; }"}
    </style>
</head>
<body class="${showHighlights ? "show-highlights" : ""}">
    <div class="article-header">
        <div class="article-kicker">Reading</div>
        <h1>${escapeHtml(article.title || "")}</h1>
        <div class="article-meta">
            ${article.sentence_count} SENTENCES • ${article.word_count || 0} WORDS
        </div>
    </div>

    ${contentHtml}

    <script>
        ${JS_SCRIPT}
    </script>
</body>
</html>
    `;
}
