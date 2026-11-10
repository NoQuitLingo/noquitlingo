import Foundation
import ImageIO

func validateDictionaryPage(_ raw: String) throws -> DictionaryJSON {
  guard raw.utf8.count <= 4096 else { throw DictionaryFailure("invalid-request") }
  let value = try dictionaryObject(Data(raw.utf8))
  guard Set(value.keys) == Set(["pageId", "installationId", "revision", "documentId", "theme"]),
    ["pageId", "installationId", "revision", "documentId"].allSatisfy({ dictionaryIsID(value[$0]) }),
    let theme = value["theme"] as? DictionaryJSON else { throw DictionaryFailure("invalid-request") }
  _ = try dictionaryThemeCSS(theme, preserve: false)
  return value
}
func dictionaryThemeCSS(_ theme: DictionaryJSON, preserve: Bool) throws -> String {
  guard Set(theme.keys) == Set(["background", "foreground", "link", "border", "fontFamily", "fontSize", "lineHeight", "colorScheme"]) else { throw DictionaryFailure("invalid-request") }
  for key in ["background", "foreground", "link", "border"] {
    let value = try dictionaryString(theme, key)
    guard value.count <= 100, value.range(of: "^(#[0-9a-fA-F]{3,8}|rgba?\\([0-9., %]+\\)|hsla?\\([0-9., %deg]+\\))$", options: .regularExpression) != nil else { throw DictionaryFailure("invalid-request") }
  }
  let family = try dictionaryString(theme, "fontFamily")
  guard family.range(of: "^[a-zA-Z0-9 ,'\"-]{1,200}$", options: .regularExpression) != nil,
    let size = theme["fontSize"] as? Double, (12...24).contains(size), let height = theme["lineHeight"] as? Double, (1...2.5).contains(height),
    ["light", "dark"].contains(theme["colorScheme"] as? String ?? "") else { throw DictionaryFailure("invalid-request") }
  let dark = theme["colorScheme"] as? String == "dark"
  let bg = dark ? "#ffffff" : try dictionaryString(theme, "background")
  let fg = dark ? "#111111" : try dictionaryString(theme, "foreground")
  let link = dark ? "#1d4ed8" : try dictionaryString(theme, "link")
  return "html{background:\(bg);color:\(fg);font-family:\(family);font-size:\(size)px;line-height:\(height);color-scheme:light}body{margin:0;padding:12px}" + (preserve ? "" : "body{background:\(bg);color:\(fg)}a{color:\(link)}")
}
let dictionaryCSP = "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"
func dictionaryHTML(_ text: String, stylesheets: [String], css: String) throws -> Data {
  guard text.utf8.count <= 2 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
  func escaped(_ value: String) -> String { value.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;").replacingOccurrences(of: "<", with: "&lt;") }
  let links = stylesheets.filter { dictionaryPath($0) }.map { "<link rel=\"stylesheet\" href=\"\(escaped($0))\">" }.joined()
  // This is a document prefix, not a sanitizer. WebKit parses publisher markup;
  // the CSP, isolated data store, scoped scheme handler and delegates own authority.
  return Data(("<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(escaped(dictionaryCSP))\"><style id=\"ld-app-theme\">\(css)</style>" + links + text).utf8)
}
// Runs in WKContentWorld.defaultClient, with no message handler. Only generic
// MDict file/fragment aliases are adapted; publisher JS does not gain app APIs.
let dictionaryAliasScript = #"""
(function(){
  function adaptOne(node){
    if(!node || node.nodeType!==1)return;
    for(const name of ['href','src','poster']){
      const value=node.getAttribute(name); if(!value)continue;
      if(/^file:\/\//i.test(value))node.setAttribute(name,value.slice(7).replace(/\\/g,'/').replace(/^\/+/,''));
      else if(name==='href' && /^entry:\/\/#/i.test(value))node.setAttribute(name,value.slice(8));
    }
  }
  function adapt(node){
    adaptOne(node);
    if(node.querySelectorAll)node.querySelectorAll('[href],[src],[poster]').forEach(adaptOne);
  }
  new MutationObserver(function(records){for(const r of records){if(r.type==='attributes')adapt(r.target);else r.addedNodes.forEach(adapt)}}).observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['href','src','poster']});
  document.addEventListener('DOMContentLoaded',function(){adapt(document.documentElement);if(document.fonts)document.fonts.forEach(f=>{f.display='swap'})});
})();
"""#
func dictionaryEntryTerm(_ value: String) -> String? {
  guard let term = value.components(separatedBy: "#").first?.removingPercentEncoding?.trimmingCharacters(in: .whitespacesAndNewlines),
    !term.isEmpty, term.utf8.count <= 1024, !term.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else { return nil }
  return term
}
struct DictionaryMedia {
  var mime: String
  var pixels = 0
  var fontBytes = 0
  var audio = false
}
func dictionaryMedia(_ path: String, bytes: Data) throws -> DictionaryMedia {
  guard bytes.count <= 8 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
  let ext = (path as NSString).pathExtension.lowercased()
  let mime = ["css": "text/css", "js": "application/javascript", "mjs": "application/javascript", "json": "application/json", "svg": "image/svg+xml", "html": "text/html", "htm": "text/html", "txt": "text/plain", "ini": "text/plain"]
  if let type = mime[ext] { if ext == "css" && bytes.count > 256 * 1024 { throw DictionaryFailure("limit-exceeded") }; return DictionaryMedia(mime: type) }
  if ["png", "jpg", "jpeg", "gif", "webp", "ico"].contains(ext) {
    guard let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { throw DictionaryFailure("unsupported") }
    let frames = CGImageSourceGetCount(source)
    guard (1...8).contains(frames) else { throw DictionaryFailure("limit-exceeded") }
    var pixels = 0
    for i in 0..<frames {
      guard let p = CGImageSourceCopyPropertiesAtIndex(source, i, nil) as? [CFString: Any],
        let width = p[kCGImagePropertyPixelWidth] as? Int, let height = p[kCGImagePropertyPixelHeight] as? Int,
        (1...4096).contains(width), (1...4096).contains(height), width * height <= 4 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
      pixels += width * height
    }
    guard pixels <= 32 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
    return DictionaryMedia(mime: ["jpg": "image/jpeg", "jpeg": "image/jpeg", "ico": "image/x-icon"][ext] ?? "image/\(ext)", pixels: pixels)
  }
  let b = [UInt8](bytes)
  func text(_ i: Int, _ n: Int) -> String { i + n <= b.count ? String(bytes: b[i..<i+n], encoding: .isoLatin1) ?? "" : "" }
  func be(_ i: Int, _ n: Int) -> Int { guard i + n <= b.count else { return -1 }; return b[i..<i+n].reduce(0) { ($0 << 8) | Int($1) } }
  if ["ttf", "otf", "woff", "woff2"].contains(ext) {
    guard bytes.count >= 12, bytes.count <= 4 * 1024 * 1024 else { throw DictionaryFailure("unsupported") }
    var decoded = bytes.count
    if ["woff", "woff2"].contains(ext) {
      guard bytes.count >= 48, ["wOFF", "wOF2"].contains(text(0, 4)), be(8, 4) == bytes.count, (1...256).contains(be(12, 2)), (12...8 * 1024 * 1024).contains(be(16, 4)) else { throw DictionaryFailure("unsupported") }
      decoded = be(16, 4)
    } else {
      let count = be(4, 2)
      guard be(0, 4) == 65536 || text(0, 4) == "OTTO", (1...256).contains(count), 12 + count * 16 <= bytes.count else { throw DictionaryFailure("unsupported") }
      for i in 0..<count { guard be(12 + i * 16 + 8, 4) + be(12 + i * 16 + 12, 4) <= bytes.count else { throw DictionaryFailure("unsupported") } }
    }
    return DictionaryMedia(mime: "font/\(ext)", fontBytes: decoded)
  }
  if ["wav", "spx"].contains(ext), text(0, 4) == "RIFF", text(8, 4) == "WAVE" { return DictionaryMedia(mime: "audio/wav", audio: true) }
  if ext == "mp3", text(0, 3) == "ID3" || (b.count >= 2 && b[0] == 255 && b[1] & 224 == 224) { return DictionaryMedia(mime: "audio/mpeg", audio: true) }
  if ext == "ogg", text(0, 4) == "OggS" { return DictionaryMedia(mime: "audio/ogg", audio: true) }
  if ext == "m4a", text(4, 4) == "ftyp" { return DictionaryMedia(mime: "audio/mp4", audio: true) }
  throw DictionaryFailure("unsupported")
}
