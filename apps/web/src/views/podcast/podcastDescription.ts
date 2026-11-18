/** RSS descriptions may contain HTML. Extract text in an inert template; never
 * attach publisher-controlled nodes, attributes or URLs to the live document.
 * https://html.spec.whatwg.org/multipage/scripting.html#the-template-element
 */
export function podcastDescriptionText(value?: string | null): string {
  if (!value) return "";
  const template = document.createElement("template");
  template.innerHTML = value;
  template.content
    .querySelectorAll("script, style, template, iframe, object, noscript")
    .forEach((node) => node.remove());
  template.content
    .querySelectorAll("br")
    .forEach((node) => node.replaceWith(" "));
  template.content
    .querySelectorAll("p, div, li, h1, h2, h3, h4, h5, h6, tr, blockquote")
    .forEach((node) => node.append(" "));
  return (template.content.textContent ?? "").replace(/\s+/g, " ").trim();
}
