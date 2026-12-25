import ExpoModulesCore

public final class NoQuitLingoTabIconsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoQuitLingoTabIcons")
    OnCreate {
      NoQuitLingoTabIconProviderInstaller.install()
    }
  }
}
