import ExpoModulesCore

public final class LumoraTabIconsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LumoraTabIcons")
    OnCreate {
      LumoraTabIconProviderInstaller.install()
    }
  }
}
