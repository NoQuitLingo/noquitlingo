import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { SentenceBlock } from "./SentenceBlock";

describe("SentenceBlock collocation precedence", () => {
  it("keeps study-word highlight when collocation overlaps a studied word", () => {
    const html = renderToString(
      <SentenceBlock
        text="Speculation mounted quickly."
        showHighlights={true}
        studyWordSet={new Set(["speculation"])}
        collocations={[
          {
            text: "speculation mounted",
            key_word: "speculation",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
      />,
    );

    expect(html).toContain("study-highlight");
  });

  it("adds stronger emphasis only to current review targets", () => {
    const html = renderToString(
      <SentenceBlock
        text="The opaque legacy became a big deal and an old phrase."
        showHighlights={true}
        studyWordSet={new Set(["opaque", "legacy"])}
        studyPhraseSet={new Set(["big deal", "old phrase"])}
        emphasizedStudyWordSet={new Set(["opaque"])}
        emphasizedStudyPhraseSet={new Set(["big deal"])}
      />,
    );

    const opaque = html.match(/<span[^>]*data-word="opaque"[^>]*>/)?.[0];
    const legacy = html.match(/<span[^>]*data-word="legacy"[^>]*>/)?.[0];
    const bigDeal = html.match(/<span[^>]*data-word="big deal"[^>]*>/)?.[0];
    const oldPhrase = html.match(/<span[^>]*data-word="old phrase"[^>]*>/)?.[0];

    expect(opaque).toContain("study-highlight-emphasized");
    expect(bigDeal).toContain("study-highlight-emphasized");
    expect(legacy).not.toContain("study-highlight-emphasized");
    expect(oldPhrase).not.toContain("study-highlight-emphasized");
  });

  it("does not render collocation highlight for known phrases", () => {
    const html = renderToString(
      <SentenceBlock
        text="In response, she smiled."
        showHighlights={true}
        knownWords={new Set(["in response"])}
        collocations={[
          {
            text: "In response",
            key_word: "response",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
      />,
    );

    expect(html).not.toContain('data-collocation="true"');
  });

  it("highlights studied hyphenated tokens that include digits", () => {
    const html = renderToString(
      <SentenceBlock
        text="The 4-foot-tall humanoid robot waved."
        showHighlights={true}
        studyWordSet={new Set(["4-foot-tall"])}
      />,
    );

    expect(html).toContain("study-highlight");
  });

  it("does not render study-word highlight for known words", () => {
    const html = renderToString(
      <SentenceBlock
        text="And then it changed."
        showHighlights={true}
        studyWordSet={new Set(["and"])}
        knownWords={new Set(["and"])}
      />,
    );

    expect(html).toContain('data-word="and"');
    expect(html).not.toContain("study-highlight");
  });

  it("highlights exact studied phrases without requiring detected collocations", () => {
    const html = renderToString(
      <SentenceBlock
        text="You're going to be on the road."
        showHighlights={true}
        studyPhraseSet={new Set(["going to"])}
        collocations={[]}
      />,
    );

    expect(html).toContain('data-study-phrase="true"');
    expect(html).toContain('data-word="going to"');
    expect(html).toContain(">going to<");
    expect(html).toContain("study-highlight");
  });

  it("renders Wordbook phrases with Wordbook styling and semantics", () => {
    const html = renderToString(
      <SentenceBlock
        text="You should take care of it."
        wordbookPhraseSet={new Set(["take care of"])}
      />,
    );
    expect(html).toContain('data-wordbook-phrase="true"');
    expect(html).toContain('data-word="take care of"');
    expect(html).toContain("border-dotted");
    expect(html).not.toContain('data-study-phrase="true"');
  });

  it("does not mark a detected shorter phrase studied because a longer history phrase contains it", () => {
    const html = renderToString(
      <SentenceBlock
        text="You're going to be in a smelly tour bus."
        showHighlights={true}
        studyPhraseSet={new Set(["going to present"])}
        collocations={[
          {
            text: "going to",
            key_word: "going",
            start_word_idx: 1,
            end_word_idx: 2,
          },
        ]}
      />,
    );

    expect(html).toContain('data-collocation="true"');
    expect(html).toContain('data-word="going to"');
    expect(html).not.toContain('data-study-phrase="true"');
    expect(html).not.toContain("study-highlight");
  });

  it("can expand a studied shorter phrase to a larger detected collocation", () => {
    const html = renderToString(
      <SentenceBlock
        text="You should lean into accumulating more evidence."
        showHighlights={true}
        studyPhraseSet={new Set(["lean into"])}
        collocations={[
          {
            text: "lean into accumulating",
            key_word: "lean",
            start_word_idx: 2,
            end_word_idx: 4,
          },
        ]}
      />,
    );

    expect(html).toContain('data-collocation="true"');
    expect(html).toContain('data-word="lean into accumulating"');
    expect(html).toContain(">lean into accumulating<");
    expect(html).toContain("study-highlight");
  });

  it("does not merge words across an em dash", () => {
    const html = renderToString(
      <SentenceBlock
        text="Servo actuators—the hinge differs."
        showHighlights={true}
      />,
    );

    expect(html).toContain('data-word="actuators"');
    expect(html).toContain('data-word="the"');
    expect(html).not.toContain("actuatorsthe");
  });

  it("keeps collocation alignment with curly apostrophes", () => {
    const html = renderToString(
      <SentenceBlock
        text="It’s heating and building up pressure."
        showHighlights={true}
        collocations={[
          {
            text: "building up",
            key_word: "build",
            start_word_idx: 3,
            end_word_idx: 4,
          },
        ]}
      />,
    );

    expect(html).toContain('data-collocation="true"');
    expect(html).toContain(">building up<");
    expect(html).not.toContain(">and building<");
  });

  it("renders superscripts and hard breaks without losing word interaction", () => {
    const text = "Area is x2 then continues.";
    const html = renderToString(
      <SentenceBlock
        text={text}
        inlineSpans={[
          { kind: "superscript", start: 9, end: 10 },
          { kind: "hard_break", start: 10, end: 11 },
        ]}
      />,
    );

    expect(html).toContain("<sup>2</sup>");
    expect(html).toContain('data-epub-hard-break="true"');
    expect(html).toContain('data-word="area"');
    expect(html.match(/data-epub-hard-break/g)).toHaveLength(1);
    expect(html).not.toContain("</sup> then");
  });

  it("renders every approved EPUB CSS inline semantic", () => {
    const text = "italic bold under strike x2 H2O";
    const html = renderToString(
      <SentenceBlock
        text={text}
        inlineSpans={[
          { kind: "emphasis", start: 0, end: 6 },
          { kind: "strong", start: 7, end: 11 },
          { kind: "underline", start: 12, end: 17 },
          { kind: "strikethrough", start: 18, end: 24 },
          { kind: "superscript", start: 26, end: 27 },
          { kind: "subscript", start: 29, end: 30 },
        ]}
      />,
    );

    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<u>under</u>");
    expect(html).toContain("<s>strike</s>");
    expect(html).toContain("<sup>2</sup>");
    expect(html).toContain("<sub>2</sub>");
  });

  it("renders source strikethrough while retaining word interaction", () => {
    const text = "A crossed-out thought remains readable.";
    const html = renderToString(
      <SentenceBlock
        text={text}
        inlineSpans={[{ kind: "strikethrough", start: 2, end: 21 }]}
      />,
    );

    expect(html).toContain("<s>");
    expect(html).toContain("crossed-out thought");
    expect(html).toContain('data-word="thought"');
  });

  it("keeps English learning content left-to-right inside RTL UI", () => {
    const html = renderToString(<SentenceBlock text="Read this sentence." />);

    expect(html).toContain('dir="ltr"');
  });

  it("keeps word and collocation lookups interactive without hover background feedback", () => {
    const html = renderToString(
      <SentenceBlock
        text="It is a big deal."
        collocations={[
          {
            text: "big deal",
            key_word: "deal",
            start_word_idx: 3,
            end_word_idx: 4,
          },
        ]}
      />,
    );

    expect(html).toContain('data-word="it"');
    expect(html).toContain('data-word="big deal"');
    expect(html).toContain("reading-word");
    expect(html).not.toContain("hover:bg-");
  });

  it("removes word hover affordance when words are not interactive", () => {
    const html = renderToString(
      <SentenceBlock text="Jump here instead." interactiveWords={false} />,
    );

    expect(html).toContain('data-word="jump"');
    expect(html).not.toContain("reading-word");
    expect(html).not.toContain("cursor-pointer");
    expect(html).not.toContain("hover:bg-action-primary-bg");
  });
});
