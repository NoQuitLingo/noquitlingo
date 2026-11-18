import Foundation

struct DictionaryFile: Codable {
  var path: String
  var identity: String
  var size: UInt64
}
struct DictionaryFolder: Codable {
  var id: String
  var label: String
  var bookmark: Data
  var status = "ready"
  var lastScan: Double?
}
struct DictionarySource: Codable {
  var id: String
  var folderID: String
  var title: String
  var mdx: DictionaryFile
  var resources: [DictionaryFile]
  var assignments: [DictionaryAssignment]?
  var automaticResources: Bool?
  var grantRevision = "unconfigured"
  var revision: String
  var enabled = false
  var order: Int
  var status = "ready"
  var code: String?
  var warnings: [String] = []
  var theme = "app"
  var index: String?
  var indexBytes: UInt64 = 0
  var root: String { (mdx.path as NSString).deletingLastPathComponent }
  var archives: [DictionaryFile] { resources.filter { $0.path.lowercased().hasSuffix(".mdd") } }
  func allows(_ path: String) -> Bool { assignments?.contains { $0.allows(path) } == true }
}
struct DictionaryCatalog: Codable {
  var version = 1
  var folders: [DictionaryFolder] = []
  var sources: [DictionarySource] = []
}
